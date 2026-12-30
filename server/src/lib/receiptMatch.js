import { gregorianToShamsi } from '../utils/shamsiDateUtils.js';
import { formatReceiptImageInfo } from './receiptImageInfo.js';

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export function digitsToEnglish(value) {
  return String(value ?? '').replace(/[۰-۹٠-٩]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
    return String(code - 0x0660);
  });
}

export function digitsToPersian(value) {
  return String(value ?? '').replace(/\d/g, (digit) => PERSIAN_DIGITS[Number(digit)]);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * OfflinePayment.PayDate is Shamsi, zero-padded, with Persian digits and a hyphen:
 * ۱۴۰۵-۰۹-۱۴
 * A Gregorian year (1700 or later) is converted so the stored value stays in that form.
 */
export function formatStoredPayDate(value) {
  const english = digitsToEnglish(value).trim();
  const match = english.match(/^(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})$/);
  if (!match) return String(value ?? '').trim();

  let year = Number(match[1]);
  let month = Number(match[2]);
  let day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return String(value ?? '').trim();

  if (year >= 1700) {
    const shamsi = gregorianToShamsi(new Date(year, month - 1, day));
    const parts = shamsi.split('/');
    year = Number(parts[0]);
    month = Number(parts[1]);
    day = Number(parts[2]);
  }

  const ascii = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return digitsToPersian(ascii);
}

export function matchAmount(text, amount) {
  const value = Number(amount);
  if (!Number.isInteger(value) || value < 0) return false;
  const digits = String(value);
  const body = digitsToEnglish(text);
  const groups = [];
  for (let index = digits.length; index > 0; index -= 3) {
    groups.unshift(digits.slice(Math.max(0, index - 3), index));
  }
  const core = groups.map(escapeRegExp).join('[,،٬\\s]?');
  const pattern = new RegExp(`(?<!\\d)${core}`, 'g');
  let found;
  while ((found = pattern.exec(body))) {
    const after = body.slice(found.index + found[0].length);
    if (/^\d/.test(after)) continue;
    const decimal = after.match(/^[.,٫](\d+)/);
    if (decimal && !/^0+$/.test(decimal[1])) continue;
    return true;
  }
  return false;
}

export function matchReceipt(text, receiptNo) {
  const needle = digitsToEnglish(receiptNo).replace(/[\s\-_/]+/g, '');
  if (!needle) return false;
  const body = digitsToEnglish(text);
  const chars = needle.split('').map(escapeRegExp).join('[\\s\\-_/]*');
  const pattern = new RegExp(
    `(?<![0-9A-Za-z])${chars}(?![0-9A-Za-z])`,
    'i'
  );
  return pattern.test(body);
}

export function matchPayDate(text, payDate) {
  const english = digitsToEnglish(payDate).trim();
  const match = english.match(/^(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  const monthPattern = month < 10 ? `0?${month}` : String(month);
  const dayPattern = day < 10 ? `0?${day}` : String(day);
  const body = digitsToEnglish(text);
  const pattern = new RegExp(
    `(?<!\\d)${year}\\s*[-/.]\\s*${monthPattern}\\s*[-/.]\\s*${dayPattern}(?!\\d)`
  );
  return pattern.test(body);
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function maskRange(text, start, length) {
  return `${text.slice(0, start)}${' '.repeat(length)}${text.slice(start + length)}`;
}

function listOrMissing(values) {
  return values.length ? values.join('، ') : 'خوانده نشد';
}

function compactOcrText(text) {
  const cleaned = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cleaned) return 'متنی از تصویر خوانده نشد';
  return cleaned.length > 2500 ? `${cleaned.slice(0, 2500)}\n...` : cleaned;
}

export function extractReceiptFields(text) {
  const body = digitsToEnglish(text);
  const dates = [];
  let masked = body;
  const datePattern = /(?<!\d)(1[34]\d{2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?!\d)/g;
  let match;
  while ((match = datePattern.exec(body))) {
    dates.push(formatStoredPayDate(`${match[1]}-${match[2]}-${match[3]}`));
    masked = maskRange(masked, match.index, match[0].length);
  }

  const receipts = [];
  const receiptPattern = /(?<![0-9A-Za-z])(?:\d[\s\-_/]*){9,23}\d(?![0-9A-Za-z])/g;
  for (const receiptMatch of masked.matchAll(receiptPattern)) {
    const compact = receiptMatch[0].replace(/[\s\-_/]+/g, '');
    if (compact.length >= 10 && compact.length <= 24) {
      receipts.push(compact);
      masked = maskRange(masked, receiptMatch.index, receiptMatch[0].length);
    }
  }

  const amounts = [];
  const labeledAmount = /مبلغ\s*[:：]?\s*([0-9۰-۹٠-٩][0-9۰-۹٠-٩,،٬\s]{0,20}[0-9۰-۹٠-٩])/g;
  const source = String(text || '');
  while ((match = labeledAmount.exec(source))) {
    const digits = digitsToEnglish(match[1]).replace(/[^\d]/g, '');
    if (digits) amounts.push(digits.replace(/^0+(?=\d)/, ''));
  }
  const groupedAmount = /(?<!\d)\d{1,3}(?:[,،٬]\d{3})+(?!\d)/g;
  const englishBody = digitsToEnglish(source);
  while ((match = groupedAmount.exec(englishBody))) {
    amounts.push(match[0].replace(/[^\d]/g, ''));
  }
  const rialAmount = /(?<!\d)(\d{4,12})\s*ریال/g;
  while ((match = rialAmount.exec(englishBody))) {
    amounts.push(match[1]);
  }
  const plainAmount = /(?<!\d)(\d{4,10})(?!\d)/g;
  while ((match = plainAmount.exec(masked))) {
    amounts.push(match[1]);
  }

  return {
    amounts: unique(amounts),
    receiptNos: unique(receipts),
    payDates: unique(dates)
  };
}

export function compareReceipt(text, { amount, receiptNo, payDate }) {
  const amountOk = matchAmount(text, amount);
  const receiptOk = matchReceipt(text, receiptNo);
  const dateOk = matchPayDate(text, payDate);
  return {
    amountOk,
    receiptOk,
    dateOk,
    matched: amountOk && receiptOk && dateOk,
    extracted: extractReceiptFields(text),
    ocrText: String(text || '')
  };
}

function compactDigits(value) {
  return digitsToEnglish(value).replace(/[^\dA-Za-z]/g, '');
}

function ocrDigitCount(text) {
  return (digitsToEnglish(text).match(/\d/g) || []).length;
}

function looseContains(text, value) {
  const needle = compactDigits(value);
  if (!needle) return false;
  return compactDigits(text).includes(needle);
}

export function assessReceiptFailure(result, payment = {}, imageInfo = null) {
  const ocrText = String(result?.ocrText || '');
  const trimmed = ocrText.trim();
  const extracted = result?.extracted || extractReceiptFields(ocrText);
  const width = Number(imageInfo?.width) || 0;
  const height = Number(imageInfo?.height) || 0;
  const minSide = width && height ? Math.min(width, height) : 0;
  const bytes = Number(imageInfo?.bytes) || 0;
  const smallImage = minSide > 0 && minSide < 500;
  const smallFile = bytes > 0 && bytes < 25 * 1024;
  const littleText = trimmed.length < 40;
  const fewDigits = ocrDigitCount(ocrText) < 12;
  const missingRead = !(extracted.amounts || []).length
    || !(extracted.receiptNos || []).length
    || !(extracted.payDates || []).length;
  const qualitySuspect = littleText || fewDigits || ((smallImage || smallFile) && missingRead);

  const looseAmount = looseContains(ocrText, payment.amount);
  const looseReceipt = looseContains(ocrText, payment.receiptNo);
  const looseDate = looseContains(ocrText, digitsToEnglish(payment.payDate).replace(/\D/g, ''));
  const matcherMissedVisibleValue = (!result?.amountOk && looseAmount)
    || (!result?.receiptOk && looseReceipt)
    || (!result?.dateOk && looseDate);

  if (qualitySuspect) {
    return 'جمع‌بندی علت: احتمال زیاد کیفیت تصویر پایین است.';
  }
  if (matcherMissedVisibleValue) {
    return 'جمع‌بندی علت: تصویر خوانا بوده و مقدار ثبت‌شده در متن دیده می‌شود، ولی تطبیق انجام نشده است.';
  }
  return 'جمع‌بندی علت: تصویر خوانا بوده، ولی مقدار خوانده‌شده با مقدار ثبت‌شده یکی نیست.';
}

export function receiptCheckNote(result, payment = {}) {
  const extracted = result.extracted || extractReceiptFields(result.ocrText || '');
  const valueOf = (value) => {
    const text = String(value ?? '').trim();
    return text || 'ثبت نشده';
  };
  const line = (ok, label, value) =>
    `${label} ${valueOf(value)}: ${ok ? 'در فیش پیدا شد' : 'در فیش پیدا نشد'}`;
  const header = result.matched
    ? 'تایید خودکار فیش پرداخت غیر از پوز. مبلغ، شماره رسید و تاریخ پرداخت با متن فیش یکسان بود.'
    : 'بررسی خودکار فیش پرداخت غیر از پوز. پرونده نزد کارشناس مالی ماند.';
  const ocrText = String(result.ocrText || '');
  const lines = [
    header,
    'مقادیر ثبت‌شده در پرونده:',
    line(result.amountOk, 'مبلغ', payment.amount),
    line(result.receiptOk, 'شماره رسید', payment.receiptNo),
    line(result.dateOk, 'تاریخ پرداخت', payment.payDate),
    'مقادیر خوانده‌شده از تصویر:',
    `مبلغ: ${listOrMissing(extracted.amounts || [])}`,
    `شماره رسید: ${listOrMissing(extracted.receiptNos || [])}`,
    `تاریخ پرداخت: ${listOrMissing(extracted.payDates || [])}`,
    'مشخصات تصویر:',
    formatReceiptImageInfo(result.imageInfo),
    `طول متن خوانده‌شده: ${ocrText.trim().length} نویسه`
  ];
  if (!result.matched) {
    lines.push(assessReceiptFailure(result, payment, result.imageInfo));
  }
  lines.push('متن خوانده‌شده از تصویر:', compactOcrText(ocrText));
  return lines.join('\n');
}
