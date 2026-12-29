import assert from 'node:assert/strict';
import { esc, bi, normalizePhone, normalizeFlat, normalizeUtr, upiLink, rupees, toCsv, waLink, payLink, payVpa, qrOnly } from '../src/lib/util.ts';
// pay link must equal the printed QR exactly, even if Settings has the ID in lower case
const QR = 'upi://pay?pa=Getepay.tbsblmqr498283@icici&pn=Getepay.tbsblmqr498283@icici';
assert.equal(payLink('getepay.tbsblmqr498283@icici', 'Trilok Heights'), QR);
assert.equal(payLink(null, 'Trilok Heights'), QR);
assert.equal(payVpa(' other@okaxis '), 'other@okaxis');
assert.ok(qrOnly(null) && qrOnly('GETEPAY.tbsblmqr498283@icici') && !qrOnly('other@okaxis'));
assert.equal(payLink('other@okaxis', 'Trilok Heights'), 'upi://pay?pa=other@okaxis&pn=Trilok%20Heights');
assert.equal(waLink('नमस्कार & hi', '+919920755236'), 'https://wa.me/919920755236?text=%E0%A4%A8%E0%A4%AE%E0%A4%B8%E0%A5%8D%E0%A4%95%E0%A4%BE%E0%A4%B0%20%26%20hi');
assert.equal(waLink('x'), 'https://wa.me/?text=x');

assert.equal(esc('<b>"x"</b>'), '&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
assert.equal(bi('A<', 'ब'), '<span class="en">A&lt;</span><span class="mr">ब</span>');
assert.equal(normalizePhone('098765 43210'), '+919876543210');
assert.equal(normalizePhone('+91 98765-43210'), '+919876543210');
assert.equal(normalizePhone('12345'), null);
assert.equal(normalizeUtr(' 4123 5678 9012 '), '412356789012');
assert.equal(normalizeUtr('ab'), null);
for (const s of ['UTR No: 412356789012', 'UPI Ref No. 4123 5678 9012', '४१२३५६७८९०१२']) assert.equal(normalizeUtr(s), '412356789012', s);
for (const s of ['9820012345', '1100', '41235678901']) assert.equal(normalizeUtr(s), null, s);   // mobile no., amount, a digit missing
assert.equal(normalizeUtr('T2701261530123456789'), 'T2701261530123456789');
assert.equal(normalizePhone('९८७६५४३२१०'), '+919876543210');
assert.equal(upiLink('x@okaxis', 'Trilok Heights'), 'upi://pay?pa=x@okaxis&pn=Trilok%20Heights');
assert.equal(rupees(1100), '₹1,100');
assert.equal(rupees(-2600), '−₹2,600');
assert.equal(rupees(1234.5), '₹1,234.50');
for (const [w, f] of [['A', '101'], ['', 'A-101'], ['a', 'a 101'], ['A wing', '101'], ['', 'Flat no. A/101']]) assert.deepEqual(normalizeFlat(w, f), { wing: 'A', flat_no: '101' });
for (const [w, f] of [['', 'A-०१०१'], ['Wing A', '१०१'], ['', '101-A'], ['', 'A wing 101'], ['', 'flat-A 0101'], ['a.', 'No. 101']]) assert.deepEqual(normalizeFlat(w, f), { wing: 'A', flat_no: '101' }, `${w}|${f}`);
assert.deepEqual(normalizeFlat('', 'NORTH 5').flat_no, 'NORTH 5');
assert.deepEqual(normalizeFlat('A', '101A'), { wing: 'A', flat_no: '101A' });
assert.deepEqual(normalizeFlat('', '1001'), { wing: null, flat_no: '1001' });
assert.deepEqual(normalizeFlat('B', 'A-101'), { wing: 'B', flat_no: 'A-101' });
assert.equal(toCsv([[-3400.5, '-3400']]), '\ufeff-3400.5,\'-3400');   // a negative balance stays a number in Excel
assert.equal(toCsv([['=1+1', '+919876543210', 'a,b']]), '﻿\'=1+1,+919876543210,"a,b"');
console.log('lib: all passed');

// accounts book
import { fromLedger, fromPayments, book, summary, perDay, istDate, DONATION } from '../src/lib/ledger.ts';
const L = fromLedger([
  { id: 1, on_date: '2027-01-05', kind: 'expense', category: 'Decoration', party: 'Shree Decorators', mode: 'cash', amount: '4500', ref: 'B-12', note: null },
  { id: 2, on_date: '2027-01-12', kind: 'income', category: 'Sponsorship', party: 'Patil Jewellers', mode: 'bank', amount: '10000', ref: null, note: 'banner' },
]);
const P = fromPayments([
  { id: 7, user_id: 'u1', status: 'verified', method: 'upi', amount: '1100', utr: 'AB123456', verified_at: '2027-01-03T20:00:00Z' }, // 4 Jan IST
  { id: 8, user_id: 'u2', status: 'pending', method: 'upi', amount: '1100', utr: 'CD123456', created_at: '2027-01-03T10:00:00Z' },
], (id) => `A-${id}`);
assert.equal(istDate('2027-01-03T20:00:00Z'), '2027-01-04');
assert.equal(P.length, 1); assert.equal(P[0].category, DONATION); assert.equal(P[0].date, '2027-01-04');
const all = [...L, ...P];
let b = book(all, {});
assert.deepEqual(b.rows.map((r) => r.balance), [1100, -3400, 6600]);
assert.equal(b.closing, 6600);
b = book(all, { from: '2027-01-05' });              // opening carries the 4 Jan donation
assert.equal(b.opening, 1100); assert.equal(b.rows.length, 2); assert.equal(b.closing, 6600);
b = book(all, { q: 'patil' });
assert.equal(b.rows.length, 1); assert.equal(b.income, 10000);
b = book(all, { kind: 'expense', to: '2027-01-10' });
assert.equal(b.expense, 4500); assert.equal(b.closing, -4500);
const s = summary(all);
assert.equal(s.byMode.cash, -4500); assert.equal(s.byMode.bank, 10000); assert.equal(s.byMode.upi, 1100);
assert.equal(s.byCategory['expense:Decoration'].amount, 4500);
// one head used for money in and out stays two rows; paise don't drift; voucher 2 before 10 on the same day
const both = fromLedger([10, 2, 3].map((id, i) => ({ id, on_date: '2027-01-02', kind: i ? 'income' : 'expense', category: 'Miscellaneous', mode: 'cash', amount: i ? (i === 1 ? '0.10' : '0.20') : '50' })));
assert.deepEqual(Object.values(summary(both).byCategory).map((c) => [c.kind, c.amount]), [['expense', 50], ['income', 0.3]]);
assert.deepEqual(book(both, {}).rows.map((r) => [r.id, r.balance]), [[2, 0.1], [3, 0.3], [10, -49.7]]);
assert.deepEqual(perDay(all, 'income', '2027-01-05', 3).map((d) => d.amount), [0, 1100, 0]);
console.log('ledger: all passed');
