// Accounts book logic (no DOM, no network) — tested in tests/lib.test.mjs.
// Entries = manual vouchers from the `ledger` table + verified donations from `payments` (read-only here).

export type Entry = {
  key: string; id: number | null; auto: boolean;          // auto = donation from payments, edit it in Payments
  date: string;                                            // YYYY-MM-DD (India time)
  kind: 'income' | 'expense'; category: string; party: string; mode: string;
  amount: number; ref: string; note: string;
};
export type Filter = { q?: string; from?: string; to?: string; kind?: string; category?: string; mode?: string };

export const DONATION = 'Flat donation';
export const CATEGORIES = {
  income: [DONATION, 'Sponsorship', 'Extra donation', 'Stall / ad income', 'Other income'],
  expense: ['Decoration', 'Puja samagri', 'Mahaprasad / food', 'Prizes & trophies', 'Sound & lights', 'Mandap / chairs', 'Printing & banners', 'Lucky draw gifts', 'Games material', 'Transport', 'Miscellaneous'],
};

/** India-time calendar date of an ISO timestamp. */
export const istDate = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });

type Row = Record<string, any>;
export function fromLedger(rows: Row[]): Entry[] {
  return rows.map((r) => ({ key: `l${r.id}`, id: r.id, auto: false, date: String(r.on_date), kind: r.kind, category: r.category,
    party: r.party ?? '', mode: r.mode, amount: Number(r.amount), ref: r.ref ?? '', note: r.note ?? '' }));
}
/** A donation smaller than the fee is noted as a part payment; the book always takes the amount really received. */
export function fromPayments(pays: Row[], label: (userId: string) => string, fee = 0): Entry[] {
  return pays.filter((p) => p.status === 'verified').map((p) => ({ key: `p${p.id}`, id: p.id, auto: true, date: istDate(p.verified_at ?? p.created_at),
    kind: 'income', category: DONATION, party: label(p.user_id), mode: p.method === 'cash' ? 'cash' : 'upi', amount: Number(p.amount), ref: p.utr ?? '', note: Number(p.amount) < fee ? 'Part payment' : '' }));
}

/** Round to paise: plain JS sums drift (0.1 + 0.2). */
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Oldest first; same day keeps a stable order. */
export const sortEntries = (e: Entry[]) => [...e].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key, 'en', { numeric: true }));   // voucher 2 before voucher 10

/** Everything except the date range (that is applied separately so the opening balance can use earlier rows). */
function matches(e: Entry, f: Filter) {
  const q = (f.q ?? '').trim().toLowerCase();
  return (!f.kind || e.kind === f.kind) && (!f.category || e.category === f.category) && (!f.mode || e.mode === f.mode)
    && (!q || [e.category, e.party, e.ref, e.note, String(e.amount)].some((s) => s.toLowerCase().includes(q)));
}

/** Rows to show with running balance, plus opening (before `from`) and closing balance, Tally style. */
export function book(all: Entry[], f: Filter) {
  const sel = sortEntries(all).filter((e) => matches(e, f));
  const signed = (e: Entry) => (e.kind === 'income' ? e.amount : -e.amount);
  const opening = r2(sel.filter((e) => f.from && e.date < f.from).reduce((s, e) => s + signed(e), 0));
  let bal = opening;
  const rows = sel.filter((e) => (!f.from || e.date >= f.from) && (!f.to || e.date <= f.to)).map((e) => ({ ...e, balance: (bal = r2(bal + signed(e))) }));
  const income = r2(rows.filter((e) => e.kind === 'income').reduce((s, e) => s + e.amount, 0));
  const expense = r2(rows.filter((e) => e.kind === 'expense').reduce((s, e) => s + e.amount, 0));
  return { rows, opening, income, expense, closing: r2(opening + income - expense) };
}

/** Net money per mode (cash in hand, UPI/bank balance) and totals per head. A head used for both income and expense gives two rows. */
export function summary(all: Entry[]) {
  const byMode: Record<string, number> = {}, byCategory: Record<string, { name: string; kind: string; amount: number; count: number }> = {};
  for (const e of all) {
    byMode[e.mode] = r2((byMode[e.mode] ?? 0) + (e.kind === 'income' ? e.amount : -e.amount));
    const c = (byCategory[`${e.kind}:${e.category}`] ??= { name: e.category, kind: e.kind, amount: 0, count: 0 });
    c.amount = r2(c.amount + e.amount); c.count++;
  }
  return { byMode, byCategory };
}

/** Amount per day for the last `days` days ending `end` (YYYY-MM-DD), for the dashboard bars. */
export function perDay(all: Entry[], kind: Entry['kind'], end: string, days: number) {
  const out: { date: string; amount: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - i);
    const date = d.toISOString().slice(0, 10);
    out.push({ date, amount: r2(all.filter((e) => e.kind === kind && e.date === date).reduce((s, e) => s + e.amount, 0)) });
  }
  return out;
}
