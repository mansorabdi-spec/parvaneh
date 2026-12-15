import { Router } from 'express';
import multer from 'multer';
import { authRequired } from '../../middleware/auth.js';
import { enqueueOcr, ocrServiceReady } from '../../lib/ocrBridge.js';

const OCR_TEST_USER = '1718936621';

const router = Router();

router.use(authRequired, (req, res, next) => {
  const nationalCode = String(req.user?.nationalCode || '').trim();
  const id = String(req.user?.id || '').trim();
  if (nationalCode === OCR_TEST_USER || id === OCR_TEST_USER) {
    next();
    return;
  }
  res.status(403).json({ error: 'دسترسی به تست تشخیص متن ندارید.' });
});
const ALLOWED = new Set(['.png', '.jpg', '.jpeg', '.tif', '.tiff', '.gif', '.webp', '.bmp', '.pdf']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const name = file.originalname || '';
    const dot = name.lastIndexOf('.');
    const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
    if (!ALLOWED.has(ext)) {
      cb(new Error('فقط فایل عکس یا پی‌دی‌اف پذیرفته می‌شود.'));
      return;
    }
    cb(null, true);
  },
});

function uploadSingle(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) {
      next();
      return;
    }
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(400).json({ error: 'حجم فایل بیشتر از ۱۰۰ مگابایت است.', code: 'too_large' });
      return;
    }
    res.status(400).json({ error: err.message || 'بارگذاری فایل ناموفق بود.', code: 'bad_type' });
  });
}

router.get('/health', async (_req, res) => {
  const ready = await ocrServiceReady();
  res.status(ready ? 200 : 503).json({
    ok: ready,
    ready,
    engine: 'parisaocr',
    ...(ready ? {} : { error: 'سرویس تشخیص متن در دسترس نیست.' })
  });
});

router.post('/', uploadSingle, async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'عکس را انتخاب کنید.', code: 'no_input' });
    return;
  }
  try {
    const result = await enqueueOcr({
      buffer: req.file.buffer,
      fileName: req.file.originalname || 'image.jpg',
      contentType: req.file.mimetype || 'application/octet-stream',
      format: 'json'
    });
    if (result.seconds != null) res.setHeader('X-OCR-Seconds', String(result.seconds));
    res.json(result.json || {
      file: req.file.originalname || 'image.jpg',
      text: result.text,
      seconds: result.seconds
    });
  } catch (err) {
    res.status(503).json({
      error: 'سرویس تشخیص متن در دسترس نیست.',
      code: 'ocr_down',
      detail: err.message,
    });
  }
});

export default router;
