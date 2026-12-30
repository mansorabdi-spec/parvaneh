import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getPool, sql } from '../lib/db.js';
import { ensureOnlinePaymentChannel } from '../lib/ensureOnlinePaymentChannel.js';
import { initializeWorkflow } from './workflow.controller.js';
import { markFacilitatedPaidAwaitingCompletion, usesStoredRenewalAmount } from '../lib/facilitatedIssue.js';
import { inquiry, paymentInProgress, releaseStalePurchase, startPurchase } from '../modules/pcpos/pcpos.service.js';
import { getLatestPurchaseByRequestId, getTransaction, insertTransaction, updateTransaction } from '../modules/pcpos/pcpos.store.js';
import {
  bridgeModeEnabled,
  bridgePurchaseBlock,
  deviceHasOpenPurchase,
  enqueueJob,
  findOpenPurchase,
  findPurchaseDeviceNo,
  getDeviceLink,
  pendingPurchaseMessage,
  resolvePurchaseDevice,
  runOnBridge,
} from '../modules/pcpos/pcpos.bridge.js';

const posLogFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/pcpos.log');

function posLog(line) {
  const text = `${new Date().toISOString()} [payment-pos] ${line}\n`;
  try {
    fs.mkdirSync(path.dirname(posLogFile), { recursive: true });
    fs.appendFileSync(posLogFile, text);
  } catch {
    // A log failure must not change the payment result.
  }
  console.log(text.trim());
}

function parseNumberLike(str) {
  if (str == null) return null;
  const persianDigits = '۰۱۲۳۴۵۶۷۸۹';
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  const s = String(str)
    .split('').map((ch) => {
      const pi = persianDigits.indexOf(ch);
      if (pi >= 0) return String(pi);
      const ai = arabicDigits.indexOf(ch);
      if (ai >= 0) return String(ai);
      return ch;
    }).join('')
    .replace(/[\s,]+/g, '')
    .replace(/٫/g, '.');
  const n = Number(s);
  return Number.isNaN(n) ? null : n;
}

async function findMatchingTariff(pool, requestDetails, vehicleCapacity) {
  const operationTypeName = requestDetails.OperationTypeName || '';
  const licenseTypeName = requestDetails.LicenseTypeName || '';
  let targetDocType = 'صدور';
  if (operationTypeName.includes('تمدید اجباری')) targetDocType = 'تمدید اجباری';
  else if (operationTypeName.includes('تمدید')) targetDocType = 'تمدید';

  const tariffResult = await pool.request().query(`
    SELECT t.Id, t.LicenseType, t.Amount, t.FromTon, t.ToTon,
           lt.Name AS DocTypeName
    FROM Tariffs t
    LEFT JOIN LookupValue lt ON t.DocTypeId = lt.Id
  `);
  const isEmploymentLicense = licenseTypeName.includes('اشتغال') || licenseTypeName === 'اشتغال';
  const isActivityLicense = licenseTypeName.includes('فعالیت') || licenseTypeName === 'فعالیت';

  for (const t of tariffResult.recordset) {
    if ((t.DocTypeName || '') !== targetDocType) continue;
    const tariffLicenseType = (t.LicenseType || '').trim();
    if (isEmploymentLicense && !tariffLicenseType.includes('اشتغال')) continue;
    if (isActivityLicense && !tariffLicenseType.includes('فعالیت')) continue;
    const from = parseNumberLike(t.FromTon);
    const to = parseNumberLike(t.ToTon);
    const fromOk = from == null ? true : vehicleCapacity >= from;
    const toOk = to == null ? true : vehicleCapacity <= to;
    if (fromOk && toOk) return { amount: Number(t.Amount ?? 0) };
  }
  return null;
}

async function getVehicleCapacity(pool, requestId) {
  const result = await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query(`
      SELECT v.Capacity
      FROM VehicleRequests vr
      LEFT JOIN Vehicles v ON vr.VehicleID = v.VehicleID
      WHERE vr.RequestID = @RequestID
    `);
  if (result.recordset.length && result.recordset[0].Capacity) {
    return parseNumberLike(result.recordset[0].Capacity);
  }
  return null;
}

async function getTrainingFee(pool) {
  const result = await pool.request().query(`
    SELECT TOP 1 lv.Code
    FROM LookupValue lv WITH (NOLOCK)
    INNER JOIN LookupCategory lc WITH (NOLOCK) ON lc.Id = lv.CategoryId
    WHERE lc.[Key] = N'OperatingLicenseTrainingFee'
      AND lv.IsActive = 1
    ORDER BY lv.Id
  `);
  return Number(result.recordset[0]?.Code) || 0;
}

async function computePayableAmount(pool, row, trainingFee) {
  const isExploitation = Number(row.LicenseTypeId) === 68;
  const original = Number(row.OriginalAmount) || 0;
  const final = Number(row.FinalAmount) || 0;
  const hasDiscount = final > 0 && original > 0 && final !== original;

  if (isExploitation) {
    const training = Number(trainingFee) || 0;
    const subtotal = original + training;
    return subtotal + Math.round(subtotal * 0.10);
  }
  if (hasDiscount || await usesStoredRenewalAmount(pool, row)) return final + Math.round(final * 0.10);

  const capacity = await getVehicleCapacity(pool, row.RequestID);
  if (capacity == null) return original + Math.round(original * 0.10);
  const tariff = await findMatchingTariff(pool, row, capacity);
  const base = tariff && tariff.amount > 0 ? tariff.amount : original;
  return base + Math.round(base * 0.10);
}

function invoiceNumberFor(row) {
  const tracking = String(row.TrackingNo || '').trim();
  if (/^[A-Za-z0-9_-]{1,30}$/.test(tracking)) return tracking;
  return String(row.RequestID);
}

function posPayload(result, extra = {}) {
  return {
    outcome: result.outcome,
    message: result.message,
    responseCode: result.responseCode || '',
    amount: extra.amount ?? null,
    rrn: result.rrn || null,
    stan: result.stan || null,
    terminalId: result.terminalId || null,
    merchantId: result.merchantId || null,
    pan: result.pan || null,
    dateTime: result.dateTime || null,
    transactionId: result.transactionId || extra.transactionId || null,
    shouldInquiry: Boolean(result.shouldInquiry),
    shouldRetry: Boolean(result.shouldRetry),
    printFailed: Boolean(result.printFailed),
    needsPairing: Boolean(result.needsPairing),
    paid: Boolean(extra.paid)
  };
}

async function findRequestById(pool, requestId) {
  const result = await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query(`
      SELECT TOP 1
        vr.RequestID,
        vr.TrackingNo,
        vr.Status AS RequestStatus,
        vr.LicenseTypeId,
        vr.VehicleID,
        vr.OriginalAmount,
        vr.FinalAmount,
        vr.OperationTypeId,
        vr.SubmittedByUserId,
        lt.Name AS LicenseTypeName,
        ot.Name AS OperationTypeName
      FROM VehicleRequests vr WITH (NOLOCK)
      LEFT JOIN LookupValue lt WITH (NOLOCK) ON vr.LicenseTypeId = lt.Id
      LEFT JOIN LookupValue ot WITH (NOLOCK) ON vr.OperationTypeId = ot.Id
      WHERE vr.RequestID = @RequestID
    `);
  return result.recordset[0] || null;
}

async function findPayableRequestById(pool, requestId) {
  const result = await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query(`
      SELECT TOP 1
        vr.RequestID,
        vr.TrackingNo,
        vr.Status AS RequestStatus,
        vr.LicenseTypeId,
        vr.VehicleID,
        vr.OriginalAmount,
        vr.FinalAmount,
        vr.OperationTypeId,
        vr.SubmittedByUserId,
        lt.Name AS LicenseTypeName,
        ot.Name AS OperationTypeName
      FROM VehicleRequests vr WITH (NOLOCK)
      LEFT JOIN LookupValue lt WITH (NOLOCK) ON vr.LicenseTypeId = lt.Id
      LEFT JOIN LookupValue ot WITH (NOLOCK) ON vr.OperationTypeId = ot.Id
      WHERE vr.RequestID = @RequestID
        AND ISNULL(vr.Status, N'') NOT IN (N'Rejected', N'Cancelled', N'Completed')
        AND NOT EXISTS (
          SELECT 1 FROM OnlinePayment op WITH (NOLOCK)
          WHERE op.RequestID = vr.RequestID AND op.PayedBit = 1
        )
        AND NOT EXISTS (
          SELECT 1 FROM OfflinePayment ofp WITH (NOLOCK)
          WHERE ofp.RequestID = vr.RequestID
        )
        AND (
          vr.LicenseTypeId <> 68
          OR vr.Status = N'AwaitingPayment'
          OR ISNULL(vr.CurrentStepOrder, 0) >= 3
        )
    `);
  return result.recordset[0] || null;
}

function paymentUserId(request, req) {
  const ownerId = Number(request?.SubmittedByUserId);
  if (Number.isSafeInteger(ownerId) && ownerId > 0) return ownerId;
  const actorId = Number(req?.user?.id);
  if (Number.isSafeInteger(actorId) && actorId > 0) return actorId;
  return null;
}

async function activateWorkflowStep(pool, { requestId, userId, fromStatus, step }) {
  await pool.request()
    .input('Id', sql.BigInt, step.Id)
    .query(`UPDATE RequestWorkflowSteps SET Status = 'Pending' WHERE Id = @Id`);

  await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .input('CurrentStepOrder', sql.Int, step.StepOrder)
    .query(`
      UPDATE VehicleRequests
      SET Status = 'InProgress', CurrentStepOrder = @CurrentStepOrder
      WHERE RequestID = @RequestID
    `);

  await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .input('ActionType', sql.NVarChar(50), 'PaymentCompleted')
    .input('ActionByUserId', sql.Int, userId)
    .input('ActionByUserName', sql.NVarChar(150), 'System')
    .input('ActionByRole', sql.NVarChar(50), 'User')
    .input('FromStatus', sql.NVarChar(50), fromStatus)
    .input('ToStatus', sql.NVarChar(50), 'InProgress')
    .input('StepOrder', sql.Int, step.StepOrder)
    .input('Notes', sql.NVarChar(sql.MAX), `پرداخت از طریق Pc Pos انجام شد - ارجاع به ${step.RoleName}`)
    .query(`
      INSERT INTO RequestProcessHistory
      (RequestID, ActionType, ActionByUserId, ActionByUserName, ActionByRole, FromStatus, ToStatus, StepOrder, Notes)
      VALUES (@RequestID, @ActionType, @ActionByUserId, @ActionByUserName, @ActionByRole, @FromStatus, @ToStatus, @StepOrder, @Notes)
    `);
}

async function advanceWorkflowAfterPcPos(pool, request, userId) {
  const requestId = request.RequestID;
  const deferred = await markFacilitatedPaidAwaitingCompletion(pool, requestId, userId);
  if (deferred) return;
  const requestStatus = request.RequestStatus;
  const workflowCheck = await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query(`SELECT COUNT(*) AS Count FROM RequestWorkflowSteps WHERE RequestID = @RequestID`);
  if (workflowCheck.recordset[0].Count === 0) {
    await initializeWorkflow(requestId, userId, pool, 'online');
    return;
  }

  const fromStatus = requestStatus === 'AwaitingPayment' ? 'AwaitingPayment' : (requestStatus === 'Pending' ? 'Pending' : null);
  if (!fromStatus) return;
  const statusFilter = fromStatus === 'AwaitingPayment'
    ? `AND Status IN ('NotStarted', 'Waiting')`
    : '';
  const nextStepResult = await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query(`
      SELECT TOP 1 Id, StepOrder, RoleName
      FROM RequestWorkflowSteps
      WHERE RequestID = @RequestID
        ${statusFilter}
        AND RoleName != N'کارشناس مالی'
      ORDER BY StepOrder ASC
    `);
  if (nextStepResult.recordset[0]) {
    await activateWorkflowStep(pool, {
      requestId,
      userId,
      fromStatus,
      step: nextStepResult.recordset[0]
    });
  }
}

async function recordPcPosPayment(pool, { request, userId, amount, rrn, stan, responseCode }) {
  const fullRequest = request?.RequestStatus
    ? request
    : ((await findRequestById(pool, request.RequestID)) || request);
  const existing = await pool.request()
    .input('RequestID', sql.BigInt, request.RequestID)
    .query(`
      SELECT
        (SELECT TOP 1 Id FROM OnlinePayment WHERE RequestID = @RequestID AND PayedBit = 1) AS OnlineId,
        (SELECT TOP 1 Id FROM OfflinePayment WHERE RequestID = @RequestID) AS OfflineId
    `);
  if (!existing.recordset[0]?.OnlineId && !existing.recordset[0]?.OfflineId) {
    await ensureOnlinePaymentChannel(pool);
    await pool.request()
      .input('VehicleID', sql.BigInt, request.VehicleID ?? null)
      .input('TrackingNo', sql.NVarChar(30), String(request.TrackingNo || '').slice(0, 30))
      .input('Amount', sql.Int, amount)
      .input('CalculatedAmount', sql.BigInt, amount)
      .input('UserId', sql.BigInt, userId)
      .input('Description', sql.NVarChar(sql.MAX), `پرداخت از طریق Pc Pos. کد پاسخ ${responseCode || '00'}`)
      .input('RequestID', sql.BigInt, request.RequestID)
      .input('GatewayAuthority', sql.NVarChar(100), stan ? String(stan).slice(0, 100) : null)
      .input('GatewayRef', sql.NVarChar(100), rrn ? String(rrn).slice(0, 100) : null)
      .input('PaymentChannel', sql.NVarChar(20), 'Pos')
      .input('ViaKiosk', sql.Bit, 0)
      .query(`
        INSERT INTO OnlinePayment(
          VehicleID, TrackingNo, Amount, CalculatedAmount, UserId, PayedBit, Description,
          Status, RequestID, GatewayAuthority, GatewayRef, PaidAt, PaymentChannel, ViaKiosk
        )
        VALUES (
          @VehicleID, @TrackingNo, @Amount, @CalculatedAmount, @UserId, 1, @Description,
          N'Completed', @RequestID, @GatewayAuthority, @GatewayRef, SYSUTCDATETIME(),
          @PaymentChannel, @ViaKiosk
        )
      `);
  }
  try {
    await advanceWorkflowAfterPcPos(pool, fullRequest, userId);
  } catch (error) {
    posLog(`payment recorded but workflow was not advanced: ${error.message}`);
  }
}

function storedPurchaseView(stored, { paid, amount }) {
  const printFailed = stored.Outcome === 'success' && /چاپ/.test(stored.ErrorMessage || '');
  return {
    outcome: stored.Outcome,
    message: stored.Outcome === 'success'
      ? (printFailed ? 'پرداخت انجام شد اما رسید چاپ نشد.' : 'پرداخت با موفقیت انجام شد')
      : (stored.ErrorMessage || 'پرداخت انجام نشد'),
    responseCode: stored.ResponseCode || '',
    rrn: stored.Rrn || null,
    stan: stored.Stan || null,
    terminalId: stored.TerminalId || null,
    merchantId: stored.MerchantId || null,
    pan: stored.PanMasked || null,
    dateTime: stored.PosDateTime || null,
    transactionId: stored.Id,
    shouldInquiry: stored.Outcome === 'unknown',
    shouldRetry: stored.Outcome === 'failed' || stored.Outcome === 'cancelled',
    printFailed,
    paid,
    amount
  };
}

async function sendPcPosPurchase(res, { pool, request, userId, deviceNo }) {
  try {
    const trainingFee = await getTrainingFee(pool);
    const amount = Math.round(Number(await computePayableAmount(pool, request, trainingFee)) || 0);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647) {
      return res.status(400).json({ message: 'مبلغ قابل پرداخت برای ارسال به دستگاه معتبر نیست' });
    }

    const latest = await getLatestPurchaseByRequestId(request.RequestID);
    if (latest?.Outcome === 'success') {
      await recordPcPosPayment(pool, {
        request,
        userId,
        amount,
        rrn: latest.Rrn,
        stan: latest.Stan,
        responseCode: latest.ResponseCode
      });
      return res.json(posPayload({
        outcome: 'success',
        message: 'این پرونده قبلاً از طریق Pc Pos پرداخت شده است',
        responseCode: latest.ResponseCode,
        rrn: latest.Rrn,
        stan: latest.Stan,
        transactionId: latest.Id
      }, { amount, paid: true }));
    }
    if (latest && (latest.Outcome === 'unknown' || latest.Outcome === 'pending')) {
      const bridgeStillRunning = bridgeModeEnabled() && await findOpenPurchase(request.RequestID);
      if (paymentInProgress(request.RequestID) || bridgeStillRunning) {
        return res.json({
          outcome: 'pending',
          transactionId: latest.Id,
          message: 'مبلغ روی کارتخوان است. کارت را بکشید و رمز را وارد کنید.',
          shouldInquiry: false,
          shouldRetry: false,
          amount
        });
      }
      const stale = await releaseStalePurchase(latest);
      if (stale.active) {
        return res.json({
          message: 'پرداخت این پرونده همین حالا روی کارتخوان باز است. همان خرید را تمام یا لغو کنید',
          outcome: 'pending',
          shouldInquiry: false,
          shouldRetry: false,
          transactionId: latest.Id,
          amount
        });
      }
      if (stale.accepted) {
        return res.json({
          message: 'قفل این پرونده برداشته شد چون کارتخوان خریدی باز ندارد. اگر رسیدی چاپ نشده، یک بار دیگر پرداخت را بزنید.',
          outcome: 'failed',
          shouldInquiry: false,
          shouldRetry: true,
          transactionId: latest.Id,
          amount
        });
      }
    }

    if (bridgeModeEnabled()) {
      const resolved = await resolvePurchaseDevice(deviceNo);
      if (!resolved.deviceNo) {
        return res.json(posPayload({
          outcome: 'failed',
          message: 'برنامه اتصال کارتخوان روی این رایانه روشن نیست. مبلغی ارسال نشده است.',
          shouldInquiry: false,
          shouldRetry: false,
          responseCode: '',
        }, { amount, paid: false }));
      }
      const link = resolved.device?.deviceNo === resolved.deviceNo
        ? resolved.device
        : await getDeviceLink(resolved.deviceNo);
      const block = bridgePurchaseBlock(link);
      if (block) {
        return res.json(posPayload({
          outcome: 'failed',
          needsPairing: Boolean(link?.online && !link?.paired),
          message: block,
          shouldInquiry: false,
          shouldRetry: !link?.online,
          responseCode: '',
        }, { amount, paid: false }));
      }
      const busy = await deviceHasOpenPurchase(resolved.deviceNo);
      const transactionId = await insertTransaction({
        kind: 'purchase',
        messageId: '0',
        invoiceNumber: invoiceNumberFor(request),
        amount,
        requestFrame: 'queued',
        outcome: 'pending',
        requestId: request.RequestID,
      });
      await updateTransaction(transactionId, {
        outcome: 'pending',
        errorMessage: 'در انتظار رایانه کنار کارتخوان',
      });
      await enqueueJob('purchase', {
        channel: 'payment',
        transactionId,
        amount,
        invoiceNumber: invoiceNumberFor(request),
        requestId: request.RequestID,
        userId,
        vehicleId: request.VehicleID ?? null,
        trackingNo: String(request.TrackingNo || ''),
        deviceNo: resolved.deviceNo,
      }, request.RequestID, resolved.deviceNo);
      return res.json(posPayload({
        outcome: 'pending',
        transactionId,
        message: busy
          ? `کارتخوان شماره ${resolved.deviceNo} مشغول پرداخت دیگری است. این پرداخت در نوبت همان دستگاه می‌ماند.`
          : `مبلغ برای کارتخوان شماره ${resolved.deviceNo} فرستاده شد. کارت را بکشید و رمز را وارد کنید.`,
        shouldInquiry: false,
        shouldRetry: false,
        responseCode: '',
      }, { amount, paid: false }));
    }

    const started = await startPurchase({
      amount,
      invoiceNumber: invoiceNumberFor(request),
      requestId: request.RequestID
    });
    if (!started.completion) {
      posLog(`not sent request=${request.RequestID} message=${started.result?.message || '-'}`);
      return res.json(posPayload(started.result, { amount, paid: false }));
    }
    res.json(posPayload(started.result, { amount, paid: false }));
    started.completion.then(async (result) => {
      posLog(`device result request=${request.RequestID} outcome=${result.outcome} code=${result.responseCode || '-'} rrn=${result.rrn || '-'}`);
      if (result.outcome !== 'success') return;
      try {
        await recordPcPosPayment(pool, {
          request,
          userId,
          amount,
          rrn: result.rrn,
          stan: result.stan,
          responseCode: result.responseCode
        });
      } catch (error) {
        posLog(`approved payment was not recorded: ${error.stack || error.message}`);
      }
    }).catch((error) => {
      posLog(`purchase failed after response: ${error.stack || error.message}`);
    });
  } catch (error) {
    posLog(`purchase failed: ${error.stack || error.message}`);
    if (res.headersSent) return;
    return res.status(error.status || 500).json({
      outcome: 'failed',
      message: error.message || 'خطای داخلی سرور',
      shouldRetry: false,
      shouldInquiry: false
    });
  }
}

export async function payWithPcPos(req, res) {
  try {
    const requestId = Number(req.body?.requestId);
    if (!Number.isSafeInteger(requestId) || requestId <= 0) {
      return res.status(400).json({ message: 'پرونده پرداخت نامعتبر است' });
    }
    const pool = await getPool();
    const request = await findPayableRequestById(pool, requestId);
    if (!request) return res.status(404).json({ message: 'این پرونده قابل پرداخت نیست' });
    const userId = paymentUserId(request, req);
    if (!userId) return res.status(400).json({ message: 'کاربر پرونده برای ثبت پرداخت مشخص نیست' });
    await sendPcPosPurchase(res, { pool, request, userId, deviceNo: req.body?.deviceNo });
  } catch (error) {
    posLog(`purchase failed: ${error.stack || error.message}`);
    if (res.headersSent) return;
    return res.status(error.status || 500).json({
      outcome: 'failed',
      message: error.message || 'خطای داخلی سرور',
      shouldRetry: false,
      shouldInquiry: false
    });
  }
}

export async function getPcPosTransaction(req, res) {
  try {
    const transactionId = Number(req.params.id);
    if (!Number.isSafeInteger(transactionId) || transactionId <= 0) {
      return res.status(400).json({ message: 'شناسه تراکنش نامعتبر است' });
    }
    const stored = await getTransaction(transactionId);
    if (!stored || stored.Kind !== 'purchase' || stored.RequestId == null) {
      return res.json({
        outcome: 'failed',
        transactionId,
        message: 'نتیجهٔ این پرداخت در برنامه ثبت نشده است. اگر مبلغ از کارت کم شده، همین پرونده را دوباره پرداخت نکنید.',
        shouldInquiry: false,
        shouldRetry: false
      });
    }
    const pool = await getPool();
    const request = await findRequestById(pool, stored.RequestId);
    if (!request) return res.status(404).json({ message: 'پرونده این تراکنش پیدا نشد' });

    if (stored.Outcome === 'pending') {
      const waiting = bridgeModeEnabled() ? await pendingPurchaseMessage(stored.Id) : null;
      return res.json({
        outcome: 'pending',
        transactionId: stored.Id,
        message: waiting || 'مبلغ روی کارتخوان است. کارت را بکشید و رمز را وارد کنید.',
        shouldInquiry: false,
        shouldRetry: false,
        amount: stored.Amount == null ? null : Number(stored.Amount)
      });
    }

    let paid = false;
    const amount = Math.round(Number(stored.Amount) || 0);
    if (stored.Outcome === 'success') {
      const userId = paymentUserId(request, req);
      try {
        if (userId) {
          await recordPcPosPayment(pool, {
            request,
            userId,
            amount,
            rrn: stored.Rrn,
            stan: stored.Stan,
            responseCode: stored.ResponseCode
          });
        }
        paid = true;
      } catch (error) {
        posLog(`approved payment was not recorded while reading status: ${error.stack || error.message}`);
      }
    }
    return res.json(storedPurchaseView(stored, { paid, amount }));
  } catch (error) {
    posLog(`status read failed: ${error.stack || error.message}`);
    if (res.headersSent) return;
    return res.status(error.status || 500).json({
      outcome: 'failed',
      message: error.message || 'خواندن نتیجهٔ تراکنش ناموفق بود',
      shouldInquiry: false,
      shouldRetry: false
    });
  }
}

export async function inquiryPcPos(req, res, next) {
  try {
    const transactionId = Number(req.body?.transactionId);
    if (!Number.isSafeInteger(transactionId) || transactionId <= 0) {
      return res.status(400).json({ message: 'شناسه تراکنش نامعتبر است' });
    }
    const stored = await getTransaction(transactionId);
    if (!stored || stored.Kind !== 'purchase' || stored.RequestId == null) {
      return res.status(404).json({ message: 'تراکنش پوز پیدا نشد' });
    }
    const pool = await getPool();
    const request = await findRequestById(pool, stored.RequestId);
    if (!request) return res.status(404).json({ message: 'پرونده این تراکنش پیدا نشد' });

    let result;
    if (bridgeModeEnabled()) {
      const deviceNo = await findPurchaseDeviceNo(transactionId);
      if (!deviceNo) {
        return res.status(503).json({ message: 'شماره کارتخوان این پرداخت مشخص نیست. مبلغی دوباره ارسال نشده است.' });
      }
      result = await runOnBridge('inquiry', { transactionId, channel: 'payment' }, 20000, stored.RequestId, deviceNo);
    } else {
      result = await inquiry({ transactionId });
    }
    if (result?.offline || result?.timedOut) {
      return res.status(503).json({ message: result.message || 'استعلام به کارتخوان نرسید' });
    }
    let paid = false;
    const amount = Math.round(Number(stored.Amount) || 0);
    if (result.outcome === 'success') {
      const userId = paymentUserId(request, req);
      if (!userId) return res.status(400).json({ message: 'کاربر پرونده برای ثبت پرداخت مشخص نیست' });
      await recordPcPosPayment(pool, {
        request,
        userId,
        amount: amount > 0 ? amount : Math.round(Number(result.amount) || 0),
        rrn: result.rrn,
        stan: result.stan,
        responseCode: result.responseCode
      });
      paid = true;
    }
    return res.json(posPayload(result, { amount: amount || result.amount, paid }));
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    posLog(`inquiry failed: ${error.stack || error.message}`);
    next(error);
  }
}

export async function finalizePaymentPosPurchase(payload, result) {
  const outcome = result?.outcome || 'failed';
  await updateTransaction(payload.transactionId, {
    outcome,
    responseFrame: result?.responseFrame || null,
    responseCode: result?.responseCode || null,
    rrn: result?.rrn || null,
    stan: result?.stan || null,
    pan: result?.pan || null,
    merchantId: result?.merchantId || null,
    terminalId: result?.terminalId || null,
    dateTime: result?.dateTime || null,
    amount: result?.amount || payload.amount,
    errorMessage: result?.printFailed
      ? result.message
      : (outcome === 'success' ? null : (result?.message || 'پرداخت انجام نشد')),
    deviceAccepted: Boolean(result?.deviceAccepted) || outcome === 'success',
  });
  if (outcome === 'success') {
    const pool = await getPool();
    await recordPcPosPayment(pool, {
      request: {
        RequestID: payload.requestId,
        VehicleID: payload.vehicleId ?? null,
        TrackingNo: payload.trackingNo || '',
        RequestStatus: null,
      },
      userId: payload.userId,
      amount: Math.round(Number(payload.amount) || 0),
      rrn: result?.rrn,
      stan: result?.stan,
      responseCode: result?.responseCode,
    });
  }
  posLog(`bridge result request=${payload.requestId} outcome=${outcome} code=${result?.responseCode || '-'}`);
  return { ...result, outcome, transactionId: payload.transactionId };
}
