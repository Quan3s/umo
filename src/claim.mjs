/** Claim UMOCloud: tạo account mới (mail OTP + captcha) hoặc nhận instance cho account có sẵn. */
import fs from 'node:fs';
import { InboxKittenBox, MailTmBox } from './mailbox.mjs';
import { formatAccountLine, parseAccount, randomLocal } from './util.mjs';

/** Chuẩn hoá account + instance thành record lưu pool/file. */
export function buildRecord({ email, userId, token, inst = null, receive = null }) {
  return {
    email,
    userId,
    token,
    instanceId: inst ? String(inst.instanceId) : null,
    instanceCode: inst?.instanceCode || null,
    spuName: inst?.spuName || null,
    expiresAt: inst?.expTime ? new Date(inst.expTime).toISOString() : null,
    receive,
  };
}

export function createClaimer({ config, api, pool = null, outFile = '', log = console.log } = {}) {
  const mailboxCfg = config.mailbox || {};
  const otpTimeoutMs = Number(mailboxCfg.otpTimeoutMs || 180000);

  function persist(rec) {
    if (!outFile) return;
    fs.appendFileSync(outFile, formatAccountLine(rec) + '\n');
  }

  async function readInstance(token, userId) {
    try {
      const page = await api.subscribePage(token, userId);
      return (page.json?.data?.list || [])[0] || null;
    } catch {
      return null; // instance vừa claim có thể chưa kịp hiện trong list
    }
  }

  async function savePool(rec) {
    if (pool) await pool.save(rec);
  }

  /** Đăng ký + login + claim trial 1 account mới. */
  async function claimOne(index = 1) {
    let box = new InboxKittenBox({
      apiBase: mailboxCfg.inboxkittenApiBase,
      domain: mailboxCfg.inboxkittenDomain,
      local: randomLocal(),
      otpPattern: mailboxCfg.otpPattern,
    });
    let known = await box.knownKeys();
    log(`[${index}] ${box.address}`);

    let sent = await api.sendCode(box.address);
    if (sent !== 'ok') {
      log(`[${index}] ↻ inboxkitten lỗi (${sent}), chuyển mail.tm...`);
      box = await MailTmBox.create({ apiBase: mailboxCfg.mailtmApiBase, otpPattern: mailboxCfg.otpPattern });
      known = new Set();
      log(`[${index}] ${box.address}`);
      sent = await api.sendCode(box.address);
    }
    if (sent !== 'ok') throw new Error('send-code failed');

    const otp = await box.waitOtp(known, otpTimeoutMs);
    if (!otp) throw new Error('OTP timeout');
    log(`[${index}] OTP ${otp}`);

    const auth = await api.login(box.address, otp);
    if (!auth?.token) throw new Error('login failed');
    const userId = String(auth.userId || '');

    const recv = await api.receiveInstance(auth.token, userId);
    const inst = await readInstance(auth.token, userId);
    const rec = buildRecord({ email: box.address, userId, token: auth.token, inst, receive: recv.json });

    persist(rec);
    await savePool(rec);
    log(
      `[${index}] ✅ ${rec.email} userId=${userId} ` +
      (inst ? `máy ${inst.instanceCode} (${inst.spuName})` : 'no instance') +
      (pool ? ' -> pool' : ''),
    );
    return rec;
  }

  /** Dùng account có sẵn (email|userId|token) để nhận instance trial, không tạo account mới. */
  async function claimExisting(account) {
    const parsed = parseAccount(account);
    if (!parsed) throw new Error('account phải là email|userId|token');

    const recv = await api.receiveInstance(parsed.token, parsed.userId);
    const inst = await readInstance(parsed.token, parsed.userId);
    const rec = buildRecord({ ...parsed, inst, receive: recv.json });

    await savePool(rec);
    log(`✅ existing ${rec.email} ${inst ? `máy ${inst.instanceCode} (${inst.spuName})` : 'no instance'}`);
    return rec;
  }

  return { claimOne, claimExisting };
}
