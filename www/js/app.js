/**
 * Kharcha & Udhaar — Offline-First Mobile PWA Controller
 * Exact integer-paise arithmetic, IndexedDB persistence, zero external deps.
 */

import { db } from './db.js';
import {
  CATEGORIES,
  CATEGORY_MAP,
  currentMonthISO,
  escapeHTML,
  formatDayLabel,
  formatMonthLabel,
  formatPaise,
  genId,
  parseRupeesToPaise,
  shiftMonth,
  todayISO,
} from './money.js';
import { icon } from './icons.js';
import {
  MAX_IMPORT_BYTES,
  backupFilename,
  buildCSV,
  shareOrDownloadFile,
  validateBackupJSON,
} from './export.js';
import {
  INTERVAL_OPTIONS,
  bindNativeNotificationTap,
  buildUdhaarReminderPayload,
  checkAndSendDueReminder,
  displayLocalNotification,
  getPermissionState,
  getReminderSettings,
  isNativeCapacitor,
  playCoinChime,
  refreshPermissionState,
  registerPeriodicSync,
  requestAndEnableReminders,
  saveReminderSettings,
  syncNativeSchedule,
} from './notifications.js';

const PAGE_SIZE = 30;
const TITLES = {
  kharcha: 'Kharcha',
  udhaar: 'Udhaar',
  summary: 'Summary',
  vault: 'Vault',
};

const state = {
  tab: 'kharcha',
  month: currentMonthISO(),
  expenses: [],
  people: [],
  udhaar: [],
  // Kharcha filters
  filterCat: 'all',
  searchQuery: '',
  renderLimit: PAGE_SIZE,
  lastCategory: 'chai',
  theme: 'dark',
  // Sheet / keypad state
  sheetOpen: false,
  sheetKind: null,
  amountStr: '',
  selectedCat: 'chai',
  udhaarDir: 'diya',
  deferredInstallPrompt: null,
  toastTimer: null,
  clearStep: 0,
  isSaving: false,
  searchTimer: null,
};

const $ = (id) => document.getElementById(id);

/* ============================================================
   Theme Engine (Dark / Light)
   ============================================================ */

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  state.theme = next;
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem('kharcha_theme', next);
  } catch {}
  const metaColor = document.querySelector('meta[name="theme-color"]');
  if (metaColor) metaColor.setAttribute('content', next === 'light' ? '#f5f8f7' : '#070a0b');
  const toggleBtn = $('btn-theme-toggle');
  if (toggleBtn) {
    toggleBtn.innerHTML = icon(next === 'light' ? 'moon' : 'sun', 17);
    toggleBtn.setAttribute('aria-label', next === 'light' ? 'Switch to dark theme' : 'Switch to light theme');
    toggleBtn.setAttribute('title', next === 'light' ? 'Dark theme' : 'Light theme');
  }
}

function toggleTheme() {
  applyTheme(state.theme === 'light' ? 'dark' : 'light');
  if (state.tab === 'vault') renderVault();
}

/* ============================================================
   Error Boundary & Toast
   ============================================================ */

function showFatalError(msg) {
  const el = $('error-boundary');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
}

function toast(msg, type = 'default') {
  const region = $('toast-region');
  if (!region) return;
  region.innerHTML = '';
  const el = document.createElement('div');
  el.className = `toast ${type !== 'default' ? `toast-${type}` : ''}`;
  el.textContent = msg;
  region.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 240);
  }, 2400);
}

window.addEventListener('error', (e) => {
  if (e?.message) showFatalError(`Unexpected error: ${e.message}. Your saved data in IndexedDB is safe.`);
});
window.addEventListener('unhandledrejection', (e) => {
  const reason = e?.reason?.message || 'Storage or action error';
  toast(reason, 'error');
});

/* ============================================================
   Derived Calculations (100% integer paise)
   ============================================================ */

function getMonthExpenses(ym = state.month) {
  return state.expenses.filter((e) => e.month === ym);
}

function getMonthUdhaar(ym = state.month) {
  return state.udhaar.filter((u) => u.month === ym);
}

/**
 * Positive balance = Lena hai (they owe you)
 * Negative balance = Dena hai (you owe them)
 * Zero = Settled
 */
function computePersonBalances() {
  const balances = new Map();
  const counts = new Map();
  const lastActivity = new Map();

  for (const p of state.people) {
    balances.set(p.id, 0);
    counts.set(p.id, 0);
    lastActivity.set(p.id, p.createdAt || 0);
  }

  for (const u of state.udhaar) {
    const prev = balances.get(u.personId) || 0;
    const delta = u.direction === 'diya' ? u.amountPaise : -u.amountPaise;
    balances.set(u.personId, prev + delta);
    counts.set(u.personId, (counts.get(u.personId) || 0) + 1);
    const ts = u.createdAt || 0;
    if (ts > (lastActivity.get(u.personId) || 0)) {
      lastActivity.set(u.personId, ts);
    }
  }

  return state.people
    .map((p) => ({
      ...p,
      balancePaise: balances.get(p.id) || 0,
      entryCount: counts.get(p.id) || 0,
      lastTs: lastActivity.get(p.id) || 0,
    }))
    .sort((a, b) => {
      // Pending balances first, then most recently active
      const aOpen = a.balancePaise !== 0 ? 1 : 0;
      const bOpen = b.balancePaise !== 0 ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      return b.lastTs - a.lastTs;
    });
}

function defaultDateForActiveMonth() {
  const today = todayISO();
  return today.startsWith(state.month) ? today : `${state.month}-01`;
}

/* ============================================================
   Render Engine
   ============================================================ */

async function reloadData() {
  const [expenses, people, udhaar] = await Promise.all([
    db.getAllExpenses(),
    db.getAllPeople(),
    db.getAllUdhaar(),
  ]);
  state.expenses = expenses;
  state.people = people;
  state.udhaar = udhaar;
  renderActiveScreen();
  // Keep native Android OS alarms synced with latest exact Udhaar balances
  if (isNativeCapacitor()) {
    syncNativeSchedule(people, udhaar).catch(() => {});
  }
}

function updateHeaderAndNav() {
  $('screen-title').textContent = TITLES[state.tab];
  $('month-label').textContent = formatMonthLabel(state.month);

  // Theme toggle in header
  const themeBtn = $('btn-theme-toggle');
  if (themeBtn) themeBtn.addEventListener('click', toggleTheme);

  // Month switcher is most relevant on Kharcha & Summary
  const showMonth = state.tab === 'kharcha' || state.tab === 'summary';
  $('month-switcher').style.visibility = showMonth ? 'visible' : 'hidden';

  // FAB visible on Kharcha & Udhaar
  const fab = $('fab-add');
  if (state.tab === 'kharcha' || state.tab === 'udhaar') {
    fab.classList.remove('hidden-fab');
    fab.setAttribute('aria-label', state.tab === 'kharcha' ? 'Add expense' : 'Add udhaar entry');
  } else {
    fab.classList.add('hidden-fab');
  }

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    const active = btn.dataset.tab === state.tab;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  ['kharcha', 'udhaar', 'summary', 'vault'].forEach((id) => {
    const sec = $(`screen-${id}`);
    const active = id === state.tab;
    sec.hidden = !active;
    sec.classList.toggle('active', active);
  });
}

function renderActiveScreen() {
  updateHeaderAndNav();
  if (state.tab === 'kharcha') renderKharcha();
  else if (state.tab === 'udhaar') renderUdhaar();
  else if (state.tab === 'summary') renderSummary();
  else if (state.tab === 'vault') renderVault();
}

/* ---------- 1. Kharcha Screen ---------- */

function renderKharcha() {
  const sec = $('screen-kharcha');
  const monthItems = getMonthExpenses();
  const totalPaise = monthItems.reduce((sum, e) => sum + e.amountPaise, 0);

  // Calculate daily average cleanly
  const today = todayISO();
  let daysElapsed = 1;
  if (state.month === today.slice(0, 7)) {
    daysElapsed = Math.max(1, parseInt(today.slice(8, 10), 10));
  } else {
    const [y, m] = state.month.split('-').map(Number);
    daysElapsed = new Date(y, m, 0).getDate();
  }
  const avgPaise = Math.round(totalPaise / daysElapsed);

  // Filter items
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = monthItems.filter((e) => {
    if (state.filterCat !== 'all' && e.category !== state.filterCat) return false;
    if (q) {
      const catLabel = (CATEGORY_MAP[e.category]?.label || '').toLowerCase();
      const note = (e.note || '').toLowerCase();
      if (!note.includes(q) && !catLabel.includes(q)) return false;
    }
    return true;
  });

  const visible = filtered.slice(0, state.renderLimit);
  const remaining = filtered.length - visible.length;

  // Group visible entries by date
  const groups = [];
  let lastDate = null;
  for (const e of visible) {
    if (e.date !== lastDate) {
      groups.push({ date: e.date, items: [], sum: 0 });
      lastDate = e.date;
    }
    const g = groups[groups.length - 1];
    g.items.push(e);
    g.sum += e.amountPaise;
  }

  const chipsHTML = [
    `<button type="button" class="chip ${state.filterCat === 'all' ? 'active' : ''}" data-filter-cat="all">All</button>`,
    ...CATEGORIES.map(
      (c) => `<button type="button" class="chip ${state.filterCat === c.id ? 'active' : ''}" data-filter-cat="${c.id}">${icon(c.id, 13)} ${escapeHTML(c.label)}</button>`
    ),
  ].join('');

  let listHTML = '';
  if (monthItems.length === 0) {
    listHTML = `
      <div class="empty-state">
        <div class="empty-icon">${icon('wallet', 28)}</div>
        <h2 class="empty-title">No kharcha in ${escapeHTML(formatMonthLabel(state.month))}</h2>
        <p class="empty-desc">Tap + to log your first chai, auto, or rashan expense in 2 taps.</p>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-add-expense">${icon('plus', 16)} Add expense</button>
      </div>`;
  } else if (filtered.length === 0) {
    listHTML = `
      <div class="empty-state">
        <h2 class="empty-title">No matching entries</h2>
        <p class="empty-desc">Try clearing your search or category filter.</p>
        <button type="button" class="btn btn-sm" data-action="clear-filters">Clear filters</button>
      </div>`;
  } else {
    listHTML = groups
      .map(
        (g) => `
      <div class="list-group">
        <div class="list-group-header">
          <span>${escapeHTML(formatDayLabel(g.date))}</span>
          <span class="tabular">${formatPaise(g.sum)}</span>
        </div>
        <div class="entry-list">
          ${g.items
            .map((e) => {
              const cat = CATEGORY_MAP[e.category] || CATEGORY_MAP.other;
              const title = e.note ? escapeHTML(e.note) : escapeHTML(cat.label);
              const meta = e.note ? escapeHTML(cat.label) : escapeHTML(e.date);
              return `
                <div class="swipe-row" data-swipe-id="${escapeHTML(e.id)}" data-swipe-type="expense">
                  <div class="swipe-bg">${icon('trash', 15)} Delete</div>
                  <button type="button" class="entry-row" data-edit-expense="${escapeHTML(e.id)}">
                    <span class="entry-icon" style="color:${cat.color};background:${cat.color}1a;border-color:${cat.color}33">${icon(cat.id, 22)}</span>
                    <span class="entry-main">
                      <span class="entry-title" style="display:block">${title}</span>
                      <span class="entry-meta" style="display:block">${meta}</span>
                    </span>
                    <span class="entry-amount tabular">${formatPaise(e.amountPaise)}</span>
                  </button>
                </div>`;
            })
            .join('')}
        </div>
      </div>`
      )
      .join('');

    if (remaining > 0) {
      listHTML += `<button type="button" class="btn btn-ghost btn-block" data-action="load-more">Show ${Math.min(remaining, PAGE_SIZE)} more (${remaining} left)</button>`;
    }
  }

  sec.innerHTML = `
    <div class="summary-strip">
      <div class="strip-label">
        <span>Total spent · ${escapeHTML(formatMonthLabel(state.month))}</span>
        <span class="tabular">${monthItems.length} ${monthItems.length === 1 ? 'entry' : 'entries'}</span>
      </div>
      <div class="strip-amount tabular">${formatPaise(totalPaise)}</div>
      <div class="strip-sub">
        <span>Daily avg <strong class="tabular" style="color:var(--text-primary)">${formatPaise(avgPaise)}</strong></span>
        <span class="strip-divider"></span>
        <span>${state.filterCat === 'all' && !q ? 'All categories' : `${filtered.length} shown`}</span>
      </div>
    </div>

    <div class="search-wrap">
      ${icon('search', 16)}
      <input type="search" class="search-input" id="expense-search" placeholder="Search note or category" value="${escapeHTML(state.searchQuery)}" enterkeyhint="search" autocomplete="off" />
      ${state.searchQuery ? `<button type="button" class="search-clear" data-action="clear-search" aria-label="Clear search">${icon('x', 15)}</button>` : ''}
    </div>

    <div class="chip-row" role="tablist" aria-label="Filter by category">
      ${chipsHTML}
    </div>

    ${listHTML}
  `;

  // Debounced search input (150ms) to keep rapid typing smooth on large ledgers
  const searchEl = $('expense-search');
  if (searchEl) {
    searchEl.addEventListener('input', (ev) => {
      state.searchQuery = ev.target.value;
      state.renderLimit = PAGE_SIZE;
      const pos = ev.target.selectionStart;
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => {
        renderKharcha();
        const next = $('expense-search');
        if (next) {
          next.focus();
          try { next.setSelectionRange(pos, pos); } catch {}
        }
      }, 150);
    });
  }

  attachSwipeHandlers(sec);
}

/* ---------- 2. Udhaar Screen ---------- */

function renderUdhaar() {
  const sec = $('screen-udhaar');
  const peopleList = computePersonBalances();

  let totalLena = 0;
  let totalDena = 0;
  for (const p of peopleList) {
    if (p.balancePaise > 0) totalLena += p.balancePaise;
    else if (p.balancePaise < 0) totalDena += Math.abs(p.balancePaise);
  }
  const net = totalLena - totalDena;

  let peopleHTML = '';
  if (peopleList.length === 0) {
    peopleHTML = `
      <div class="empty-state">
        <div class="empty-icon">${icon('users', 28)}</div>
        <h2 class="empty-title">No udhaar ledger yet</h2>
        <p class="empty-desc">Track money given (Lena) or borrowed (Dena) per person. Balances calculate to the exact paisa.</p>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-add-udhaar">${icon('plus', 16)} Add udhaar</button>
      </div>`;
  } else {
    peopleHTML = `<div class="entry-list">
      ${peopleList
        .map((p) => {
          const initial = (p.name.trim()[0] || '?').toUpperCase();
          let balText = 'Settled';
          let balClass = 'text-muted';
          let statusLabel = `${p.entryCount} ${p.entryCount === 1 ? 'entry' : 'entries'}`;
          if (p.balancePaise > 0) {
            balText = `+${formatPaise(p.balancePaise)}`;
            balClass = 'text-emerald';
            statusLabel = `Lena hai · ${statusLabel}`;
          } else if (p.balancePaise < 0) {
            balText = `−${formatPaise(Math.abs(p.balancePaise))}`;
            balClass = 'text-rose';
            statusLabel = `Dena hai · ${statusLabel}`;
          } else {
            statusLabel = `Settled · ${statusLabel}`;
          }
          return `
            <button type="button" class="entry-row" data-open-person="${escapeHTML(p.id)}">
              <span class="person-avatar">${escapeHTML(initial)}</span>
              <span class="entry-main">
                <span class="entry-title" style="display:block">${escapeHTML(p.name)}</span>
                <span class="entry-meta" style="display:block">${escapeHTML(statusLabel)}</span>
              </span>
              <span class="entry-amount tabular ${balClass}">${balText}</span>
            </button>`;
        })
        .join('')}
    </div>`;
  }

  sec.innerHTML = `
    <div class="split-grid">
      <div class="split-cell">
        <div class="split-cell-label text-emerald">${icon('arrowDownLeft', 14)} Lena hai</div>
        <div class="split-cell-val tabular text-emerald">+${formatPaise(totalLena)}</div>
      </div>
      <div class="split-cell">
        <div class="split-cell-label text-rose">${icon('arrowUpRight', 14)} Dena hai</div>
        <div class="split-cell-val tabular text-rose">−${formatPaise(totalDena)}</div>
      </div>
    </div>

    <div class="card" style="padding:11px 14px;display:flex;align-items:center;justify-content:space-between;">
      <span style="font-size:13px;color:var(--text-secondary);">Net Udhaar balance</span>
      <span class="tabular" style="font-size:15px;font-weight:700;color:${net > 0 ? 'var(--accent-bright)' : net < 0 ? 'var(--danger-bright)' : 'var(--text-primary)'}">
        ${net > 0 ? `+${formatPaise(net)}` : net < 0 ? `−${formatPaise(Math.abs(net))}` : formatPaise(0)}
      </span>
    </div>

    <div class="list-group-header">
      <span>People ledger (${peopleList.length})</span>
      <span>Tap to view</span>
    </div>
    ${peopleHTML}
  `;
}

/* ---------- 3. Summary Screen ---------- */

function renderSummary() {
  const sec = $('screen-summary');
  const monthExp = getMonthExpenses();
  const monthUdh = getMonthUdhaar();

  const totalSpent = monthExp.reduce((s, e) => s + e.amountPaise, 0);
  const diyaMonth = monthUdh.filter((u) => u.direction === 'diya').reduce((s, u) => s + u.amountPaise, 0);
  const liyaMonth = monthUdh.filter((u) => u.direction === 'liya').reduce((s, u) => s + u.amountPaise, 0);

  // Category aggregation
  const catTotals = new Map();
  const catCounts = new Map();
  for (const c of CATEGORIES) {
    catTotals.set(c.id, 0);
    catCounts.set(c.id, 0);
  }
  for (const e of monthExp) {
    catTotals.set(e.category, (catTotals.get(e.category) || 0) + e.amountPaise);
    catCounts.set(e.category, (catCounts.get(e.category) || 0) + 1);
  }

  const ranked = CATEGORIES.map((c) => ({
    ...c,
    total: catTotals.get(c.id) || 0,
    count: catCounts.get(c.id) || 0,
  }))
    .filter((c) => c.total > 0)
    .sort((a, b) => b.total - a.total);

  const maxCat = ranked.length > 0 ? ranked[0].total : 1;

  // Inline SVG comparison bar (Kharcha vs Diya vs Liya)
  const overviewMax = Math.max(totalSpent, diyaMonth, liyaMonth, 1);
  const pct = (v, m) => Math.max(v > 0 ? 2 : 0, Math.round((v / m) * 100));

  let catHTML = '';
  if (ranked.length === 0) {
    catHTML = `<p class="card-muted-text">No expenses recorded in ${escapeHTML(formatMonthLabel(state.month))} yet. Add entries on the Kharcha tab to see your breakdown.</p>`;
  } else {
    catHTML = `<div class="cat-bar-list">
      ${ranked
        .map((c) => {
          const share = totalSpent > 0 ? Math.round((c.total / totalSpent) * 100) : 0;
          const barW = pct(c.total, maxCat);
          return `
            <div class="cat-bar-item">
              <div class="cat-bar-head">
                <span class="cat-bar-name">
                  <span class="cat-dot" style="background:${c.color}"></span>
                  ${escapeHTML(c.label)}
                  <span class="text-muted" style="font-size:11.5px;font-weight:400;">(${c.count})</span>
                </span>
                <span class="tabular" style="font-weight:600;">
                  ${formatPaise(c.total)}
                  <span class="text-muted" style="font-size:11.5px;font-weight:500;">${share}%</span>
                </span>
              </div>
              <svg class="cat-bar-svg" viewBox="0 0 100 6" preserveAspectRatio="none" role="img" aria-label="${escapeHTML(c.label)} ${share}%">
                <rect x="0" y="0" width="100" height="6" rx="3" fill="#1b262a" />
                <rect x="0" y="0" width="${barW}" height="6" rx="3" fill="${c.color}" />
              </svg>
            </div>`;
        })
        .join('')}
    </div>`;
  }

  const pendingPeople = computePersonBalances().filter((p) => p.balancePaise !== 0).slice(0, 5);
  const pendingHTML = pendingPeople.length
    ? pendingPeople
        .map((p) => {
          const pos = p.balancePaise > 0;
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border);">
              <span style="font-size:13.5px;color:var(--text-primary);">${escapeHTML(p.name)}</span>
              <span class="tabular ${pos ? 'text-emerald' : 'text-rose'}" style="font-size:13.5px;font-weight:600;">
                ${pos ? `+${formatPaise(p.balancePaise)}` : `−${formatPaise(Math.abs(p.balancePaise))}`}
              </span>
            </div>`;
        })
        .join('')
    : `<p class="card-muted-text">All udhaar accounts are settled.</p>`;

  sec.innerHTML = `
    <div class="card">
      <h2 class="card-title">
        <span>Kharcha vs Udhaar</span>
        <span class="text-muted" style="font-size:12px;font-weight:500;">${escapeHTML(formatMonthLabel(state.month))}</span>
      </h2>
      <div class="cat-bar-list">
        <div class="cat-bar-item">
          <div class="cat-bar-head">
            <span class="cat-bar-name">Kharcha spent</span>
            <span class="tabular" style="font-weight:700;">${formatPaise(totalSpent)}</span>
          </div>
          <svg class="cat-bar-svg" viewBox="0 0 100 6" preserveAspectRatio="none">
            <rect width="100" height="6" rx="3" fill="#1b262a" />
            <rect width="${pct(totalSpent, overviewMax)}" height="6" rx="3" fill="#2dd4bf" />
          </svg>
        </div>
        <div class="cat-bar-item">
          <div class="cat-bar-head">
            <span class="cat-bar-name">Udhaar diya (Lena)</span>
            <span class="tabular text-emerald" style="font-weight:600;">${formatPaise(diyaMonth)}</span>
          </div>
          <svg class="cat-bar-svg" viewBox="0 0 100 6" preserveAspectRatio="none">
            <rect width="100" height="6" rx="3" fill="#1b262a" />
            <rect width="${pct(diyaMonth, overviewMax)}" height="6" rx="3" fill="#10b981" />
          </svg>
        </div>
        <div class="cat-bar-item">
          <div class="cat-bar-head">
            <span class="cat-bar-name">Udhaar liya (Dena)</span>
            <span class="tabular text-rose" style="font-weight:600;">${formatPaise(liyaMonth)}</span>
          </div>
          <svg class="cat-bar-svg" viewBox="0 0 100 6" preserveAspectRatio="none">
            <rect width="100" height="6" rx="3" fill="#1b262a" />
            <rect width="${pct(liyaMonth, overviewMax)}" height="6" rx="3" fill="#f43f5e" />
          </svg>
        </div>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">
        <span>Top spending categories</span>
        <span class="tabular text-muted" style="font-size:12px;font-weight:500;">${ranked.length} active</span>
      </h2>
      ${catHTML}
    </div>

    <div class="card">
      <h2 class="card-title">
        <span>Pending udhaar balances</span>
        <span class="text-muted" style="font-size:12px;font-weight:500;">All time</span>
      </h2>
      <div style="display:flex;flex-direction:column;">
        ${pendingHTML}
      </div>
    </div>
  `;
}

/* ---------- 4. Vault / Backup Screen ---------- */

async function renderVault() {
  const sec = $('screen-vault');
  const [stats, remSettings] = await Promise.all([
    db.getStorageStats(),
    getReminderSettings(),
  ]);
  const dataKB = (stats.dataBytes / 1024).toFixed(stats.dataBytes < 10240 ? 2 : 1);
  const persistLabel = stats.persisted === true ? 'Persistent' : stats.persisted === false ? 'Browser default' : 'Local IndexedDB';

  const perm = getPermissionState();
  let permBadge = 'Not enabled';
  let permBadgeStyle = '';
  if (perm === 'granted' && remSettings.enabled) {
    permBadge = 'Active';
  } else if (perm === 'denied') {
    permBadge = 'Blocked';
    permBadgeStyle = 'background:var(--danger-soft);border-color:var(--danger-border);color:var(--danger-bright);';
  } else if (perm === 'unsupported') {
    permBadge = 'Unsupported';
    permBadgeStyle = 'background:var(--bg-surface-2);border-color:var(--border);color:var(--text-muted);';
  }

  const intervalOptsHTML = INTERVAL_OPTIONS.map(
    (o) => `<option value="${o.hours}" ${remSettings.intervalHours === o.hours ? 'selected' : ''}>${escapeHTML(o.label)}</option>`
  ).join('');

  const lastSentText = remSettings.lastSentAt
    ? `Last reminder: ${new Date(remSettings.lastSentAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
    : 'No reminder sent yet.';

  const installBtnHTML = state.deferredInstallPrompt
    ? `<button type="button" class="btn btn-primary btn-block" data-action="trigger-install">${icon('smartphone', 17)} Install Kharcha App</button>`
    : '';

  sec.innerHTML = `
    <div class="card">
      <h2 class="card-title">
        <span>Local Vault</span>
        <span class="local-badge">${icon('lock', 11)} ${persistLabel}</span>
      </h2>
      <div class="stat-grid">
        <div class="stat-box">
          <div class="stat-num tabular">${stats.expenses}</div>
          <div class="stat-lbl">Expenses</div>
        </div>
        <div class="stat-box">
          <div class="stat-num tabular">${stats.udhaar}</div>
          <div class="stat-lbl">Udhaar</div>
        </div>
        <div class="stat-box">
          <div class="stat-num tabular">${stats.people}</div>
          <div class="stat-lbl">People</div>
        </div>
      </div>
      <p class="card-muted-text" style="margin-top:10px;">
        Ledger data footprint: <strong class="tabular" style="color:var(--text-primary)">${dataKB} KB</strong>. Stored strictly inside this browser's IndexedDB. Nothing is ever uploaded.
      </p>
    </div>

    <div class="card">
      <h2 class="card-title">Appearance</h2>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
        <button type="button" class="btn btn-sm ${state.theme === 'dark' ? 'btn-primary' : ''}" data-action="set-theme-dark">${icon('moon', 15)} Dark</button>
        <button type="button" class="btn btn-sm ${state.theme === 'light' ? 'btn-primary' : ''}" data-action="set-theme-light">${icon('sun', 15)} Light</button>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">
        <span style="display:inline-flex;align-items:center;gap:6px;">${icon('bell', 15)} Udhaar Reminders</span>
        <span class="local-badge" style="${permBadgeStyle}">${permBadge}</span>
      </h2>
      <p class="card-muted-text" style="margin-bottom:10px;">
        Get local alerts for pending <strong>Lena hai</strong> and <strong>Dena hai</strong> balances. Zero server — stays on your phone.
      </p>
      <div class="action-stack">
        ${perm === 'granted' && remSettings.enabled
          ? `<button type="button" class="btn btn-block" data-action="disable-reminders">Turn off reminders</button>`
          : `<button type="button" class="btn btn-primary btn-block" data-action="enable-reminders" ${perm === 'unsupported' ? 'disabled' : ''}>${icon('bell', 16)} ${perm === 'denied' ? 'Blocked in browser settings' : 'Allow Udhaar reminders'}</button>`}

        <div style="display:grid;grid-template-columns:1fr auto;gap:8px;align-items:center;">
          <select class="field-input" id="reminder-interval" aria-label="Reminder frequency" ${perm !== 'granted' ? 'disabled' : ''}>
            ${intervalOptsHTML}
          </select>
          <button type="button" class="btn btn-sm" data-action="send-test-reminder" style="min-height:44px;white-space:nowrap;">Test now</button>
        </div>
        <button type="button" class="btn btn-sm btn-ghost btn-block" data-action="play-coin-sound">${icon('bell', 15)} Preview coin chime sound</button>
      </div>
      <p class="card-muted-text" style="margin-top:9px;font-size:12px;">
        ${escapeHTML(lastSentText)} Local reminders run when the app opens or in the background on Android Chrome (no cloud push server).
      </p>
    </div>

    <div class="card">
      <h2 class="card-title">Backup &amp; Export</h2>
      <div class="action-stack">
        <button type="button" class="btn btn-primary btn-block" data-action="export-json">${icon('download', 17)} Export JSON backup (exact restore)</button>
        <button type="button" class="btn btn-block" data-action="export-csv">${icon('share', 17)} Export CSV (spreadsheets)</button>
        <button type="button" class="btn btn-block" data-action="import-json">${icon('upload', 17)} Import JSON backup</button>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">Install on your phone</h2>
      ${installBtnHTML}
      <p class="card-muted-text" style="margin-top:${installBtnHTML ? '12px' : '0'};"><strong style="color:var(--text-primary)">Android Chrome</strong></p>
      <ol class="install-steps">
        <li>Tap the 3-dot menu in Chrome (top-right).</li>
        <li>Choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
        <li>Confirm to launch full-screen offline anytime.</li>
      </ol>
      <p class="card-muted-text" style="margin-top:10px;"><strong style="color:var(--text-primary)">iOS Safari</strong></p>
      <ol class="install-steps">
        <li>Tap the <strong>Share</strong> button at the bottom of Safari.</li>
        <li>Scroll and tap <strong>Add to Home Screen</strong>.</li>
        <li>Tap <strong>Add</strong> — works 100% offline in standalone mode.</li>
      </ol>
    </div>

    <div class="card">
      <h2 class="card-title">
        <span>Privacy &amp; Security</span>
        <span class="local-badge">v1.4.0</span>
      </h2>
      <p class="card-muted-text" style="margin-bottom:10px;">
        Strict CSP (<code style="font-size:12px;">script-src 'self'</code>), CSV formula protection, 5 MB import limit, and zero telemetry or cloud servers.
      </p>
      <button type="button" class="btn btn-sm btn-block" data-action="open-privacy">${icon('shield', 15)} View Privacy Policy &amp; Safety Info</button>
    </div>

    <div class="card" style="border-color:var(--danger-border);">
      <h2 class="card-title text-rose">Danger Zone</h2>
      <p class="card-muted-text" style="margin-bottom:10px;">Export a JSON backup first. Clearing wipes all expenses, udhaar, and people from this device.</p>
      <button type="button" class="btn btn-danger btn-block" data-action="clear-data-start">${icon('trash', 16)} Clear Local Data</button>
    </div>
  `;

  const intervalEl = $('reminder-interval');
  if (intervalEl) {
    intervalEl.addEventListener('change', async (ev) => {
      const hrs = parseInt(ev.target.value, 10) || 24;
      await saveReminderSettings({ intervalHours: hrs });
      await registerPeriodicSync(hrs);
      if (isNativeCapacitor()) {
        await syncNativeSchedule(state.people, state.udhaar);
      }
      toast('Reminder frequency updated', 'success');
    });
  }
}

/* ---------- Notification Permission Prompt Sheet ---------- */

function openNotificationPromptSheet() {
  if (getPermissionState() !== 'default') return;
  openSheet('Enable Udhaar Reminders?', `
    <div class="empty-icon" style="margin:2px auto 4px;">${icon('bell', 22)}</div>
    <p class="card-muted-text" style="text-align:center;">
      Allow local notifications so <strong>Kharcha &amp; Udhaar</strong> can remind you from time to time who owes you money and whom you need to pay.
    </p>
    <p class="card-muted-text" style="text-align:center;font-size:12px;">
      100% private &amp; local-only. You can change frequency or turn it off anytime in Vault.
    </p>
    <div class="action-stack" style="margin-top:6px;">
      <button type="button" class="btn btn-primary btn-block" id="btn-allow-notif">${icon('bell', 16)} Allow notifications</button>
      <button type="button" class="btn btn-ghost btn-block" id="btn-skip-notif">Not now</button>
    </div>
  `, { kind: 'notif' });

  $('btn-allow-notif').addEventListener('click', async () => {
    const res = await requestAndEnableReminders(24);
    closeSheet();
    if (res.ok) {
      toast('Udhaar reminders enabled', 'success');
      const payload = buildUdhaarReminderPayload(state.people, state.udhaar);
      await displayLocalNotification(payload || {
        title: 'Udhaar Reminders Active',
        body: 'You will get local reminders whenever you have pending Lena hai or Dena hai balances.',
        tag: 'kharcha-udhaar-welcome',
      });
    } else if (res.state === 'denied') {
      toast('Notification permission blocked', 'error');
    }
    if (state.tab === 'vault') renderVault();
  });

  $('btn-skip-notif').addEventListener('click', async () => {
    await saveReminderSettings({ promptDismissed: true });
    closeSheet();
  });
}

/* ============================================================
   Bottom Sheet Engine & Fast Numeric Keypad
   ============================================================ */

let sheetOnClose = null;

function openSheet(title, html, { kind = null, onClose = null } = {}) {
  state.sheetOpen = true;
  state.sheetKind = kind;
  sheetOnClose = onClose;

  $('sheet-title').textContent = title;
  $('sheet-body').innerHTML = html;

  const backdrop = $('sheet-backdrop');
  const sheet = $('sheet');
  backdrop.hidden = false;
  sheet.hidden = false;

  requestAnimationFrame(() => {
    backdrop.classList.add('open');
    sheet.classList.add('open');
  });
}

function closeSheet() {
  if (!state.sheetOpen) return;
  state.sheetOpen = false;
  state.sheetKind = null;
  state.clearStep = 0;

  const backdrop = $('sheet-backdrop');
  const sheet = $('sheet');
  backdrop.classList.remove('open');
  sheet.classList.remove('open');

  setTimeout(() => {
    if (!state.sheetOpen) {
      backdrop.hidden = true;
      sheet.hidden = true;
      $('sheet-body').innerHTML = '';
    }
  }, 260);

  if (typeof sheetOnClose === 'function') {
    const fn = sheetOnClose;
    sheetOnClose = null;
    fn();
  }
}

function updateAmountDisplay() {
  const disp = $('keypad-amount');
  if (!disp) return;
  if (!state.amountStr) {
    disp.textContent = '0';
    disp.classList.add('is-empty');
  } else {
    disp.textContent = state.amountStr;
    disp.classList.remove('is-empty');
  }
}

function keypadPress(key) {
  let s = state.amountStr;
  if (key === 'back') {
    s = s.slice(0, -1);
  } else if (key === '.') {
    if (s.includes('.')) return;
    s = s === '' ? '0.' : `${s}.`;
  } else if (/^\d$/.test(key)) {
    if (s === '0' && key === '0') return;
    if (s === '0' && key !== '.') s = key;
    else {
      const parts = s.split('.');
      if (parts[1] !== undefined && parts[1].length >= 2) return;
      if (parts[0].length >= 8) return;
      s += key;
    }
  }
  state.amountStr = s;
  updateAmountDisplay();
}

function keypadHTML() {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'];
  return `
    <div class="keypad" role="group" aria-label="Numeric keypad">
      ${keys
        .map((k) => {
          if (k === 'back') {
            return `<button type="button" class="key-btn key-muted" data-key="back" aria-label="Backspace">${icon('deleteKey', 20)}</button>`;
          }
          return `<button type="button" class="key-btn tabular" data-key="${k}">${k}</button>`;
        })
        .join('')}
    </div>`;
}

/* ---------- Add / Edit Expense Sheet ---------- */

function openExpenseSheet(existing = null) {
  state.amountStr = existing
    ? (existing.amountPaise % 100 === 0
        ? String(existing.amountPaise / 100)
        : (existing.amountPaise / 100).toFixed(2))
    : '';
  state.selectedCat = existing ? existing.category : state.lastCategory;

  const dateVal = existing ? existing.date : defaultDateForActiveMonth();
  const noteVal = existing ? existing.note || '' : '';

  const catButtons = CATEGORIES.map(
    (c) => `<button type="button" class="cat-pick ${state.selectedCat === c.id ? 'active' : ''}" data-pick-cat="${c.id}">${icon(c.id, 15)} ${escapeHTML(c.label)}</button>`
  ).join('');

  const html = `
    <div class="amount-box focused" id="amount-box">
      <span class="amount-currency">₹</span>
      <div class="amount-display tabular ${state.amountStr ? '' : 'is-empty'}" id="keypad-amount">${state.amountStr || '0'}</div>
    </div>

    <div class="cat-grid" role="group" aria-label="Category">
      ${catButtons}
    </div>

    <div class="form-row">
      <input type="text" class="field-input" id="exp-note" placeholder="Short note (optional)" maxlength="120" value="${escapeHTML(noteVal)}" enterkeyhint="done" />
      <input type="date" class="field-input tabular" id="exp-date" value="${escapeHTML(dateVal)}" aria-label="Date" />
    </div>

    <div class="form-error" id="sheet-error" role="alert"></div>

    ${keypadHTML()}

    <div style="display:flex;gap:8px;">
      ${existing ? `<button type="button" class="btn btn-danger" id="btn-delete-expense" aria-label="Delete expense">${icon('trash', 17)}</button>` : ''}
      <button type="button" class="btn btn-primary btn-block" id="btn-save-expense">${existing ? 'Update expense' : 'Save expense'}</button>
    </div>
  `;

  openSheet(existing ? 'Edit Kharcha' : 'Add Kharcha', html, { kind: 'expense' });

  $('btn-save-expense').addEventListener('click', () => saveExpense(existing));
  const delBtn = $('btn-delete-expense');
  if (delBtn && existing) {
    delBtn.addEventListener('click', async () => {
      await db.deleteExpense(existing.id);
      closeSheet();
      await reloadData();
      toast('Expense deleted');
    });
  }
}

async function saveExpense(existing) {
  if (state.isSaving) return;
  const paise = parseRupeesToPaise(state.amountStr);
  const errEl = $('sheet-error');
  if (!paise) {
    if (errEl) errEl.textContent = 'Enter a valid amount greater than ₹0.';
    return;
  }
  state.isSaving = true;
  const btn = $('btn-save-expense');
  if (btn) btn.disabled = true;
  try {
    const date = $('exp-date').value || todayISO();
    const note = ($('exp-note').value || '').trim().slice(0, 120);
    const now = Date.now();

    const record = {
      id: existing ? existing.id : genId('exp'),
      amountPaise: paise,
      category: state.selectedCat,
      note,
      date,
      month: date.slice(0, 7),
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };

    state.lastCategory = state.selectedCat;
    await db.putExpense(record);
    closeSheet();
    await reloadData();
    playCoinChime();
    toast(existing ? 'Expense updated' : `Saved ${formatPaise(paise)}`, 'success');
  } finally {
    state.isSaving = false;
  }
}

/* ---------- Add / Edit Udhaar Sheet ---------- */

function openUdhaarSheet({ personId = null, existing = null } = {}) {
  state.amountStr = existing
    ? (existing.amountPaise % 100 === 0
        ? String(existing.amountPaise / 100)
        : (existing.amountPaise / 100).toFixed(2))
    : '';
  state.udhaarDir = existing ? existing.direction : 'diya';

  const selectedPersonId = existing ? existing.personId : personId || '';
  const selectedPerson = state.people.find((p) => p.id === selectedPersonId);
  const dateVal = existing ? existing.date : defaultDateForActiveMonth();
  const noteVal = existing ? existing.note || '' : '';

  const peopleChips = state.people.length
    ? `<div class="chip-row" aria-label="Select existing person">
        ${state.people
          .map(
            (p) => `<button type="button" class="chip ${p.id === selectedPersonId ? 'active' : ''}" data-select-person="${escapeHTML(p.name)}">${escapeHTML(p.name)}</button>`
          )
          .join('')}
      </div>`
    : '';

  const html = `
    <div class="dir-toggle" role="group" aria-label="Udhaar direction">
      <button type="button" class="dir-btn ${state.udhaarDir === 'diya' ? 'active-diya' : ''}" data-dir="diya">
        ${icon('arrowDownLeft', 15)} Diya (Lena)
      </button>
      <button type="button" class="dir-btn ${state.udhaarDir === 'liya' ? 'active-liya' : ''}" data-dir="liya">
        ${icon('arrowUpRight', 15)} Liya (Dena)
      </button>
    </div>

    <div class="amount-box focused">
      <span class="amount-currency">₹</span>
      <div class="amount-display tabular ${state.amountStr ? '' : 'is-empty'}" id="keypad-amount">${state.amountStr || '0'}</div>
    </div>

    <div>
      <label class="field-label" for="udhaar-person-name">Person name</label>
      <input type="text" class="field-input" id="udhaar-person-name" placeholder="e.g., Rahul, Amit, Didi" maxlength="60" value="${escapeHTML(selectedPerson ? selectedPerson.name : '')}" autocomplete="off" />
    </div>
    ${peopleChips}

    <div class="form-row">
      <input type="text" class="field-input" id="udhaar-note" placeholder="Note (optional)" maxlength="120" value="${escapeHTML(noteVal)}" enterkeyhint="done" />
      <input type="date" class="field-input tabular" id="udhaar-date" value="${escapeHTML(dateVal)}" aria-label="Date" />
    </div>

    <div class="form-error" id="sheet-error" role="alert"></div>

    ${keypadHTML()}

    <div style="display:flex;gap:8px;">
      ${existing ? `<button type="button" class="btn btn-danger" id="btn-delete-udhaar" aria-label="Delete entry">${icon('trash', 17)}</button>` : ''}
      <button type="button" class="btn btn-primary btn-block" id="btn-save-udhaar">${existing ? 'Update entry' : 'Save udhaar'}</button>
    </div>
  `;

  openSheet(existing ? 'Edit Udhaar' : 'Add Udhaar', html, { kind: 'udhaar' });

  $('btn-save-udhaar').addEventListener('click', () => saveUdhaar(existing));
  const delBtn = $('btn-delete-udhaar');
  if (delBtn && existing) {
    delBtn.addEventListener('click', async () => {
      await db.deleteUdhaar(existing.id);
      closeSheet();
      await reloadData();
      toast('Entry deleted');
    });
  }
}

async function saveUdhaar(existing) {
  if (state.isSaving) return;
  const errEl = $('sheet-error');
  const paise = parseRupeesToPaise(state.amountStr);
  if (!paise) {
    if (errEl) errEl.textContent = 'Enter a valid amount greater than ₹0.';
    return;
  }

  const rawName = ($('udhaar-person-name').value || '').trim().slice(0, 60);
  if (!rawName) {
    if (errEl) errEl.textContent = 'Enter a person name.';
    return;
  }

  state.isSaving = true;
  const btn = $('btn-save-udhaar');
  if (btn) btn.disabled = true;
  try {
    const nameLower = rawName.toLowerCase();
    let person = state.people.find((p) => p.nameLower === nameLower);
    if (!person) {
      person = {
        id: genId('per'),
        name: rawName,
        nameLower,
        createdAt: Date.now(),
      };
      await db.putPerson(person);
    }

    const date = $('udhaar-date').value || todayISO();
    const note = ($('udhaar-note').value || '').trim().slice(0, 120);
    const now = Date.now();

    const record = {
      id: existing ? existing.id : genId('udh'),
      personId: person.id,
      direction: state.udhaarDir,
      amountPaise: paise,
      note,
      date,
      month: date.slice(0, 7),
      isSettlement: existing ? Boolean(existing.isSettlement) : false,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };

    await db.putUdhaar(record);
    closeSheet();
    await reloadData();
    playCoinChime();
    toast(existing ? 'Udhaar updated' : `Saved for ${person.name}`, 'success');
  } finally {
    state.isSaving = false;
  }
}

/* ---------- Person History & One-Tap Settle Sheet ---------- */

function openPersonSheet(personId) {
  const person = computePersonBalances().find((p) => p.id === personId);
  if (!person) return;

  const entries = state.udhaar.filter((u) => u.personId === personId);
  const pos = person.balancePaise > 0;
  const neg = person.balancePaise < 0;

  let balLabel = 'Settled';
  let balColor = 'var(--text-muted)';
  if (pos) {
    balLabel = `Lena hai +${formatPaise(person.balancePaise)}`;
    balColor = 'var(--accent-bright)';
  } else if (neg) {
    balLabel = `Dena hai −${formatPaise(Math.abs(person.balancePaise))}`;
    balColor = 'var(--danger-bright)';
  }

  const settleBtn = person.balancePaise !== 0
    ? `<button type="button" class="btn btn-primary btn-sm" id="btn-mark-settled">${icon('check', 15)} Mark Settled</button>`
    : '';

  const historyHTML = entries.length
    ? entries
        .map((u) => {
          const isDiya = u.direction === 'diya';
          const tag = u.isSettlement ? 'Settled' : isDiya ? 'Diya (Lena)' : 'Liya (Dena)';
          return `
            <button type="button" class="history-item" style="width:100%;text-align:left;cursor:pointer;" data-edit-udhaar="${escapeHTML(u.id)}">
              <div style="min-width:0;">
                <div style="font-size:13.5px;font-weight:600;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  ${u.note ? escapeHTML(u.note) : tag}
                </div>
                <div style="font-size:11.5px;color:var(--text-muted);">${tag} · ${escapeHTML(formatDayLabel(u.date))}</div>
              </div>
              <span class="tabular ${isDiya ? 'text-emerald' : 'text-rose'}" style="font-size:14px;font-weight:700;white-space:nowrap;">
                ${isDiya ? '+' : '−'}${formatPaise(u.amountPaise)}
              </span>
            </button>`;
        })
        .join('')
    : `<p class="card-muted-text">No entries for ${escapeHTML(person.name)} yet.</p>`;

  const html = `
    <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
      <div>
        <div style="font-size:12px;color:var(--text-secondary);">Current balance</div>
        <div class="tabular" style="font-size:20px;font-weight:700;color:${balColor};margin-top:2px;">${balLabel}</div>
      </div>
      ${settleBtn}
    </div>

    <div style="display:flex;gap:8px;">
      <button type="button" class="btn btn-block btn-sm" id="btn-person-add">${icon('plus', 15)} Add entry</button>
      <button type="button" class="btn btn-danger btn-sm" id="btn-person-delete" aria-label="Delete person">${icon('trash', 15)}</button>
    </div>

    <div class="list-group-header">
      <span>History (${entries.length})</span>
      <span>Tap entry to edit</span>
    </div>
    <div class="history-list">
      ${historyHTML}
    </div>
  `;

  openSheet(person.name, html, { kind: 'person' });

  $('btn-person-add').addEventListener('click', () => {
    closeSheet();
    setTimeout(() => openUdhaarSheet({ personId: person.id }), 120);
  });

  const sBtn = $('btn-mark-settled');
  if (sBtn) {
    sBtn.addEventListener('click', async () => {
      // Create exact opposing settlement entry so full history stays intact and balance hits 0
      const today = todayISO();
      const settleRec = {
        id: genId('udh'),
        personId: person.id,
        direction: person.balancePaise > 0 ? 'liya' : 'diya',
        amountPaise: Math.abs(person.balancePaise),
        note: 'Marked settled',
        date: today,
        month: today.slice(0, 7),
        isSettlement: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await db.putUdhaar(settleRec);
      await reloadData();
      openPersonSheet(person.id);
      playCoinChime();
      toast(`${person.name} marked settled`, 'success');
    });
  }

  $('btn-person-delete').addEventListener('click', () => {
    openSheet(`Delete ${person.name}?`, `
      <p class="card-muted-text">This removes <strong>${escapeHTML(person.name)}</strong> and all ${entries.length} linked udhaar entries from this device.</p>
      <div style="display:flex;gap:8px;margin-top:6px;">
        <button type="button" class="btn btn-block" id="btn-cancel-del-person">Cancel</button>
        <button type="button" class="btn btn-danger-solid btn-block" id="btn-confirm-del-person">Delete</button>
      </div>
    `, { kind: 'confirm' });

    $('btn-cancel-del-person').addEventListener('click', closeSheet);
    $('btn-confirm-del-person').addEventListener('click', async () => {
      await db.deletePersonWithEntries(person.id);
      closeSheet();
      await reloadData();
      toast(`Deleted ${person.name}`);
    });
  });
}

/* ---------- Import JSON Confirmation Sheet ---------- */

function openImportConfirmSheet(validated) {
  const { summary, data } = validated;
  const html = `
    <div class="card">
      <p class="card-muted-text" style="margin-bottom:8px;">Backup file validated successfully:</p>
      <div class="stat-grid">
        <div class="stat-box"><div class="stat-num tabular">${summary.expenses}</div><div class="stat-lbl">Expenses</div></div>
        <div class="stat-box"><div class="stat-num tabular">${summary.udhaar}</div><div class="stat-lbl">Udhaar</div></div>
        <div class="stat-box"><div class="stat-num tabular">${summary.people}</div><div class="stat-lbl">People</div></div>
      </div>
    </div>
    <p class="card-muted-text"><strong>Merge</strong> keeps existing entries and adds/updates matching IDs. <strong>Replace</strong> clears current data first.</p>
    <div class="action-stack">
      <button type="button" class="btn btn-primary btn-block" id="btn-import-merge">Merge into existing data</button>
      <button type="button" class="btn btn-danger btn-block" id="btn-import-replace">Replace all local data</button>
      <button type="button" class="btn btn-ghost btn-block" id="btn-import-cancel">Cancel</button>
    </div>
  `;

  openSheet('Import Backup', html, { kind: 'import' });

  $('btn-import-merge').addEventListener('click', async () => {
    await db.importSnapshot(data, 'merge');
    closeSheet();
    await reloadData();
    toast('Backup merged successfully', 'success');
  });

  $('btn-import-replace').addEventListener('click', async () => {
    await db.importSnapshot(data, 'replace');
    closeSheet();
    await reloadData();
    toast('Local data replaced from backup', 'success');
  });

  $('btn-import-cancel').addEventListener('click', closeSheet);
}

/* ---------- Double-Confirmation Clear Data Sheet ---------- */

function openClearDataSheet() {
  state.clearStep = 1;
  openSheet('Clear Local Data?', `
    <p class="card-muted-text">Step 1 of 2: This will permanently delete all expenses, udhaar entries, and people stored in this browser.</p>
    <p class="card-muted-text">Export a JSON backup first if you want to keep your records.</p>
    <div style="display:flex;gap:8px;margin-top:6px;">
      <button type="button" class="btn btn-block" id="btn-clear-cancel">Cancel</button>
      <button type="button" class="btn btn-danger btn-block" id="btn-clear-step2">Continue</button>
    </div>
  `, { kind: 'clear' });

  $('btn-clear-cancel').addEventListener('click', closeSheet);
  $('btn-clear-step2').addEventListener('click', () => {
    state.clearStep = 2;
    openSheet('Final Confirmation', `
      <p class="card-muted-text text-rose" style="font-weight:600;">Step 2 of 2: This action cannot be undone.</p>
      <p class="card-muted-text">Type <strong>DELETE</strong> below to confirm wiping all local IndexedDB records.</p>
      <input type="text" class="field-input" id="clear-confirm-input" placeholder="Type DELETE" autocomplete="off" autocapitalize="characters" />
      <div class="form-error" id="sheet-error"></div>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn btn-block" id="btn-clear-cancel2">Cancel</button>
        <button type="button" class="btn btn-danger-solid btn-block" id="btn-clear-final">Wipe Everything</button>
      </div>
    `, { kind: 'clear' });

    $('btn-clear-cancel2').addEventListener('click', closeSheet);
    $('btn-clear-final').addEventListener('click', async () => {
      const val = ($('clear-confirm-input').value || '').trim().toUpperCase();
      if (val !== 'DELETE') {
        $('sheet-error').textContent = 'Please type DELETE to confirm.';
        return;
      }
      await db.clearAll();
      state.filterCat = 'all';
      state.searchQuery = '';
      state.renderLimit = PAGE_SIZE;
      closeSheet();
      await reloadData();
      toast('All local data cleared');
    });
  });
}

/* ============================================================
   Swipe-Left-to-Delete on Expense Rows (Touch)
   ============================================================ */

function attachSwipeHandlers(container) {
  container.querySelectorAll('.swipe-row').forEach((wrap) => {
    const row = wrap.querySelector('.entry-row');
    if (!row) return;
    let startX = 0;
    let startY = 0;
    let currentX = 0;
    let swiping = false;
    let lockedVertical = false;

    row.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      currentX = 0;
      swiping = false;
      lockedVertical = false;
      row.style.transition = 'none';
    }, { passive: true });

    row.addEventListener('touchmove', (e) => {
      if (lockedVertical || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!swiping && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        lockedVertical = true;
        return;
      }
      if (dx < -8) {
        swiping = true;
        currentX = Math.max(-100, dx);
        row.style.transform = `translateX(${currentX}px)`;
      }
    }, { passive: true });

    row.addEventListener('touchend', async () => {
      row.style.transition = 'transform 180ms cubic-bezier(0.23, 1, 0.32, 1)';
      if (swiping && currentX <= -78) {
        const id = wrap.dataset.swipeId;
        row.style.transform = 'translateX(-100%)';
        setTimeout(async () => {
          await db.deleteExpense(id);
          await reloadData();
          toast('Expense deleted');
        }, 140);
      } else {
        row.style.transform = '';
      }
      if (swiping) {
        // Suppress immediate tap-to-edit click
        const blockClick = (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
        };
        row.addEventListener('click', blockClick, { capture: true, once: true });
        setTimeout(() => row.removeEventListener('click', blockClick, { capture: true }), 80);
      }
      swiping = false;
    });
  });
}

/* ============================================================
   Global Event Delegation
   ============================================================ */

function setupEvents() {
  // Bottom nav tabs
  $('bottom-nav').addEventListener('click', (e) => {
    const btn = e.target.closest('.nav-btn');
    if (!btn) return;
    const tab = btn.dataset.tab;
    if (tab === state.tab) return;
    state.tab = tab;
    $('app-main').scrollTop = 0;
    renderActiveScreen();
  });

  // Theme toggle in header
  const themeBtn = $('btn-theme-toggle');
  if (themeBtn) themeBtn.addEventListener('click', toggleTheme);

  // Month switcher
  $('btn-prev-month').addEventListener('click', () => {
    state.month = shiftMonth(state.month, -1);
    state.renderLimit = PAGE_SIZE;
    renderActiveScreen();
  });
  $('btn-next-month').addEventListener('click', () => {
    state.month = shiftMonth(state.month, 1);
    state.renderLimit = PAGE_SIZE;
    renderActiveScreen();
  });

  // FAB
  $('fab-add').addEventListener('click', () => {
    if (state.tab === 'udhaar') openUdhaarSheet();
    else openExpenseSheet();
  });

  // Close sheet
  $('sheet-close').addEventListener('click', closeSheet);
  $('sheet-backdrop').addEventListener('click', closeSheet);

  // Main viewport delegated clicks
  $('app-main').addEventListener('click', async (e) => {
    const filterBtn = e.target.closest('[data-filter-cat]');
    if (filterBtn) {
      state.filterCat = filterBtn.dataset.filterCat;
      state.renderLimit = PAGE_SIZE;
      renderKharcha();
      return;
    }

    const editExp = e.target.closest('[data-edit-expense]');
    if (editExp) {
      const rec = state.expenses.find((x) => x.id === editExp.dataset.editExpense);
      if (rec) openExpenseSheet(rec);
      return;
    }

    const openPerson = e.target.closest('[data-open-person]');
    if (openPerson) {
      openPersonSheet(openPerson.dataset.openPerson);
      return;
    }

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    if (action === 'open-add-expense') openExpenseSheet();
    else if (action === 'set-theme-dark') {
      applyTheme('dark');
      renderVault();
    } else if (action === 'set-theme-light') {
      applyTheme('light');
      renderVault();
    } else if (action === 'open-add-udhaar') openUdhaarSheet();
    else if (action === 'clear-search') {
      state.searchQuery = '';
      renderKharcha();
    } else if (action === 'clear-filters') {
      state.filterCat = 'all';
      state.searchQuery = '';
      renderKharcha();
    } else if (action === 'load-more') {
      state.renderLimit += PAGE_SIZE;
      renderKharcha();
    } else if (action === 'export-json') {
      const snap = await db.exportSnapshot();
      const res = await shareOrDownloadFile(JSON.stringify(snap, null, 2), backupFilename('json'), 'application/json');
      if (res !== 'cancelled') toast(res === 'shared' ? 'Backup shared' : 'JSON backup downloaded', 'success');
    } else if (action === 'export-csv') {
      const csv = buildCSV(state.expenses, state.people, state.udhaar);
      const res = await shareOrDownloadFile(csv, backupFilename('csv'), 'text/csv;charset=utf-8');
      if (res !== 'cancelled') toast(res === 'shared' ? 'CSV shared' : 'CSV exported', 'success');
    } else if (action === 'import-json') {
      $('import-file-input').value = '';
      $('import-file-input').click();
    } else if (action === 'open-privacy') {
      openSheet('Privacy & Security', `
        <p class="card-muted-text"><strong style="color:var(--text-primary)">100% Local-Only Storage:</strong> All expenses, udhaar balances, and people names are saved exclusively in this device's IndexedDB. There is no backend server, no login, no ads, no cookies, and zero analytics.</p>
        <p class="card-muted-text"><strong style="color:var(--text-primary)">Security Protections (v1.1.0):</strong></p>
        <ul class="install-steps">
          <li>Strict Content Security Policy (<code style="font-size:12px;">script-src 'self'</code>) with zero inline scripts.</li>
          <li>All user notes and names are HTML-escaped against XSS.</li>
          <li>CSV exports neutralize spreadsheet formula injection (<code style="font-size:12px;">= + - @</code>).</li>
          <li>JSON imports enforce a 5 MB cap, strict integer-paise checks, and block prototype-pollution keys.</li>
          <li>Double-tap save locks prevent duplicate transactions.</li>
        </ul>
        <p class="card-muted-text"><strong style="color:var(--text-primary)">Your Data Rights:</strong> Export a JSON or CSV copy anytime from Vault, or permanently wipe everything with double-confirmation <em>Clear Local Data</em>.</p>
        <button type="button" class="btn btn-primary btn-block" id="btn-close-privacy">Got it</button>
      `, { kind: 'privacy' });
      $('btn-close-privacy').addEventListener('click', closeSheet);
    } else if (action === 'clear-data-start') {
      openClearDataSheet();
    } else if (action === 'trigger-install' && state.deferredInstallPrompt) {
      state.deferredInstallPrompt.prompt();
      const choice = await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      renderVault();
      if (choice?.outcome === 'accepted') toast('App installed!', 'success');
    } else if (action === 'enable-reminders') {
      const hrs = parseInt($('reminder-interval')?.value || '24', 10) || 24;
      const res = await requestAndEnableReminders(hrs);
      if (res.ok) {
        toast('Udhaar reminders enabled', 'success');
        const payload = buildUdhaarReminderPayload(state.people, state.udhaar);
        await displayLocalNotification(payload || {
          title: 'Udhaar Reminders Active',
          body: 'We will remind you locally whenever you have pending Lena hai or Dena hai.',
          tag: 'kharcha-udhaar-welcome',
        });
      } else if (res.state === 'denied') {
        toast('Notifications blocked in browser settings', 'error');
      } else if (res.state === 'unsupported') {
        toast('Notifications not supported in this browser', 'error');
      }
      renderVault();
    } else if (action === 'disable-reminders') {
      await saveReminderSettings({ enabled: false });
      if (isNativeCapacitor()) {
        await syncNativeSchedule(state.people, state.udhaar);
      }
      toast('Reminders turned off');
      renderVault();
    } else if (action === 'play-coin-sound') {
      playCoinChime();
      toast('Coin chime played');
    } else if (action === 'send-test-reminder') {
      if (getPermissionState() !== 'granted') {
        const res = await requestAndEnableReminders(24);
        if (!res.ok) {
          toast('Allow notifications first', 'error');
          renderVault();
          return;
        }
      }
      const payload = buildUdhaarReminderPayload(state.people, state.udhaar) || {
        title: 'Kharcha & Udhaar — Test Reminder',
        body: 'Notifications are working! Add pending Udhaar entries to get live Lena/Dena alerts.',
        tag: 'kharcha-udhaar-test',
      };
      const ok = await displayLocalNotification(payload);
      if (ok) {
        await saveReminderSettings({ lastSentAt: Date.now() });
        toast('Notification sent', 'success');
      } else {
        toast('Could not display notification', 'error');
      }
      renderVault();
    }
  });

  // Sheet delegated clicks (keypad, category, direction, person chips, history edit)
  $('sheet-body').addEventListener('click', (e) => {
    const keyBtn = e.target.closest('[data-key]');
    if (keyBtn) {
      keypadPress(keyBtn.dataset.key);
      return;
    }

    const catBtn = e.target.closest('[data-pick-cat]');
    if (catBtn) {
      state.selectedCat = catBtn.dataset.pickCat;
      $('sheet-body').querySelectorAll('.cat-pick').forEach((b) => {
        b.classList.toggle('active', b.dataset.pickCat === state.selectedCat);
      });
      return;
    }

    const dirBtn = e.target.closest('[data-dir]');
    if (dirBtn) {
      state.udhaarDir = dirBtn.dataset.dir;
      $('sheet-body').querySelectorAll('.dir-btn').forEach((b) => {
        b.classList.remove('active-diya', 'active-liya');
        if (b.dataset.dir === state.udhaarDir) {
          b.classList.add(state.udhaarDir === 'diya' ? 'active-diya' : 'active-liya');
        }
      });
      return;
    }

    const perChip = e.target.closest('[data-select-person]');
    if (perChip) {
      const inp = $('udhaar-person-name');
      if (inp) inp.value = perChip.dataset.selectPerson;
      $('sheet-body').querySelectorAll('[data-select-person]').forEach((b) => {
        b.classList.toggle('active', b === perChip);
      });
      return;
    }

    const editUdh = e.target.closest('[data-edit-udhaar]');
    if (editUdh) {
      const rec = state.udhaar.find((u) => u.id === editUdh.dataset.editUdhaar);
      if (rec) {
        closeSheet();
        setTimeout(() => openUdhaarSheet({ existing: rec }), 120);
      }
    }
  });

  // Hardware keyboard support inside expense/udhaar sheets
  window.addEventListener('keydown', (e) => {
    if (!state.sheetOpen) return;
    if (e.key === 'Escape') {
      closeSheet();
      return;
    }
    if (state.sheetKind !== 'expense' && state.sheetKind !== 'udhaar') return;
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')) {
      if (e.key === 'Enter') {
        e.preventDefault();
        const saveBtn = state.sheetKind === 'expense' ? $('btn-save-expense') : $('btn-save-udhaar');
        if (saveBtn) saveBtn.click();
      }
      return;
    }
    if (/^\d$/.test(e.key) || e.key === '.') {
      e.preventDefault();
      keypadPress(e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      keypadPress('back');
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const saveBtn = state.sheetKind === 'expense' ? $('btn-save-expense') : $('btn-save-udhaar');
      if (saveBtn) saveBtn.click();
    }
  });

  // JSON import file handler with strict 5 MB size check
  $('import-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      toast('File too large (max 5 MB backup allowed).', 'error');
      return;
    }
    try {
      const text = await file.text();
      const res = validateBackupJSON(text);
      if (!res.ok) {
        toast(res.error, 'error');
        return;
      }
      openImportConfirmSheet(res);
    } catch {
      toast('Could not read the selected file.', 'error');
    }
  });

  // Online / Offline indicator
  const syncNetwork = () => {
    $('offline-indicator').hidden = navigator.onLine !== false;
  };
  window.addEventListener('online', syncNetwork);
  window.addEventListener('offline', syncNetwork);
  syncNetwork();

  // PWA install prompt capture (Android Chrome / Edge)
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (state.tab === 'vault') renderVault();
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    if (state.tab === 'vault') renderVault();
    toast('Kharcha & Udhaar installed', 'success');
    // Ask for notification permission right after install
    setTimeout(() => openNotificationPromptSheet(), 600);
  });

  // Listen for Service Worker notification click deep-links
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data?.type === 'NAVIGATE_TAB' && TITLES[ev.data.tab]) {
        state.tab = ev.data.tab;
        renderActiveScreen();
      }
    });
  }

  // Re-check due reminders when user returns to the app
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkAndSendDueReminder(state.people, state.udhaar).catch(() => {});
    }
  });
}

/* ============================================================
   Service Worker Registration & Bootstrap
   ============================================================ */

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    return;
  }
  navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
    // Graceful silent fallback if SW cannot register
  });
}

async function init() {
  // Restore persisted theme immediately
  try {
    const savedTheme = localStorage.getItem('kharcha_theme');
    applyTheme(savedTheme === 'light' ? 'light' : 'dark');
  } catch {
    applyTheme('dark');
  }

  // Support ?tab=udhaar deep link from notifications
  const urlTab = new URLSearchParams(location.search).get('tab');
  if (urlTab && TITLES[urlTab]) state.tab = urlTab;

  setupEvents();
  try {
    await db.init();
    await refreshPermissionState();
    await reloadData();
    bindNativeNotificationTap((tab) => {
      if (TITLES[tab]) {
        state.tab = tab;
        renderActiveScreen();
      }
    });
    checkAndSendDueReminder(state.people, state.udhaar).catch(() => {});

    // On installed APK or standalone PWA launch, politely prompt for notifications once if not decided
    const isStandalone = isNativeCapacitor() || window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator.standalone === true;
    if (isStandalone && getPermissionState() === 'default') {
      const settings = await getReminderSettings();
      if (!settings.promptDismissed) {
        setTimeout(() => openNotificationPromptSheet(), 800);
      }
    }
  } catch (err) {
    showFatalError(`Could not open local IndexedDB storage: ${err?.message || err}. Private browsing modes may block IndexedDB.`);
    renderActiveScreen();
  }
  registerSW();

  // Periodic foreground check every 15 minutes while app stays open
  setInterval(() => {
    checkAndSendDueReminder(state.people, state.udhaar).catch(() => {});
  }, 15 * 60 * 1000);
}

init();
