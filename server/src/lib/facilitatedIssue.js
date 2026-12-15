import { getPool, sql } from './db.js';
import { scheduleOfflineReceiptCheck } from './offlineReceiptCheck.js';

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function vehicleTypeDigit(capacityTon) {
  const capacityKg = Number(capacityTon) * 1000;
  if (capacityKg >= 0 && capacityKg <= 499) return '1';
  if (capacityKg >= 500 && capacityKg <= 3500) return '2';
  if (capacityKg >= 3501 && capacityKg <= 6000) return '3';
  return '4';
}

async function getNextSequence(pool, counterType, prefix) {
  const tx = new sql.Transaction(pool);
  try {
    await tx.begin();
    const result = await new sql.Request(tx)
      .input('CounterType', sql.NVarChar(50), counterType)
      .input('Prefix', sql.NVarChar(20), prefix)
      .query(`
        SELECT LastSequence
        FROM SequenceCounters WITH (UPDLOCK, ROWLOCK)
        WHERE CounterType = @CounterType AND Prefix = @Prefix
      `);

    if (result.recordset.length > 0) {
      const nextSequence = result.recordset[0].LastSequence + 1;
      await new sql.Request(tx)
        .input('CounterType', sql.NVarChar(50), counterType)
        .input('Prefix', sql.NVarChar(20), prefix)
        .input('NextSequence', sql.Int, nextSequence)
        .query(`
          UPDATE SequenceCounters
          SET LastSequence = @NextSequence, UpdatedAt = GETUTCDATE()
          WHERE CounterType = @CounterType AND Prefix = @Prefix
        `);
      await tx.commit();
      return nextSequence;
    }

    const initialValue = counterType === 'Activity' ? 30010 : counterType === 'Employment' ? 10001 : 1;
    await new sql.Request(tx)
      .input('CounterType', sql.NVarChar(50), counterType)
      .input('Prefix', sql.NVarChar(20), prefix)
      .input('InitialValue', sql.Int, initialValue)
      .query(`
        INSERT INTO SequenceCounters (CounterType, Prefix, LastSequence, UpdatedAt)
        VALUES (@CounterType, @Prefix, @InitialValue, GETUTCDATE())
      `);
    await tx.commit();
    return initialValue;
  } catch (error) {
    try { await tx.rollback(); } catch {}
    throw error;
  }
}

export async function ensureFacilitatedSchema(pool) {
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
  `);
  await pool.request().query(`
    IF NOT EXISTS (SELECT 1 FROM SiteSettings WHERE [Key] = N'facilitated_issuance_enabled')
      INSERT INTO SiteSettings ([Key], [Value], UpdatedAt)
      VALUES (N'facilitated_issuance_enabled', N'0', GETDATE());
  `);
  await pool.request().query(`
    IF COL_LENGTH('dbo.VehicleRequests', 'IsFacilitated') IS NULL
      ALTER TABLE dbo.VehicleRequests ADD IsFacilitated BIT NOT NULL
        CONSTRAINT DF_VehicleRequests_IsFacilitated DEFAULT 0;
    IF COL_LENGTH('dbo.VehicleRequests', 'CompletionStatus') IS NULL
      ALTER TABLE dbo.VehicleRequests ADD CompletionStatus NVARCHAR(30) NULL;
  `);
  await pool.request().query(`
    IF EXISTS (
      SELECT 1 FROM sys.check_constraints
      WHERE name = 'CK_VehicleRequests_VehicleOrPerson'
        AND parent_object_id = OBJECT_ID('dbo.VehicleRequests')
        AND definition NOT LIKE '%IsFacilitated%'
    )
      ALTER TABLE dbo.VehicleRequests DROP CONSTRAINT CK_VehicleRequests_VehicleOrPerson;
  `);
  await pool.request().query(`
    IF NOT EXISTS (
      SELECT 1 FROM sys.check_constraints
      WHERE name = 'CK_VehicleRequests_VehicleOrPerson'
        AND parent_object_id = OBJECT_ID('dbo.VehicleRequests')
    )
      ALTER TABLE dbo.VehicleRequests WITH CHECK ADD CONSTRAINT CK_VehicleRequests_VehicleOrPerson
      CHECK ([VehicleID] IS NOT NULL OR [NationalCode] IS NOT NULL OR [IsFacilitated] = 1);
  `);
  await pool.request().query(`
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name = 'RequestIssuanceDraft' AND xtype = 'U')
    BEGIN
      CREATE TABLE dbo.RequestIssuanceDraft (
        RequestID BIGINT NOT NULL PRIMARY KEY
          REFERENCES dbo.VehicleRequests(RequestID) ON DELETE CASCADE,
        LicenseKind NVARCHAR(20) NOT NULL,
        OwnershipType NVARCHAR(20) NULL,
        NationalCode NVARCHAR(20) NULL,
        CompanyNationalId NVARCHAR(100) NULL,
        VIN NVARCHAR(50) NULL,
        CapacityTon DECIMAL(18, 3) NULL,
        ActivityCategoryId INT NULL,
        PlateTypeId INT NULL,
        PlateSerial2 NCHAR(2) NULL,
        PlateThreeDigits NCHAR(3) NULL,
        PlateLetter NCHAR(3) NULL,
        PlateRegion2 NCHAR(2) NULL,
        LinkedVehicleID BIGINT NULL,
        TariffLocked BIT NOT NULL CONSTRAINT DF_RequestIssuanceDraft_TariffLocked DEFAULT 0,
        LockedCapacityTon DECIMAL(18, 3) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_RequestIssuanceDraft_CreatedAt DEFAULT SYSUTCDATETIME(),
        UpdatedAt DATETIME2 NULL
      );
    END
  `);
}

export async function isFacilitatedIssuanceEnabled(pool) {
  await ensureFacilitatedSchema(pool);
  const result = await pool.request().query(`
    SELECT [Value] FROM SiteSettings WHERE [Key] = N'facilitated_issuance_enabled'
  `);
  return String(result.recordset[0]?.Value || '').trim() === '1';
}

export async function setFacilitatedIssuanceEnabled(pool, enabled, updatedBy) {
  await ensureFacilitatedSchema(pool);
  const value = enabled ? '1' : '0';
  await pool.request()
    .input('Value', sql.NVarChar(20), value)
    .input('UpdatedBy', sql.NVarChar(200), updatedBy || null)
    .query(`
      MERGE SiteSettings AS target
      USING (SELECT N'facilitated_issuance_enabled' AS [Key]) AS src
        ON target.[Key] = src.[Key]
      WHEN MATCHED THEN
        UPDATE SET [Value] = @Value, UpdatedAt = GETDATE(), UpdatedBy = @UpdatedBy
      WHEN NOT MATCHED THEN
        INSERT ([Key], [Value], UpdatedAt, UpdatedBy)
        VALUES (N'facilitated_issuance_enabled', @Value, GETDATE(), @UpdatedBy);
    `);
}

async function requireEnabled(pool) {
  if (!(await isFacilitatedIssuanceEnabled(pool))) {
    throw httpError(403, 'صدور تسهیل‌شده توسط مدیر سامانه غیرفعال است');
  }
}

async function requireIssuanceLookups(pool, licenseTypeId, operationTypeId, licenseWord) {
  const license = await pool.request()
    .input('Id', sql.Int, licenseTypeId)
    .query('SELECT TOP 1 Name FROM LookupValue WHERE Id = @Id');
  const licenseName = license.recordset[0]?.Name || '';
  if (!licenseName.includes(licenseWord)) {
    throw httpError(400, 'نوع پروانه با این فرم صدور هم‌خوان نیست');
  }

  const operation = await pool.request()
    .input('Id', sql.Int, operationTypeId)
    .query('SELECT TOP 1 Name FROM LookupValue WHERE Id = @Id');
  const operationName = operation.recordset[0]?.Name || '';
  if (operationName !== 'صدور') {
    throw httpError(400, 'صدور تسهیل‌شده فقط برای نوع عملیات صدور است');
  }
}

async function requireActivityCategory(pool, activityCategoryId) {
  const result = await pool.request()
    .input('Id', sql.Int, activityCategoryId)
    .query(`
      SELECT TOP 1 lv.Id, lv.Code
      FROM LookupValue lv
      INNER JOIN LookupCategory lc ON lc.Id = lv.CategoryId
      WHERE lv.Id = @Id AND lc.[Key] = N'ActivityCategory' AND lv.IsActive = 1
    `);
  const row = result.recordset[0];
  if (!row) throw httpError(400, 'رسته فعالیت معتبر نیست');
  const code = String(row.Code || '').trim();
  if (!code) throw httpError(400, 'کد رسته فعالیت در سامانه تعریف نشده است');
  return code.padStart(2, '0');
}

async function lookupTariff(pool, licenseWord, operationTypeId, capacityTon) {
  const exact = await pool.request()
    .input('LicenseLike', sql.NVarChar(200), `%${licenseWord}%`)
    .input('DocTypeId', sql.Int, operationTypeId)
    .input('CapacityTon', sql.Float, capacityTon)
    .query(`
      SELECT TOP 1 Amount, FromTon, ToTon
      FROM Tariffs
      WHERE LicenseType LIKE @LicenseLike
        AND DocTypeId = @DocTypeId
        AND CAST(FromTon AS FLOAT) <= @CapacityTon
        AND CAST(ToTon AS FLOAT) >= @CapacityTon
      ORDER BY CAST(FromTon AS FLOAT) DESC
    `);
  if (exact.recordset[0]) return exact.recordset[0];

  const byName = await pool.request()
    .input('LicenseLike', sql.NVarChar(200), `%${licenseWord}%`)
    .input('CapacityTon', sql.Float, capacityTon)
    .query(`
      SELECT TOP 1 t.Amount, t.FromTon, t.ToTon
      FROM Tariffs t
      LEFT JOIN LookupValue d ON d.Id = t.DocTypeId
      WHERE t.LicenseType LIKE @LicenseLike
        AND d.Name = N'صدور'
        AND CAST(t.FromTon AS FLOAT) <= @CapacityTon
        AND CAST(t.ToTon AS FLOAT) >= @CapacityTon
      ORDER BY CAST(t.FromTon AS FLOAT) DESC
    `);
  return byName.recordset[0] || null;
}

function readPlate(body) {
  const plateTypeId = Number(body?.plateTypeId);
  const plateSerial2 = String(body?.plateSerial2 || '').trim();
  const plateThreeDigits = String(body?.plateThreeDigits || '').trim();
  const plateLetter = String(body?.plateLetter || '').trim();
  const plateRegion2 = String(body?.plateRegion2 || '').trim();
  if (!plateTypeId || !plateSerial2 || !plateThreeDigits || !plateLetter || !plateRegion2) {
    throw httpError(400, 'نوع پلاک و هر چهار بخش پلاک الزامی است');
  }
  if (!/^\d{2}$/.test(plateSerial2) || !/^\d{3}$/.test(plateThreeDigits) || !/^\d{2}$/.test(plateRegion2)) {
    throw httpError(400, 'بخش‌های عددی پلاک باید کامل باشد');
  }
  if (plateLetter.length > 3) throw httpError(400, 'حرف پلاک نامعتبر است');
  return { plateTypeId, plateSerial2, plateThreeDigits, plateLetter, plateRegion2 };
}

async function findVehicleByPlate(pool, plate) {
  const result = await pool.request()
    .input('PlateTypeId', sql.Int, plate.plateTypeId)
    .input('PlateSerial2', sql.NVarChar(2), plate.plateSerial2)
    .input('PlateThreeDigits', sql.NVarChar(3), plate.plateThreeDigits)
    .input('PlateLetter', sql.NVarChar(3), plate.plateLetter)
    .input('PlateRegion2', sql.NVarChar(2), plate.plateRegion2)
    .query(`
      SELECT TOP 1 VehicleID, Capacity, ActivityCategoryId, VIN
      FROM Vehicles
      WHERE PlateTypeId = @PlateTypeId
        AND RTRIM(PlateSerial2) = @PlateSerial2
        AND RTRIM(PlateThreeDigits) = @PlateThreeDigits
        AND RTRIM(PlateLetter) = @PlateLetter
        AND RTRIM(PlateRegion2) = @PlateRegion2
    `);
  return result.recordset[0] || null;
}

async function insertDormantSteps(tx, requestId, licenseKind) {
  const flow = await new sql.Request(tx)
    .input('LicenseType', sql.NVarChar(20), licenseKind)
    .query('SELECT StepOrder, RoleName FROM GlobalApprovalFlowSteps WHERE LicenseType = @LicenseType ORDER BY StepOrder');

  for (const step of flow.recordset) {
    await new sql.Request(tx)
      .input('RequestID', sql.BigInt, requestId)
      .input('StepOrder', sql.Int, step.StepOrder)
      .input('RoleName', sql.NVarChar(50), step.RoleName)
      .query(`
        INSERT INTO RequestWorkflowSteps (RequestID, StepOrder, RoleName, Status, CreatedAt)
        VALUES (@RequestID, @StepOrder, @RoleName, N'NotStarted', SYSUTCDATETIME())
      `);
  }
}

function sameNumber(left, right) {
  const a = Number(left);
  const b = Number(right);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.001;
}

export async function assertFacilitatedVehicleMutation(pool, vehicle) {
  await ensureFacilitatedSchema(pool);
  const drafts = await pool.request()
    .input('VIN', sql.NVarChar(50), vehicle.vin || '')
    .input('VehicleID', sql.BigInt, vehicle.vehicleId || 0)
    .query(`
      SELECT d.LicenseKind, d.VIN, d.CapacityTon, d.ActivityCategoryId, d.LinkedVehicleID, d.TariffLocked,
             d.PlateTypeId, d.PlateSerial2, d.PlateThreeDigits, d.PlateLetter, d.PlateRegion2,
             r.CompletionStatus
      FROM RequestIssuanceDraft d
      INNER JOIN VehicleRequests r ON r.RequestID = d.RequestID
      WHERE ISNULL(r.CompletionStatus, N'') <> N'Submitted'
        AND r.Status NOT IN (N'Rejected', N'Cancelled', N'Approved', N'Completed')
        AND (
          (d.LicenseKind = N'Activity' AND d.VIN = @VIN)
          OR (d.LicenseKind = N'Employment' AND d.LinkedVehicleID = @VehicleID)
        )
    `);

  for (const draft of drafts.recordset) {
    if (draft.LicenseKind === 'Activity') {
      if (Number(draft.ActivityCategoryId) !== Number(vehicle.activityCategoryId)) {
        throw httpError(400, 'رسته فعالیت این پرونده در شماره پیگیری ثبت شده و قابل تغییر نیست');
      }
      if (draft.TariffLocked && !sameNumber(draft.LockedCapacityTon ?? draft.CapacityTon, vehicle.capacity)) {
        throw httpError(400, 'ظرفیت این پرونده برای محاسبه مبلغ قفل شده و قابل تغییر نیست');
      }
    }
    if (draft.LicenseKind === 'Employment') {
      if (!sameNumber(draft.CapacityTon, vehicle.capacity)) {
        throw httpError(400, 'ظرفیت این خودرو در شماره پیگیری و مبلغ پروانه اشتغال ثبت شده و قابل تغییر نیست');
      }
      const plateChanged = Number(draft.PlateTypeId) !== Number(vehicle.plateTypeId)
        || String(draft.PlateSerial2 || '').trim() !== String(vehicle.plateSerial2 || '').trim()
        || String(draft.PlateThreeDigits || '').trim() !== String(vehicle.plateThreeDigits || '').trim()
        || String(draft.PlateLetter || '').trim() !== String(vehicle.plateLetter || '').trim()
        || String(draft.PlateRegion2 || '').trim() !== String(vehicle.plateRegion2 || '').trim();
      if (plateChanged) {
        throw httpError(400, 'پلاک این پرونده پروانه اشتغال قفل شده و قابل تغییر نیست');
      }
    }
  }
}

async function createRequestRecord(pool, spec) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const inserted = await new sql.Request(tx)
      .input('NationalCode', sql.NVarChar(20), spec.nationalCode)
      .input('CompanyNationalId', sql.NVarChar(100), spec.companyNationalId)
      .input('VehicleID', sql.BigInt, spec.vehicleId)
      .input('LicenseTypeId', sql.Int, spec.licenseTypeId)
      .input('OperationTypeId', sql.Int, spec.operationTypeId)
      .input('TrackingNo', sql.NVarChar(30), spec.trackingNo)
      .input('SubmittedByUserId', sql.Int, spec.userId)
      .input('DiscountStatus', sql.NVarChar(20), spec.discountStatus)
      .input('OriginalAmount', sql.Decimal(18, 2), spec.amount)
      .input('FinalAmount', sql.Decimal(18, 2), spec.amount)
      .input('TonnageFromTon', sql.Float, spec.fromTon)
      .input('TonnageToTon', sql.Float, spec.toTon)
      .input('Status', sql.NVarChar(50), spec.status)
      .input('CurrentStepOrder', sql.Int, spec.currentStepOrder)
      .query(`
        INSERT INTO VehicleRequests (
          NationalCode, CompanyNationalId, VehicleID, LicenseTypeId, OperationTypeId,
          TrackingNo, SubmittedByUserId, DiscountStatus, OriginalAmount, FinalAmount,
          TonnageFromTon, TonnageToTon, Status, CurrentStepOrder, IsFacilitated, CompletionStatus
        )
        OUTPUT INSERTED.RequestID
        VALUES (
          @NationalCode, @CompanyNationalId, @VehicleID, @LicenseTypeId, @OperationTypeId,
          @TrackingNo, @SubmittedByUserId, @DiscountStatus, @OriginalAmount, @FinalAmount,
          @TonnageFromTon, @TonnageToTon, @Status, @CurrentStepOrder, 1, N'Incomplete'
        )
      `);
    const requestId = inserted.recordset[0].RequestID;

    await new sql.Request(tx)
      .input('RequestID', sql.BigInt, requestId)
      .input('LicenseKind', sql.NVarChar(20), spec.licenseKind)
      .input('OwnershipType', sql.NVarChar(20), spec.ownershipType)
      .input('NationalCode', sql.NVarChar(20), spec.draftNationalCode)
      .input('CompanyNationalId', sql.NVarChar(100), spec.draftCompanyNationalId)
      .input('VIN', sql.NVarChar(50), spec.vin)
      .input('CapacityTon', sql.Decimal(18, 3), spec.capacityTon)
      .input('ActivityCategoryId', sql.Int, spec.activityCategoryId)
      .input('PlateTypeId', sql.Int, spec.plate.plateTypeId)
      .input('PlateSerial2', sql.NChar(2), spec.plate.plateSerial2)
      .input('PlateThreeDigits', sql.NChar(3), spec.plate.plateThreeDigits)
      .input('PlateLetter', sql.NChar(3), spec.plate.plateLetter)
      .input('PlateRegion2', sql.NChar(2), spec.plate.plateRegion2)
      .input('LinkedVehicleID', sql.BigInt, spec.vehicleId)
      .input('TariffLocked', sql.Bit, 1)
      .input('LockedCapacityTon', sql.Decimal(18, 3), spec.capacityTon)
      .query(`
        INSERT INTO RequestIssuanceDraft (
          RequestID, LicenseKind, OwnershipType, NationalCode, CompanyNationalId, VIN,
          CapacityTon, ActivityCategoryId, PlateTypeId, PlateSerial2, PlateThreeDigits,
          PlateLetter, PlateRegion2, LinkedVehicleID, TariffLocked, LockedCapacityTon
        )
        VALUES (
          @RequestID, @LicenseKind, @OwnershipType, @NationalCode, @CompanyNationalId, @VIN,
          @CapacityTon, @ActivityCategoryId, @PlateTypeId, @PlateSerial2, @PlateThreeDigits,
          @PlateLetter, @PlateRegion2, @LinkedVehicleID, @TariffLocked, @LockedCapacityTon
        )
      `);

    if (spec.hasDiscountDocs) {
      await new sql.Request(tx)
        .input('RequestID', sql.BigInt, requestId)
        .query(`
          INSERT INTO RequestWorkflowSteps (RequestID, StepOrder, RoleName, Status, Notes, CreatedAt)
          VALUES (@RequestID, 0, N'کارشناس صدور پروانه', N'Pending', N'بررسی و تایید تخفیف', SYSUTCDATETIME())
        `);
      if (spec.licenseKind === 'Activity' && spec.vehicleId) {
        await new sql.Request(tx)
          .input('RequestID', sql.BigInt, requestId)
          .input('VehicleID', sql.BigInt, spec.vehicleId)
          .query(`
            UPDATE VehicleDiscountDocuments
            SET RequestID = @RequestID
            WHERE VehicleID = @VehicleID AND RequestID IS NULL
          `);
      }
      if (spec.licenseKind === 'Employment' && spec.draftNationalCode) {
        await new sql.Request(tx)
          .input('RequestID', sql.BigInt, requestId)
          .input('NationalCode', sql.NVarChar(20), spec.draftNationalCode)
          .query(`
            UPDATE EmploymentDiscountDocuments
            SET RequestID = @RequestID
            WHERE NationalCode = @NationalCode AND RequestID IS NULL
          `);
      }
    }

    await insertDormantSteps(tx, requestId, spec.licenseKind);
    await tx.commit();
    return requestId;
  } catch (error) {
    try { await tx.rollback(); } catch {}
    throw error;
  }
}

export async function createFacilitatedActivityRequest(req, res, next) {
  try {
    const pool = await getPool();
    await requireEnabled(pool);

    const ownershipType = req.body?.ownershipType === 'حقوقی' ? 'حقوقی' : 'حقیقی';
    const identity = String(req.body?.nationalCode || '').trim();
    const vin = String(req.body?.vin || '').trim();
    const capacityTon = Number(req.body?.capacityTon);
    const activityCategoryId = Number(req.body?.activityCategoryId);
    const licenseTypeId = Number(req.body?.licenseTypeId);
    const operationTypeId = Number(req.body?.operationTypeId);
    const plate = readPlate(req.body);

    if (ownershipType === 'حقوقی' && !/^\d{11}$/.test(identity)) {
      return res.status(400).json({ message: 'شناسه ملی شرکت باید 11 رقم باشد' });
    }
    if (ownershipType === 'حقیقی' && !/^\d{10}$/.test(identity)) {
      return res.status(400).json({ message: 'کد ملی باید 10 رقم باشد' });
    }
    if (!vin) return res.status(400).json({ message: 'VIN را وارد کنید' });
    if (!Number.isFinite(capacityTon) || capacityTon < 0 || capacityTon > 100) {
      return res.status(400).json({ message: 'ظرفیت باید بین 0 تا 100 تن باشد' });
    }
    if (!activityCategoryId || !licenseTypeId || !operationTypeId) {
      return res.status(400).json({ message: 'رسته فعالیت، نوع پروانه و نوع عملیات الزامی است' });
    }

    await requireIssuanceLookups(pool, licenseTypeId, operationTypeId, 'فعالیت');
    const activityCode = await requireActivityCategory(pool, activityCategoryId);

    const open = await pool.request()
      .input('VIN', sql.NVarChar(50), vin)
      .input('UserNationalCode', sql.NVarChar(20), String(req.user?.nationalCode || identity))
      .query(`
        SELECT TOP 1 vr.TrackingNo, vr.Status
        FROM VehicleRequests vr
        LEFT JOIN Vehicles v ON v.VehicleID = vr.VehicleID
        LEFT JOIN RequestIssuanceDraft d ON d.RequestID = vr.RequestID
        WHERE (v.VIN = @VIN OR d.VIN = @VIN)
          AND vr.TrackingNo LIKE N'3%'
          AND (
            vr.Status IN (N'Pending', N'InProgress', N'PaidAwaitingCompletion', N'AwaitingPayment')
            OR (
              vr.Status IN (N'Approved', N'Completed')
              AND (
                v.RegistrarNationalCode = @UserNationalCode
                OR d.NationalCode = @UserNationalCode
                OR d.CompanyNationalId = @UserNationalCode
              )
            )
          )
      `);
    if (open.recordset[0]) {
      return res.status(400).json({
        message: `برای این VIN پرونده باز یا پروانه فعالیت وجود دارد. شماره پیگیری: ${open.recordset[0].TrackingNo}`
      });
    }

    const existingVehicle = await pool.request()
      .input('VIN', sql.NVarChar(50), vin)
      .query('SELECT TOP 1 VehicleID, Capacity FROM Vehicles WHERE VIN = @VIN');
    let vehicleId = null;
    if (existingVehicle.recordset[0]) {
      if (!sameNumber(existingVehicle.recordset[0].Capacity, capacityTon)) {
        return res.status(400).json({ message: 'این VIN با ظرفیت دیگری در سامانه ثبت شده است' });
      }
      vehicleId = existingVehicle.recordset[0].VehicleID;
    }

    let nationalCode = null;
    let companyNationalId = null;
    if (ownershipType === 'حقیقی') {
      const person = await pool.request()
        .input('NationalCode', sql.NVarChar(20), identity)
        .query('SELECT TOP 1 NationalCode FROM Persons WHERE NationalCode = @NationalCode');
      if (person.recordset[0]) nationalCode = identity;
    } else {
      const company = await pool.request()
        .input('NationalId', sql.NVarChar(100), identity)
        .query('SELECT TOP 1 NationalId FROM CompanyInfo WHERE NationalId = @NationalId');
      if (company.recordset[0]) companyNationalId = identity;
    }

    const tariff = await lookupTariff(pool, 'فعالیت', operationTypeId, capacityTon);
    if (!tariff) return res.status(400).json({ message: 'تعرفه صدور پروانه فعالیت برای این ظرفیت یافت نشد' });

    let hasDiscountDocs = false;
    if (vehicleId) {
      const docs = await pool.request()
        .input('VehicleID', sql.BigInt, vehicleId)
        .query('SELECT COUNT(*) AS Count FROM VehicleDiscountDocuments WHERE VehicleID = @VehicleID AND RequestID IS NULL');
      hasDiscountDocs = docs.recordset[0].Count > 0;
    }

    const prefix = `3${vehicleTypeDigit(capacityTon)}${activityCode}`;
    const sequence = await getNextSequence(pool, 'Activity', prefix);
    const trackingNo = `${prefix}-${String(sequence).padStart(5, '0')}`;
    const requestId = await createRequestRecord(pool, {
      nationalCode,
      companyNationalId,
      vehicleId,
      licenseTypeId,
      operationTypeId,
      trackingNo,
      userId: req.user?.id || null,
      discountStatus: hasDiscountDocs ? 'Pending' : 'None',
      amount: Number(tariff.Amount) || 0,
      fromTon: tariff.FromTon ?? null,
      toTon: tariff.ToTon ?? null,
      status: hasDiscountDocs ? 'InProgress' : 'Pending',
      currentStepOrder: hasDiscountDocs ? 0 : 0,
      licenseKind: 'Activity',
      ownershipType,
      draftNationalCode: ownershipType === 'حقیقی' ? identity : null,
      draftCompanyNationalId: ownershipType === 'حقوقی' ? identity : null,
      vin,
      capacityTon,
      activityCategoryId,
      plate,
      hasDiscountDocs
    });

    return res.status(201).json({
      requestId,
      trackingNo,
      discountStatus: hasDiscountDocs ? 'Pending' : 'None',
      requiresDiscountApproval: hasDiscountDocs
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    next(error);
  }
}

export async function createFacilitatedEmploymentRequest(req, res, next) {
  try {
    const pool = await getPool();
    await requireEnabled(pool);

    const nationalCode = String(req.body?.nationalCode || '').trim();
    const activityCategoryId = Number(req.body?.activityCategoryId);
    const licenseTypeId = Number(req.body?.licenseTypeId);
    const operationTypeId = Number(req.body?.operationTypeId);
    const plate = readPlate(req.body);

    if (!/^\d{10}$/.test(nationalCode)) return res.status(400).json({ message: 'کد ملی باید 10 رقم باشد' });
    if (!activityCategoryId || !licenseTypeId || !operationTypeId) {
      return res.status(400).json({ message: 'رسته فعالیت، نوع پروانه و نوع عملیات الزامی است' });
    }

    await requireIssuanceLookups(pool, licenseTypeId, operationTypeId, 'اشتغال');
    const activityCode = await requireActivityCategory(pool, activityCategoryId);
    const vehicle = await findVehicleByPlate(pool, plate);
    if (!vehicle) return res.status(400).json({ message: 'پلاک وارد شده در سامانه ثبت نشده است' });

    const capacityTon = Number(vehicle.Capacity);
    if (!Number.isFinite(capacityTon)) {
      return res.status(400).json({ message: 'ظرفیت خودروی این پلاک در سامانه ثبت نشده و مبلغ قابل محاسبه نیست' });
    }

    const duplicate = await pool.request()
      .input('VehicleID', sql.BigInt, vehicle.VehicleID)
      .input('LicenseTypeId', sql.Int, licenseTypeId)
      .query(`
        SELECT TOP 1 TrackingNo, Status
        FROM VehicleRequests
        WHERE VehicleID = @VehicleID
          AND LicenseTypeId = @LicenseTypeId
          AND Status IN (N'Pending', N'InProgress', N'PaidAwaitingCompletion', N'AwaitingPayment')
      `);
    if (duplicate.recordset[0]) {
      return res.status(400).json({
        message: `برای این خودرو پرونده پروانه اشتغال وجود دارد. شماره پیگیری: ${duplicate.recordset[0].TrackingNo}`
      });
    }

    const person = await pool.request()
      .input('NationalCode', sql.NVarChar(20), nationalCode)
      .query('SELECT TOP 1 NationalCode FROM Persons WHERE NationalCode = @NationalCode');
    const linkedNationalCode = person.recordset[0] ? nationalCode : null;

    const tariff = await lookupTariff(pool, 'اشتغال', operationTypeId, capacityTon);
    if (!tariff) return res.status(400).json({ message: 'تعرفه صدور پروانه اشتغال برای ظرفیت این خودرو یافت نشد' });

    let hasDiscountDocs = false;
    if (linkedNationalCode) {
      const docs = await pool.request()
        .input('NationalCode', sql.NVarChar(20), nationalCode)
        .query('SELECT COUNT(*) AS Count FROM EmploymentDiscountDocuments WHERE NationalCode = @NationalCode AND RequestID IS NULL');
      hasDiscountDocs = docs.recordset[0].Count > 0;
    }

    const prefix = `2${vehicleTypeDigit(capacityTon)}${activityCode}`;
    const sequence = await getNextSequence(pool, 'Employment', 'DEFAULT');
    const trackingNo = `${prefix}-${String(sequence).padStart(5, '0')}`;
    const requestId = await createRequestRecord(pool, {
      nationalCode: linkedNationalCode,
      companyNationalId: null,
      vehicleId: vehicle.VehicleID,
      licenseTypeId,
      operationTypeId,
      trackingNo,
      userId: req.user?.id || null,
      discountStatus: hasDiscountDocs ? 'Pending' : 'None',
      amount: Number(tariff.Amount) || 0,
      fromTon: tariff.FromTon ?? null,
      toTon: tariff.ToTon ?? null,
      status: hasDiscountDocs ? 'InProgress' : 'Pending',
      currentStepOrder: 0,
      licenseKind: 'Employment',
      ownershipType: 'حقیقی',
      draftNationalCode: nationalCode,
      draftCompanyNationalId: null,
      vin: vehicle.VIN || null,
      capacityTon,
      activityCategoryId,
      plate,
      hasDiscountDocs
    });

    return res.status(201).json({
      requestId,
      trackingNo,
      discountStatus: hasDiscountDocs ? 'Pending' : 'None',
      requiresDiscountApproval: hasDiscountDocs
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    next(error);
  }
}

function draftDto(row) {
  if (!row) return null;
  return {
    isFacilitated: true,
    requestId: row.RequestID,
    status: row.Status,
    completionStatus: row.CompletionStatus,
    licenseKind: row.LicenseKind,
    ownershipType: row.OwnershipType,
    nationalCode: row.DraftNationalCode,
    companyNationalId: row.DraftCompanyNationalId,
    vin: row.VIN,
    capacityTon: row.CapacityTon,
    activityCategoryId: row.ActivityCategoryId,
    plateTypeId: row.PlateTypeId,
    plateSerial2: String(row.PlateSerial2 || '').trim(),
    plateThreeDigits: String(row.PlateThreeDigits || '').trim(),
    plateLetter: String(row.PlateLetter || '').trim(),
    plateRegion2: String(row.PlateRegion2 || '').trim(),
    linkedVehicleId: row.LinkedVehicleID,
    tariffLocked: row.TariffLocked === true || row.TariffLocked === 1,
    trackingNo: row.TrackingNo
  };
}

export async function getFacilitatedRequest(req, res, next) {
  try {
    const requestId = Number(req.params.requestId);
    if (!requestId) return res.status(400).json({ message: 'شناسه پرونده نامعتبر است' });
    const pool = await getPool();
    await ensureFacilitatedSchema(pool);
    const result = await pool.request()
      .input('RequestID', sql.BigInt, requestId)
      .query(`
        SELECT r.RequestID, r.Status, r.CompletionStatus, r.TrackingNo, r.SubmittedByUserId,
               d.LicenseKind, d.OwnershipType, d.NationalCode AS DraftNationalCode,
               d.CompanyNationalId AS DraftCompanyNationalId, d.VIN, d.CapacityTon,
               d.ActivityCategoryId, d.PlateTypeId, d.PlateSerial2, d.PlateThreeDigits,
               d.PlateLetter, d.PlateRegion2, d.LinkedVehicleID, d.TariffLocked
        FROM VehicleRequests r
        INNER JOIN RequestIssuanceDraft d ON d.RequestID = r.RequestID
        WHERE r.RequestID = @RequestID AND r.IsFacilitated = 1
      `);
    const row = result.recordset[0];
    if (!row) return res.status(404).json({ message: 'پرونده تسهیل‌شده یافت نشد' });
    const isOwner = Number(row.SubmittedByUserId) === Number(req.user?.id);
    const isAdmin = req.user?.role === 'Admin' || (req.user?.roles || []).includes('Admin');
    if (!isOwner && !isAdmin) return res.status(403).json({ message: 'دسترسی به این پرونده ندارید' });
    return res.json(draftDto(row));
  } catch (error) {
    next(error);
  }
}

async function missingDocNames(pool, categoryKey, uploadedQuery, bind) {
  const required = await pool.request()
    .input('Key', sql.NVarChar(100), categoryKey)
    .query(`
      SELECT lv.Id, lv.Name
      FROM LookupValue lv
      INNER JOIN LookupCategory lc ON lc.Id = lv.CategoryId
      WHERE lc.[Key] = @Key AND lv.IsActive = 1 AND lv.IsRequired = 1
    `);
  if (!required.recordset.length) return [];
  const request = pool.request();
  bind(request);
  const uploaded = await request.query(uploadedQuery);
  const uploadedIds = new Set(uploaded.recordset.map(row => Number(row.LookupDocTypeId)));
  return required.recordset.filter(row => !uploadedIds.has(Number(row.Id))).map(row => row.Name);
}

export async function submitFacilitatedRequest(req, res, next) {
  try {
    const requestId = Number(req.params.requestId);
    if (!requestId) return res.status(400).json({ message: 'شناسه پرونده نامعتبر است' });
    const pool = await getPool();
    await ensureFacilitatedSchema(pool);

    const loaded = await pool.request()
      .input('RequestID', sql.BigInt, requestId)
      .query(`
        SELECT r.RequestID, r.Status, r.CompletionStatus, r.SubmittedByUserId, r.VehicleID, r.TrackingNo,
               d.LicenseKind, d.OwnershipType, d.NationalCode AS DraftNationalCode,
               d.CompanyNationalId AS DraftCompanyNationalId, d.VIN, d.CapacityTon,
               d.ActivityCategoryId, d.LinkedVehicleID
        FROM VehicleRequests r
        INNER JOIN RequestIssuanceDraft d ON d.RequestID = r.RequestID
        WHERE r.RequestID = @RequestID AND r.IsFacilitated = 1
      `);
    const row = loaded.recordset[0];
    if (!row) return res.status(404).json({ message: 'پرونده تسهیل‌شده یافت نشد' });

    const isOwner = Number(row.SubmittedByUserId) === Number(req.user?.id);
    const isAdmin = req.user?.role === 'Admin' || (req.user?.roles || []).includes('Admin');
    if (!isOwner && !isAdmin) return res.status(403).json({ message: 'دسترسی به این پرونده ندارید' });
    if (row.CompletionStatus === 'Submitted') {
      return res.status(400).json({ message: 'این پرونده قبلاً برای بررسی ارسال شده است' });
    }
    if (row.Status !== 'PaidAwaitingCompletion') {
      return res.status(400).json({ message: 'ارسال به کارشناس پس از پرداخت مبلغ امکان‌پذیر است' });
    }

    let vehicleId = row.VehicleID || row.LinkedVehicleID || null;
    let nationalCode = null;
    let companyNationalId = null;

    if (row.LicenseKind === 'Activity') {
      const vehicle = await pool.request()
        .input('VIN', sql.NVarChar(50), row.VIN)
        .query('SELECT TOP 1 VehicleID, Capacity, ActivityCategoryId FROM Vehicles WHERE VIN = @VIN');
      if (!vehicle.recordset[0]) {
        return res.status(400).json({ message: 'مشخصات خودرو هنوز کامل ذخیره نشده است' });
      }
      if (!sameNumber(vehicle.recordset[0].Capacity, row.CapacityTon)) {
        return res.status(400).json({ message: 'ظرفیت خودرو با ظرفیت ثبت‌شده برای مبلغ و شماره پیگیری یکی نیست' });
      }
      if (Number(vehicle.recordset[0].ActivityCategoryId) !== Number(row.ActivityCategoryId)) {
        return res.status(400).json({ message: 'رسته فعالیت خودرو با رسته ثبت‌شده در شماره پیگیری یکی نیست' });
      }
      vehicleId = vehicle.recordset[0].VehicleID;

      if (row.OwnershipType === 'حقوقی') {
        const company = await pool.request()
          .input('NationalId', sql.NVarChar(100), row.DraftCompanyNationalId)
          .query('SELECT TOP 1 NationalId FROM CompanyInfo WHERE NationalId = @NationalId');
        if (!company.recordset[0]) return res.status(400).json({ message: 'مشخصات شرکت هنوز کامل ذخیره نشده است' });
        companyNationalId = row.DraftCompanyNationalId;
      } else {
        const person = await pool.request()
          .input('NationalCode', sql.NVarChar(20), row.DraftNationalCode)
          .query('SELECT TOP 1 NationalCode FROM Persons WHERE NationalCode = @NationalCode');
        if (!person.recordset[0]) return res.status(400).json({ message: 'مشخصات فردی هنوز کامل ذخیره نشده است' });
        nationalCode = row.DraftNationalCode;
      }
    } else {
      if (!vehicleId) return res.status(400).json({ message: 'خودروی این پلاک به پرونده وصل نیست' });
      const vehicle = await pool.request()
        .input('VehicleID', sql.BigInt, vehicleId)
        .query('SELECT TOP 1 Capacity FROM Vehicles WHERE VehicleID = @VehicleID');
      if (!vehicle.recordset[0] || !sameNumber(vehicle.recordset[0].Capacity, row.CapacityTon)) {
        return res.status(400).json({ message: 'ظرفیت خودرو با ظرفیت ثبت‌شده برای مبلغ یکی نیست' });
      }
      const person = await pool.request()
        .input('NationalCode', sql.NVarChar(20), row.DraftNationalCode)
        .query('SELECT TOP 1 NationalCode FROM Persons WHERE NationalCode = @NationalCode');
      if (!person.recordset[0]) return res.status(400).json({ message: 'مشخصات فردی هنوز کامل ذخیره نشده است' });
      nationalCode = row.DraftNationalCode;
    }

    const missing = [];
    if (row.LicenseKind === 'Employment') {
      missing.push(...await missingDocNames(
        pool,
        'EmploymentPermitDocuments',
        'SELECT LookupDocTypeId FROM PersonDocuments WHERE NationalCode = @NationalCode',
        request => request.input('NationalCode', sql.NVarChar(20), nationalCode)
      ));
    } else if (row.OwnershipType === 'حقوقی') {
      missing.push(...await missingDocNames(
        pool,
        'CompanyDocuments',
        'SELECT LookupDocTypeId FROM CompanyDocuments WHERE NationalId = @NationalId',
        request => request.input('NationalId', sql.NVarChar(100), companyNationalId)
      ));
      missing.push(...await missingDocNames(
        pool,
        'VehicleDocuments',
        'SELECT LookupDocTypeId FROM VehicleDocuments WHERE VehicleID = @VehicleID',
        request => request.input('VehicleID', sql.BigInt, vehicleId)
      ));
    } else {
      missing.push(...await missingDocNames(
        pool,
        'PersonalDocuments',
        'SELECT LookupDocTypeId FROM PersonDocuments WHERE NationalCode = @NationalCode',
        request => request.input('NationalCode', sql.NVarChar(20), nationalCode)
      ));
      missing.push(...await missingDocNames(
        pool,
        'VehicleDocuments',
        'SELECT LookupDocTypeId FROM VehicleDocuments WHERE VehicleID = @VehicleID',
        request => request.input('VehicleID', sql.BigInt, vehicleId)
      ));
    }
    if (missing.length > 0) {
      return res.status(400).json({ message: `مدارک ضروری باقی مانده است: ${missing.join('، ')}` });
    }

    const online = await pool.request()
      .input('RequestID', sql.BigInt, requestId)
      .query('SELECT TOP 1 Id FROM OnlinePayment WHERE RequestID = @RequestID AND PayedBit = 1');
    const paymentIsOnline = online.recordset.length > 0;

    const steps = await pool.request()
      .input('RequestID', sql.BigInt, requestId)
      .query(`
        SELECT Id, StepOrder, RoleName, Status
        FROM RequestWorkflowSteps
        WHERE RequestID = @RequestID AND StepOrder > 0
        ORDER BY StepOrder
      `);
    const candidates = paymentIsOnline
      ? steps.recordset.filter(step => step.RoleName !== 'کارشناس مالی' && step.RoleName !== 'Financial Expert')
      : steps.recordset;
    const target = candidates[0];
    if (!target) return res.status(400).json({ message: 'فرآیند تایید این نوع پروانه در سامانه تعریف نشده است' });

    await pool.request()
      .input('RequestID', sql.BigInt, requestId)
      .input('VehicleID', sql.BigInt, vehicleId)
      .input('NationalCode', sql.NVarChar(20), nationalCode)
      .input('CompanyNationalId', sql.NVarChar(100), companyNationalId)
      .input('CurrentStepOrder', sql.Int, target.StepOrder)
      .query(`
        UPDATE VehicleRequests
        SET VehicleID = @VehicleID,
            NationalCode = @NationalCode,
            CompanyNationalId = @CompanyNationalId,
            Status = N'InProgress',
            CompletionStatus = N'Submitted',
            CurrentStepOrder = @CurrentStepOrder
        WHERE RequestID = @RequestID
      `);
    await pool.request()
      .input('Id', sql.BigInt, target.Id)
      .query(`UPDATE RequestWorkflowSteps SET Status = N'Pending' WHERE Id = @Id`);
    await pool.request()
      .input('RequestID', sql.BigInt, requestId)
      .input('ActionByUserId', sql.Int, req.user?.id || null)
      .input('StepOrder', sql.Int, target.StepOrder)
      .input('Notes', sql.NVarChar(sql.MAX), `تکمیل اطلاعات و مدارک انجام شد. ارجاع به ${target.RoleName}`)
      .query(`
        INSERT INTO RequestProcessHistory
          (RequestID, ActionType, ActionByUserId, ActionByRole, FromStatus, ToStatus, StepOrder, Notes)
        VALUES
          (@RequestID, N'SubmittedForReview', @ActionByUserId, N'User', N'PaidAwaitingCompletion', N'InProgress', @StepOrder, @Notes)
      `);

    const referredToFinance = target.RoleName === 'کارشناس مالی' || target.RoleName === 'Financial Expert';
    if (!paymentIsOnline && referredToFinance) {
      scheduleOfflineReceiptCheck(requestId);
    }

    return res.json({
      success: true,
      message: `پرونده برای بررسی به ${target.RoleName} ارجاع شد`,
      referredTo: target.RoleName
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    next(error);
  }
}

export async function markFacilitatedPaidAwaitingCompletion(pool, requestId, userId) {
  await ensureFacilitatedSchema(pool);
  const found = await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query('SELECT IsFacilitated, CompletionStatus, Status FROM VehicleRequests WHERE RequestID = @RequestID');
  const row = found.recordset[0];
  if (!row?.IsFacilitated) return false;
  if (row.CompletionStatus === 'Submitted' || row.Status === 'PaidAwaitingCompletion') return true;

  await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query(`
      UPDATE VehicleRequests
      SET Status = N'PaidAwaitingCompletion', CompletionStatus = N'Incomplete'
      WHERE RequestID = @RequestID AND ISNULL(CompletionStatus, N'') <> N'Submitted'
    `);
  await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .query(`
      UPDATE RequestIssuanceDraft
      SET TariffLocked = 1, LockedCapacityTon = CapacityTon, UpdatedAt = SYSUTCDATETIME()
      WHERE RequestID = @RequestID
    `);
  await pool.request()
    .input('RequestID', sql.BigInt, requestId)
    .input('ActionByUserId', sql.Int, userId || null)
    .input('FromStatus', sql.NVarChar(50), row.Status || null)
    .query(`
      INSERT INTO RequestProcessHistory
        (RequestID, ActionType, ActionByUserId, ActionByUserName, ActionByRole, FromStatus, ToStatus, Notes)
      VALUES
        (@RequestID, N'PaymentCompleted', @ActionByUserId, N'System', N'User', @FromStatus, N'PaidAwaitingCompletion',
         N'پرداخت ثبت شد. ارجاع به کارشناس تا تکمیل اطلاعات و مدارک انجام نمی‌شود')
    `);
  return true;
}

