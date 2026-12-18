import test from 'node:test';
import assert from 'node:assert/strict';
import { jenc, parseAccount, formatAccountLine, extractOtp, assertIdentifier, clampInt } from '../src/util.mjs';

test('jenc encode kiểu Java (space -> +, !\'()~ -> %XX)', () => {
  assert.equal(jenc('a b'), 'a+b');
  assert.equal(jenc("!'()~"), '%21%27%28%29%7E');
  assert.equal(jenc('abc-_.*'), 'abc-_.*');
  assert.equal(jenc('ư ơ'), '%C6%B0+%C6%A1');
});

test('parseAccount đọc email|userId|token', () => {
  assert.deepEqual(parseAccount('a@b.c|123|tok'), { email: 'a@b.c', userId: '123', token: 'tok' });
  assert.deepEqual(parseAccount({ email: 'a@b.c', userId: 1, token: 't' }), { email: 'a@b.c', userId: '1', token: 't' });
  assert.equal(parseAccount('a@b.c|pass'), null);
  assert.deepEqual(parseAccount('a@b.c||tok'), { email: 'a@b.c', userId: '', token: 'tok' });
  assert.equal(parseAccount(''), null);
});

test('formatAccountLine giữ định dạng cho autobuy', () => {
  assert.equal(formatAccountLine({ email: 'e', userId: 'u', token: 't' }), 'e|u|t');
  assert.equal(
    formatAccountLine({ email: 'e', userId: 'u', token: 't', instanceCode: 'C', spuName: 'S', expiresAt: '2026-01-01T00:00:00.000Z' }),
    'e|u|t|C|S|2026-01-01T00:00:00.000Z',
  );
});

test('extractOtp lấy mã 6 số', () => {
  assert.equal(extractOtp('Your code is 123456, do not share'), '123456');
  assert.equal(extractOtp('code 12345'), null);
  assert.equal(extractOtp('mã: 987654', /\b(\d{6})\b/), '987654');
});

test('assertIdentifier chặn SQL injection', () => {
  assert.equal(assertIdentifier('umo_pool'), 'umo_pool');
  assert.equal(assertIdentifier(''), 'umo_pool');
  assert.throws(() => assertIdentifier('x; DROP TABLE y'), /tên bảng không hợp lệ/);
  assert.throws(() => assertIdentifier('1abc'), /tên bảng không hợp lệ/);
});

test('clampInt kẹp giá trị', () => {
  assert.equal(clampInt('5', 1, 10, 1), 5);
  assert.equal(clampInt(50, 1, 10, 1), 10);
  assert.equal(clampInt('abc', 1, 10, 3), 3);
});
