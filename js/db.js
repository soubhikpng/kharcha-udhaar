/**
 * Clean IndexedDB storage abstraction layer.
 * 100% local-only. Zero network calls.
 * Schema v1:
 *  - expenses: { id, amountPaise, category, note, date (YYYY-MM-DD), month (YYYY-MM), createdAt, updatedAt }
 *  - people:   { id, name, nameLower, createdAt }
 *  - udhaar:   { id, personId, direction ('diya' | 'liya'), amountPaise, note, date, month, isSettlement, createdAt, updatedAt }
 *  - meta:     { key, value }
 */

const DB_NAME = 'kharcha_udhaar_db';
const DB_VERSION = 1;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is not supported in this browser.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      if (!db.objectStoreNames.contains('expenses')) {
        const exp = db.createObjectStore('expenses', { keyPath: 'id' });
        exp.createIndex('month', 'month', { unique: false });
        exp.createIndex('date', 'date', { unique: false });
        exp.createIndex('category', 'category', { unique: false });
        exp.createIndex('createdAt', 'createdAt', { unique: false });
      }

      if (!db.objectStoreNames.contains('people')) {
        const ppl = db.createObjectStore('people', { keyPath: 'id' });
        ppl.createIndex('nameLower', 'nameLower', { unique: false });
      }

      if (!db.objectStoreNames.contains('udhaar')) {
        const ud = db.createObjectStore('udhaar', { keyPath: 'id' });
        ud.createIndex('personId', 'personId', { unique: false });
        ud.createIndex('month', 'month', { unique: false });
        ud.createIndex('createdAt', 'createdAt', { unique: false });
      }

      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open local database.'));
    };
    req.onblocked = () => {
      reject(new Error('Database upgrade blocked. Please close other tabs.'));
    };
  });
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted.'));
  });
}

export const db = {
  async init() {
    await openDB();
    // Ask browser politely for persistent storage (no-op if unsupported)
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      try {
        await navigator.storage.persist();
      } catch {
        // Silently ignore
      }
    }
  },

  /* ---------- Expenses ---------- */
  async getAllExpenses() {
    const conn = await openDB();
    const tx = conn.transaction('expenses', 'readonly');
    const items = await reqToPromise(tx.objectStore('expenses').getAll());
    return items.sort((a, b) => (b.date.localeCompare(a.date)) || (b.createdAt - a.createdAt));
  },

  async putExpense(record) {
    const conn = await openDB();
    const tx = conn.transaction('expenses', 'readwrite');
    tx.objectStore('expenses').put(record);
    await txDone(tx);
    return record;
  },

  async deleteExpense(id) {
    const conn = await openDB();
    const tx = conn.transaction('expenses', 'readwrite');
    tx.objectStore('expenses').delete(id);
    await txDone(tx);
  },

  /* ---------- People ---------- */
  async getAllPeople() {
    const conn = await openDB();
    const tx = conn.transaction('people', 'readonly');
    const items = await reqToPromise(tx.objectStore('people').getAll());
    return items.sort((a, b) => a.name.localeCompare(b.name, 'en-IN'));
  },

  async putPerson(person) {
    const conn = await openDB();
    const tx = conn.transaction('people', 'readwrite');
    tx.objectStore('people').put(person);
    await txDone(tx);
    return person;
  },

  async deletePersonWithEntries(personId) {
    const conn = await openDB();
    const tx = conn.transaction(['people', 'udhaar'], 'readwrite');
    tx.objectStore('people').delete(personId);
    const uStore = tx.objectStore('udhaar');
    const idx = uStore.index('personId');
    const keys = await reqToPromise(idx.getAllKeys(personId));
    for (const k of keys) uStore.delete(k);
    await txDone(tx);
  },

  /* ---------- Udhaar ---------- */
  async getAllUdhaar() {
    const conn = await openDB();
    const tx = conn.transaction('udhaar', 'readonly');
    const items = await reqToPromise(tx.objectStore('udhaar').getAll());
    return items.sort((a, b) => (b.date.localeCompare(a.date)) || (b.createdAt - a.createdAt));
  },

  async putUdhaar(record) {
    const conn = await openDB();
    const tx = conn.transaction('udhaar', 'readwrite');
    tx.objectStore('udhaar').put(record);
    await txDone(tx);
    return record;
  },

  async deleteUdhaar(id) {
    const conn = await openDB();
    const tx = conn.transaction('udhaar', 'readwrite');
    tx.objectStore('udhaar').delete(id);
    await txDone(tx);
  },

  /* ---------- Meta (local preferences) ---------- */
  async getMeta(key, fallback = null) {
    const conn = await openDB();
    const tx = conn.transaction('meta', 'readonly');
    const rec = await reqToPromise(tx.objectStore('meta').get(key));
    return rec ? rec.value : fallback;
  },

  async setMeta(key, value) {
    const conn = await openDB();
    const tx = conn.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value });
    await txDone(tx);
    return value;
  },

  /* ---------- Export / Import / Clear ---------- */
  async exportSnapshot() {
    const [expenses, people, udhaar] = await Promise.all([
      this.getAllExpenses(),
      this.getAllPeople(),
      this.getAllUdhaar(),
    ]);
    return {
      app: 'Kharcha & Udhaar',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      currency: 'INR',
      unit: 'paise',
      data: { expenses, people, udhaar },
    };
  },

  async importSnapshot(data, mode = 'merge') {
    const conn = await openDB();
    const tx = conn.transaction(['expenses', 'people', 'udhaar'], 'readwrite');
    const eStore = tx.objectStore('expenses');
    const pStore = tx.objectStore('people');
    const uStore = tx.objectStore('udhaar');

    if (mode === 'replace') {
      eStore.clear();
      pStore.clear();
      uStore.clear();
    }

    for (const p of data.people) pStore.put(p);
    for (const e of data.expenses) eStore.put(e);
    for (const u of data.udhaar) uStore.put(u);

    await txDone(tx);
  },

  async clearAll() {
    const conn = await openDB();
    const tx = conn.transaction(['expenses', 'people', 'udhaar', 'meta'], 'readwrite');
    tx.objectStore('expenses').clear();
    tx.objectStore('people').clear();
    tx.objectStore('udhaar').clear();
    tx.objectStore('meta').clear();
    await txDone(tx);
  },

  async getStorageStats() {
    const snap = await this.exportSnapshot();
    const jsonBytes = new Blob([JSON.stringify(snap)]).size;
    let quota = null;
    let usage = null;
    let persisted = null;
    if (navigator.storage) {
      try {
        if (typeof navigator.storage.estimate === 'function') {
          const est = await navigator.storage.estimate();
          quota = est.quota ?? null;
          usage = est.usage ?? null;
        }
        if (typeof navigator.storage.persisted === 'function') {
          persisted = await navigator.storage.persisted();
        }
      } catch {
        // ignore
      }
    }
    return {
      expenses: snap.data.expenses.length,
      people: snap.data.people.length,
      udhaar: snap.data.udhaar.length,
      dataBytes: jsonBytes,
      quota,
      usage,
      persisted,
    };
  },
};
