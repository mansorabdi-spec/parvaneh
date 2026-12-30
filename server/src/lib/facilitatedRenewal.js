import { getPool, sql } from './db.js';
import { createRequestRecord, ensureFacilitatedSchema, httpError, lookupNamedId } from './facilitatedIssue.js';
import { getCurrentShamsiDate, shamsiToGregorian } from '../utils/shamsiDateUtils.js';

const KINDS = {
  activity: { licenseKind: 'Activity', word: 'فعالیت', flowKind: 'Activity_Renewal' },
  employment: { licenseKind: 'Employment', word: 'اشتغال', flowKind: 'Employment_Renewal' }
};

const OPEN_STATUSES_SQL = `N'Pending', N'AwaitingPayment', N'PaidAwaitingCompletion', N'InProgress', N'UnderReview', N'Waiting'`;
const DEFAULT_RENEWAL_WINDOW_DAYS = 10;
const VAT_RATE = 0.10;

function clean(value) {
  return String(value ?? '').trim();
}

function toEnglishDigits(value) {
  return clean(value)
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function parseNumber(value) {
  const text = toEnglishDigits(value).replace(/[\s,]+/g, '').replace(/٫/g, '.');
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function shamsiDayNumber(value) {
  const match = toEnglishDigits(value).match(/(\d{1,4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!match) return null;
  let [year, month, day] = match.slice(1).map(Number);
  if (year <= 31 && day > 31) [year, day] = [day, year];
  if (year < 1200 || year > 1700 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = shamsiToGregorian(`${year}/${month}/${day}`);
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
}

function daysUntilExpiry(expiryDate) {
  const expiry = shamsiDayNumber(expiryDate);
  const today = shamsiDayNumber(getCurrentShamsiDate());
  return expiry === null || today === null ? null : expiry - today;
}

function priceOf(amount) {
  const base = Number(amount) || 0;
  const vat = Math.round(base * VAT_RATE);
  return { amount: base, vat, total: base + vat };
}

function readKind(req) {
  const kind = KINDS[clean(req.params.kind).toLowerCase()];
  if (!kind) throw httpError(400, 'نوع پروانه برای تمدید تسهیل‌شده معتبر نیست');
  return kind;
}

async function loadRenewalWindowDays(pool) {
  const result = await pool.request().query(`
    SELECT TOP 1 lv.Code
    FROM LookupValue lv
    INNER JOIN LookupCategory lc ON lc.Id = lv.CategoryId
    WHERE lc.[Key] = N'RenewalWindowDays' AND lv.IsActive = 1
    ORDER BY lv.SortOrder, lv.Id
  `);
  const days = parseInt(toEnglishDigits(result.recordset[0]?.Code), 10);
  return Number.isInteger(days) && days >= 0 ? days : DEFAULT_RENEWAL_WINDOW_DAYS;
}

async function loadRenewalTariffs(pool, kind) {
  const result = await pool.request()
    .input('LicenseLike', sql.NVarChar(200), `%${kind.word}%`)
    .query(`
      SELECT t.Id, t.Amount, t.FromTon, t.ToTon
      FROM Tariffs t
      INNER JOIN LookupValue d ON d.Id = t.DocTypeId
      WHERE t.LicenseType LIKE @LicenseLike AND d.Name = N'تمدید'
      ORDER BY t.Id DESC
    `);
  return result.recordset;
}

function findTariff(tariffs, capacityTon) {
  if (capacityTon === null) return null;
  return tariffs.find(t => {
    const from = parseNumber(t.FromTon);
    const to = parseNumber(t.ToTon);
    return (from === null || capacityTon >= from) && (to === null || capacityTon <= to);
  }) || null;
}

// Licenses the user submitted, one row per tracking number (the latest
// approved request), with the newest active expiry and any open request.
async function loadUserLicenses(pool, userId, kind, sourceRequestId = null) {
  const result = await pool.request()
    .input('UserId', sql.Int, userId)
    .input('LicenseLike', sql.NVarChar(200), `%${kind.word}%`)
    .input('SourceRequestId', sql.BigInt, sourceRequestId)
    .query(`
      SET NOCOUNT ON;
      SELECT m.RequestID, m.TrackingNo
      INTO #mine
      FROM (
        SELECT vr.RequestID, vr.TrackingNo,
               ROW_NUMBER() OVER (PARTITION BY vr.TrackingNo ORDER BY vr.RequestID DESC) AS rn
        FROM VehicleRequests vr
        INNER JOIN LookupValue lt ON lt.Id = vr.LicenseTypeId
        LEFT JOIN LookupValue ot ON ot.Id = vr.OperationTypeId
        WHERE vr.SubmittedByUserId = @UserId
          AND vr.Status = N'Approved'
          AND lt.Name LIKE @LicenseLike
          AND ISNULL(ot.Name, N'') NOT LIKE N'%ابطال%'
          AND NULLIF(vr.TrackingNo, N'') IS NOT NULL
      ) m
      WHERE m.rn = 1 AND (@SourceRequestId IS NULL OR m.RequestID = @SourceRequestId);

      -- Same cancellation rules as excludeCancelledLicenseSql, scoped to these licenses.
      SELECT o.RequestID, o.TrackingNo, o.NationalCode, o.CompanyNationalId, o.Status,
             o.SubmittedByUserId, o.IsFacilitated, o.FinalAmount, o.CreatedAt, oo.Name AS OperationName
      INTO #related
      FROM VehicleRequests o
      INNER JOIN #mine m ON m.TrackingNo = o.TrackingNo
      LEFT JOIN LookupValue oo ON oo.Id = o.OperationTypeId;

      SELECT h.HistoryID, h.TrackingNo, h.Status, h.EventType, h.ExpiryDate, h.CreatedAt
      INTO #history
      FROM LicenseHistory h
      INNER JOIN #mine m ON m.TrackingNo = h.TrackingNo;

      DELETE m FROM #mine m
      WHERE EXISTS (
          SELECT 1 FROM #related c
          WHERE c.TrackingNo = m.TrackingNo AND c.OperationName LIKE N'%ابطال%'
            AND c.Status IN (N'Approved', N'Completed'))
        OR EXISTS (
          SELECT 1 FROM LicenseCancellationRequests lcr
          WHERE lcr.RequestID = m.RequestID AND lcr.Status = N'Approved')
        OR EXISTS (
          SELECT 1 FROM #history ch
          WHERE ch.TrackingNo = m.TrackingNo AND ch.Status IN (N'Cancelled', N'Revoked')
            AND NOT EXISTS (
              SELECT 1 FROM #history la
              WHERE la.TrackingNo = ch.TrackingNo AND la.HistoryID > ch.HistoryID
                AND la.Status = N'Active' AND la.EventType IN (N'Issued', N'Renewed')));

      SELECT vr.RequestID, vr.TrackingNo, vr.VehicleID, vr.LicenseTypeId, vr.NationalCode, vr.CompanyNationalId,
             lt.Name AS LicenseTypeName,
             v.VIN, v.Capacity, v.ActivityCategoryId, v.RegistrarNationalCode,
             v.PlateTypeId, v.PlateSerial2, v.PlateThreeDigits, v.PlateLetter, v.PlateRegion2,
             lh.ExpiryDate,
             ident.NationalCode AS IdentNationalCode, ident.CompanyNationalId AS IdentCompanyNationalId,
             openReq.RequestID AS OpenRequestId, openReq.Status AS OpenStatus,
             openReq.SubmittedByUserId AS OpenUserId, openReq.IsFacilitated AS OpenIsFacilitated,
             openReq.FinalAmount AS OpenAmount, openReq.OperationName AS OpenOperationName
      FROM #mine mine
      INNER JOIN VehicleRequests vr ON vr.RequestID = mine.RequestID
      INNER JOIN LookupValue lt ON lt.Id = vr.LicenseTypeId
      LEFT JOIN Vehicles v ON v.VehicleID = vr.VehicleID
      OUTER APPLY (
        SELECT TOP 1 h.ExpiryDate
        FROM #history h
        WHERE h.TrackingNo = vr.TrackingNo AND h.Status = N'Active'
        ORDER BY h.CreatedAt DESC, h.HistoryID DESC
      ) lh
      OUTER APPLY (
        SELECT TOP 1
          NULLIF(LTRIM(RTRIM(o.NationalCode)), N'') AS NationalCode,
          NULLIF(LTRIM(RTRIM(o.CompanyNationalId)), N'') AS CompanyNationalId
        FROM #related o
        WHERE o.TrackingNo = vr.TrackingNo
          AND (NULLIF(LTRIM(RTRIM(o.NationalCode)), N'') IS NOT NULL
            OR NULLIF(LTRIM(RTRIM(o.CompanyNationalId)), N'') IS NOT NULL)
        ORDER BY o.CreatedAt ASC, o.RequestID ASC
      ) ident
      OUTER APPLY (
        SELECT TOP 1 x.RequestID, x.Status, x.SubmittedByUserId, x.IsFacilitated, x.FinalAmount,
               x.OperationName
        FROM #related x
        WHERE x.TrackingNo = vr.TrackingNo AND x.Status IN (${OPEN_STATUSES_SQL})
        ORDER BY x.RequestID DESC
      ) openReq
      ORDER BY vr.RequestID DESC;

      DROP TABLE #mine; DROP TABLE #related; DROP TABLE #history;
    `);
  return result.recordset;
}

async function findPerson(pool, code) {
  if (!code) return null;
  const result = await pool.request()
    .input('Code', sql.NVarChar(20), code)
    .query('SELECT TOP 1 NationalCode, FirstName, LastName FROM Persons WHERE NationalCode = @Code');
  return result.recordset[0] || null;
}

async function findCompany(pool, code) {
  if (!code) return null;
  const result = await pool.request()
    .input('Code', sql.NVarChar(100), code)
    .query(`
      SELECT TOP 1 NationalId, CompanyName
      FROM CompanyInfo
      WHERE LTRIM(RTRIM(NationalId)) = @Code OR LTRIM(RTRIM(NationalCode)) = @Code
      ORDER BY CASE WHEN LTRIM(RTRIM(NationalId)) = @Code THEN 0 ELSE 1 END
    `);
  return result.recordset[0] || null;
}

// request* is stored on VehicleRequests, following the regular renewal rules.
// draft* is the identity the completion form edits and checks documents for.
async function resolveIdentity(pool, kind, row) {
  const personName = p => clean(`${p?.FirstName || ''} ${p?.LastName || ''}`);

  if (kind.licenseKind === 'Employment') {
    const person = await findPerson(pool, clean(row.NationalCode) || clean(row.IdentNationalCode));
    if (!person) return null;
    return {
      ownershipType: 'حقیقی', name: personName(person),
      requestNationalCode: person.NationalCode, requestCompanyNationalId: null,
      draftNationalCode: clean(person.NationalCode), draftCompanyNationalId: null
    };
  }

  const registrar = clean(row.RegistrarNationalCode);
  let nationalCode = clean(row.IdentNationalCode) || null;
  let companyNationalId = clean(row.IdentCompanyNationalId) || null;
  const isLegal = Number(row.LicenseTypeId) === 137 || clean(row.LicenseTypeName).includes('حقوقی');

  if (isLegal) {
    const company = await findCompany(pool, companyNationalId || nationalCode || registrar);
    if (!company) return null;
    return {
      ownershipType: 'حقوقی', name: clean(company.CompanyName),
      requestNationalCode: nationalCode, requestCompanyNationalId: companyNationalId || company.NationalId,
      draftNationalCode: null, draftCompanyNationalId: clean(company.NationalId)
    };
  }

  // The request detail shows the vehicle registrar for activity licenses.
  const person = (await findPerson(pool, registrar)) || (await findPerson(pool, nationalCode));
  if (!person) return null;
  if (!nationalCode && !companyNationalId) nationalCode = person.NationalCode;
  return {
    ownershipType: 'حقیقی', name: personName(person),
    requestNationalCode: nationalCode, requestCompanyNationalId: companyNationalId,
    draftNationalCode: clean(person.NationalCode), draftCompanyNationalId: null
  };
}

function plateOf(row) {
  return {
    plateTypeId: row.PlateTypeId ?? null,
    plateSerial2: clean(row.PlateSerial2) || null,
    plateThreeDigits: clean(row.PlateThreeDigits) || null,
    plateLetter: clean(row.PlateLetter) || null,
    plateRegion2: clean(row.PlateRegion2) || null
  };
}

function isOwnOpenRenewal(row, userId) {
  return Boolean(row.OpenRequestId)
    && Boolean(row.OpenIsFacilitated)
    && Number(row.OpenUserId) === Number(userId)
    && clean(row.OpenOperationName).includes('تمدید')
    && ['Pending', 'AwaitingPayment', 'PaidAwaitingCompletion'].includes(row.OpenStatus);
}

function describe(row, identity, days) {
  const capacityTon = parseNumber(row.Capacity);
  return {
    sourceRequestId: Number(row.RequestID),
    trackingNo: row.TrackingNo,
    licenseTypeName: row.LicenseTypeName,
    holderName: identity?.name || '',
    holderCode: identity?.draftCompanyNationalId || identity?.draftNationalCode || '',
    vin: clean(row.VIN),
    plate: plateOf(row),
    capacityTon,
    expiryDate: row.ExpiryDate,
    daysUntilExpiry: days
  };
}

function quote(row, identity, tariffs, kind) {
  if (!row.VehicleID) return { error: 'خودروی این پروانه در سامانه ثبت نشده است' };
  if (!identity) return { error: 'مشخصات دارنده این پروانه در سامانه یافت نشد' };
  const tariff = findTariff(tariffs, parseNumber(row.Capacity));
  if (!tariff || !(Number(tariff.Amount) > 0)) {
    return { error: `تعرفه تمدید پروانه ${kind.word} برای ظرفیت این خودرو تعریف نشده است` };
  }
  return { tariff, price: priceOf(tariff.Amount) };
}

function sendError(res, next, error) {
  if (error.status) return res.status(error.status).json({ message: error.message });
  return next(error);
}

export async function listFacilitatedRenewals(req, res, next) {
  try {
    const kind = readKind(req);
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'ابتدا وارد سامانه شوید' });
    const pool = await getPool();
    await ensureFacilitatedSchema(pool);

    const [windowDays, tariffs, rows] = await Promise.all([
      loadRenewalWindowDays(pool),
      loadRenewalTariffs(pool, kind),
      loadUserLicenses(pool, userId, kind)
    ]);

    const candidates = rows
      .map(row => ({ row, days: daysUntilExpiry(row.ExpiryDate), resumable: isOwnOpenRenewal(row, userId) }))
      .filter(c => c.resumable || (c.days !== null && c.days <= windowDays));

    const items = await Promise.all(candidates.map(async ({ row, days, resumable }) => {
      const identity = await resolveIdentity(pool, kind, row);
      const item = describe(row, identity, days);
      if (resumable) {
        return {
          ...item,
          state: row.OpenStatus === 'PaidAwaitingCompletion' ? 'awaitingCompletion' : 'awaitingPayment',
          renewalRequestId: Number(row.OpenRequestId),
          ...priceOf(row.OpenAmount)
        };
      }
      if (row.OpenRequestId) return { ...item, state: 'blocked', message: 'برای این پروانه یک درخواست باز وجود دارد' };
      const q = quote(row, identity, tariffs, kind);
      return q.error
        ? { ...item, state: 'blocked', message: q.error }
        : { ...item, state: 'eligible', ...q.price };
    }));

    return res.json({ windowDays, items });
  } catch (error) {
    return sendError(res, next, error);
  }
}

export async function createFacilitatedRenewal(req, res, next) {
  try {
    const kind = readKind(req);
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'ابتدا وارد سامانه شوید' });
    const sourceRequestId = Number(req.body?.sourceRequestId);
    if (!Number.isInteger(sourceRequestId) || sourceRequestId <= 0) {
      return res.status(400).json({ message: 'شناسه پرونده نامعتبر است' });
    }

    const pool = await getPool();
    await ensureFacilitatedSchema(pool);
    const [row] = await loadUserLicenses(pool, userId, kind, sourceRequestId);
    if (!row) return res.status(404).json({ message: 'پروانه قابل تمدید برای شما یافت نشد' });

    if (isOwnOpenRenewal(row, userId)) {
      return res.json({ requestId: Number(row.OpenRequestId), trackingNo: row.TrackingNo, status: row.OpenStatus });
    }
    const openMessage = 'برای این پروانه یک درخواست باز وجود دارد';
    if (row.OpenRequestId) return res.status(400).json({ message: openMessage });

    const windowDays = await loadRenewalWindowDays(pool);
    const days = daysUntilExpiry(row.ExpiryDate);
    if (days === null || days > windowDays) {
      return res.status(400).json({ message: 'این پروانه هنوز شرایط تمدید را ندارد' });
    }

    const identity = await resolveIdentity(pool, kind, row);
    const q = quote(row, identity, await loadRenewalTariffs(pool, kind), kind);
    if (q.error) return res.status(400).json({ message: q.error });
    if (req.body?.amount != null && Number(req.body.amount) !== q.price.amount) {
      return res.status(409).json({ message: 'مبلغ تمدید تغییر کرده است. مبلغ جدید را بررسی و دوباره تلاش کنید' });
    }

    const operationTypeId = await lookupNamedId(pool, 'LicenseDocumentType', 'تمدید');
    if (!operationTypeId) return res.status(400).json({ message: 'نوع عملیات تمدید در سامانه تعریف نشده است' });

    const flow = await pool.request()
      .input('LicenseType', sql.NVarChar(20), kind.flowKind)
      .query('SELECT RoleName FROM GlobalApprovalFlowSteps WHERE LicenseType = @LicenseType');
    if (!flow.recordset.some(s => s.RoleName !== 'کارشناس مالی' && s.RoleName !== 'Financial Expert')) {
      return res.status(400).json({ message: 'فرآیند تایید تمدید این نوع پروانه در سامانه تعریف نشده است' });
    }

    const requestId = await createRequestRecord(pool, {
      guard: async (tx) => {
        const open = await new sql.Request(tx)
          .input('TrackingNo', sql.NVarChar(30), row.TrackingNo)
          .query(`
            DECLARE @lock INT;
            DECLARE @resource NVARCHAR(255) = N'facilitated-renewal:' + @TrackingNo;
            EXEC @lock = sp_getapplock @Resource = @resource, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 10000;
            IF @lock < 0 THROW 50001, N'Could not lock renewal', 1;
            SELECT TOP 1 RequestID
            FROM VehicleRequests
            WHERE TrackingNo = @TrackingNo AND Status IN (${OPEN_STATUSES_SQL})
          `);
        if (open.recordset[0]) throw httpError(409, openMessage);
      },
      nationalCode: identity.requestNationalCode,
      companyNationalId: identity.requestCompanyNationalId,
      vehicleId: row.VehicleID,
      licenseTypeId: row.LicenseTypeId,
      operationTypeId,
      trackingNo: row.TrackingNo,
      userId,
      discountStatus: 'None',
      amount: q.price.amount,
      fromTon: parseNumber(q.tariff.FromTon),
      toTon: parseNumber(q.tariff.ToTon),
      status: 'Pending',
      currentStepOrder: 0,
      licenseKind: kind.licenseKind,
      flowKind: kind.flowKind,
      ownershipType: identity.ownershipType,
      draftNationalCode: identity.draftNationalCode,
      draftCompanyNationalId: identity.draftCompanyNationalId,
      vin: clean(row.VIN) || null,
      capacityTon: parseNumber(row.Capacity),
      activityCategoryId: row.ActivityCategoryId ?? null,
      plate: plateOf(row),
      hasDiscountDocs: false
    });

    return res.status(201).json({ requestId: Number(requestId), trackingNo: row.TrackingNo, status: 'Pending', ...q.price });
  } catch (error) {
    return sendError(res, next, error);
  }
}
