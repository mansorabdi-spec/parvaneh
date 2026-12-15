import { Router } from 'express';
import { bridgeKeyOk, claimJob, completeJob, touchBridge } from '../../lib/ocrBridge.js';

const router = Router();

function requireKey(req, res, next) {
  if (!bridgeKeyOk(req.get('x-ocr-key'))) {
    res.status(401).json({ error: 'کلید سرویس تشخیص متن نادرست است.' });
    return;
  }
  next();
}

router.post('/heartbeat', requireKey, (_req, res) => {
  touchBridge();
  res.sendStatus(204);
});

router.get('/jobs/next', requireKey, (_req, res) => {
  const job = claimJob();
  if (!job) {
    res.sendStatus(204);
    return;
  }
  res.setHeader('X-Job-Id', job.id);
  res.setHeader('X-File-Name', encodeURIComponent(job.fileName));
  res.setHeader('X-OCR-Format', job.format);
  res.setHeader('Content-Type', job.contentType);
  res.setHeader('Content-Length', String(job.buffer.length));
  res.send(job.buffer);
});

router.post('/jobs/:id/result', requireKey, (req, res) => {
  const done = completeJob(req.params.id, req.body || {});
  if (!done) {
    res.status(404).json({ error: 'این کار دیگر در صف نیست.' });
    return;
  }
  res.json({ ok: true });
});

export default router;
