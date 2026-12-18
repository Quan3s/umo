/** Helpers dùng chung: encode kiểu Java, parse account, OTP, tên bảng SQL. */
import crypto from 'node:crypto';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** URL-encode giống objectToQueryString của app UMO (space -> +, giữ kiểu Java). */
export function jenc(v) {
  return encodeURIComponent(String(v))
    .replace(/%20/g, '+')
    .replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** "email|userId|token" (hoặc object) -> { email, userId, token }. */
export function parseAccount(input) {
  if (!input) return null;
  if (typeof input === 'object') {
    const email = String(input.email || '').trim();
    const userId = String(input.userId ?? input.user_id ?? '').trim();
    const token = String(input.token || '').trim();
    return email && token ? { email, userId, token } : null;
  }
  const parts = String(input).split('|').map((s) => s.trim());
  if (parts.length < 3 || !parts[0] || !parts[2]) return null;
  return { email: parts[0], userId: parts[1], token: parts[2] };
}

/** Dòng lưu file/pool: email|userId|token[|instanceCode|spuName|expiresAt]. */
export function formatAccountLine(rec) {
  const base = [rec.email, rec.userId, rec.token];
  if (rec.instanceCode || rec.spuName || rec.expiresAt) {
    base.push(rec.instanceCode || '', rec.spuName || '', rec.expiresAt || '');
  }
  return base.join('|');
}

/** Đọc số nguyên có kẹp min/max, fallback khi không hợp lệ. */
export function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** Chặn SQL injection cho tên bảng (không truyền tên bảng qua tham số được). */
export function assertIdentifier(name, fallback = 'umo_pool') {
  const v = String(name || fallback);
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(v)) throw new Error(`tên bảng không hợp lệ: ${v}`);
  return v;
}

/** Lấy OTP trong text/HTML mail bằng pattern (mặc định 6 chữ số). */
export function extractOtp(text, pattern = /\b(\d{6})\b/) {
  const m = String(text || '').match(pattern);
  return m ? m[1] : null;
}

/** Local-part ngẫu nhiên cho inboxkitten. */
export function randomLocal(prefix = 'umo') {
  return prefix + crypto.randomBytes(5).toString('hex');
}
