import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CloudflareMailbox, InboxKittenBox, MailTmBox } from '../src/mailbox.mjs';
import { buildRecord } from '../src/claim.mjs';
import { UmoPool } from '../src/db.mjs';

test('InboxKittenBox tạo địa chỉ từ local + domain', () => {
  const box = new InboxKittenBox({ apiBase: 'https://x', domain: 'inboxkitten.com', local: 'abc' });
  assert.equal(box.provider, 'inboxkitten');
  assert.equal(box.address, 'abc@inboxkitten.com');
});

test('CloudflareMailbox đọc OTP mới từ file jsonl, bỏ mail cũ/địa chỉ khác', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'umo-cfmail-'));
  const file = path.join(dir, 'mails.jsonl');
  const oldMail = { to: 'bmhabc123@mail.example', subject: 'old', raw: 'code 111111', received_at: 1 };
  fs.writeFileSync(file, JSON.stringify(oldMail) + '\n');

  const box = new CloudflareMailbox({
    domain: 'mail.example',
    local: 'bmhabc123',
    mailFiles: [file],
    otpPattern: '\\b(\\d{6})\\b',
  });
  assert.equal(box.provider, 'cloudflare');
  assert.equal(box.address, 'bmhabc123@mail.example');

  const known = await box.knownKeys();
  fs.appendFileSync(file, JSON.stringify({ to: 'other@mail.example', subject: 'x', raw: 'code 222222' }) + '\n');
  fs.appendFileSync(file, JSON.stringify({ to: 'bmhabc123@mail.example', subject: 'new', raw: 'Your code is 333333' }) + '\n');

  assert.equal(await box.waitOtp(known, 1000), '333333');
  box.close();
  fs.rmSync(dir, { recursive: true, force: true });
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
