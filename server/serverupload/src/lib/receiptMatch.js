import { gregorianToShamsi } from '../utils/shamsiDateUtils.js';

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
    `(?<![0-9A-Za-z][\\s\\-_/]*)${chars}(?![\\s\\-_/]*[0-9A-Za-z])`,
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

export function compareReceipt(text, { amount, receiptNo, payDate }) {
  const amountOk = matchAmount(text, amount);
  const receiptOk = matchReceipt(text, receiptNo);
  const dateOk = matchPayDate(text, payDate);
  return {
    amountOk,
    receiptOk,
    dateOk,
    matched: amountOk && receiptOk && dateOk
  };
}

export function receiptCheckNote(result) {
  if (result.matched) {
    return 'تایید خودکار فیش پرداخت غیر از پوز. مبلغ، شماره رسید و تاریخ پرداخت با متن فیش یکسان بود.';
  }
  const line = (ok, label) => `${label}: ${ok ? 'در فیش پیدا شد' : 'در فیش پیدا نشد'}`;
  return [
    'بررسی خودکار فیش پرداخت غیر از پوز. پرونده نزد کارشناس مالی ماند.',
    line(result.amountOk, 'مبلغ'),
    line(result.receiptOk, 'شماره رسید'),
    line(result.dateOk, 'تاریخ پرداخت')
  ].join('\n');
}
