import { timingSafeEqual } from 'crypto';

const jobs = new Map();
const pending = [];
const OCR_TIMEOUT_MS = 15 * 60 * 1000;
const READY_MS = 20 * 1000;
let lastSeen = 0;

function localOcrUrl() {
  const configured = process.env.OCR_SERVICE_URL || process.env.OCR_BASE_URL || 'http://127.0.0.1:3080';
  return String(configured).trim().replace(/\/+$/, '');
}

export async function ocrServiceReady() {
  try {
    const response = await fetch(`${localOcrUrl()}/api/health`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.ready === true;
  } catch {
    return false;
  }
}

export function bridgeReady() {
  return Date.now() - lastSeen < READY_MS;
}

export function touchBridge() {
  lastSeen = Date.now();
}

export function bridgeKeyOk(headerValue) {
  const expected = process.env.OCR_BRIDGE_KEY || '';
  const given = String(headerValue || '');
  if (!expected || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export async function enqueueOcr({ buffer, fileName, contentType, format }) {
  const fmt = format === 'json' ? 'json' : 'text';
  const form = new FormData();
  form.append(
    'file',
    new Blob([buffer], { type: contentType || 'application/octet-stream' }),
    fileName || 'image.jpg'
  );
  let response;
  try {
    response = await fetch(`${localOcrUrl()}/api/ocr?format=${fmt}`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(OCR_TIMEOUT_MS)
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Error('سرویس تشخیص متن در زمان مقرر جواب نداد.');
    }
    throw new Error('سرویس تشخیص متن در دسترس نیست.');
  }
  const secondsHeader = response.headers.get('x-ocr-seconds');
  const headerSeconds = secondsHeader == null || secondsHeader === '' ? null : Number(secondsHeader);
  if (!response.ok) {
    let detail = '';
    try {
      const body = await response.json();
      detail = body?.detail || body?.error || '';
    } catch {
      detail = '';
    }
    const error = new Error(detail || 'سرویس تشخیص متن در دسترس نیست.');
    throw error;
  }
  if (fmt === 'json') {
    const json = await response.json();
    return {
      text: json?.text || '',
      json,
      seconds: json?.seconds ?? (Number.isNaN(headerSeconds) ? null : headerSeconds)
    };
  }
  return {
    text: await response.text(),
    json: null,
    seconds: Number.isNaN(headerSeconds) ? null : headerSeconds
  };
}

export function claimJob() {
  touchBridge();
  while (pending.length) {
    const id = pending.shift();
    const job = jobs.get(id);
    if (!job || job.done || job.claimed) continue;
    job.claimed = true;
    return job;
  }
  return null;
}

export function completeJob(id, body) {
  const job = jobs.get(id);
  if (!job) return false;
  touchBridge();
  if (!body?.ok) {
    const error = new Error(body?.error || 'خواندن تصویر ناموفق بود.');
    error.body = body?.error || '';
    return finish(job, () => job.reject(error));
  }
  return finish(job, () => job.resolve({
    text: body.text || '',
    json: body.json || null,
    seconds: body.seconds ?? null
  }));
}

function finish(job, fn) {
  if (job.done) return false;
  job.done = true;
  clearTimeout(job.timer);
  jobs.delete(job.id);
  fn();
  return true;
}
