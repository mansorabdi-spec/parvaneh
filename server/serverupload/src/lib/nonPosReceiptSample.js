import { sql } from './db.js';
import { readReceiptImageInfo } from './receiptImageInfo.js';

function extensionOf(fileName) {
  const name = String(fileName || '');
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).slice(0, 20) : '';
}

function clip(value, max) {
  const text = String(value ?? '');
  return text.length > max ? text.slice(0, max) : text;
}

export function describeReceiptFile(buffer, fileName, contentType) {
  const info = readReceiptImageInfo(buffer);
  const width = info.width || null;
  const height = info.height || null;
  const pixels = width && height ? width * height : 0;
  return {
    fileName: clip(fileName, 255),
    contentType: clip(contentType, 100),
    fileExtension: extensionOf(fileName),
    fileBytes: info.bytes || 0,
    imageKind: info.kind || 'unknown',
    width,
    height,
    minSide: width && height ? Math.min(width, height) : null,
    bytesPerPixel: pixels ? Number((info.bytes / pixels).toFixed(4)) : null
  };
}

export async function ensureNonPosReceiptSampleTable(pool) {
  await pool.request().query(`
    IF OBJECT_ID(N'dbo.NonPosReceiptUploadSample', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.NonPosReceiptUploadSample (
        Id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_NonPosReceiptUploadSample_CreatedAt DEFAULT SYSUTCDATETIME(),
        PaymentId BIGINT NULL,
        RequestID BIGINT NULL,
        TrackingNo NVARCHAR(30) NULL,
        UserId BIGINT NULL,
        FileName NVARCHAR(255) NULL,
        FileExtension NVARCHAR(20) NULL,
        ContentType NVARCHAR(100) NULL,
        FileBytes INT NULL,
        ImageKind NVARCHAR(20) NULL,
        Width INT NULL,
        Height INT NULL,
        MinSide INT NULL,
        BytesPerPixel DECIMAL(12, 4) NULL,
        RegisteredAmount INT NULL,
        RegisteredReceiptNo NVARCHAR(50) NULL,
        RegisteredPayDate NVARCHAR(20) NULL,
        CheckStatus NVARCHAR(30) NOT NULL CONSTRAINT DF_NonPosReceiptUploadSample_Status DEFAULT N'Uploaded',
        OcrTextLength INT NULL,
        OcrDigitCount INT NULL,
        ExtractedAmounts NVARCHAR(500) NULL,
        ExtractedReceiptNos NVARCHAR(500) NULL,
        ExtractedPayDates NVARCHAR(500) NULL,
        AmountMatched BIT NULL,
        ReceiptMatched BIT NULL,
        DateMatched BIT NULL,
        AutoApproved BIT NULL,
        Conclusion NVARCHAR(400) NULL,
        OcrTextSample NVARCHAR(MAX) NULL,
        CheckedAt DATETIME2 NULL
      );
      CREATE INDEX IX_NonPosReceiptUploadSample_CreatedAt
        ON dbo.NonPosReceiptUploadSample (CreatedAt DESC);
      CREATE INDEX IX_NonPosReceiptUploadSample_PaymentId
        ON dbo.NonPosReceiptUploadSample (PaymentId);
    END
  `);
}

export async function recordNonPosReceiptUpload(pool, row) {
  try {
    await ensureNonPosReceiptSampleTable(pool);
    const file = describeReceiptFile(row.buffer, row.fileName, row.contentType);
    await pool.request()
      .input('PaymentId', sql.BigInt, row.paymentId || null)
      .input('RequestID', sql.BigInt, row.requestId || null)
      .input('TrackingNo', sql.NVarChar(30), row.trackingNo || null)
      .input('UserId', sql.BigInt, row.userId || null)
      .input('FileName', sql.NVarChar(255), file.fileName || null)
      .input('FileExtension', sql.NVarChar(20), file.fileExtension || null)
      .input('ContentType', sql.NVarChar(100), file.contentType || null)
      .input('FileBytes', sql.Int, file.fileBytes)
      .input('ImageKind', sql.NVarChar(20), file.imageKind)
      .input('Width', sql.Int, file.width)
      .input('Height', sql.Int, file.height)
      .input('MinSide', sql.Int, file.minSide)
      .input('BytesPerPixel', sql.Decimal(12, 4), file.bytesPerPixel)
      .input('RegisteredAmount', sql.Int, row.amount ?? null)
      .input('RegisteredReceiptNo', sql.NVarChar(50), row.receiptNo || null)
      .input('RegisteredPayDate', sql.NVarChar(20), row.payDate || null)
      .query(`
        INSERT INTO dbo.NonPosReceiptUploadSample (
          PaymentId, RequestID, TrackingNo, UserId,
          FileName, FileExtension, ContentType, FileBytes, ImageKind,
          Width, Height, MinSide, BytesPerPixel,
          RegisteredAmount, RegisteredReceiptNo, RegisteredPayDate, CheckStatus
        )
        VALUES (
          @PaymentId, @RequestID, @TrackingNo, @UserId,
          @FileName, @FileExtension, @ContentType, @FileBytes, @ImageKind,
          @Width, @Height, @MinSide, @BytesPerPixel,
          @RegisteredAmount, @RegisteredReceiptNo, @RegisteredPayDate, N'Uploaded'
        )
      `);
  } catch (error) {
    console.error('ثبت نمونه فایل فیش غیر از پوز انجام نشد:', error.message);
  }
}

export async function recordNonPosReceiptCheck(pool, row) {
  try {
    await ensureNonPosReceiptSampleTable(pool);
    const ocrText = String(row.ocrText || '');
    const digitCount = (ocrText.match(/\d/g) || []).length;
    const request = pool.request()
      .input('PaymentId', sql.BigInt, row.paymentId || null)
      .input('RequestID', sql.BigInt, row.requestId || null)
      .input('CheckStatus', sql.NVarChar(30), row.checkStatus || 'Extracted')
      .input('OcrTextLength', sql.Int, ocrText.trim().length)
      .input('OcrDigitCount', sql.Int, digitCount)
      .input('ExtractedAmounts', sql.NVarChar(500), clip((row.extractedAmounts || []).join('، '), 500) || null)
      .input('ExtractedReceiptNos', sql.NVarChar(500), clip((row.extractedReceiptNos || []).join('، '), 500) || null)
      .input('ExtractedPayDates', sql.NVarChar(500), clip((row.extractedPayDates || []).join('، '), 500) || null)
      .input('AmountMatched', sql.Bit, row.amountMatched == null ? null : row.amountMatched)
      .input('ReceiptMatched', sql.Bit, row.receiptMatched == null ? null : row.receiptMatched)
      .input('DateMatched', sql.Bit, row.dateMatched == null ? null : row.dateMatched)
      .input('AutoApproved', sql.Bit, row.autoApproved == null ? null : row.autoApproved)
      .input('Conclusion', sql.NVarChar(400), clip(row.conclusion, 400) || null)
      .input('OcrTextSample', sql.NVarChar(sql.MAX), clip(ocrText.trim(), 2000) || null);
    const updated = await request.query(`
      UPDATE s
      SET CheckStatus = @CheckStatus,
          OcrTextLength = @OcrTextLength,
          OcrDigitCount = @OcrDigitCount,
          ExtractedAmounts = @ExtractedAmounts,
          ExtractedReceiptNos = @ExtractedReceiptNos,
          ExtractedPayDates = @ExtractedPayDates,
          AmountMatched = @AmountMatched,
          ReceiptMatched = @ReceiptMatched,
          DateMatched = @DateMatched,
          AutoApproved = @AutoApproved,
          Conclusion = @Conclusion,
          OcrTextSample = @OcrTextSample,
          CheckedAt = SYSUTCDATETIME()
      FROM dbo.NonPosReceiptUploadSample s
      INNER JOIN (
        SELECT TOP 1 Id
        FROM dbo.NonPosReceiptUploadSample
        WHERE PaymentId = @PaymentId OR (@PaymentId IS NULL AND RequestID = @RequestID)
        ORDER BY Id DESC
      ) latest ON latest.Id = s.Id
    `);
    if (!updated.rowsAffected[0] && row.buffer) {
      await recordNonPosReceiptUpload(pool, row);
      await recordNonPosReceiptCheck(pool, { ...row, buffer: null });
    }
  } catch (error) {
    console.error('به‌روزرسانی نمونه فایل فیش غیر از پوز انجام نشد:', error.message);
  }
}

export async function listNonPosReceiptSamples(pool, query = {}) {
  await ensureNonPosReceiptSampleTable(pool);
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 50));
  const result = await pool.request()
    .input('Offset', sql.Int, (page - 1) * pageSize)
    .input('PageSize', sql.Int, pageSize)
    .query(`
      SELECT *, COUNT(*) OVER() AS TotalCount
      FROM dbo.NonPosReceiptUploadSample
      ORDER BY CreatedAt DESC, Id DESC
      OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
    `);
  const rows = result.recordset || [];
  return {
    total: rows[0]?.TotalCount || 0,
    page,
    pageSize,
    rows: rows.map((row) => ({
      id: row.Id,
      createdAt: row.CreatedAt,
      checkedAt: row.CheckedAt,
      paymentId: row.PaymentId,
      requestId: row.RequestID,
      trackingNo: row.TrackingNo,
      fileName: row.FileName,
      fileExtension: row.FileExtension,
      contentType: row.ContentType,
      fileBytes: row.FileBytes,
      imageKind: row.ImageKind,
      width: row.Width,
      height: row.Height,
      minSide: row.MinSide,
      bytesPerPixel: row.BytesPerPixel,
      registeredAmount: row.RegisteredAmount,
      registeredReceiptNo: row.RegisteredReceiptNo,
      registeredPayDate: row.RegisteredPayDate,
      checkStatus: row.CheckStatus,
      ocrTextLength: row.OcrTextLength,
      ocrDigitCount: row.OcrDigitCount,
      extractedAmounts: row.ExtractedAmounts,
      extractedReceiptNos: row.ExtractedReceiptNos,
      extractedPayDates: row.ExtractedPayDates,
      amountMatched: row.AmountMatched,
      receiptMatched: row.ReceiptMatched,
      dateMatched: row.DateMatched,
      autoApproved: row.AutoApproved,
      conclusion: row.Conclusion
    }))
  };
}
