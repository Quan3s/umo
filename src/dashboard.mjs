/** Dashboard 1 trang: trạng thái pool + log gần đây, không phụ thuộc CDN. */
export function renderDashboard() {
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>UMO Pool Dashboard</title>
<style>
  :root { color-scheme: dark; --bg:#0b1020; --card:#151d33; --line:#26324d; --text:#e8edf7; --muted:#93a1bd; --ok:#3ddc97; --warn:#ffb84d; --err:#ff6b6b; --accent:#6c8cff; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }
  header { padding:18px 22px; border-bottom:1px solid var(--line); display:flex; gap:14px; align-items:center; flex-wrap:wrap; }
  h1 { font-size:18px; margin:0; font-weight:650; letter-spacing:.2px; }
  .badge { border:1px solid var(--line); border-radius:999px; padding:3px 10px; color:var(--muted); font-size:12px; }
  .badge.ok { color:var(--ok); border-color:#245d46; }
  .spacer { flex:1; }
  label { color:var(--muted); font-size:12px; }
  input[type=password], input[type=number] { background:#0e1528; border:1px solid var(--line); color:var(--text); border-radius:8px; padding:8px 10px; }
  input[type=password] { width:210px; }
  input[type=number] { width:70px; }
  button { background:var(--accent); color:#fff; border:0; border-radius:8px; padding:9px 14px; font-weight:600; cursor:pointer; }
  button.secondary { background:#222d47; }
  main { padding:20px 22px; max-width:1200px; margin:0 auto; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:14px; margin-bottom:18px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px 16px; }
  .card h2 { margin:0 0 10px; font-size:13px; color:var(--muted); font-weight:600; text-transform:uppercase; letter-spacing:.6px; }
  .kv { display:flex; justify-content:space-between; gap:12px; padding:3px 0; }
  .kv span:first-child { color:var(--muted); }
  .kv b { font-variant-numeric:tabular-nums; }
  .logs-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; }
  pre { background:#080d1a; border:1px solid var(--line); border-radius:10px; padding:12px; max-height:460px; overflow:auto; white-space:pre-wrap; word-break:break-word; font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace; }
  .errline { color:var(--err); }
  .warnline { color:var(--warn); }
</style>
</head>
<body>
<header>
  <h1>UMO Pool Dashboard</h1>
  <span id="healthBadge" class="badge">--</span>
  <div class="spacer"></div>
  <label for="apiKey">API key</label>
  <input id="apiKey" type="password" autocomplete="off" placeholder="x-api-key">
  <button id="refreshBtn" class="secondary">Refresh</button>
</header>
<main>
  <div class="grid">
    <div class="card"><h2>Pool</h2><div id="poolBox">--</div></div>
    <div class="card"><h2>Server</h2><div id="serverBox">--</div></div>
    <div class="card"><h2>Config</h2><div id="configBox">--</div></div>
  </div>
  <div class="card">
    <div class="logs-head">
      <h2 style="margin:0">Log gần đây</h2>
      <div><label for="logLines">Số dòng </label><input id="logLines" type="number" min="20" max="800" value="150"></div>
    </div>
    <pre id="logs">(chưa có log)</pre>
  </div>
</main>
<script>
  const $ = (id) => document.getElementById(id);
  const keyInput = $('apiKey');
  const key = new URLSearchParams(location.search).get('apikey') || localStorage.getItem('umoApiKey') || '';
  keyInput.value = key;
  keyInput.addEventListener('change', () => localStorage.setItem('umoApiKey', keyInput.value.trim()));
  const apiKey = () => keyInput.value.trim();

  const kv = (label, value, cls) => '<div class="kv"><span>' + label + '</span><b' + (cls ? ' class="' + cls + '"' : '') + '>' + value + '</b></div>';
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  async function refresh() {
    try {
      const health = await (await fetch('/health')).json();
      $('healthBadge').textContent = health.ok ? 'online' : 'lỗi';
      $('healthBadge').className = 'badge ' + (health.ok ? 'ok' : '');
      const p = health.pool || {};
      $('poolBox').innerHTML = kv('ready', p.ready ?? 0) + kv('taken', p.taken ?? 0) + kv('expired', p.expired ?? 0) + kv('total', p.total ?? 0);
      $('serverBox').innerHTML = kv('uptime', Math.round(health.uptime || 0) + 's') + kv('proxy', health.proxy ? 'bật' : 'tắt') + kv('version', esc(health.version || '--'));
      $('configBox').innerHTML = kv('db', health.db ? 'bật' : 'tắt') + kv('table', esc(health.table || '--'));
    } catch (e) {
      $('healthBadge').textContent = 'offline';
    }
    if (!apiKey()) { $('logs').textContent = '(nhập API key để xem log)'; return; }
    try {
      const lines = await (await fetch('/logs?lines=' + encodeURIComponent($('logLines').value), { headers: { 'x-api-key': apiKey() } })).json();
      $('logs').innerHTML = (lines.logs || []).map((l) => {
        const cls = l.level === 'error' ? 'errline' : l.level === 'warn' ? 'warnline' : '';
        return '<span class="' + cls + '">' + esc(l.ts.slice(11, 19)) + ' ' + esc(l.text) + '</span>';
      }).join('\\n') || '(trống)';
    } catch (e) {
      $('logs').textContent = 'không tải được log: ' + e.message;
    }
  }
  $('refreshBtn').addEventListener('click', refresh);
  refresh();
  setInterval(refresh, 15000);
</script>
</body>
</html>`;
}
