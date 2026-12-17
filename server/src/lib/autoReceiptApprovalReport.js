import { sql } from './db.js';

const APPROVED_PREFIX = 'تایید خودکار فیش پرداخت غیر از پوز';
const OCR_REVIEW_PREFIXES = [
  APPROVED_PREFIX,
  'بررسی خودکار فیش پرداخت غیر از پوز',
  'بررسی خودکار فیش انجام نشد چون تصویر خوانده نشد'
];

const STATUS_LABELS = {
  Approved: 'تایید شده',
  Rejected: 'رد شده',
  Pending: 'در انتظار',
  InProgress: 'در جریان',
  AwaitingPayment: 'در انتظار پرداخت',
  FixDeficiency: 'رفع نقص',
  Cancelled: 'ابطال شده',
  Revoked: 'لغو شده',
  NotStarted: 'شروع نشده'
};

function likeTerm(value) {
  return `%${String(value).trim().replace(/[\[%_]/g, (char) => `[${char}]`)}%`;
}

function dateOrNull(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const error = new Error('تاریخ را به صورت میلادی YYYY-MM-DD وارد کنید');
    error.statusCode = 400;
    throw error;
  }
  const date = new Date(`${text}T00:00:00`);
  if (Number.isNaN(date.getTime())) {
    const error = new Error('تاریخ نامعتبر است');
    error.statusCode = 400;
    throw error;
  }
  return date;
}

export async function ensureAutoReceiptApprovalReportPage(pool) {
  await pool.request().query(`
    IF NOT EXISTS (SELECT 1 FROM Pages WHERE PageKey = N'admin_reports_auto_receipt')
    BEGIN
      INSERT INTO Pages (PageKey, PagePath, PageTitle, Description, IsActive)
      VALUES (
        N'admin_reports_auto_receipt',
        N'/admin/reports/auto-receipt-approvals',
        N'تایید خودکار فیش غیر از پوز',
        N'پرونده‌هایی که سامانه به‌جای کارشناس مالی فیش غیر از پوز را تایید کرده است',
        1
      );
    END
  `);

  await pool.request().query(`
    DECLARE @PageId INT = (SELECT Id FROM Pages WHERE PageKey = N'admin_reports_auto_receipt');

    IF @PageId IS NOT NULL
    BEGIN
      INSERT INTO RolePagePermissions (RoleId, PageId, CanAccess)
      SELECT DISTINCT rpp.RoleId, @PageId, 1
      FROM RolePagePermissions rpp
      INNER JOIN Pages p ON p.Id = rpp.PageId
      WHERE p.PageKey IN (N'admin_reports_activity_licenses', N'admin_reports_comprehensive')
        AND rpp.CanAccess = 1
        AND NOT EXISTS (
          SELECT 1 FROM RolePagePermissions existing
          WHERE existing.RoleId = rpp.RoleId AND existing.PageId = @PageId
        );

      INSERT INTO RolePagePermissions (RoleId, PageId, CanAccess)
      SELECT r.Id, @PageId, 1
      FROM Roles r
      WHERE r.Name IN (N'Admin', N'superadmin', N'کارشناس مالی', N'Financial Expert')
        AND NOT EXISTS (
          SELECT 1 FROM RolePagePermissions existing
          WHERE existing.RoleId = r.Id AND existing.PageId = @PageId
        );
    END
  `);
}

export async function queryAutoReceiptApprovals(pool, query) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 50));
  const fromDate = dateOrNull(query.fromDate);
  const toDate = dateOrNull(query.toDate);
  const trackingNo = String(query.trackingNo || '').trim();
  const search = String(query.q || '').trim();
  const status = String(query.status || '').trim();
  const licenseTypeId = Number(query.licenseTypeId) || 0;
  const autoApproved = String(query.autoApproved || '').trim();

  const request = pool.request();
  const reviewMatch = OCR_REVIEW_PREFIXES.map((prefix, index) => {
    const name = `ReviewPrefix${index}`;
    request.input(name, sql.NVarChar(200), `${prefix}%`);
    return `h.Notes LIKE @${name}`;
  }).join(' OR ');
  request.input('ApprovedPrefix', sql.NVarChar(200), `${APPROVED_PREFIX}%`);
  const filters = [
    `h.ActionByUserId IS NULL`,
    `h.ActionByUserName = N'سامانه'`,
    `LTRIM(RTRIM(h.ActionByRole)) IN (N'کارشناس مالی', N'Financial Expert')`,
    `(${reviewMatch})`
  ];
  if (autoApproved === 'yes') filters.push('h.Notes LIKE @ApprovedPrefix');
  if (autoApproved === 'no') filters.push('h.Notes NOT LIKE @ApprovedPrefix');
  request.input('Offset', sql.Int, (page - 1) * pageSize);
  request.input('PageSize', sql.Int, pageSize);

  if (fromDate) {
    request.input('FromDate', sql.DateTime2, fromDate);
    filters.push('h.CreatedAt >= @FromDate');
  }
  if (toDate) {
    const end = new Date(toDate.getTime());
    end.setDate(end.getDate() + 1);
    request.input('ToDate', sql.DateTime2, end);
    filters.push('h.CreatedAt < @ToDate');
  }
  if (trackingNo) {
    request.input('TrackingNo', sql.NVarChar(40), likeTerm(trackingNo));
    filters.push('vr.TrackingNo LIKE @TrackingNo');
  }
  if (status) {
    request.input('Status', sql.NVarChar(50), status);
    filters.push('vr.Status = @Status');
  }
  if (licenseTypeId) {
    request.input('LicenseTypeId', sql.Int, licenseTypeId);
    filters.push('vr.LicenseTypeId = @LicenseTypeId');
  }
  if (search) {
    request.input('Search', sql.NVarChar(120), likeTerm(search));
    filters.push(`(
      vr.TrackingNo LIKE @Search
      OR vr.NationalCode LIKE @Search
      OR vr.CompanyNationalId LIKE @Search
      OR ci.CompanyName LIKE @Search
      OR p.FirstName LIKE @Search
      OR p.LastName LIKE @Search
      OR pay.ReceiptNo LIKE @Search
    )`);
  }

  const result = await request.query(`
    WITH hits AS (
      SELECT
        h.Id AS HistoryId,
        h.RequestID,
        h.CreatedAt AS ApprovedAt,
        h.Notes,
        CASE WHEN h.Notes LIKE @ApprovedPrefix THEN 1 ELSE 0 END AS AutoApproved,
        vr.TrackingNo,
        vr.Status,
        COALESCE(NULLIF(LTRIM(RTRIM(vr.NationalCode)), N''), v.RegistrarNationalCode) AS NationalCode,
        vr.CompanyNationalId,
        lt.Name AS LicenseTypeName,
        ot.Name AS OperationTypeName,
        LTRIM(RTRIM(CONCAT(ISNULL(p.FirstName, N''), N' ', ISNULL(p.LastName, N'')))) AS PersonName,
        ci.CompanyName,
        pay.Amount,
        pay.PayDate,
        pay.ReceiptNo,
        pay.PayType,
        pay.BankName,
        CASE
          WHEN v.PlateThreeDigits IS NOT NULL AND v.PlateLetter IS NOT NULL
               AND v.PlateRegion2 IS NOT NULL AND v.PlateSerial2 IS NOT NULL
          THEN RTRIM(v.PlateRegion2) + N' ' + RTRIM(v.PlateThreeDigits) + N' ' + RTRIM(v.PlateLetter) + N' ' + RTRIM(v.PlateSerial2)
          ELSE NULL
        END AS Plate,
        ROW_NUMBER() OVER (PARTITION BY h.RequestID ORDER BY h.CreatedAt DESC, h.Id DESC) AS rn
      FROM RequestProcessHistory h
      INNER JOIN VehicleRequests vr ON vr.RequestID = h.RequestID
      LEFT JOIN Vehicles v ON vr.VehicleID = v.VehicleID
      LEFT JOIN Persons p ON p.NationalCode = COALESCE(vr.NationalCode, v.RegistrarNationalCode)
      LEFT JOIN CompanyInfo ci ON ci.NationalId = vr.CompanyNationalId
      LEFT JOIN LookupValue lt ON vr.LicenseTypeId = lt.Id
      LEFT JOIN LookupValue ot ON vr.OperationTypeId = ot.Id
      OUTER APPLY (
        SELECT TOP 1 ofp.Amount, ofp.PayDate, ofp.ReceiptNo, ofp.PayType, ofp.BankName
        FROM OfflinePayment ofp
        WHERE ofp.RequestID = h.RequestID
          AND LTRIM(RTRIM(ISNULL(ofp.PayType, N''))) <> N'پوز'
        ORDER BY ofp.Id DESC
      ) pay
      WHERE ${filters.join('\n        AND ')}
    )
    SELECT *, COUNT(*) OVER() AS TotalCount
    FROM hits
    WHERE rn = 1
    ORDER BY ApprovedAt DESC, RequestID DESC
    OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
  `);

  const rows = result.recordset || [];
  return {
    total: rows[0]?.TotalCount || 0,
    page,
    pageSize,
    rows: rows.map((row) => ({
      historyId: row.HistoryId,
      requestId: row.RequestID,
      approvedAt: row.ApprovedAt,
      notes: row.Notes,
      autoApproved: Boolean(row.AutoApproved),
      reviewResult: String(row.Notes || '').split('\n')[0],
      trackingNo: row.TrackingNo,
      status: row.Status,
      statusLabel: STATUS_LABELS[row.Status] || row.Status || '',
      nationalCode: row.NationalCode,
      companyNationalId: row.CompanyNationalId,
      licenseTypeName: row.LicenseTypeName,
      operationTypeName: row.OperationTypeName,
      personName: row.PersonName,
      companyName: row.CompanyName,
      amount: row.Amount,
      payDate: row.PayDate,
      receiptNo: row.ReceiptNo,
      payType: row.PayType,
      bankName: row.BankName,
      plate: row.Plate
    }))
  };
}
