-- =============================================================================
-- یکتاسازی CompanyInfo
-- هدف: هر شرکت فقط یک رکورد داشته باشد.
-- رکورد نگه‌داشته‌شده: کامل‌ترین ردیف، با اولویت ویژه برای مدیرعامل.
--
-- نحوه اجرا:
--   1) کل فایل را در یک پنجره جدید SSMS باز کنید (File > Open).
--   2) اول با @ApplyChanges = 0 اجرا کنید و گزارش را ببینید.
--   3) اگر درست بود @ApplyChanges را 1 کنید و دوباره کل فایل را اجرا کنید.
--   4) قبل از حذف از دیتابیس بکاپ بگیرید.
-- =============================================================================

IF OBJECT_ID('tempdb..#Norm') IS NOT NULL DROP TABLE #Norm;
IF OBJECT_ID('tempdb..#Keep') IS NOT NULL DROP TABLE #Keep;
IF OBJECT_ID('tempdb..#Map') IS NOT NULL DROP TABLE #Map;
IF OBJECT_ID('tempdb..#CompanyDedupe') IS NOT NULL DROP TABLE #CompanyDedupe;
GO

SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @ApplyChanges BIT = 0; -- 0 = فقط گزارش، 1 = ادغام و حذف تکراری‌ها

CREATE TABLE #CompanyDedupe (
  OriginalNationalId NVARCHAR(100) NOT NULL,
  TrimmedNationalId NVARCHAR(100) NULL,
  NormNationalId NVARCHAR(100) NULL,
  NormRegistrationNo NVARCHAR(100) NULL,
  NormCompanyName NVARCHAR(500) NULL,
  CompanyName NVARCHAR(500) NULL,
  RegistrationNo NVARCHAR(100) NULL,
  NationalCode NVARCHAR(50) NULL,
  ManagerNationalCode NVARCHAR(20) NULL,
  EconomicCode NVARCHAR(100) NULL,
  BusinessLicenseNo NVARCHAR(100) NULL,
  WorkshopName NVARCHAR(500) NULL,
  MainActivity NVARCHAR(500) NULL,
  CompanyTypeId INT NULL,
  ActivityFieldId INT NULL,
  TonnageRateId INT NULL,
  RegistrationDate NVARCHAR(50) NULL,
  BusinessLicenseValidFrom NVARCHAR(50) NULL,
  BusinessLicenseValidTo NVARCHAR(50) NULL,
  ParentCompanyId INT NULL,
  CreatedAt DATETIME2 NULL,
  UpdatedAt DATETIME2 NULL,
  CompletenessScore INT NOT NULL,
  DigitNationalId NVARCHAR(100) NULL,
  DigitRegistrationNo NVARCHAR(100) NULL,
  DigitEconomicCode NVARCHAR(100) NULL,
  DigitManager NVARCHAR(20) NULL,
  DupGroup NVARCHAR(400) NULL
);

INSERT INTO #CompanyDedupe (
  OriginalNationalId, TrimmedNationalId, NormNationalId, NormRegistrationNo, NormCompanyName,
  CompanyName, RegistrationNo, NationalCode, ManagerNationalCode, EconomicCode,
  BusinessLicenseNo, WorkshopName, MainActivity, CompanyTypeId, ActivityFieldId,
  TonnageRateId, RegistrationDate, BusinessLicenseValidFrom, BusinessLicenseValidTo,
  ParentCompanyId, CreatedAt, UpdatedAt, CompletenessScore,
  DigitNationalId, DigitRegistrationNo, DigitEconomicCode, DigitManager, DupGroup
)
SELECT
  ci.NationalId,
  LTRIM(RTRIM(ci.NationalId)),
  REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    LTRIM(RTRIM(ISNULL(ci.NationalId, N''))),
    N'۰',N'0'),N'۱',N'1'),N'۲',N'2'),N'۳',N'3'),N'۴',N'4'),
    N'۵',N'5'),N'۶',N'6'),N'۷',N'7'),N'۸',N'8'),N'۹',N'9'),
  REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    LTRIM(RTRIM(ISNULL(ci.RegistrationNo, N''))),
    N'۰',N'0'),N'۱',N'1'),N'۲',N'2'),N'۳',N'3'),N'۴',N'4'),
    N'۵',N'5'),N'۶',N'6'),N'۷',N'7'),N'۸',N'8'),N'۹',N'9'),
  LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(ISNULL(ci.CompanyName, N''),
    NCHAR(8204), N''), NCHAR(8205), N''), N'ي', N'ی'), N'ك', N'ک'), N'  ', N' '))),
  ci.CompanyName,
  ci.RegistrationNo,
  ci.NationalCode,
  ci.ManagerNationalCode,
  ci.EconomicCode,
  ci.BusinessLicenseNo,
  ci.WorkshopName,
  ci.MainActivity,
  ci.CompanyTypeId,
  ci.ActivityFieldId,
  ci.TonnageRateId,
  ci.RegistrationDate,
  ci.BusinessLicenseValidFrom,
  ci.BusinessLicenseValidTo,
  ci.ParentCompanyId,
  ci.CreatedAt,
  ci.UpdatedAt,
  (
    CASE WHEN NULLIF(LTRIM(RTRIM(ci.ManagerNationalCode)), N'') IS NOT NULL THEN 1000 ELSE 0 END
    + CASE WHEN NULLIF(LTRIM(RTRIM(ci.EconomicCode)), N'') IS NOT NULL THEN 40 ELSE 0 END
    + CASE WHEN NULLIF(LTRIM(RTRIM(ci.BusinessLicenseNo)), N'') IS NOT NULL THEN 30 ELSE 0 END
    + CASE WHEN NULLIF(LTRIM(RTRIM(ci.WorkshopName)), N'') IS NOT NULL THEN 20 ELSE 0 END
    + CASE WHEN NULLIF(LTRIM(RTRIM(ci.MainActivity)), N'') IS NOT NULL THEN 20 ELSE 0 END
    + CASE WHEN ci.CompanyTypeId IS NOT NULL THEN 15 ELSE 0 END
    + CASE WHEN ci.ActivityFieldId IS NOT NULL THEN 15 ELSE 0 END
    + CASE WHEN ci.TonnageRateId IS NOT NULL THEN 15 ELSE 0 END
    + CASE WHEN NULLIF(LTRIM(RTRIM(ci.RegistrationDate)), N'') IS NOT NULL THEN 10 ELSE 0 END
    + CASE WHEN NULLIF(LTRIM(RTRIM(ci.BusinessLicenseValidFrom)), N'') IS NOT NULL THEN 10 ELSE 0 END
    + CASE WHEN NULLIF(LTRIM(RTRIM(ci.BusinessLicenseValidTo)), N'') IS NOT NULL THEN 10 ELSE 0 END
    + CASE WHEN ci.ParentCompanyId IS NOT NULL THEN 10 ELSE 0 END
    + CASE WHEN EXISTS (SELECT 1 FROM CompanyAddresses a WHERE a.NationalId = ci.NationalId) THEN 50 ELSE 0 END
    + CASE WHEN EXISTS (SELECT 1 FROM CompanyContacts c WHERE c.NationalId = ci.NationalId) THEN 30 ELSE 0 END
    + CASE WHEN OBJECT_ID(N'dbo.CompanyDocuments', N'U') IS NOT NULL
           AND EXISTS (SELECT 1 FROM CompanyDocuments d WHERE d.NationalId = ci.NationalId) THEN 40 ELSE 0 END
    + CASE WHEN OBJECT_ID(N'dbo.CompanyRepresentatives', N'U') IS NOT NULL
           AND EXISTS (SELECT 1 FROM CompanyRepresentatives r WHERE r.NationalId = ci.NationalId) THEN 40 ELSE 0 END
  ),
  N'',
  N'',
  N'',
  N'',
  N''
FROM CompanyInfo ci;

WHILE EXISTS (SELECT 1 FROM #CompanyDedupe WHERE NormCompanyName LIKE N'%  %')
BEGIN
  UPDATE #CompanyDedupe SET NormCompanyName = REPLACE(NormCompanyName, N'  ', N' ')
  WHERE NormCompanyName LIKE N'%  %';
END;

UPDATE #CompanyDedupe SET NormCompanyName = LTRIM(RTRIM(NormCompanyName));

UPDATE #CompanyDedupe
SET
  DigitNationalId = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
      NormNationalId,
      N'٠',N'0'),N'١',N'1'),N'٢',N'2'),N'٣',N'3'),N'٤',N'4'),
      N'٥',N'5'),N'٦',N'6'),N'٧',N'7'),N'٨',N'8'),N'٩',N'9'),
    N' ',N''), NCHAR(9),N''), NCHAR(160),N''), NCHAR(8203),N''),
    NCHAR(8204),N''), NCHAR(8205),N''), NCHAR(8234),N''), N'-',N''), N'/',N''),
  DigitRegistrationNo = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
      NormRegistrationNo,
      N'٠',N'0'),N'١',N'1'),N'٢',N'2'),N'٣',N'3'),N'٤',N'4'),
      N'٥',N'5'),N'٦',N'6'),N'٧',N'7'),N'٨',N'8'),N'٩',N'9'),
    N' ',N''), NCHAR(9),N''), NCHAR(160),N''), NCHAR(8203),N''),
    NCHAR(8204),N''), NCHAR(8205),N''), NCHAR(8234),N''), N'-',N''), N'/',N''),
  DigitEconomicCode = ISNULL(EconomicCode, N''),
  DigitManager = ISNULL(ManagerNationalCode, N'');

WHILE EXISTS (
  SELECT 1 FROM #CompanyDedupe
  WHERE PATINDEX(N'%[^0-9]%', DigitNationalId) > 0
     OR PATINDEX(N'%[^0-9]%', DigitRegistrationNo) > 0
     OR PATINDEX(N'%[^0-9]%', DigitEconomicCode) > 0
     OR PATINDEX(N'%[^0-9]%', DigitManager) > 0
)
BEGIN
  UPDATE #CompanyDedupe SET DigitNationalId = STUFF(DigitNationalId, PATINDEX(N'%[^0-9]%', DigitNationalId), 1, N'')
  WHERE PATINDEX(N'%[^0-9]%', DigitNationalId) > 0;
  UPDATE #CompanyDedupe SET DigitRegistrationNo = STUFF(DigitRegistrationNo, PATINDEX(N'%[^0-9]%', DigitRegistrationNo), 1, N'')
  WHERE PATINDEX(N'%[^0-9]%', DigitRegistrationNo) > 0;
  UPDATE #CompanyDedupe SET DigitEconomicCode = STUFF(DigitEconomicCode, PATINDEX(N'%[^0-9]%', DigitEconomicCode), 1, N'')
  WHERE PATINDEX(N'%[^0-9]%', DigitEconomicCode) > 0;
  UPDATE #CompanyDedupe SET DigitManager = STUFF(DigitManager, PATINDEX(N'%[^0-9]%', DigitManager), 1, N'')
  WHERE PATINDEX(N'%[^0-9]%', DigitManager) > 0;
END;

-- صفرهای اول را حذف کن تا 010860344490 با 10860344490 یکی شود
UPDATE #CompanyDedupe
SET
  DigitNationalId = CASE
    WHEN DigitNationalId LIKE N'%[^0]%' THEN SUBSTRING(DigitNationalId, PATINDEX(N'%[^0]%', DigitNationalId), 100)
    ELSE DigitNationalId
  END,
  DigitRegistrationNo = CASE
    WHEN DigitRegistrationNo LIKE N'%[^0]%' THEN SUBSTRING(DigitRegistrationNo, PATINDEX(N'%[^0]%', DigitRegistrationNo), 100)
    ELSE DigitRegistrationNo
  END,
  DigitEconomicCode = CASE
    WHEN DigitEconomicCode LIKE N'%[^0]%' THEN SUBSTRING(DigitEconomicCode, PATINDEX(N'%[^0]%', DigitEconomicCode), 100)
    ELSE DigitEconomicCode
  END,
  DigitManager = CASE
    WHEN DigitManager LIKE N'%[^0]%' THEN SUBSTRING(DigitManager, PATINDEX(N'%[^0]%', DigitManager), 20)
    ELSE DigitManager
  END;

-- هر نام شرکت نرمال‌شده فقط یک رکورد می‌ماند (کامل‌ترین ردیف، مخصوصاً با مدیرعامل)
UPDATE #CompanyDedupe
SET DupGroup = CASE
  WHEN NormCompanyName <> N'' THEN N'NAME:' + NormCompanyName
  WHEN LEN(DigitNationalId) >= 10 THEN N'NID:' + DigitNationalId
  WHEN LEN(DigitRegistrationNo) >= 5 THEN N'REG:' + DigitRegistrationNo
  ELSE N'SOLO:' + OriginalNationalId
END;

PRINT N'--- تکراری بر اساس شناسه ملی / شماره ثبت / مدیرعامل ---';

SELECT
  n.DupGroup,
  COUNT(*) AS DuplicateCount,
  MAX(n.CompletenessScore) AS BestScore,
  STUFF((
    SELECT N' | ' + n2.OriginalNationalId
    FROM #CompanyDedupe n2
    WHERE n2.DupGroup = n.DupGroup
    FOR XML PATH(N''), TYPE
  ).value(N'.', N'NVARCHAR(MAX)'), 1, 3, N'') AS NationalIds,
  MAX(n.CompanyName) AS SampleName,
  SUM(CASE WHEN NULLIF(LTRIM(RTRIM(n.ManagerNationalCode)), N'') IS NOT NULL THEN 1 ELSE 0 END) AS RowsWithManager
FROM #CompanyDedupe n
GROUP BY n.DupGroup
HAVING COUNT(*) > 1
ORDER BY DuplicateCount DESC, n.DupGroup;

PRINT N'--- جزئیات هر گروه (رکورد برنده با rn=1 مشخص است) ---';

SELECT *
FROM (
  SELECT
    n.*,
    ROW_NUMBER() OVER (
      PARTITION BY n.DupGroup
      ORDER BY
        n.CompletenessScore DESC,
        CASE WHEN NULLIF(LTRIM(RTRIM(n.ManagerNationalCode)), N'') IS NOT NULL THEN 0 ELSE 1 END,
        ISNULL(n.UpdatedAt, n.CreatedAt) DESC,
        n.OriginalNationalId
    ) AS rn
  FROM #CompanyDedupe n
) x
WHERE x.DupGroup IN (
  SELECT DupGroup FROM #CompanyDedupe GROUP BY DupGroup HAVING COUNT(*) > 1
)
ORDER BY x.DupGroup, x.rn;

PRINT N'--- مقایسه خام شناسه ملی ردیف‌های هم‌نام (برای دیدن تفاوت پنهان) ---';

SELECT
  n.CompanyName,
  n.OriginalNationalId,
  LEN(n.OriginalNationalId) AS NationalIdLen,
  CONVERT(VARBINARY(100), n.OriginalNationalId) AS NationalIdHex,
  n.RegistrationNo,
  LEN(n.RegistrationNo) AS RegistrationLen,
  n.DigitNationalId,
  n.DigitRegistrationNo,
  n.DigitManager,
  n.DupGroup
FROM #CompanyDedupe n
WHERE n.NormCompanyName IN (
  SELECT NormCompanyName
  FROM #CompanyDedupe
  WHERE NormCompanyName <> N''
  GROUP BY NormCompanyName
  HAVING COUNT(*) > 1
)
ORDER BY n.NormCompanyName, n.OriginalNationalId;

PRINT N'--- نام شرکت تکراری با شناسه متفاوت (برای بررسی دستی) ---';

SELECT
  n.NormCompanyName,
  COUNT(*) AS DuplicateNameCount,
  COUNT(DISTINCT n.DigitNationalId) AS DistinctNationalIds,
  COUNT(DISTINCT n.DigitRegistrationNo) AS DistinctRegistrationNos,
  STUFF((
    SELECT N' | ' + n2.OriginalNationalId + N' / ' + ISNULL(n2.RegistrationNo, N'')
    FROM #CompanyDedupe n2
    WHERE n2.NormCompanyName = n.NormCompanyName
    FOR XML PATH(N''), TYPE
  ).value(N'.', N'NVARCHAR(MAX)'), 1, 3, N'') AS Ids
FROM #CompanyDedupe n
WHERE n.NormCompanyName <> N''
GROUP BY n.NormCompanyName
HAVING COUNT(*) > 1
   AND COUNT(DISTINCT NULLIF(n.DigitNationalId, N'')) > 1
ORDER BY DuplicateNameCount DESC;

IF @ApplyChanges = 0
BEGIN
  PRINT N'حالت گزارش. برای اعمال تغییرات @ApplyChanges را 1 کنید.';
END
ELSE
BEGIN
  SELECT OriginalNationalId, DupGroup, CompletenessScore, ManagerNationalCode
  INTO #Keep
  FROM (
    SELECT
      n.*,
      ROW_NUMBER() OVER (
        PARTITION BY n.DupGroup
        ORDER BY
          n.CompletenessScore DESC,
          CASE WHEN NULLIF(LTRIM(RTRIM(n.ManagerNationalCode)), N'') IS NOT NULL THEN 0 ELSE 1 END,
          ISNULL(n.UpdatedAt, n.CreatedAt) DESC,
          n.OriginalNationalId
      ) AS rn
    FROM #CompanyDedupe n
  ) ranked
  WHERE rn = 1
    AND DupGroup IN (SELECT DupGroup FROM #CompanyDedupe GROUP BY DupGroup HAVING COUNT(*) > 1);

  SELECT
    n.OriginalNationalId AS FromNationalId,
    k.OriginalNationalId AS ToNationalId
  INTO #Map
  FROM #CompanyDedupe n
  INNER JOIN #Keep k ON k.DupGroup = n.DupGroup
  WHERE n.OriginalNationalId <> k.OriginalNationalId;

  BEGIN TRANSACTION;

  UPDATE ci
  SET
    ManagerNationalCode = COALESCE(NULLIF(LTRIM(RTRIM(ci.ManagerNationalCode)), N''), src.ManagerNationalCode),
    EconomicCode = COALESCE(NULLIF(LTRIM(RTRIM(ci.EconomicCode)), N''), src.EconomicCode),
    BusinessLicenseNo = COALESCE(NULLIF(LTRIM(RTRIM(ci.BusinessLicenseNo)), N''), src.BusinessLicenseNo),
    WorkshopName = COALESCE(NULLIF(LTRIM(RTRIM(ci.WorkshopName)), N''), src.WorkshopName),
    MainActivity = COALESCE(NULLIF(LTRIM(RTRIM(ci.MainActivity)), N''), src.MainActivity),
    CompanyTypeId = COALESCE(ci.CompanyTypeId, src.CompanyTypeId),
    ActivityFieldId = COALESCE(ci.ActivityFieldId, src.ActivityFieldId),
    TonnageRateId = COALESCE(ci.TonnageRateId, src.TonnageRateId),
    RegistrationDate = COALESCE(NULLIF(LTRIM(RTRIM(ci.RegistrationDate)), N''), src.RegistrationDate),
    BusinessLicenseValidFrom = COALESCE(NULLIF(LTRIM(RTRIM(ci.BusinessLicenseValidFrom)), N''), src.BusinessLicenseValidFrom),
    BusinessLicenseValidTo = COALESCE(NULLIF(LTRIM(RTRIM(ci.BusinessLicenseValidTo)), N''), src.BusinessLicenseValidTo),
    ParentCompanyId = COALESCE(ci.ParentCompanyId, src.ParentCompanyId),
    UpdatedAt = SYSUTCDATETIME()
  FROM CompanyInfo ci
  INNER JOIN (
    SELECT
      m.ToNationalId,
      MAX(NULLIF(LTRIM(RTRIM(d.ManagerNationalCode)), N'')) AS ManagerNationalCode,
      MAX(NULLIF(LTRIM(RTRIM(d.EconomicCode)), N'')) AS EconomicCode,
      MAX(NULLIF(LTRIM(RTRIM(d.BusinessLicenseNo)), N'')) AS BusinessLicenseNo,
      MAX(NULLIF(LTRIM(RTRIM(d.WorkshopName)), N'')) AS WorkshopName,
      MAX(NULLIF(LTRIM(RTRIM(d.MainActivity)), N'')) AS MainActivity,
      MAX(d.CompanyTypeId) AS CompanyTypeId,
      MAX(d.ActivityFieldId) AS ActivityFieldId,
      MAX(d.TonnageRateId) AS TonnageRateId,
      MAX(NULLIF(LTRIM(RTRIM(d.RegistrationDate)), N'')) AS RegistrationDate,
      MAX(NULLIF(LTRIM(RTRIM(d.BusinessLicenseValidFrom)), N'')) AS BusinessLicenseValidFrom,
      MAX(NULLIF(LTRIM(RTRIM(d.BusinessLicenseValidTo)), N'')) AS BusinessLicenseValidTo,
      MAX(d.ParentCompanyId) AS ParentCompanyId
    FROM #Map m
    INNER JOIN CompanyInfo d ON d.NationalId = m.FromNationalId
    GROUP BY m.ToNationalId
  ) src ON src.ToNationalId = ci.NationalId;

  UPDATE a
  SET a.NationalId = m.ToNationalId
  FROM CompanyAddresses a
  INNER JOIN #Map m ON m.FromNationalId = a.NationalId;

  UPDATE c
  SET c.NationalId = m.ToNationalId
  FROM CompanyContacts c
  INNER JOIN #Map m ON m.FromNationalId = c.NationalId;

  IF OBJECT_ID(N'dbo.CompanyDocuments', N'U') IS NOT NULL
  BEGIN
    UPDATE d
    SET d.NationalId = m.ToNationalId
    FROM CompanyDocuments d
    INNER JOIN #Map m ON m.FromNationalId = d.NationalId;
  END

  IF OBJECT_ID(N'dbo.CompanyRepresentatives', N'U') IS NOT NULL
  BEGIN
    UPDATE r
    SET r.NationalId = m.ToNationalId
    FROM CompanyRepresentatives r
    INNER JOIN #Map m ON m.FromNationalId = r.NationalId;
  END

  UPDATE vr
  SET vr.CompanyNationalId = m.ToNationalId
  FROM VehicleRequests vr
  INNER JOIN #Map m ON m.FromNationalId = vr.CompanyNationalId;

  IF COL_LENGTH('dbo.LicenseHistory', 'CompanyNationalId') IS NOT NULL
  BEGIN
    UPDATE lh
    SET lh.CompanyNationalId = m.ToNationalId
    FROM LicenseHistory lh
    INNER JOIN #Map m ON m.FromNationalId = lh.CompanyNationalId;
  END

  DELETE ci
  FROM CompanyInfo ci
  INNER JOIN #Map m ON m.FromNationalId = ci.NationalId;

  COMMIT TRANSACTION;

  PRINT N'ادغام انجام شد. تعداد رکورد حذف‌شده:';
  SELECT COUNT(*) AS DeletedRows FROM #Map;

  PRINT N'--- تکراری باقی‌مانده در خود جدول CompanyInfo ---';
  SELECT
    LTRIM(RTRIM(CompanyName)) AS CompanyName,
    COUNT(*) AS RemainingCount,
    STUFF((
      SELECT N' | ' + ci2.NationalId
      FROM CompanyInfo ci2
      WHERE LTRIM(RTRIM(ci2.CompanyName)) = LTRIM(RTRIM(ci.CompanyName))
      FOR XML PATH(N''), TYPE
    ).value(N'.', N'NVARCHAR(MAX)'), 1, 3, N'') AS NationalIds
  FROM CompanyInfo ci
  GROUP BY LTRIM(RTRIM(CompanyName))
  HAVING COUNT(*) > 1
  ORDER BY RemainingCount DESC, CompanyName;
END
GO

