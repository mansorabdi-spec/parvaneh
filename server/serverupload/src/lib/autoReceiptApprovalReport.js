import { sql } from './db.js';
import { gregorianToShamsi, shamsiToGregorian } from '../utils/shamsiDateUtils.js';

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
  PaidAwaitingCompletion: 'در انتظار تکمیل',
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
  const normalized = text
    .replace(/[۰-۹]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit).toString())
    .replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit).toString());
  const match = normalized.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  const year = match ? Number(match[1]) : 0;
  const month = match ? Number(match[2]) : 0;
  const day = match ? Number(match[3]) : 0;
  if (!match || year < 1300 || year > 1500 || month < 1 || month > 12 || day < 1 || day > 31) {
    const error = new Error('تاریخ را به صورت شمسی 1404/01/01 وارد کنید');
    error.statusCode = 400;
    throw error;
  }
  try {
    const date = shamsiToGregorian(normalized);
    if (Number.isNaN(date.getTime())) {
      throw new Error('invalid');
    }
    date.setHours(0, 0, 0, 0);
    return date;
  } catch (error) {
    if (error.statusCode) throw error;
    const invalid = new Error('تاریخ را به صورت شمسی 1404/01/01 وارد کنید');
    invalid.statusCode = 400;
    throw invalid;
  }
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

const EXPORT_LIMIT = 10000;

export const AUTO_RECEIPT_EXPORT_FIELDS = [
  { key: 'requestId', label: 'شناسه درخواست' },
  { key: 'trackingNo', label: 'شماره پروانه' },
  { key: 'licenseTypeName', label: 'نوع پروانه' },
  { key: 'operationTypeName', label: 'نوع عملیات' },
  { key: 'statusLabel', label: 'وضعیت فعلی' },
  { key: 'requestCreatedAt', label: 'تاریخ ثبت درخواست' },
  { key: 'requestCompletedAt', label: 'تاریخ تکمیل درخواست' },
  { key: 'currentStepOrder', label: 'مرحله جاری' },
  { key: 'hasDeficiency', label: 'دارای نقص' },
  { key: 'submittedBy', label: 'ثبت‌کننده' },
  { key: 'firstName', label: 'نام' },
  { key: 'lastName', label: 'نام خانوادگی' },
  { key: 'fatherName', label: 'نام پدر' },
  { key: 'nationalCode', label: 'کد ملی' },
  { key: 'mobile', label: 'موبایل' },
  { key: 'companyName', label: 'نام شرکت' },
  { key: 'companyNationalId', label: 'شناسه ملی شرکت' },
  { key: 'plate', label: 'پلاک' },
  { key: 'plateTypeName', label: 'نوع پلاک' },
  { key: 'capacity', label: 'ظرفیت' },
  { key: 'originalAmount', label: 'مبلغ اولیه', type: 'money' },
  { key: 'discountAmount', label: 'مبلغ تخفیف', type: 'money' },
  { key: 'finalAmount', label: 'مبلغ نهایی', type: 'money' },
  { key: 'amount', label: 'مبلغ پرداختی', type: 'money' },
  { key: 'calculatedAmount', label: 'مبلغ محاسبه‌شده فیش', type: 'money' },
  { key: 'receiptNo', label: 'شماره رسید' },
  { key: 'payDate', label: 'تاریخ پرداخت' },
  { key: 'payType', label: 'نوع پرداخت' },
  { key: 'bankName', label: 'نام بانک' },
  { key: 'branchName', label: 'نام شعبه' },
  { key: 'paymentDescription', label: 'توضیحات پرداخت' },
  { key: 'paymentCreatedAt', label: 'تاریخ ثبت پرداخت' },
  { key: 'attachmentFileName', label: 'نام فایل فیش' },
  { key: 'reviewResult', label: 'نتیجه OCR' },
  { key: 'autoApprovedLabel', label: 'تایید خودکار فیش' },
  { key: 'amountMatch', label: 'تطبیق مبلغ در فیش' },
  { key: 'receiptMatch', label: 'تطبیق شماره رسید در فیش' },
  { key: 'payDateMatch', label: 'تطبیق تاریخ پرداخت در فیش' },
  { key: 'notes', label: 'متن کامل بررسی' },
  { key: 'approvedAt', label: 'تاریخ بررسی' },
  { key: 'actionByRole', label: 'نقش بررسی‌کننده' },
  { key: 'actionByUserName', label: 'بررسی‌کننده' }
];

function formatShamsiDateTime(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${gregorianToShamsi(date)} ${hours}:${minutes}`;
}

function matchLabel(notes, label, autoApproved) {
  if (autoApproved) return 'بله';
  const text = String(notes || '');
  if (new RegExp(`${label}[^\\n]*در فیش پیدا شد`).test(text)) return 'بله';
  if (new RegExp(`${label}[^\\n]*در فیش پیدا نشد`).test(text)) return 'خیر';
  return '';
}

function mapListRow(row) {
  return {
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
  };
}

function mapExportRow(row) {
  const autoApproved = Boolean(row.AutoApproved);
  const notes = row.Notes || '';
  return {
    requestId: row.RequestID,
    trackingNo: row.TrackingNo || '',
    licenseTypeName: row.LicenseTypeName || '',
    operationTypeName: row.OperationTypeName || '',
    statusLabel: STATUS_LABELS[row.Status] || row.Status || '',
    requestCreatedAt: formatShamsiDateTime(row.RequestCreatedAt),
    requestCompletedAt: formatShamsiDateTime(row.RequestCompletedAt),
    currentStepOrder: row.CurrentStepOrder ?? '',
    hasDeficiency: row.HasDeficiency ? 'بله' : 'خیر',
    submittedBy: row.SubmittedBy || '',
    firstName: row.FirstName || '',
    lastName: row.LastName || '',
    fatherName: row.FatherName || '',
    nationalCode: row.NationalCode || '',
    mobile: row.Mobile || '',
    companyName: row.CompanyName || '',
    companyNationalId: row.CompanyNationalId || '',
    plate: row.Plate || '',
    plateTypeName: row.PlateTypeName || '',
    capacity: row.Capacity ?? '',
    originalAmount: row.OriginalAmount,
    discountAmount: row.DiscountAmount,
    finalAmount: row.FinalAmount,
    amount: row.Amount,
    calculatedAmount: row.CalculatedAmount,
    receiptNo: row.ReceiptNo || '',
    payDate: row.PayDate || '',
    payType: row.PayType || '',
    bankName: row.BankName || '',
    branchName: row.BranchName || '',
    paymentDescription: row.PaymentDescription || '',
    paymentCreatedAt: formatShamsiDateTime(row.PaymentCreatedAt),
    attachmentFileName: row.AttachmentFileName || '',
    reviewResult: String(notes).split('\n')[0],
    autoApprovedLabel: autoApproved ? 'بله' : 'خیر',
    amountMatch: matchLabel(notes, 'مبلغ', autoApproved),
    receiptMatch: matchLabel(notes, 'شماره رسید', autoApproved),
    payDateMatch: matchLabel(notes, 'تاریخ پرداخت', autoApproved),
    notes,
    approvedAt: formatShamsiDateTime(row.ApprovedAt),
    actionByRole: row.ActionByRole || '',
    actionByUserName: row.ActionByUserName || ''
  };
}

export async function queryAutoReceiptApprovals(pool, query, { forExport = false } = {}) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = forExport
    ? EXPORT_LIMIT
    : Math.min(100, Math.max(1, Number(query.pageSize) || 50));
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
  request.input('Offset', sql.Int, forExport ? 0 : (page - 1) * pageSize);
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
        h.ActionByRole,
        h.ActionByUserName,
        CASE WHEN h.Notes LIKE @ApprovedPrefix THEN 1 ELSE 0 END AS AutoApproved,
        vr.TrackingNo,
        vr.Status,
        vr.CreatedAt AS RequestCreatedAt,
        vr.CompletedAt AS RequestCompletedAt,
        vr.CurrentStepOrder,
        vr.HasDeficiency,
        vr.OriginalAmount,
        vr.DiscountAmount,
        vr.FinalAmount,
        COALESCE(NULLIF(LTRIM(RTRIM(vr.NationalCode)), N''), v.RegistrarNationalCode, d.NationalCode) AS NationalCode,
        vr.CompanyNationalId,
        lt.Name AS LicenseTypeName,
        ot.Name AS OperationTypeName,
        p.FirstName,
        p.LastName,
        p.FatherName,
        LTRIM(RTRIM(CONCAT(ISNULL(p.FirstName, N''), N' ', ISNULL(p.LastName, N'')))) AS PersonName,
        ci.CompanyName,
        mob.Value AS Mobile,
        COALESCE(
          NULLIF(LTRIM(RTRIM(u.FullName)), N''),
          LTRIM(RTRIM(CONCAT(ISNULL(u.FirstName, N''), N' ', ISNULL(u.LastName, N''))))
        ) AS SubmittedBy,
        pay.Amount,
        pay.CalculatedAmount,
        pay.PayDate,
        pay.ReceiptNo,
        pay.PayType,
        pay.BankName,
        pay.BranchName,
        pay.Description AS PaymentDescription,
        pay.CreatedAt AS PaymentCreatedAt,
        pay.AttachmentFileName,
        pt.Name AS PlateTypeName,
        COALESCE(v.Capacity, d.LockedCapacityTon, d.CapacityTon) AS Capacity,
        CASE
          WHEN v.PlateThreeDigits IS NOT NULL AND v.PlateLetter IS NOT NULL
               AND v.PlateRegion2 IS NOT NULL AND v.PlateSerial2 IS NOT NULL
          THEN RTRIM(v.PlateRegion2) + N' ' + RTRIM(v.PlateThreeDigits) + N' ' + RTRIM(v.PlateLetter) + N' ' + RTRIM(v.PlateSerial2)
          WHEN d.PlateThreeDigits IS NOT NULL AND d.PlateLetter IS NOT NULL
               AND d.PlateRegion2 IS NOT NULL AND d.PlateSerial2 IS NOT NULL
          THEN RTRIM(d.PlateRegion2) + N' ' + RTRIM(d.PlateThreeDigits) + N' ' + RTRIM(d.PlateLetter) + N' ' + RTRIM(d.PlateSerial2)
          ELSE NULL
        END AS Plate,
        ROW_NUMBER() OVER (PARTITION BY h.RequestID ORDER BY h.CreatedAt DESC, h.Id DESC) AS rn
      FROM RequestProcessHistory h
      INNER JOIN VehicleRequests vr ON vr.RequestID = h.RequestID
      LEFT JOIN Vehicles v ON vr.VehicleID = v.VehicleID
      LEFT JOIN RequestIssuanceDraft d ON d.RequestID = vr.RequestID
      LEFT JOIN Persons p ON p.NationalCode = COALESCE(vr.NationalCode, v.RegistrarNationalCode, d.NationalCode)
      LEFT JOIN CompanyInfo ci ON ci.NationalId = COALESCE(vr.CompanyNationalId, d.CompanyNationalId)
      LEFT JOIN Users u ON vr.SubmittedByUserId = u.Id
      LEFT JOIN LookupValue lt ON vr.LicenseTypeId = lt.Id
      LEFT JOIN LookupValue ot ON vr.OperationTypeId = ot.Id
      LEFT JOIN LookupValue pt ON pt.Id = COALESCE(v.PlateTypeId, d.PlateTypeId)
      OUTER APPLY (
        SELECT TOP 1 pc.Value
        FROM PersonContacts pc
        WHERE pc.NationalCode = COALESCE(vr.NationalCode, v.RegistrarNationalCode, d.NationalCode)
          AND pc.Type = N'mobile'
        ORDER BY pc.IsActive DESC, pc.ContactID DESC
      ) mob
      OUTER APPLY (
        SELECT TOP 1
          ofp.Amount, ofp.CalculatedAmount, ofp.PayDate, ofp.ReceiptNo, ofp.PayType,
          ofp.BankName, ofp.BranchName, ofp.Description, ofp.CreatedAt, ofp.AttachmentFileName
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
  const total = rows[0]?.TotalCount || 0;
  return {
    total,
    page: forExport ? 1 : page,
    pageSize,
    truncated: forExport && total > EXPORT_LIMIT,
    rows: rows.map(forExport ? mapExportRow : mapListRow)
  };
}
