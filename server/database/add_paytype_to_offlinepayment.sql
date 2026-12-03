-- نوع پرداخت آفلاین
-- PayType: پوز | غیر از پوز
-- ستون تهی است تا ردیف‌های قبلی بدون مقدار بمانند.
-- ثبت جدید از صفحه پرداخت همیشه یکی از دو مقدار را می‌نویسد.

IF COL_LENGTH(N'dbo.OfflinePayment', N'PayType') IS NULL
BEGIN
  ALTER TABLE dbo.OfflinePayment
  ADD PayType NVARCHAR(50) NULL;
END
GO
