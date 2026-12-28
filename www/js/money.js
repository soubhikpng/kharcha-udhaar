/**
 * Exact integer-paise money utilities (INR ₹ default).
 * Never uses floating-point arithmetic for stored sums or balances.
 */

export const CATEGORIES = [
  { id: 'chai', label: 'Chai', color: '#2dd4bf' },
  { id: 'auto', label: 'Auto', color: '#38bdf8' },
  { id: 'rashan', label: 'Rashan', color: '#10b981' },
  { id: 'food', label: 'Food', color: '#f59e0b' },
  { id: 'bills', label: 'Bills', color: '#a78bfa' },
  { id: 'other', label: 'Other', color: '#94a3b8' },
];

export const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

/**
 * Parse a decimal rupee input string into exact integer paise.
 * Returns null if invalid or <= 0.
 * Example: "123.4" -> 12340, "50" -> 5000, "0.99" -> 99
 */
export function parseRupeesToPaise(input) {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  const cleaned = String(input).trim().replace(/,/g, '').replace(/₹/g, '');
  if (!cleaned) return null;
  const match = cleaned.match(/^(\d+)(?:\.(\d{0,2}))?$/);
  if (!match) return null;
  const rupees = parseInt(match[1], 10);
  const paiseStr = (match[2] || '').padEnd(2, '0');
  const paise = parseInt(paiseStr, 10);
  if (!Number.isSafeInteger(rupees) || !Number.isSafeInteger(paise)) return null;
  const total = rupees * 100 + paise;
  if (total <= 0 || !Number.isSafeInteger(total)) return null;
  return total;
}

/**
 * Format integer paise using Indian numbering system (12,34,567.89).
 * Omits .00 when exact rupees unless alwaysShowDecimals is true.
 */
export function formatPaise(paise, opts = {}) {
  const { showSign = false, alwaysDecimals = false, symbol = '₹' } = opts;
  const safe = Number.isFinite(paise) ? Math.trunc(paise) : 0;
  const isNeg = safe < 0;
  const abs = Math.abs(safe);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;

  const rStr = formatIndianInteger(rupees);
  const decStr = alwaysDecimals || rem !== 0 ? '.' + String(rem).padStart(2, '0') : '';
  const sign = isNeg ? '−' : (showSign && safe > 0 ? '+' : '');
  return `${sign}${symbol}${rStr}${decStr}`;
}

/**
 * Plain decimal string for CSV exports (exact, no locale commas).
 */
export function paiseToDecimalString(paise) {
  const safe = Number.isFinite(paise) ? Math.trunc(paise) : 0;
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function formatIndianInteger(num) {
  const s = String(Math.abs(Math.trunc(num)));
  if (s.length <= 3) return s;
  const lastThree = s.slice(-3);
  const rest = s.slice(0, -3);
  return rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + lastThree;
}

/** Date helpers (local timezone, YYYY-MM-DD & YYYY-MM) */
export function todayISO() {
  const d = new Date();
  return formatDateISO(d);
}

export function currentMonthISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatDateISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
}

export function formatDayLabel(isoDate) {
  const today = todayISO();
  if (isoDate === today) return 'Today';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  const diffDays = Math.round((t.getTime() - dt.getTime()) / 86400000);
  if (diffDays === 1) return 'Yesterday';
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: y !== t.getFullYear() ? 'numeric' : undefined });
}

export function genId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
