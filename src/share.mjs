/** Share instance UMO: tạo share code hoặc share thẳng cho account nhận. */
import { parseAccount } from './util.mjs';

/** Chuẩn hoá instanceIds: array hoặc chuỗi "1,2,3". */
export function normalizeInstanceIds(ids) {
  const arr = Array.isArray(ids) ? ids : String(ids ?? '').split(',');
  return [...new Set(arr.filter((v) => v !== null && v !== undefined).map((v) => String(v).trim()).filter(Boolean))];
}

/** Payload giống app UMO gửi cho code-share/account-share (shareInterval = giây). */
export function buildSharePayload({ instanceIds, hours = 0, receiverAccount = '' } = {}) {
  const ids = normalizeInstanceIds(instanceIds);
  if (!ids.length) throw new Error('cần ít nhất 1 instanceId');
  const h = Number(hours) || 0;
  return {
    instanceIds: ids.join(','),
    ...(receiverAccount ? { beShareAcctNo: String(receiverAccount) } : {}),
    shareInterval: h > 0 ? String(Math.round(h * 3600)) : '',
    durationType: h > 0 ? 'CUSTOM' : 'REMAINING',
  };
}

/** Instance của account (dùng khi caller không truyền instanceIds). */
export async function listInstanceIds(api, account) {
  const parsed = typeof account === 'string' ? parseAccount(account) : account;
  if (!parsed) throw new Error('account phải là email|userId|token');
  const page = await api.subscribePage(parsed.token, parsed.userId);
  return ((page.json?.data?.list) || []).map((i) => String(i.instanceId)).filter(Boolean);
}

/**
 * Share máy cho account khác (receiverAccount) hoặc tạo share code.
 * hours = 0 -> share hết thời gian còn lại của máy.
 */
export async function shareAccount({ api, account, instanceIds, hours = 0, receiverAccount = '', log = console.log }) {
  const parsed = typeof account === 'string' ? parseAccount(account) : account;
  if (!parsed) throw new Error('account phải là email|userId|token');

  let ids = normalizeInstanceIds(instanceIds);
  if (!ids.length) ids = await listInstanceIds(api, parsed);
  if (!ids.length) throw new Error('account không có instance nào để share');

  const payload = buildSharePayload({ instanceIds: ids, hours, receiverAccount });
  const res = receiverAccount
    ? await api.accountShare(parsed.token, parsed.userId, payload)
    : await api.codeShare(parsed.token, parsed.userId, payload);

  const data = res.json?.data || {};
  const shares = (data.successList || []).map((s) => ({
    instanceId: s.instanceId,
    instanceCode: s.instanceCode,
    shareCode: s.shareCode,
    shareEndTime: s.shareEndTime,
  }));
  const failList = data.failList || [];
  const ok = (res.json?.code ?? -1) === 0 && shares.length > 0;
  log(`share: ${shares.length} ok, ${failList.length} fail${receiverAccount ? ` -> ${receiverAccount}` : ''}`);
  return { ok, shares, failList, raw: res.json ?? res.raw };
}
