import assert from 'node:assert/strict';
import test from 'node:test';
import { gregorianToShamsi } from '../utils/shamsiDateUtils.js';
import {
  assessReceiptFailure,
  compareReceipt,
  digitsToPersian,
  extractReceiptFields,
  formatStoredPayDate,
  matchAmount,
  matchPayDate,
  matchReceipt,
  receiptCheckNote
} from './receiptMatch.js';
import { formatReceiptImageInfo, readReceiptImageInfo } from './receiptImageInfo.js';

const fish = `
بانک نمونه
مبلغ: ۱،۵۰۰،۰۰۰ ریال
شماره پیگیری: ۱۲۳۴ ۵۶۷۸۹۰
تاریخ: ۱۴۰۵/۰۹/۱۴
`;

test('stored pay date stays Shamsi with Persian digits and a hyphen', () => {
  assert.equal(formatStoredPayDate('۱۴۰۵-۰۹-۱۴'), '۱۴۰۵-۰۹-۱۴');
  assert.equal(formatStoredPayDate('1405/9/14'), '۱۴۰۵-۰۹-۱۴');
});

test('a Gregorian pay date is stored as the same Shamsi day', () => {
  const shamsi = gregorianToShamsi(new Date(2026, 11, 5));
  const [year, month, day] = shamsi.split('/');
  assert.equal(formatStoredPayDate('2026-12-05'), digitsToPersian(`${year}-${month}-${day}`));
});

test('amount matches the same number with separators and Persian digits', () => {
  assert.equal(matchAmount(fish, 1500000), true);
  assert.equal(matchAmount('مبلغ 1,500,000', 1500000), true);
  assert.equal(matchAmount('15000000', 1500000), false);
  assert.equal(matchAmount('1500000.50', 1500000), false);
  assert.equal(matchAmount('1500000.00 ریال', 1500000), true);
});

test('receipt number matches the full token, including spaced digits', () => {
  assert.equal(matchReceipt(fish, '1234567890'), true);
  assert.equal(matchReceipt(fish, '۱۲۳۴۵۶۷۸۹۰'), true);
  assert.equal(matchReceipt('پیگیری 12345678901', '1234567890'), false);
  assert.equal(matchReceipt('کد AB-12 90', 'AB1290'), true);
});

test('receipt number still matches when a space or newline separates it from another number', () => {
  assert.equal(matchReceipt('مبلغ 12100000 14058240572091', '14058240572091'), true);
  assert.equal(matchReceipt('12100000\n14058240572091', '14058240572091'), true);
  assert.equal(matchReceipt('14058240572091\n1405-09-24', '14058240572091'), true);
  assert.equal(matchReceipt('14058240572091 1405/09/24', '14058240572091'), true);
  assert.equal(matchReceipt('شماره پیگیری: ۱۴۰۵۸۲۴۰۵۷۲۰۹۱', '14058240572091'), true);
});

test('pay date matches the stored Shamsi value in the receipt text', () => {
  assert.equal(matchPayDate(fish, '۱۴۰۵-۰۹-۱۴'), true);
  assert.equal(matchPayDate('تاریخ 1405/9/14', '۱۴۰۵-۰۹-۱۴'), true);
  assert.equal(matchPayDate('تاریخ 1405-09-15', '۱۴۰۵-۰۹-۱۴'), false);
  assert.equal(matchPayDate('1405/09/140', '۱۴۰۵-۰۹-۱۴'), false);
});

test('the receipt is confirmed only when amount, receipt number, and date all match', () => {
  const matched = compareReceipt(fish, {
    amount: 1500000,
    receiptNo: '1234567890',
    payDate: '۱۴۰۵-۰۹-۱۴'
  });
  assert.equal(matched.matched, true);

  const wrongAmount = compareReceipt(fish, {
    amount: 1500001,
    receiptNo: '1234567890',
    payDate: '۱۴۰۵-۰۹-۱۴'
  });
  assert.equal(wrongAmount.matched, false);
  assert.equal(wrongAmount.amountOk, false);
  assert.equal(wrongAmount.receiptOk, true);
  assert.equal(wrongAmount.dateOk, true);
});

test('extracts amount, receipt number, and pay date from OCR text', () => {
  assert.deepEqual(extractReceiptFields(fish), {
    amounts: ['1500000'],
    receiptNos: ['1234567890'],
    payDates: ['۱۴۰۵-۰۹-۱۴']
  });
});

test('extracts unlabeled amount and a long receipt number from OCR text', () => {
  const extracted = extractReceiptFields(`
مبلغ 12100000
شماره پیگیری 1405842271126
تاریخ ۱۴۰۵-۰۹-۳۰
`);
  assert.deepEqual(extracted.amounts, ['12100000']);
  assert.deepEqual(extracted.receiptNos, ['1405842271126']);
  assert.deepEqual(extracted.payDates, ['۱۴۰۵-۰۹-۳۰']);
});

test('a failed receipt check note includes registered values and values read from the image', () => {
  const result = compareReceipt(fish, {
    amount: 1500001,
    receiptNo: '1234567890',
    payDate: '۱۴۰۵-۰۹-۱۴'
  });
  const note = receiptCheckNote(result, {
    amount: 1500001,
    receiptNo: '1234567890',
    payDate: '۱۴۰۵-۰۹-۱۴'
  });
  assert.match(note, /^بررسی خودکار فیش پرداخت غیر از پوز\. پرونده نزد کارشناس مالی ماند\./);
  assert.match(note, /مبلغ 1500001: در فیش پیدا نشد/);
  assert.match(note, /شماره رسید 1234567890: در فیش پیدا شد/);
  assert.match(note, /تاریخ پرداخت ۱۴۰۵-۰۹-۱۴: در فیش پیدا شد/);
  assert.match(note, /مقادیر خوانده‌شده از تصویر:/);
  assert.match(note, /مبلغ: 1500000/);
  assert.match(note, /شماره رسید: 1234567890/);
  assert.match(note, /تاریخ پرداخت: ۱۴۰۵-۰۹-۱۴/);
  assert.match(note, /متن خوانده‌شده از تصویر:/);
  assert.match(note, /شماره پیگیری: ۱۲۳۴ ۵۶۷۸۹۰/);
  assert.match(note, /جمع‌بندی علت: تصویر خوانا بوده، ولی مقدار خوانده‌شده با مقدار ثبت‌شده یکی نیست\./);
});

test('reads JPEG dimensions from the receipt file header', () => {
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
    0x01, 0x2c, 0x01, 0x90,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01
  ]);
  const info = readReceiptImageInfo(jpeg);
  assert.equal(info.kind, 'jpeg');
  assert.equal(info.width, 400);
  assert.equal(info.height, 300);
  assert.match(formatReceiptImageInfo(info), /JPEG، 400×300 پیکسل/);
});

test('failed checks blame low quality when OCR text is too short', () => {
  const result = compareReceipt('فیش', {
    amount: 12100000,
    receiptNo: '14058422711260',
    payDate: '۱۴۰۵-۰۹-۳۰'
  });
  assert.equal(
    assessReceiptFailure(result, {
      amount: 12100000,
      receiptNo: '14058422711260',
      payDate: '۱۴۰۵-۰۹-۳۰'
    }, { bytes: 12000, width: 320, height: 240, kind: 'jpeg' }),
    'جمع‌بندی علت: احتمال زیاد کیفیت تصویر پایین است.'
  );
});

test('failed checks report a readable mismatch when OCR text is clear', () => {
  const text = `
بانک نمونه رسید پرداخت اینترنتی
مبلغ: ۱۲٬۱۰۰٬۰۰۰ ریال
شماره پیگیری: ۱۴۰۵۸۴۲۲۷۱۱۲۶
تاریخ: ۱۴۰۵/۰۹/۳۰
توضیح اضافه برای اینکه متن به اندازه کافی بلند باشد
`;
  const result = compareReceipt(text, {
    amount: 12100000,
    receiptNo: '14058422711260',
    payDate: '۱۴۰۵-۰۹-۳۰'
  });
  assert.equal(result.receiptOk, false);
  assert.equal(
    assessReceiptFailure(result, {
      amount: 12100000,
      receiptNo: '14058422711260',
      payDate: '۱۴۰۵-۰۹-۳۰'
    }, { bytes: 180000, width: 1200, height: 1600, kind: 'jpeg' }),
    'جمع‌بندی علت: تصویر خوانا بوده، ولی مقدار خوانده‌شده با مقدار ثبت‌شده یکی نیست.'
  );
});
