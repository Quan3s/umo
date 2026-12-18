import test from 'node:test';
import assert from 'node:assert/strict';
import { InboxKittenBox, MailTmBox } from '../src/mailbox.mjs';
import { buildRecord } from '../src/claim.mjs';
import { UmoPool } from '../src/db.mjs';

test('InboxKittenBox tạo địa chỉ từ local + domain', () => {
  const box = new InboxKittenBox({ apiBase: 'https://x', domain: 'inboxkitten.com', local: 'abc' });
  assert.equal(box.provider, 'inboxkitten');
  assert.equal(box.address, 'abc@inboxkitten.com');
});

test('MailTmBox giữ address/token', () => {
  const box = new MailTmBox({ apiBase: 'https://x', address: 'a@b.c', token: 't' });
  assert.equal(box.provider, 'mailtm');
  assert.equal(box.address, 'a@b.c');
});

test('buildRecord chuẩn hoá instance', () => {
  const rec = buildRecord({
    email: 'e', userId: 'u', token: 't',
    inst: { instanceId: 5, instanceCode: 'C', spuName: 'S', expTime: Date.UTC(2026, 0, 1) },
  });
  assert.equal(rec.instanceId, '5');
  assert.equal(rec.instanceCode, 'C');
  assert.equal(rec.spuName, 'S');
  assert.equal(rec.expiresAt, new Date(Date.UTC(2026, 0, 1)).toISOString());

  const empty = buildRecord({ email: 'e', userId: 'u', token: 't' });
  assert.equal(empty.instanceId, null);
  assert.equal(empty.expiresAt, null);
});

test('UmoPool validate tên bảng mà không cần kết nối DB', async () => {
  const pool = new UmoPool({ connectionString: 'postgres://u:p@127.0.0.1:1/x', table: 'umo_pool' });
  assert.equal(pool.table, 'umo_pool');
  assert.throws(() => new UmoPool({ connectionString: 'postgres://u:p@127.0.0.1:1/x', table: 'x; DROP TABLE y' }), /tên bảng không hợp lệ/);
  assert.throws(() => new UmoPool({}), /cần connectionString/);
  await pool.close();
});
