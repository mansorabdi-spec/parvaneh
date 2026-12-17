import assert from 'node:assert/strict';
import test from 'node:test';
import { gregorianToShamsi } from '../utils/shamsiDateUtils.js';
import {
  compareReceipt,
  digitsToPersian,
  formatStoredPayDate,
  matchAmount,
  matchPayDate,
  matchReceipt
} from './receiptMatch.js';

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
