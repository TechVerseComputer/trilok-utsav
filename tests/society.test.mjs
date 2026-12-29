// Full rehearsal: 20 floors × 10 flats using the app against the real schema with RLS on (role 'authenticated'), then the
// accounts book checked against totals kept separately here (whole paise) and against SQL.
// Optional argument: a file to dump the resulting rows to (used to try the admin panel with a full society).
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, writeFileSync } from 'fs';
import { KINDS, normalizeFlat, normalizePhone, normalizeUtr } from '../src/lib/util.ts';
import { fromLedger, fromPayments, book, summary, perDay } from '../src/lib/ledger.ts';

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated;
create schema auth; grant usage on schema auth to authenticated, anon;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
create schema storage;
create table storage.buckets (id text primary key, name text, public bool, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id serial, bucket_id text, name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;`);
await db.exec(readFileSync(new URL('../docs/schema.sql', import.meta.url), 'utf8'));

let fails = 0, checks = 0;
const ok = (c, m) => { checks++; if (!c) { fails++; console.log('  FAIL', m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
const report = [];
const rep = (name, n) => report.push([name, n]);
const as = (u) => db.exec(`reset role; select set_config('app.uid', '${u ?? ''}', false); set role ${u ? 'authenticated' : 'anon'}`);
const q = async (s, p) => (await db.query(s, p)).rows;
const refused = async (s, p, msg) => { try { await db.query(s, p); ok(false, `should be refused: ${msg}`); } catch (e) { ok(e.message.includes(msg), `${msg} / got: ${e.message}`); } };
let seed = 26012027; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1)), pick = (a) => a[int(0, a.length - 1)];
const paise = (n) => Math.round(Number(n) * 100);

// ── 1. 200 families register; 40 also have a second member. Flat numbers are typed in different ways.
const people = [];
for (let floor = 1; floor <= 20; floor++) for (let u = 1; u <= 10; u++) {
  const no = floor * 100 + u;
  people.push({ no, typed: pick([['A', `${no}`], ['', `A-${no}`], ['a', `a ${no}`], ['A wing', `${no}`]]), name: `Family ${no}` });
  if (no % 5 === 0) people.push({ no, second: true, typed: pick([['A', `${no}`], ['', `A${no}`]]), name: `Spouse ${no}` });
}
await db.exec('reset role');
await refused(`insert into auth.users(id,email) values (gen_random_uuid(),'x@yahoo.com')`, [], 'Only Gmail');
for (const [i, p] of people.entries()) {
  p.id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
  await db.query(`insert into auth.users(id,email) values ($1,$2)`, [p.id, `flat${p.no}${p.second ? 'b' : ''}@gmail.com`]);
}
await db.query(`insert into admin_emails values ('flat101@gmail.com'), ('flat2010@gmail.com')`);
const admin = people[0], mem = people.filter((p) => !p.second && p.no !== 101 && p.no !== 2010);
for (const p of people) {
  await as(p.id);
  const { wing, flat_no } = normalizeFlat(...p.typed);
  await db.query(`update profiles set full_name=$1, phone=$2, wing=$3, flat_no=$4 where id=$5`, [p.name, normalizePhone(`98${String(10000000 + p.no * 10 + (p.second ? 1 : 0))}`), wing, flat_no, p.id]);
}
await as(admin.id);
eq((await q(`select count(distinct (wing, flat_no))::int n, count(*)::int m from profiles`))[0], { n: 200, m: people.length }, 'every spelling lands on 200 flats');
rep('Registration: 200 flats, 20 floors, 2 admins', `${people.length} members`);

// ── 2. Members can't cheat or see others
const [x, y] = mem;
await as(x.id);
await refused(`update profiles set role='admin' where id=$1`, [x.id], 'Only an admin');
await db.query(`update profiles set email='someoneelse@gmail.com' where id=$1`, [x.id]);
eq((await q(`select email from profiles`)), [{ email: `flat${x.no}@gmail.com` }], 'sees only self; email cannot be changed');
eq((await db.query(`update settings set fee=1`)).affectedRows, 0, 'member cannot change the fee');
eq((await db.query(`update profiles set flat_no='1' where id=$1`, [y.id])).affectedRows, 0, "member cannot edit another member's profile");
await refused(`insert into items(kind,title_en,title_mr) values ('rule','x','x')`, [], 'row-level security');
await refused(`insert into ledger(kind,category,amount) values ('income','x',1)`, [], 'row-level security');
await refused(`insert into payments(user_id,utr) values ($1,'111111111111')`, [y.id], 'row-level security');
await refused(`select delete_member($1)`, [y.id], 'Only admins');
await as(null);
await refused(`select * from profiles`, [], 'permission denied'); await refused(`select * from payments`, [], 'permission denied'); await refused(`select * from ledger`, [], 'permission denied');
eq((await q(`select count(*)::int n from items`))[0].n > 0, true, 'visitors can read the programme');
rep('Security: cheating and privacy attempts blocked', '12 attempts');

// ── 3. Name sign-ups of every type, about 5–6 per family (over 1,000 rows)
const kinds = Object.keys(KINDS), want = Object.fromEntries(kinds.map((k) => [k, 0])), regIds = [];
for (const p of people.filter((p) => !p.second)) {
  await as(p.id);
  for (const k of kinds) {
    if (rnd() > 0.92) continue;
    const r = await q(`insert into registrations(kind,participant,details,status,photo) values ($1,$2,$3,'approved',$4) returning id,status`, [k, k === 'elder' ? `श्री. आजोबा ${p.no}` : `${KINDS[k].en} ${p.no}`, k === 'elder' ? `वय ${int(75, 95)}` : 'details', k === 'felicitation' ? `${p.id}/1.jpg` : null]);
    if (p !== admin && p.no !== 2010) ok(r[0].status === 'pending', 'member sign-up waits for approval');
    regIds.push([r[0].id, p]); want[k]++;
  }
}
await as(x.id);
await refused(`insert into registrations(kind,participant) values ('cooking','x')`, [], 'kind_check');
await refused(`insert into registrations(kind,participant) values ('elder','')`, [], 'participant_check');
eq((await q(`select count(*)::int n from registrations where user_id<>$1`, [x.id]))[0].n, 0, "member sees no one else's sign-ups");
await as(admin.id);
const got = Object.fromEntries((await q(`select kind, count(*)::int n from registrations group by kind`)).map((r) => [r.kind, r.n]));
for (const k of kinds) eq(got[k], want[k], `sign-up count ${k}`);
for (const [i, [id]] of regIds.entries()) await db.query(`update registrations set status=$1 where id=$2`, [i % 25 === 0 ? 'rejected' : i % 7 === 0 ? 'pending' : 'approved', id]);
await db.query(`update settings set reg_deadline = (now() at time zone 'Asia/Kolkata')::date - 1`);
await as(x.id); await refused(`insert into registrations(kind,participant) values ('elder','Late')`, [], 'Registration is closed');
await as(admin.id); await db.query(`insert into registrations(user_id,kind,participant) values ($1,'elder','Late, added by committee')`, [x.id]);
await db.query(`update settings set reg_deadline = '2099-01-01'`);
rep('Sign-ups: all 6 types, approve / reject / after deadline', `${regIds.length + 1} entries, ${want.elder + 1} elders`);

// ── 4. Donations. `mine` is this test's own book, in paise.
const mine = []; let upi = 0, cash = 0, rejected = 0, dup = 0, double = 0, part = 0;
const verify = async (id, at) => db.query(`update payments set status='verified', verified_at=$2 where id=$1`, [id, at]);
const when = () => { const d = int(1, 24), h = int(0, 23), m = int(0, 59); return [`2027-01-${String(d).padStart(2, '0')}`, `2027-01-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+05:30`]; };
const utr = (n) => normalizeUtr(` ${String(400000000000 + n * 7919)} `);
for (const [i, p] of mem.entries()) {
  if (i >= 183) continue;                                   // 15 families never pay
  if (i >= 168) {                                           // 15 pay cash to the committee
    const [day, at] = when(); await as(admin.id);
    const amt = i === 168 ? 500.5 : i < 174 ? 500 : 1100;   // 6 flats pay only part in cash
    const r = await q(`insert into payments(user_id,amount,method,status,verified_at) values ($1,$2,'cash','verified',$3) returning id`, [p.id, amt, at]);
    mine.push({ key: `p${r[0].id}`, day, kind: 'income', cat: 'Flat donation', mode: 'cash', paise: paise(amt) }); cash++;
    if (amt < 1100) {
      part++; await as(p.id);
      eq(Number((await q(`select my_flat_paid() n`))[0].n), amt, 'member sees what the flat has paid');
      if (i > 170) continue;                                // 3 leave the balance unpaid, 3 pay it by UPI
      const b = (await q(`insert into payments(utr,amount) values ($1,1) returning id,amount`, [utr(i + 30000)]))[0];
      eq(paise(b.amount), 110000 - paise(amt), 'second payment is exactly the balance');
      await as(admin.id); await verify(b.id, at); upi++;
      mine.push({ key: `p${b.id}`, day, kind: 'income', cat: 'Flat donation', mode: 'upi', paise: paise(b.amount) });
      await as(p.id); await refused(`insert into payments(utr) values ($1)`, [utr(i + 40000)], 'already received');
    }
    continue;
  }
  await as(p.id);
  if (i > 0 && i % 30 === 0) { await refused(`insert into payments(utr) values ($1)`, [utr(i - 1)], 'payments_utr'); dup++; }   // someone else's UTR
  let id = (await q(`insert into payments(utr,amount,status) values ($1,1,'verified') returning id,amount,status`, [utr(i)]))[0];
  ok(Number(id.amount) === 1100 && id.status === 'pending', 'amount and status are fixed by the server');
  await refused(`insert into payments(utr) values ($1)`, [utr(i + 5000)], 'already submitted');
  eq((await db.query(`update payments set status='verified' where id=$1`, [id.id])).affectedRows, 0, 'member cannot approve own payment');
  await as(admin.id);
  if (i % 20 === 7) {                                       // wrong UTR → rejected → sent again
    await db.query(`update payments set status='rejected', note='Payment not found', verified_at=null where id=$1`, [id.id]); rejected++;
    await as(p.id); id = (await q(`insert into payments(utr) values ($1) returning id`, [utr(i + 9000)]))[0]; await as(admin.id);
  }
  if (i % 15 === 14) continue;                              // still waiting for approval
  const [day, at] = i === 0 ? ['2027-01-05', '2027-01-04T18:30:00Z'] : i === 1 ? ['2027-01-04', '2027-01-04T18:29:59Z'] : when();   // midnight in India
  await verify(id.id, at); upi++;
  mine.push({ key: `p${id.id}`, day, kind: 'income', cat: 'Flat donation', mode: 'upi', paise: 110000 });
}
{ // the flat's donation is in: another family member is told so instead of paying again
  const paidNos = new Set((await q(`select p.flat_no from payments x join profiles p on p.id=x.user_id where x.status='verified' group by 1 having sum(x.amount)>=1100`)).map((r) => Number(r.flat_no)));
  const wives = people.filter((p) => p.second && paidNos.has(p.no)); ok(wives.length > 20, 'families with two members');
  for (const p of wives) { await as(p.id); eq(Number((await q(`select my_flat_paid() n`))[0].n) >= 1100, true, 'family total visible'); await refused(`insert into payments(utr) values ($1)`, [utr(p.no + 20000)], 'already received'); }
  await refused(`select flat_paid($1)`, [admin.id], 'permission denied');
  await as(admin.id);
}
for (const no of [1905, 1910, 2005]) {   // husband and wife both sent money before either was checked: both amounts go in the book
  const ids = [];
  for (const p of people.filter((p) => p.no === no)) { await as(p.id); ids.push((await q(`insert into payments(utr) values ($1) returning id`, [utr(no + (p.second ? 20000 : 50000))]))[0].id); }
  await as(admin.id); double++;
  for (const id of ids) { await verify(id, '2027-01-20T12:00:00+05:30'); upi++; mine.push({ key: `p${id}`, day: '2027-01-20', kind: 'income', cat: 'Flat donation', mode: 'upi', paise: 110000 }); }
}
await refused(`insert into payments(user_id,amount,method,status) values ($1,-100,'cash','verified')`, [x.id], 'amount_check');
rep('Donations: UPI approved / cash / rejected & resent / same UTR reused (blocked) / part paid / two from one flat', `${upi} / ${cash} / ${rejected} / ${dup} / ${part} / ${double}`);

// ── 5. Vouchers with paise, heads used both ways, edits and deletes
const heads = ['Decoration', 'Mahaprasad / food', 'Sound & lights', 'Puja samagri', 'Miscellaneous', 'Prizes & trophies'], inHeads = ['Sponsorship', 'Extra donation', 'Miscellaneous'];
const modes = ['cash', 'upi', 'bank', 'cheque'];
const vouchers = [];
for (let i = 0; i < 150; i++) {
  const kind = i % 4 === 0 ? 'income' : 'expense', v = { day: when()[0], kind, cat: pick(kind === 'income' ? inHeads : heads), mode: pick(modes), paise: int(100, kind === 'income' ? 900000 : 300000) };
  const r = await q(`insert into ledger(on_date,kind,category,party,mode,amount,ref) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [v.day, v.kind, v.cat, `Party ${i}`, v.mode, (v.paise / 100).toFixed(2), `B-${i}`]);
  v.id = r[0].id; v.key = `l${v.id}`; vouchers.push(v);
}
for (const v of vouchers.slice(0, 12)) { v.paise += 1; v.mode = 'bank'; await db.query(`update ledger set amount=$1, mode='bank' where id=$2`, [(v.paise / 100).toFixed(2), v.id]); }
for (const v of vouchers.splice(20, 8)) await db.query(`delete from ledger where id=$1`, [v.id]);
mine.push(...vouchers);
await refused(`insert into ledger(kind,category,amount) values ('expense','x',-5)`, [], 'amount_check');
rep('Vouchers: added / edited / deleted', '150 / 12 / 8');

// ── 6. Deleting members
const unpaid = mem.at(-1), before = (await q(`select sum(amount) s from payments where status='verified'`))[0].s;
await refused(`select delete_member($1)`, [x.id], 'verified donation'); await refused(`select delete_member($1)`, [admin.id], 'your own account');
await db.query(`select delete_member($1)`, [unpaid.id]);
eq((await q(`select sum(amount) s from payments where status='verified'`))[0].s, before, 'deleting an unpaid member leaves the money unchanged');

// ── 7. Ledger: app's book vs this test's book vs SQL
const text = (rows) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])));
const L = text(await q(`select id, on_date::text on_date, kind, category, party, mode, amount, ref, note, created_at from ledger`)), P = text(await q(`select * from payments`)), M = text(await q(`select * from profiles`));
const all = [...fromLedger(L), ...fromPayments(P, (id) => M.find((m) => m.id === id).flat_no, 1100)];
eq(all.filter((e) => e.note === 'Part payment').length, part + 3, 'part payments and their balances are marked in the book');
const sum = (rows) => rows.reduce((s, e) => s + (e.kind === 'income' ? e.paise : -e.paise), 0), only = (rows, k) => rows.filter((e) => e.kind === k).reduce((s, e) => s + e.paise, 0);
eq(all.length, mine.length, 'entries in the book');
const sql = (await q(`select (select sum(amount) from payments where status='verified') + (select sum(amount) from ledger where kind='income') i, (select sum(amount) from ledger where kind='expense') e`))[0];
const b = book(all, {});
eq([paise(b.income), paise(b.expense)], [only(mine, 'income'), only(mine, 'expense')], 'total income and expense vs own book');
eq([b.income, b.expense, b.closing], [Number(sql.i), Number(sql.e), Number((sql.i - sql.e).toFixed(2))], 'totals vs SQL, exact to the paisa');
let run = 0; for (const r of b.rows) { run += r.kind === 'income' ? paise(r.amount) : -paise(r.amount); if (paise(r.balance) !== run || r.balance !== run / 100) { ok(false, `running balance at ${r.key}`); break; } }
eq(run / 100, b.closing, 'last running balance = closing');
eq(b.rows.map((r) => r.date), mine.map((e) => e.day).sort(), 'every entry on its India-time day, in order');
ok(b.rows.every((r, i) => !i || r.date !== b.rows[i - 1].date || r.auto !== b.rows[i - 1].auto || r.id > b.rows[i - 1].id), 'same-day vouchers in entry order');
let combos = 0;
for (let i = 0; i < 400; i++) {
  const f = { from: rnd() < .6 ? when()[0] : '', to: rnd() < .6 ? when()[0] : '', kind: pick(['', 'income', 'expense']), category: pick(['', '', 'Flat donation', ...heads]), mode: pick(['', '', ...modes]) };
  const sel = mine.filter((e) => (!f.kind || e.kind === f.kind) && (!f.category || e.cat === f.category) && (!f.mode || e.mode === f.mode));
  const inR = sel.filter((e) => (!f.from || e.day >= f.from) && (!f.to || e.day <= f.to)), op = f.from ? sum(sel.filter((e) => e.day < f.from)) : 0, r = book(all, f);
  eq([r.rows.length, paise(r.opening), paise(r.income), paise(r.expense), paise(r.closing)], [inR.length, op, only(inR, 'income'), only(inR, 'expense'), op + sum(inR)], `filter ${JSON.stringify(f)}`); combos++;
}
const s = summary(all);
for (const m of modes) eq(paise(s.byMode[m] ?? 0), sum(mine.filter((e) => e.mode === m)), `balance in ${m}`);
eq(paise(Object.values(s.byMode).reduce((a, v) => a + v, 0)), paise(b.closing), 'cash + UPI + bank + cheque = closing');
for (const k of ['income', 'expense']) eq(paise(Object.values(s.byCategory).filter((c) => c.kind === k).reduce((a, c) => a + c.amount, 0)), only(mine, k), `heads add up to total ${k}`);
for (const k of ['income', 'expense']) eq(perDay(all, k, '2027-01-31', 31).reduce((a, d) => a + paise(d.amount), 0), only(mine, k), `daily bars add up to total ${k}`);
rep('Ledger: filter / date-range combinations matched', combos);

console.log('\n200-family rehearsal'); for (const [n, v] of report) console.log(`  ${n}: ${v}`);
const inr = (n) => n.toLocaleString('en-IN', { minimumFractionDigits: 2 });
console.log(`  Income ₹${inr(b.income)}  Expense ₹${inr(b.expense)}  Closing ₹${inr(b.closing)}  (${b.rows.length} entries)`);
console.log(`  By mode: ${Object.entries(s.byMode).map(([k, v]) => `${k} ₹${inr(v)}`).join(', ')}`);
if (process.argv[2]) { await as(admin.id); writeFileSync(process.argv[2], JSON.stringify({ profiles: M, payments: P, ledger: L, registrations: text(await q(`select * from registrations`)), items: await q(`select * from items`), settings: text(await q(`select *, reg_deadline::text reg_deadline from settings`)), expected: { income: b.income, expense: b.expense, closing: b.closing, upi, cash } })); }
console.log(fails ? `society: ${fails} of ${checks} FAILED` : `society: all ${checks} checks passed`);
process.exit(fails ? 1 : 0);
