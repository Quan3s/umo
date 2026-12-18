/** Ring buffer log để dashboard xem lại các dòng gần nhất. */

const MAX_LINES = 800;
const lines = [];
let installed = false;

function formatArg(arg) {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

function push(level, args) {
  lines.push({ ts: new Date().toISOString(), level, text: args.map(formatArg).join(' ') });
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}

/** Bọc console.log/warn/error để mọi module tự động đẩy log vào buffer. */
export function install() {
  if (installed) return;
  installed = true;
  const original = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };
  console.log = (...args) => { push('log', args); original.log(...args); };
  console.warn = (...args) => { push('warn', args); original.warn(...args); };
  console.error = (...args) => { push('error', args); original.error(...args); };
}

export function tail(count = 200) {
  const n = Math.max(1, Math.min(MAX_LINES, Number(count) || 200));
  return lines.slice(-n);
}

export function clear() {
  lines.length = 0;
}

export { MAX_LINES };
