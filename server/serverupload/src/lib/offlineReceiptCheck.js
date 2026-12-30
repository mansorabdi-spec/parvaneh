import { getPool, sql } from './db.js';
import { logLicenseHistory } from '../utils/licenseHistoryLogger.js';
import { logLicenseRenewal } from '../utils/licenseRenewalLogger.js';
import { addOneYearShamsi, getCurrentShamsiDate } from '../utils/shamsiDateUtils.js';
import { assessReceiptFailure, compareReceipt, receiptCheckNote } from './receiptMatch.js';
import { formatReceiptImageInfo, readReceiptImageInfo } from './receiptImageInfo.js';
import { recordNonPosReceiptCheck } from './nonPosReceiptSample.js';
import { enqueueOcr, ocrServiceReady } from './ocrBridge.js';

const AUTO_RECEIPT_KEY = 'auto_nonpos_receipt_approval';
const running = new Set();
let checkQueue = Promise.resolve();

export async function ensureAutoReceiptApprovalSetting(pool) {
  await pool.request().query(`
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name = 'SiteSettings' AND xtype = 'U')
    BEGIN
      CREATE TABLE SiteSettings (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        [Key] NVARCHAR(100) NOT NULL UNIQUE,
        [Value] NVARCHAR(MAX) NULL,
        UpdatedAt DATETIME DEFAULT GETDATE(),
        UpdatedBy NVARCHAR(200) NULL
      );
    END
    IF NOT EXISTS (SELECT 1 FROM SiteSettings WHERE [Key] = N'${AUTO_RECEIPT_KEY}')
      INSERT INTO SiteSettings ([Key], [Value], UpdatedAt)
      VALUES (N'${AUTO_RECEIPT_KEY}', N'1', GETDATE());
  `);
}

export async function isAutoReceiptApprovalEnabled(pool) {
  await ensureAutoReceiptApprovalSetting(pool);
  const result = await pool.request().query(`
    SELECT [Value] FROM SiteSettings WHERE [Key] = N'${AUTO_RECEIPT_KEY}'
  `);
  return String(result.recordset[0]?.Value || '1').trim() !== '0';
}

export async function setAutoReceiptApprovalEnabled(pool, enabled, updatedBy) {
  await ensureAutoReceiptApprovalSetting(pool);
  await pool.request()
    .input('Value', sql.NVarChar(20), enabled ? '1' : '0')
    .input('UpdatedBy', sql.NVarChar(200), updatedBy || null)
    .query(`
      MERGE SiteSettings AS target
      USING (SELECT N'${AUTO_RECEIPT_KEY}' AS [Key]) AS src
        ON target.[Key] = src.[Key]
      WHEN MATCHED THEN
        UPDATE SET [Value] = @Value, UpdatedAt = GETDATE(), UpdatedBy = @UpdatedBy
      WHEN NOT MATCHED THEN
        INSERT ([Key], [Value], UpdatedAt, UpdatedBy)
        VALUES (N'${AUTO_RECEIPT_KEY}', @Value, GETDATE(), @UpdatedBy);
    `);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function scheduleOfflineReceiptCheck(requestId) {
  const id = Number(requestId);
  if (!id || running.has(id)) return;
  running.add(id);
  checkQueue = checkQueue
    .then(() => verifyOfflineReceipt(id))
    .catch((error) => {
      console.error(`بررسی خودکار فیش برای پرونده ${id} ناموفق بود:`, error);
    })
    .finally(() => running.delete(id));
}

async function ocrHealth() {
  const ready = await ocrServiceReady();
  return {
    reachable: ready,
    ready,
    body: ready ? 'local' : 'ocr-down'
  };
}

async function serviceReachable() {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    last = await ocrHealth();
    if (last.reachable) return last;
    if (attempt < 2) await delay(5000);
  }
  return last;
}

async function readReceiptText(payment) {
  const bytes = Buffer.isBuffer(payment.AttachmentBinary)
    ? payment.AttachmentBinary
    : Buffer.from(payment.AttachmentBinary);
  const result = await enqueueOcr({
    buffer: bytes,
    fileName: payment.AttachmentFileName || 'receipt.jpg',
    contentType: payment.AttachmentContentType || 'application/octet-stream',
    format: 'text'
  });
  return result.text;
}

async function pendingFinancialStep(pool, requestId) {
  const result = await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query(`
      SELECT TOP 1 Id, StepOrder, RoleName
      FROM RequestWorkflowSteps
      WHERE RequestID = @RequestID
        AND Status = N'Pending'
        AND LTRIM(RTRIM(RoleName)) IN (N'کارشناس مالی', N'Financial Expert')
      ORDER BY StepOrder
    `);
  return result.recordset[0] || null;
}

async function addHistory(pool, requestId, step, notes, actionType = 'ReceiptCheck') {
  await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .input('ActionType', sql.NVarChar(50), actionType)
    .input('ActionByUserName', sql.NVarChar(150), 'سامانه')
    .input('ActionByRole', sql.NVarChar(50), step?.RoleName || 'کارشناس مالی')
    .input('FromStatus', sql.NVarChar(50), 'Pending')
    .input('ToStatus', sql.NVarChar(50), 'Pending')
    .input('StepOrder', sql.Int, step?.StepOrder || null)
    .input('Notes', sql.NVarChar(sql.MAX), notes)
    .query(`
      INSERT INTO RequestProcessHistory
        (RequestID, ActionType, ActionByUserId, ActionByUserName, ActionByRole, FromStatus, ToStatus, StepOrder, Notes)
      VALUES
        (@RequestID, @ActionType, NULL, @ActionByUserName, @ActionByRole, @FromStatus, @ToStatus, @StepOrder, @Notes)
    `);
}

async function approveFinancialStep(pool, requestId, notes) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const stepResult = await new sql.Request(tx)
      .input('RequestID', sql.BigInt, requestId)
      .query(`
        SELECT TOP 1 Id, StepOrder, RoleName
        FROM RequestWorkflowSteps
        WHERE RequestID = @RequestID
          AND Status = N'Pending'
          AND LTRIM(RTRIM(RoleName)) IN (N'کارشناس مالی', N'Financial Expert')
        ORDER BY StepOrder
      `);
    const step = stepResult.recordset[0];
    if (!step) {
      await tx.rollback();
      return { approved: false };
    }

    const previous = await new sql.Request(tx)
      .input('RequestID', sql.BigInt, requestId)
      .input('StepOrder', sql.Int, step.StepOrder)
      .query(`
        SELECT 1
        FROM RequestWorkflowSteps
        WHERE RequestID = @RequestID
          AND StepOrder < @StepOrder
          AND Status IN (N'Pending', N'Rejected')
      `);
    if (previous.recordset.length > 0) {
      await tx.rollback();
      return { approved: false };
    }

    const updated = await new sql.Request(tx)
      .input('Id', sql.BigInt, step.Id)
      .input('Notes', sql.NVarChar(sql.MAX), notes)
      .input('DecidedAt', sql.DateTime2, new Date())
      .query(`
        UPDATE RequestWorkflowSteps
        SET Status = N'Approved',
            Decision = N'Approved',
            Notes = @Notes,
            DecidedByUserId = NULL,
            DecidedAt = @DecidedAt
        WHERE Id = @Id AND Status = N'Pending'
      `);
    if (!updated.rowsAffected[0]) {
      await tx.rollback();
      return { approved: false };
    }

    const nextResult = await new sql.Request(tx)
      .input('RequestID', sql.BigInt, requestId)
      .input('StepOrder', sql.Int, step.StepOrder)
      .query(`
        SELECT TOP 1 Id, StepOrder, RoleName
        FROM RequestWorkflowSteps
        WHERE RequestID = @RequestID AND StepOrder > @StepOrder
        ORDER BY StepOrder
      `);
    const nextStep = nextResult.recordset[0];
    const requestStatus = nextStep ? 'InProgress' : 'Approved';
    const completedAt = nextStep ? null : new Date();
    const currentStepOrder = nextStep ? nextStep.StepOrder : step.StepOrder;

    if (nextStep) {
      await new sql.Request(tx)
        .input('Id', sql.BigInt, nextStep.Id)
        .query(`UPDATE RequestWorkflowSteps SET Status = N'Pending' WHERE Id = @Id`);
    }

    await new sql.Request(tx)
      .input('RequestID', sql.BigInt, requestId)
      .input('Status', sql.NVarChar(50), requestStatus)
      .input('CurrentStepOrder', sql.Int, currentStepOrder)
      .input('CompletedAt', sql.DateTime2, completedAt)
      .query(`
        UPDATE VehicleRequests
        SET Status = @Status, CurrentStepOrder = @CurrentStepOrder, CompletedAt = @CompletedAt
        WHERE RequestID = @RequestID
      `);

    await new sql.Request(tx)
      .input('RequestID', sql.BigInt, requestId)
      .input('ActionByRole', sql.NVarChar(50), step.RoleName)
      .input('ToStatus', sql.NVarChar(50), requestStatus)
      .input('StepOrder', sql.Int, step.StepOrder)
      .input('Notes', sql.NVarChar(sql.MAX), notes)
      .query(`
        INSERT INTO RequestProcessHistory
          (RequestID, ActionType, ActionByUserId, ActionByUserName, ActionByRole, FromStatus, ToStatus, StepOrder, Notes)
        VALUES
          (@RequestID, N'Approved', NULL, N'سامانه', @ActionByRole, N'Pending', @ToStatus, @StepOrder, @Notes)
      `);

    await tx.commit();
    return { approved: true, requestStatus, step };
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}

async function cancelActiveLicense(pool, requestDetails) {
  const reason = String(requestDetails.FinalDescription || 'ابطال پروانه').slice(0, 2000);
  const today = getCurrentShamsiDate();
  const current = await pool.request()
    .input('TrackingNo', sql.NVarChar(30), requestDetails.TrackingNo)
    .query(`
      SELECT TOP 1 IssueDate, ExpiryDate
      FROM LicenseHistory
      WHERE TrackingNo = @TrackingNo AND Status = N'Active'
      ORDER BY HistoryID DESC
    `);
  await pool.request()
    .input('TrackingNo', sql.NVarChar(30), requestDetails.TrackingNo)
    .input('UserName', sql.NVarChar(150), 'سامانه')
    .input('Reason', sql.NVarChar(2000), reason)
    .query(`
      UPDATE LicenseHistory
      SET Status = N'Cancelled',
          RevokedAt = SYSUTCDATETIME(),
          RevokedByUserId = NULL,
          RevokedByUsername = @UserName,
          RevocationReason = @Reason,
          UpdatedAt = SYSUTCDATETIME()
      WHERE TrackingNo = @TrackingNo AND Status = N'Active'
    `);
  await pool.request()
    .input('TrackingNo', sql.NVarChar(30), requestDetails.TrackingNo)
    .input('RequestID', sql.BigInt, requestDetails.RequestID)
    .query(`
      UPDATE VehicleRequests
      SET Status = N'Cancelled'
      WHERE TrackingNo = @TrackingNo
        AND RequestID <> @RequestID
        AND Status = N'Approved'
    `);
  await logLicenseHistory({
    requestId: requestDetails.RequestID,
    trackingNo: requestDetails.TrackingNo,
    licenseTypeId: requestDetails.LicenseTypeId,
    licenseTypeName: requestDetails.LicenseTypeName,
    operationTypeId: requestDetails.OperationTypeId,
    operationTypeName: requestDetails.OperationTypeName,
    eventType: 'Cancelled',
    vehicleId: requestDetails.VehicleID,
    nationalCode: requestDetails.NationalCode,
    companyNationalId: requestDetails.CompanyNationalId,
    issueDate: current.recordset[0]?.IssueDate || today,
    expiryDate: current.recordset[0]?.ExpiryDate || today,
    validityDurationMonths: 0,
    status: 'Cancelled',
    issuedByUsername: 'سامانه',
    issuedByRole: 'کارشناس مالی',
    notes: reason
  });
}

async function recordFinalLicense(pool, requestId, step, notes) {
  try {
    const detailsResult = await pool.request()
      .input('RequestID', sql.BigInt, requestId)
      .query(`
        SELECT vr.RequestID, vr.TrackingNo, vr.LicenseTypeId, vr.OperationTypeId, vr.VehicleID,
               vr.NationalCode, vr.CompanyNationalId, vr.FinalDescription,
               lt.Name AS LicenseTypeName, ot.Name AS OperationTypeName
        FROM VehicleRequests vr
        LEFT JOIN LookupValue lt ON vr.LicenseTypeId = lt.Id
        LEFT JOIN LookupValue ot ON vr.OperationTypeId = ot.Id
        WHERE vr.RequestID = @RequestID
      `);
    const requestDetails = detailsResult.recordset[0];
    if (!requestDetails) return;
    if (String(requestDetails.OperationTypeName || '').includes('ابطال')) {
      await cancelActiveLicense(pool, requestDetails);
      return;
    }

    const eventType = String(requestDetails.OperationTypeName || '').includes('تمدید') ? 'Renewed' : 'Issued';
    const issueDate = getCurrentShamsiDate();
    const expiryDate = addOneYearShamsi(issueDate);
    let licenseHistoryId = null;
    const byRequest = await pool.request()
      .input('RequestID', sql.BigInt, requestId)
      .query(`SELECT TOP 1 HistoryID FROM LicenseHistory WHERE RequestID = @RequestID ORDER BY CreatedAt DESC`);
    licenseHistoryId = byRequest.recordset[0]?.HistoryID || null;
    if (!licenseHistoryId && requestDetails.TrackingNo) {
      const byTracking = await pool.request()
        .input('TrackingNo', sql.NVarChar(30), requestDetails.TrackingNo)
        .query(`SELECT TOP 1 HistoryID FROM LicenseHistory WHERE TrackingNo = @TrackingNo ORDER BY CreatedAt DESC`);
      licenseHistoryId = byTracking.recordset[0]?.HistoryID || null;
    }

    await logLicenseHistory({
      requestId: requestDetails.RequestID,
      trackingNo: requestDetails.TrackingNo,
      licenseTypeId: requestDetails.LicenseTypeId,
      licenseTypeName: requestDetails.LicenseTypeName,
      operationTypeId: requestDetails.OperationTypeId,
      operationTypeName: requestDetails.OperationTypeName,
      eventType,
      vehicleId: requestDetails.VehicleID,
      nationalCode: requestDetails.NationalCode,
      companyNationalId: requestDetails.CompanyNationalId,
      issueDate,
      expiryDate,
      validityDurationMonths: 12,
      status: 'Active',
      issuedByUsername: 'سامانه',
      issuedByRole: step.RoleName,
      notes,
      metadata: { source: 'offline-receipt-ocr', finalStepOrder: step.StepOrder }
    });

    if (eventType === 'Renewed' && licenseHistoryId) {
      await logLicenseRenewal({
        trackingNo: requestDetails.TrackingNo,
        requestId: requestDetails.RequestID,
        licenseHistoryId,
        renewalDate: issueDate,
        expiryDate
      });
    }
  } catch (error) {
    console.error(`ثبت سابقه پروانه بعد از تایید خودکار پرونده ${requestId} انجام نشد:`, error);
  }
}

export async function verifyOfflineReceipt(requestId) {
  const pool = await getPool();
  if (!(await isAutoReceiptApprovalEnabled(pool))) return;
  const paymentResult = await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query(`
      SELECT TOP 1 Id, Amount, PayDate, ReceiptNo, PayType, TrackingNo,
             AttachmentBinary, AttachmentFileName, AttachmentContentType
      FROM OfflinePayment
      WHERE RequestID = @RequestID
      ORDER BY Id DESC
    `);
  const payment = paymentResult.recordset[0];
  if (!payment) return;
  if (!payment.PayType || String(payment.PayType).trim() === 'پوز') return;

  const step = await pendingFinancialStep(pool, requestId);
  if (!step) return;

  if (!payment.AttachmentBinary) {
    await addHistory(pool, requestId, step, 'بررسی خودکار فیش انجام نشد چون تصویری برای فیش ثبت نشده است. پرونده نزد کارشناس مالی ماند.');
    return;
  }

  const health = await serviceReachable();
  if (!health.reachable) {
    console.error(`سرویس خواندن تصویر در دسترس نبود:`, health);
    const stillPending = await pendingFinancialStep(pool, requestId);
    if (stillPending) {
      await addHistory(pool, requestId, stillPending, 'بررسی خودکار فیش انجام نشد چون سرویس خواندن تصویر در دسترس نبود. پرونده نزد کارشناس مالی ماند.');
    }
    await recordNonPosReceiptCheck(pool, {
      paymentId: payment.Id,
      requestId,
      trackingNo: payment.TrackingNo,
      buffer: payment.AttachmentBinary,
      fileName: payment.AttachmentFileName,
      contentType: payment.AttachmentContentType,
      amount: payment.Amount,
      receiptNo: payment.ReceiptNo,
      payDate: payment.PayDate,
      checkStatus: 'ServiceUnavailable',
      conclusion: 'سرویس خواندن تصویر در دسترس نبود و استخراج انجام نشد.',
      autoApproved: false
    });
    return;
  }
  if (!health.ready) {
    console.log(`موتور تشخیص متن هنوز بارگذاری نشده (${JSON.stringify(health.body)}). عکس برای بارگذاری و خواندن فرستاده می‌شود.`);
  }

  const imageInfo = readReceiptImageInfo(payment.AttachmentBinary);
  const sampleBase = {
    paymentId: payment.Id,
    requestId,
    trackingNo: payment.TrackingNo,
    buffer: payment.AttachmentBinary,
    fileName: payment.AttachmentFileName,
    contentType: payment.AttachmentContentType,
    amount: payment.Amount,
    receiptNo: payment.ReceiptNo,
    payDate: payment.PayDate
  };
  let text;
  try {
    text = await readReceiptText(payment);
  } catch (error) {
    console.error(`خواندن فیش پرونده ${requestId} ناموفق بود:`, error.cause || error.message);
    const stillPending = await pendingFinancialStep(pool, requestId);
    const minSide = imageInfo.width && imageInfo.height
      ? Math.min(imageInfo.width, imageInfo.height)
      : 0;
    const qualitySuspect = (minSide > 0 && minSide < 500) || (imageInfo.bytes > 0 && imageInfo.bytes < 25 * 1024);
    const conclusion = qualitySuspect
      ? 'جمع‌بندی علت: احتمال زیاد کیفیت تصویر پایین است.'
      : 'جمع‌بندی علت: تصویر خوانده نشد. علت می‌تواند کیفیت تصویر یا خطای سرویس خواندن متن باشد.';
    if (stillPending) {
      await addHistory(
        pool,
        requestId,
        stillPending,
        [
          'بررسی خودکار فیش انجام نشد چون تصویر خوانده نشد. پرونده نزد کارشناس مالی ماند.',
          'مشخصات تصویر:',
          formatReceiptImageInfo(imageInfo),
          conclusion
        ].join('\n')
      );
    }
    await recordNonPosReceiptCheck(pool, {
      ...sampleBase,
      checkStatus: 'OcrFailed',
      conclusion,
      autoApproved: false
    });
    return;
  }

  const result = compareReceipt(text, {
    amount: payment.Amount,
    receiptNo: payment.ReceiptNo,
    payDate: payment.PayDate
  });
  const note = receiptCheckNote({ ...result, ocrText: text, imageInfo }, {
    amount: payment.Amount,
    receiptNo: payment.ReceiptNo,
    payDate: payment.PayDate
  });
  console.log(`بررسی فیش پرونده ${requestId}: مبلغ=${result.amountOk} رسید=${result.receiptOk} تاریخ=${result.dateOk}`);

  if (!result.matched) {
    const stillPending = await pendingFinancialStep(pool, requestId);
    if (stillPending) await addHistory(pool, requestId, stillPending, note);
    await recordNonPosReceiptCheck(pool, {
      ...sampleBase,
      checkStatus: 'Extracted',
      ocrText: text,
      extractedAmounts: result.extracted?.amounts,
      extractedReceiptNos: result.extracted?.receiptNos,
      extractedPayDates: result.extracted?.payDates,
      amountMatched: result.amountOk,
      receiptMatched: result.receiptOk,
      dateMatched: result.dateOk,
      autoApproved: false,
      conclusion: assessReceiptFailure(result, {
        amount: payment.Amount,
        receiptNo: payment.ReceiptNo,
        payDate: payment.PayDate
      }, imageInfo)
    });
    return;
  }

  const approval = await approveFinancialStep(pool, requestId, note);
  await recordNonPosReceiptCheck(pool, {
    ...sampleBase,
    checkStatus: 'Extracted',
    ocrText: text,
    extractedAmounts: result.extracted?.amounts,
    extractedReceiptNos: result.extracted?.receiptNos,
    extractedPayDates: result.extracted?.payDates,
    amountMatched: true,
    receiptMatched: true,
    dateMatched: true,
    autoApproved: Boolean(approval.approved),
    conclusion: 'مبلغ، شماره رسید و تاریخ پرداخت از تصویر استخراج و با مقادیر ثبت‌شده یکسان بود.'
  });
  if (approval.approved && approval.requestStatus === 'Approved') {
    await recordFinalLicense(pool, requestId, approval.step, note);
  }
}
