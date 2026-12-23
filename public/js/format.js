// Number / date formatting helpers. Ratios are fractions (0.12 = 12%).

const MINUS = '−';
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const group = (x, d) => Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

export const pct = (x, d = 1) => (isNum(x) ? `${x < 0 ? MINUS : ''}${group(x * 100, d)}%` : '—');
export const signedPct = (x, d = 1) => (isNum(x) ? `${x > 0 ? '+' : x < 0 ? MINUS : ''}${group(x * 100, d)}%` : '—');
export const signedPts = (x, d = 1) => (isNum(x) ? `${x > 0 ? '+' : x < 0 ? MINUS : ''}${group(x * 100, d)} pts` : '—');
export const tone = (x) => (!isNum(x) || x === 0 ? '' : x > 0 ? 'pos' : 'neg');

function currencyFormat(currency, options) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', ...options });
  } catch {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', ...options });
  }
}

const withMinus = (s) => s.replace(/^-/, MINUS);

export function money(x, currency, digits) {
  const opts = digits != null ? { minimumFractionDigits: digits, maximumFractionDigits: digits } : {};
  return isNum(x) ? withMinus(currencyFormat(currency, opts).format(x)) : '—';
}

export function compactMoney(x, currency) {
  return isNum(x) ? withMinus(currencyFormat(currency, { notation: 'compact', maximumFractionDigits: 2 }).format(x)) : '—';
}

export function compactNum(x) {
  return isNum(x) ? withMinus(new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(x)) : '—';
}

export function ratio(x, suffix = 'x', digits = 2) {
  return isNum(x) ? `${x < 0 ? MINUS : ''}${group(x, digits)}${suffix}` : '—';
}

export function unixDate(sec) {
  if (!isNum(sec)) return '—';
  return new Date(sec * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-09" -> "Sep 2026" */
export function monthYear(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(ym ?? '');
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '—';
}
/** "2026-09" -> "Sep ’26" (chart axis) */
export function shortMonthYear(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(ym ?? '');
  return m ? `${MONTHS[Number(m[2]) - 1]} ’${m[1].slice(2)}` : '';
}
