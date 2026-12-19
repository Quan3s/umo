/** Claim UMOCloud: tạo account mới (mail OTP + captcha) hoặc nhận instance cho account có sẵn. */
import fs from 'node:fs';
import { CloudflareMailbox, InboxKittenBox, MailTmBox } from './mailbox.mjs';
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

/** mail.tm -> mail.gw (cùng API) khi provider đầu bị từ chối. */
async function createFallbackMailbox(cfg) {
  const bases = [cfg.mailtmApiBase, 'https://api.mail.gw'].filter(Boolean);
  let lastErr;
  for (const apiBase of bases) {
    try {
      return await MailTmBox.create({ apiBase, otpPattern: cfg.otpPattern });
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

/** Danh sách mailbox theo thứ tự ưu tiên: cloudflare (nếu cấu hình) -> inboxkitten -> mail.tm. */
function mailboxProviders(cfg, log) {
  const list = [];
  if (cfg.cloudflareDomain) {
    list.push({
      name: 'cloudflare',
      create: () => CloudflareMailbox.create({
        domain: cfg.cloudflareDomain,
        wsUrl: cfg.cloudflareWsUrl,
        mailFiles: cfg.cloudflareMailFiles,
        otpPattern: cfg.otpPattern,
        log,
      }),
    });
  }
  if (cfg.inboxkittenDomain) {
    list.push({
      name: 'inboxkitten',
      create: async () => new InboxKittenBox({
        apiBase: cfg.inboxkittenApiBase,
        domain: cfg.inboxkittenDomain,
        local: randomLocal(),
        otpPattern: cfg.otpPattern,
      }),
    });
  }
  list.push({ name: 'mailtm', create: () => createFallbackMailbox(cfg) });
  return list;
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
    let box = null;
    let known = new Set();
    let sent = 'fail';
    const providers = mailboxProviders(mailboxCfg, log);

    for (const provider of providers) {
      try {
        box = await provider.create();
      } catch (e) {
        log(`[${index}] ↻ ${provider.name} tạo mailbox lỗi: ${e.message}`);
        continue;
      }
      known = box.knownKeys ? await box.knownKeys() : new Set();
      log(`[${index}] ${box.address} (${provider.name})`);
      sent = await api.sendCode(box.address);
      if (sent === 'ok') break;

      log(`[${index}] ↻ ${provider.name} lỗi (${sent}), thử provider khác...`);
      box.close?.();
      box = null;
    }
    if (!box || sent !== 'ok') throw new Error('send-code failed');

    const otp = await box.waitOtp(known, otpTimeoutMs);
    box.close?.();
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
