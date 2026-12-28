/**
 * Backup export (JSON & CSV), strict hardened import validation, and Web Share API helper.
 * Hardened against:
 *  - CSV formula injection (Excel/Sheets CWE-1236)
 *  - Oversized file uploads (5 MB limit)
 *  - Prototype pollution keys (__proto__, constructor, prototype)
 *  - Non-integer/negative/overflow paise amounts
 *  - Orphan personId references
 */

import { CATEGORY_MAP, paiseToDecimalString, todayISO } from './money.js';

const VALID_CATS = new Set(Object.keys(CATEGORY_MAP));
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB hard cap
export const MAX_RECORDS_PER_STORE = 50000;
const MAX_PAISE = 99999999999; // ~₹99.99 crore safety bound
const DANGEROUS_ID_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Neutralize spreadsheet formula injection and apply RFC 4180 escaping.
 */
function csvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildCSV(expenses, people, udhaar) {
  const personMap = new Map(people.map((p) => [p.id, p.name]));
  const rows = [
    ['Type', 'Date', 'Category_or_Person', 'Direction', 'Amount_INR', 'Amount_Paise', 'Note', 'Settlement', 'ID'],
  ];

  for (const e of expenses) {
    const catLabel = CATEGORY_MAP[e.category]?.label || e.category;
    rows.push([
      'Kharcha',
      e.date,
      catLabel,
      'Spent',
      paiseToDecimalString(e.amountPaise),
      e.amountPaise,
      e.note || '',
      '',
      e.id,
    ]);
  }

  for (const u of udhaar) {
    const pName = personMap.get(u.personId) || 'Unknown';
    rows.push([
      'Udhaar',
      u.date,
      pName,
      u.direction === 'diya' ? 'Diya (Lena)' : 'Liya (Dena)',
      paiseToDecimalString(u.amountPaise),
      u.amountPaise,
      u.note || '',
      u.isSettlement ? 'Yes' : 'No',
      u.id,
    ]);
  }

  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

export async function shareOrDownloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });

  if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function') {
    try {
      const file = new File([blob], filename, { type: mimeType });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: 'Kharcha & Udhaar Backup',
          files: [file],
        });
        return 'shared';
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
  return 'downloaded';
}

export function backupFilename(ext) {
  return `kharcha-udhaar-backup-${todayISO()}.${ext}`;
}

function isSafeId(id) {
  return typeof id === 'string' && id.length >= 1 && id.length <= 120 && !DANGEROUS_ID_KEYS.has(id);
}

/**
 * Strictly validate an imported JSON backup payload.
 * Returns { ok: true, data: { expenses, people, udhaar }, summary } or { ok: false, error }.
 */
export function validateBackupJSON(rawText) {
  if (typeof rawText !== 'string') {
    return { ok: false, error: 'Invalid backup content.' };
  }
  if (rawText.length > MAX_IMPORT_BYTES) {
    return { ok: false, error: 'Backup file exceeds the 5 MB safety limit.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText, (key, value) => {
      if (DANGEROUS_ID_KEYS.has(key)) return undefined;
      return value;
    });
  } catch {
    return { ok: false, error: 'File is not valid JSON.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Backup file structure is invalid.' };
  }

  const root = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  const rawExp = Array.isArray(root.expenses) ? root.expenses : null;
  const rawPpl = Array.isArray(root.people) ? root.people : [];
  const rawUdh = Array.isArray(root.udhaar) ? root.udhaar : [];

  if (!rawExp) {
    return { ok: false, error: 'Missing expenses array in backup file.' };
  }
  if (
    rawExp.length > MAX_RECORDS_PER_STORE ||
    rawUdh.length > MAX_RECORDS_PER_STORE ||
    rawPpl.length > 5000
  ) {
    return { ok: false, error: 'Backup contains too many records for safe import.' };
  }

  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const isMonth = (s) => typeof s === 'string' && /^\d{4}-\d{2}$/.test(s);
  const isPosPaise = (n) => Number.isSafeInteger(n) && n > 0 && n <= MAX_PAISE;

  const people = [];
  const peopleIds = new Set();
  for (const p of rawPpl) {
    if (!p || !isSafeId(p.id) || typeof p.name !== 'string' || !p.name.trim()) {
      return { ok: false, error: 'Backup contains an invalid person record.' };
    }
    const cleanName = p.name.trim().slice(0, 60);
    peopleIds.add(p.id);
    people.push({
      id: p.id,
      name: cleanName,
      nameLower: cleanName.toLowerCase(),
      createdAt: Number.isFinite(p.createdAt) ? p.createdAt : Date.now(),
    });
  }

  const expenses = [];
  for (const e of rawExp) {
    if (!e || !isSafeId(e.id) || !isPosPaise(e.amountPaise) || !isDate(e.date)) {
      return { ok: false, error: 'Backup contains an invalid expense record (check integer paise and date).' };
    }
    const cat = VALID_CATS.has(e.category) ? e.category : 'other';
    const month = isMonth(e.month) ? e.month : e.date.slice(0, 7);
    expenses.push({
      id: e.id,
      amountPaise: e.amountPaise,
      category: cat,
      note: typeof e.note === 'string' ? e.note.trim().slice(0, 120) : '',
      date: e.date,
      month,
      createdAt: Number.isFinite(e.createdAt) ? e.createdAt : Date.now(),
      updatedAt: Number.isFinite(e.updatedAt) ? e.updatedAt : Date.now(),
    });
  }

  const udhaar = [];
  for (const u of rawUdh) {
    if (
      !u ||
      !isSafeId(u.id) ||
      !isSafeId(u.personId) ||
      (u.direction !== 'diya' && u.direction !== 'liya') ||
      !isPosPaise(u.amountPaise) ||
      !isDate(u.date)
    ) {
      return { ok: false, error: 'Backup contains an invalid udhaar record.' };
    }
    if (!peopleIds.has(u.personId)) {
      return { ok: false, error: 'Backup references a missing person in udhaar entries.' };
    }
    const month = isMonth(u.month) ? u.month : u.date.slice(0, 7);
    udhaar.push({
      id: u.id,
      personId: u.personId,
      direction: u.direction,
      amountPaise: u.amountPaise,
      note: typeof u.note === 'string' ? u.note.trim().slice(0, 120) : '',
      date: u.date,
      month,
      isSettlement: Boolean(u.isSettlement),
      createdAt: Number.isFinite(u.createdAt) ? u.createdAt : Date.now(),
      updatedAt: Number.isFinite(u.updatedAt) ? u.updatedAt : Date.now(),
    });
  }

  return {
    ok: true,
    data: { expenses, people, udhaar },
    summary: {
      expenses: expenses.length,
      people: people.length,
      udhaar: udhaar.length,
      exportedAt: parsed.exportedAt || null,
    },
  };
}
