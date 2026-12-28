import test from 'node:test';
import assert from 'node:assert/strict';

import {
  escapeHTML,
  formatPaise,
  paiseToDecimalString,
  parseRupeesToPaise,
} from '../js/money.js';
import {
  MAX_IMPORT_BYTES,
  buildCSV,
  validateBackupJSON,
} from '../js/export.js';
import { buildUdhaarReminderPayload } from '../js/notifications.js';

test('exact integer paise parsing prevents floating-point drift', () => {
  assert.equal(parseRupeesToPaise('10.1'), 1010);
  assert.equal(parseRupeesToPaise('0.99'), 99);
  assert.equal(parseRupeesToPaise('1,234.56'), 123456);
  assert.equal(parseRupeesToPaise('0.10') + parseRupeesToPaise('0.20'), 30);
  assert.equal(formatPaise(30), '₹0.30');
  assert.equal(formatPaise(12345678), '₹1,23,456.78');
  assert.equal(formatPaise(50000), '₹500');
  assert.equal(paiseToDecimalString(1005), '10.05');
});

test('invalid amounts are rejected safely', () => {
  assert.equal(parseRupeesToPaise('0'), null);
  assert.equal(parseRupeesToPaise('-50'), null);
  assert.equal(parseRupeesToPaise('12.345'), null);
  assert.equal(parseRupeesToPaise('abc'), null);
  assert.equal(parseRupeesToPaise(''), null);
});

test('HTML escaping prevents XSS payloads', () => {
  assert.equal(
    escapeHTML('<script>alert("x")</script>'),
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'
  );
});

test('CSV export neutralizes formula injection and escapes commas', () => {
  const expenses = [
    { id: 'e1', amountPaise: 2500, category: 'chai', note: '=SUM(A1:A2)', date: '2027-01-02' },
    { id: 'e2', amountPaise: 5000, category: 'food', note: 'Lunch, hot', date: '2027-01-02' },
  ];
  const csv = buildCSV(expenses, [], []);
  assert.ok(csv.includes("'=SUM(A1:A2)"));
  assert.ok(csv.includes('"Lunch, hot"'));
});

test('JSON backup validator enforces strict schema, bounds, and upload limits', () => {
  const valid = {
    app: 'Kharcha & Udhaar',
    schemaVersion: 1,
    data: {
      people: [{ id: 'p1', name: 'Rahul', createdAt: 1 }],
      expenses: [{ id: 'e1', amountPaise: 2500, category: 'chai', note: 'Tapri', date: '2027-01-02', month: '2027-01', createdAt: 1, updatedAt: 1 }],
      udhaar: [{ id: 'u1', personId: 'p1', direction: 'diya', amountPaise: 50000, note: 'Lunch', date: '2027-01-02', month: '2027-01', isSettlement: false, createdAt: 1, updatedAt: 1 }],
    },
  };
  assert.equal(validateBackupJSON(JSON.stringify(valid)).ok, true);

  // Float paise rejected
  const floatBad = validateBackupJSON(JSON.stringify({ data: { expenses: [{ id: 'x', amountPaise: 12.5, date: '2027-01-01' }] } }));
  assert.equal(floatBad.ok, false);

  // Orphan personId rejected
  const orphanBad = validateBackupJSON(JSON.stringify({ data: { people: [], expenses: [], udhaar: [{ id: 'u', personId: 'missing', direction: 'diya', amountPaise: 100, date: '2027-01-01' }] } }));
  assert.equal(orphanBad.ok, false);

  // Oversized payload rejected (> 5 MB)
  const huge = ' '.repeat(MAX_IMPORT_BYTES + 10);
  assert.equal(validateBackupJSON(huge).ok, false);

  // Prototype pollution key blocked as ID
  const protoBad = validateBackupJSON(JSON.stringify({ data: { people: [{ id: '__proto__', name: 'Evil' }], expenses: [] } }));
  assert.equal(protoBad.ok, false);
});

test('Udhaar reminder payload summarizes Lena hai and Dena hai accurately', () => {
  const people = [{ id: 'p1', name: 'Rahul' }, { id: 'p2', name: 'Amit' }];
  const udhaar = [
    { personId: 'p1', direction: 'diya', amountPaise: 50000 },
    { personId: 'p2', direction: 'liya', amountPaise: 25050 },
  ];
  const p = buildUdhaarReminderPayload(people, udhaar);
  assert.ok(p.title.includes('2 pending'));
  assert.ok(p.body.includes('Rahul se ₹500'));
  assert.ok(p.body.includes('Amit ko ₹250.50'));

  const settled = buildUdhaarReminderPayload(
    [{ id: 'p1', name: 'Rahul' }],
    [{ personId: 'p1', direction: 'diya', amountPaise: 1000 }, { personId: 'p1', direction: 'liya', amountPaise: 1000 }]
  );
  assert.equal(settled, null);
});
