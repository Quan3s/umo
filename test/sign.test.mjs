import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { UmoApi } from '../src/api.mjs';

const api = new UmoApi({ baseUrl: 'https://app.umocloud.com', salt: 'SALT', client: { cid: '1' } });

test('sign đúng công thức md5(sorted query + salt).slice(4,20)', () => {
  const params = { b: 'two words', a: '1', c: "it's" };
  const expected = crypto.createHash('md5')
    .update('a=1&b=two+words&c=it%27s' + 'SALT', 'utf8')
    .digest('hex')
    .slice(4, 20);
  assert.equal(api.sign(params), expected);
  assert.match(api.sign(params), /^[0-9a-f]{16}$/);
});

test('sign không phụ thuộc thứ tự key', () => {
  assert.equal(api.sign({ a: '1', b: '2' }), api.sign({ b: '2', a: '1' }));
});

test('commonParams giữ cuid khi truyền vào và sinh cuid mặc định đúng format', () => {
  const fixed = api.commonParams('42', 'CUID123');
  assert.equal(fixed.cuid, 'CUID123');
  assert.equal(fixed.userId, '42');
  assert.equal(fixed.cid, '1');
  assert.match(fixed.ts, /^\d+$/);

  const auto = api.commonParams();
  assert.match(auto.cuid, /^\d{13}\d{7}ae02b$/);
  assert.equal(auto.userId, '');
});

test('headers có signature và token khi login', () => {
  const params = api.commonParams('7', 'c');
  const h = api.headers(params, 'TOKEN');
  assert.equal(h['x-signature'], api.sign(params));
  assert.equal(h.authorization, 'Bearer TOKEN');
  assert.equal(h.clientType, 'h5');
  assert.equal(h['tenant-id'], '');
});
