import crypto from 'crypto';
import { getPool, sql } from '../../lib/db.js';
import { getPcPosPublicSettings } from './pcpos.config.js';
import { updateTransaction } from './pcpos.store.js';

const ONLINE_MS = 15000;
let schemaReady = null;

export function bridgeModeEnabled() {
  return ['1', 'true', 'yes'].includes(String(process.env.PCPOS_USE_BRIDGE || '').trim().toLowerCase());
}

export function bridgeKeyOk(header) {
  const expected = String(process.env.PCPOS_BRIDGE_KEY || '');
  if (expected.length < 8) return false;
  const a = crypto.createHash('sha256').update(expected).digest();
  const b = crypto.createHash('sha256').update(String(header || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

export function normalizeDeviceNo(value) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  if (!Number.isInteger(number) || number < 1 || number > 999) return null;
  return number;
}

async function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const pool = await getPool();
      await pool.request().query(`
        IF NOT EXISTS (SELECT * FROM sysobjects WHERE name = 'PcPosJobs' AND xtype = 'U')
        BEGIN
          CREATE TABLE PcPosJobs (
            Id INT IDENTITY(1,1) PRIMARY KEY,
            Kind NVARCHAR(20) NOT NULL,
            Payload NVARCHAR(MAX) NOT NULL,
            Status NVARCHAR(20) NOT NULL,
            Result NVARCHAR(MAX) NULL,
            ErrorMessage NVARCHAR(500) NULL,
            RequestId BIGINT NULL,
            CreatedAt DATETIME NOT NULL CONSTRAINT DF_PcPosJobs_CreatedAt DEFAULT GETDATE(),
            UpdatedAt DATETIME NOT NULL CONSTRAINT DF_PcPosJobs_UpdatedAt DEFAULT GETDATE(),
            FinishedAt DATETIME NULL
          );
          CREATE INDEX IX_PcPosJobs_Status_Id ON PcPosJobs (Status, Id);
        END

        IF COL_LENGTH('PcPosJobs', 'DeviceNo') IS NULL
        BEGIN
          ALTER TABLE PcPosJobs ADD DeviceNo INT NULL;
        END

        IF NOT EXISTS (SELECT * FROM sysobjects WHERE name = 'PcPosBridgeStatus' AND xtype = 'U')
        BEGIN
          CREATE TABLE PcPosBridgeStatus (
            Id INT NOT NULL PRIMARY KEY,
            LastSeen DATETIME NOT NULL,
            Host NVARCHAR(253) NULL,
            Port INT NULL,
            Paired BIT NOT NULL CONSTRAINT DF_PcPosBridge_Paired DEFAULT 0
          );
        END
      `);
      await pool.request().query(`
        UPDATE PcPosJobs SET DeviceNo = 1 WHERE DeviceNo IS NULL;

        IF NOT EXISTS (
          SELECT 1 FROM sys.indexes
          WHERE name = 'IX_PcPosJobs_Device_Status' AND object_id = OBJECT_ID('PcPosJobs')
        )
        BEGIN
          CREATE INDEX IX_PcPosJobs_Device_Status ON PcPosJobs (DeviceNo, Status, Id);
        END
      `);
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapDevice(row) {
  if (!row) return null;
  const online = Boolean(row.LastSeen) && Date.now() - new Date(row.LastSeen).getTime() < ONLINE_MS;
  return {
    deviceNo: Number(row.Id),
    host: row.Host || '',
    port: row.Port || '',
    paired: Boolean(row.Paired),
    online,
    lastSeen: row.LastSeen || null,
  };
}

export async function recordHeartbeat({ deviceNo, host, port, paired }) {
  await ensureSchema();
  const id = normalizeDeviceNo(deviceNo) || 1;
  const pool = await getPool();
  await pool.request()
    .input('Id', sql.Int, id)
    .input('Host', sql.NVarChar(253), host || null)
    .input('Port', sql.Int, Number.isInteger(Number(port)) ? Number(port) : null)
    .input('Paired', sql.Bit, paired ? 1 : 0)
    .query(`
      IF EXISTS (SELECT 1 FROM PcPosBridgeStatus WHERE Id = @Id)
        UPDATE PcPosBridgeStatus
        SET LastSeen = GETDATE(), Host = @Host, Port = @Port, Paired = @Paired
        WHERE Id = @Id;
      ELSE
        INSERT INTO PcPosBridgeStatus (Id, LastSeen, Host, Port, Paired)
        VALUES (@Id, GETDATE(), @Host, @Port, @Paired);
    `);
  await failStuckJobs();
}

async function readStatusRows() {
  await ensureSchema();
  const pool = await getPool();
  const result = await pool.request().query('SELECT * FROM PcPosBridgeStatus ORDER BY Id');
  return result.recordset;
}

export async function listPosDevices() {
  const rows = await readStatusRows();
  return rows.map(mapDevice);
}

export async function getDeviceLink(deviceNo) {
  const id = normalizeDeviceNo(deviceNo);
  if (!id) return null;
  const rows = await readStatusRows();
  return mapDevice(rows.find((row) => Number(row.Id) === id)) || {
    deviceNo: id,
    host: '',
    port: '',
    paired: false,
    online: false,
    lastSeen: null,
  };
}

export async function markDevicePaired(deviceNo) {
  const id = normalizeDeviceNo(deviceNo);
  if (!id) return;
  await ensureSchema();
  const pool = await getPool();
  await pool.request()
    .input('Id', sql.Int, id)
    .query(`
      UPDATE PcPosBridgeStatus
      SET Paired = 1, LastSeen = GETDATE()
      WHERE Id = @Id
    `);
}

export async function bridgeIsOnline(deviceNo = null) {
  if (!bridgeModeEnabled()) return true;
  const id = normalizeDeviceNo(deviceNo);
  const devices = await listPosDevices();
  if (id) return Boolean(devices.find((device) => device.deviceNo === id)?.online);
  return devices.some((device) => device.online);
}

export function bridgePurchaseBlock(device) {
  if (!device?.online) {
    return device?.deviceNo
      ? `رایانه کارتخوان شماره ${device.deviceNo} به سامانه وصل نیست. مبلغی ارسال نشده است.`
      : 'رایانه کنار کارتخوان به سامانه وصل نیست. مبلغی ارسال نشده است.';
  }
  if (!device.paired) {
    return `کارتخوان شماره ${device.deviceNo} هنوز جفت نشده است. در تنظیمات سایت همین شماره را انتخاب کنید و کد را وارد کنید. مبلغی ارسال نشده است.`;
  }
  return null;
}

export async function resolvePurchaseDevice(requested) {
  const explicit = normalizeDeviceNo(requested);
  const devices = await listPosDevices();
  if (explicit) {
    return {
      deviceNo: explicit,
      device: devices.find((device) => device.deviceNo === explicit) || await getDeviceLink(explicit),
    };
  }
  if (devices.length === 1) return { deviceNo: devices[0].deviceNo, device: devices[0] };
  return { deviceNo: null, device: null };
}

function bridgeKeyReady() {
  return String(process.env.PCPOS_BRIDGE_KEY || '').trim().length >= 8;
}

export async function getPosConnectionView() {
  if (!bridgeModeEnabled()) {
    return {
      ...getPcPosPublicSettings(),
      bridge: false,
      online: true,
      lastSeen: null,
      bridgeKeyReady: bridgeKeyReady(),
      devices: [],
    };
  }
  const devices = await listPosDevices();
  const current = devices.find((device) => device.deviceNo === 1) || devices[0] || null;
  return {
    host: current?.host || '',
    port: current?.port || '',
    paired: Boolean(current?.paired),
    bridge: true,
    online: Boolean(current?.online),
    lastSeen: current?.lastSeen || null,
    deviceNo: current?.deviceNo || null,
    bridgeKeyReady: bridgeKeyReady(),
    devices,
  };
}

export function offlineResult(deviceNo = null) {
  const number = normalizeDeviceNo(deviceNo);
  return {
    ok: false,
    offline: true,
    outcome: 'failed',
    shouldRetry: true,
    shouldInquiry: false,
    needsPairing: false,
    message: number
      ? `رایانه کارتخوان شماره ${number} به سامانه وصل نیست. مبلغی ارسال نشده است.`
      : 'رایانه کنار کارتخوان به سامانه وصل نیست. مبلغی ارسال نشده است.',
  };
}

export async function enqueueJob(kind, payload, requestId = null, deviceNo = null) {
  await ensureSchema();
  const idNo = normalizeDeviceNo(deviceNo);
  if (!idNo) {
    const error = new Error('شماره کارتخوان برای این درخواست مشخص نیست');
    error.status = 400;
    throw error;
  }
  const pool = await getPool();
  const result = await pool.request()
    .input('Kind', sql.NVarChar(20), kind)
    .input('Payload', sql.NVarChar(sql.MAX), JSON.stringify({ ...(payload || {}), deviceNo: idNo }))
    .input('RequestId', sql.BigInt, requestId ?? null)
    .input('DeviceNo', sql.Int, idNo)
    .query(`
      INSERT INTO PcPosJobs (Kind, Payload, Status, RequestId, DeviceNo)
      OUTPUT INSERTED.Id
      VALUES (@Kind, @Payload, N'pending', @RequestId, @DeviceNo)
    `);
  return result.recordset[0].Id;
}

export async function deviceHasOpenPurchase(deviceNo) {
  await ensureSchema();
  const pool = await getPool();
  const result = await pool.request()
    .input('DeviceNo', sql.Int, deviceNo)
    .query(`
      SELECT COUNT(*) AS Busy
      FROM PcPosJobs
      WHERE DeviceNo = @DeviceNo
        AND Kind = N'purchase'
        AND Status IN (N'pending', N'running')
    `);
  return Number(result.recordset[0]?.Busy) > 0;
}

async function findPurchaseJob(transactionId) {
  await ensureSchema();
  const pool = await getPool();
  const result = await pool.request()
    .input('Tx', sql.NVarChar(20), String(transactionId))
    .query(`
      SELECT TOP 1 Id, Status, DeviceNo
      FROM PcPosJobs
      WHERE Kind = N'purchase'
        AND JSON_VALUE(Payload, '$.transactionId') = @Tx
      ORDER BY Id DESC
    `);
  return result.recordset[0] || null;
}

export async function findPurchaseDeviceNo(transactionId) {
  const job = await findPurchaseJob(transactionId);
  return normalizeDeviceNo(job?.DeviceNo);
}

export async function pendingPurchaseMessage(transactionId) {
  const job = await findPurchaseJob(transactionId);
  const deviceNo = normalizeDeviceNo(job?.DeviceNo);
  if (!job || !deviceNo) return null;
  if (job.Status !== 'pending' && job.Status !== 'running') return null;
  if (job.Status === 'pending') {
    const pool = await getPool();
    const ahead = await pool.request()
      .input('DeviceNo', sql.Int, deviceNo)
      .input('Id', sql.Int, job.Id)
      .query(`
        SELECT COUNT(*) AS Ahead
        FROM PcPosJobs
        WHERE DeviceNo = @DeviceNo
          AND Kind = N'purchase'
          AND Status IN (N'pending', N'running')
          AND Id < @Id
      `);
    if (Number(ahead.recordset[0]?.Ahead) > 0) {
      return `کارتخوان شماره ${deviceNo} مشغول پرداخت دیگری است. این پرداخت در نوبت همان دستگاه مانده است.`;
    }
    return `مبلغ برای کارتخوان شماره ${deviceNo} فرستاده شد. کارت را بکشید و رمز را وارد کنید.`;
  }
  return `مبلغ روی کارتخوان شماره ${deviceNo} است. کارت را بکشید و رمز را وارد کنید.`;
}

export async function findOpenPurchase(requestId) {
  await ensureSchema();
  const pool = await getPool();
  const result = await pool.request()
    .input('RequestId', sql.BigInt, requestId)
    .query(`
      SELECT TOP 1 Id, Status, Payload
      FROM PcPosJobs
      WHERE RequestId = @RequestId
        AND Kind = N'purchase'
        AND Status IN (N'pending', N'running')
      ORDER BY Id DESC
    `);
  return result.recordset[0] || null;
}

async function getJob(id) {
  await ensureSchema();
  const pool = await getPool();
  const result = await pool.request()
    .input('Id', sql.Int, id)
    .query('SELECT TOP 1 * FROM PcPosJobs WHERE Id = @Id');
  return result.recordset[0] || null;
}

export async function claimJob(deviceNo) {
  await ensureSchema();
  await failStuckJobs();
  const idNo = normalizeDeviceNo(deviceNo) || 1;
  const pool = await getPool();
  const result = await pool.request()
    .input('DeviceNo', sql.Int, idNo)
    .query(`
    ;WITH nextJob AS (
      SELECT TOP (1) *
      FROM PcPosJobs WITH (ROWLOCK, READPAST, UPDLOCK)
      WHERE Status = N'pending'
        AND DeviceNo = @DeviceNo
      ORDER BY Id
    )
    UPDATE nextJob
    SET Status = N'running', UpdatedAt = GETDATE()
    OUTPUT INSERTED.Id, INSERTED.Kind, INSERTED.Payload, INSERTED.RequestId
  `);
  const row = result.recordset[0];
  if (!row) return null;
  let payload = {};
  try {
    payload = JSON.parse(row.Payload || '{}');
  } catch {
    payload = {};
  }
  return { id: row.Id, kind: row.Kind, payload, requestId: row.RequestId };
}

export async function completeJob(id, result) {
  await ensureSchema();
  const pool = await getPool();
  await pool.request()
    .input('Id', sql.Int, id)
    .input('Result', sql.NVarChar(sql.MAX), JSON.stringify(result ?? {}))
    .input('ErrorMessage', sql.NVarChar(500), result?.ok === false ? String(result.message || '').slice(0, 500) : null)
    .query(`
      UPDATE PcPosJobs
      SET Status = N'done',
          Result = @Result,
          ErrorMessage = @ErrorMessage,
          FinishedAt = GETDATE(),
          UpdatedAt = GETDATE()
      WHERE Id = @Id
    `);
}

export async function waitForJob(id, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const job = await getJob(id);
    if (!job) return { ok: false, message: 'درخواست پیدا نشد' };
    if (job.Status === 'done' || job.Status === 'failed') {
      try {
        return JSON.parse(job.Result || '{}');
      } catch {
        return { ok: false, message: job.ErrorMessage || 'پاسخ رایانه کنار کارتخوان قابل خواندن نیست' };
      }
    }
    await sleep(400);
  }
  return { ok: false, timedOut: true, message: 'رایانه کنار کارتخوان در مهلت مقرر پاسخ نداد' };
}

export async function runOnBridge(kind, payload, timeoutMs, requestId = null, deviceNo = null) {
  const idNo = normalizeDeviceNo(deviceNo);
  if (!idNo) return { ok: false, message: 'شماره کارتخوان مشخص نیست' };
  if (!(await bridgeIsOnline(idNo))) return offlineResult(idNo);
  const id = await enqueueJob(kind, payload, requestId, idNo);
  return waitForJob(id, timeoutMs);
}

async function failStuckJobs() {
  const pool = await getPool();
  const stuckPurchases = await pool.request().query(`
    SELECT Payload
    FROM PcPosJobs
    WHERE Status = N'running'
      AND Kind = N'purchase'
      AND UpdatedAt < DATEADD(SECOND, -210, GETDATE())
  `);
  await pool.request().query(`
    UPDATE PcPosJobs
    SET Status = N'failed',
        ErrorMessage = N'مهلت رایانه کنار کارتخوان تمام شد',
        Result = N'{"ok":false,"message":"مهلت رایانه کنار کارتخوان تمام شد"}',
        FinishedAt = GETDATE(),
        UpdatedAt = GETDATE()
    WHERE Status = N'running'
      AND Kind IN (N'settings', N'pair', N'confirm', N'inquiry')
      AND UpdatedAt < DATEADD(SECOND, -45, GETDATE());

    UPDATE PcPosJobs
    SET Status = N'failed',
        ErrorMessage = N'ارتباط رایانه کنار کارتخوان در میانه پرداخت قطع شد',
        Result = N'{"ok":false,"outcome":"unknown","shouldInquiry":true,"message":"ارتباط رایانه کنار کارتخوان در میانه پرداخت قطع شد"}',
        FinishedAt = GETDATE(),
        UpdatedAt = GETDATE()
    WHERE Status = N'running'
      AND Kind = N'purchase'
      AND UpdatedAt < DATEADD(SECOND, -210, GETDATE());
  `);
  for (const row of stuckPurchases.recordset) {
    try {
      const payload = JSON.parse(row.Payload || '{}');
      if (payload.transactionId) {
        await updateTransaction(payload.transactionId, {
          outcome: 'unknown',
          errorMessage: 'ارتباط رایانه کنار کارتخوان در میانه پرداخت قطع شد',
        });
      }
    } catch {
      // The payment row is updated on the next successful result.
    }
  }
}
