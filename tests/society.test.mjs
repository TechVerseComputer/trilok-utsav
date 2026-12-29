// Full rehearsal: 20 floors × 10 flats using the app against the real schema with RLS on (role 'authenticated'), then the
// accounts book checked against totals kept separately here (whole paise) and against SQL.
// Optional argument: a file to dump the resulting rows to (used to try the admin panel with a full society).
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, writeFileSync } from 'fs';
import { KINDS, normalizeFlat, normalizePhone, normalizeUtr } from '../src/lib/util.ts';
import { fromLedger, fromPayments, book, summary, perDay, voucherSlips, cleanHead, DONATION } from '../src/lib/ledger.ts';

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

const mrNum = (n) => String(n).replace(/\d/g, (c) => '०१२३४५६७८९'[c]);

// ── 1. 200 families register; 40 also have a second member. Flat numbers are typed in different ways.
const people = [];
for (let floor = 1; floor <= 20; floor++) for (let u = 1; u <= 10; u++) {
  const no = floor * 100 + u;
  people.push({ no, typed: pick([['A', `${no}`], ['', `A-${no}`], ['a', `a ${no}`], ['Wing A', `${no}`], ['', `A-${mrNum(no)}`], ['', `${no}-A`]]), name: `Family ${no}` });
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
  if (i >= 183) continue;                                   // the last 15 families are the mistake-makers of 5b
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
const VENDOR = { Decoration: 'Shree Decorators', 'Mahaprasad / food': 'Annapurna Caterers', 'Sound & lights': 'Om Sound', 'Puja samagri': 'Ganesh Puja Bhandar', Miscellaneous: 'Local purchase', 'Prizes & trophies': 'Trophy House', Sponsorship: 'Local sponsor', 'Extra donation': 'Well-wisher' };
const modes = ['cash', 'upi', 'bank', 'cheque'];
const vouchers = [];
for (let i = 0; i < 150; i++) {
  const kind = i % 4 === 0 ? 'income' : 'expense', v = { day: when()[0], kind, cat: pick(kind === 'income' ? inHeads : heads), mode: pick(kind === 'income' ? ['cash', 'cash', 'bank', 'cheque'] : ['upi', 'upi', 'upi', 'cash', 'bank', 'cheque']), paise: int(kind === 'income' ? 50000 : 5000, kind === 'income' ? 900000 : 300000) };
  const r = await q(`insert into ledger(on_date,kind,category,party,mode,amount,ref) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [v.day, v.kind, v.cat, VENDOR[v.cat], v.mode, (v.paise / 100).toFixed(2), `B-${i}`]);
  v.id = r[0].id; v.key = `l${v.id}`; vouchers.push(v);
}
for (const v of vouchers.slice(0, 12)) { v.paise += 1; v.mode = 'upi'; await db.query(`update ledger set amount=$1, mode='upi' where id=$2`, [(v.paise / 100).toFixed(2), v.id]); }
for (const v of vouchers.splice(20, 8)) await db.query(`delete from ledger where id=$1`, [v.id]);
mine.push(...vouchers);
await refused(`insert into ledger(kind,category,amount) values ('expense','x',-5)`, [], 'amount_check');
rep('Vouchers: added / edited / deleted', '150 / 12 / 8');

// ── 5b. Silly mistakes people really make. Each is tried the way the app would see it; the book must end up right.
const slips = [], human = mem.slice(183, 197).filter((p) => ![1905, 1910, 2005].includes(p.no)); let hu = 60000;
/** outcome: 'stopped' (app refused), 'warned' (app asked first), 'cleaned' (app corrected it), 'fixed' (person put it right later) */
const slip = (who, mistake, outcome, what, good) => { ok(good, `slip: ${mistake}`); slips.push([who, mistake, outcome, what]); };
const denied = async (s, p, msg) => { try { await db.query(s, p); return false; } catch (e) { return e.message.includes(msg); } };
const paid = async (p) => { await as(p.id); const n = Number((await q(`select my_flat_paid() n`))[0].n); await as(admin.id); return n; };
const send = async (p, u) => { await as(p.id); const r = (await q(`insert into payments(utr) values ($1) returning id`, [u]))[0].id; await as(admin.id); return r; };
const donated = (id, day, mode, amt) => mine.push({ key: `p${id}`, day, kind: 'income', cat: 'Flat donation', mode, paise: paise(amt) });
const cashIn = async (p, amt, day) => (await q(`insert into payments(user_id,amount,method,status,verified_at) values ($1,$2,'cash','verified',$3) returning id`, [p.id, amt, `${day}T11:00:00+05:30`]))[0].id;
const D = '2027-01-22', noon = `${D}T12:00:00+05:30`, today = '2027-01-26';
{ // members: profile
  const p = human[0], fl = (w, f) => { const n = normalizeFlat(w, f); return `${n.wing ?? ''}-${n.flat_no}`; };
  slip('Member', 'Mobile number with 9 digits', 'stopped', 'Asked to type a valid 10-digit number', normalizePhone('982001234') === null);
  slip('Member', 'Mobile number typed as ०९८२०० १२३४५ (Marathi digits, zero in front)', 'cleaned', 'Saved as +919820012345', normalizePhone('०९८२०० १२३४५') === '+919820012345');
  slip('Member', 'Flat typed as "A-१०१", "Wing A", "101-A", "Flat No. A/0101", "A wing 101"', 'cleaned', 'All saved as the same flat, A-101', [fl('', 'A-१०१'), fl('Wing A', '101'), fl('', '101-A'), fl('', 'Flat No. A/0101'), fl('', 'A wing 101')].every((x) => x === 'A-101'));
  await db.exec('reset role');
  slip('Member', 'Tries a Yahoo email instead of Gmail', 'stopped', 'Only Gmail accounts can register', await denied(`insert into auth.users(id,email) values (gen_random_uuid(),'patil@yahoo.co.in')`, [], 'Only Gmail'));
  const g = '00000000-0000-4000-8000-000000009999';
  await db.query(`insert into auth.users(id,email) values ($1,'inahurry@gmail.com')`, [g]); await as(g);
  slip('Member', 'Registers a name and pays before filling the profile', 'stopped', 'Told to complete name, phone and flat first', await denied(`insert into registrations(kind,participant) values ('singing','Riya')`, [], 'Complete your profile') && await denied(`insert into payments(utr) values ('499999999999')`, [], 'Complete your profile'));
  await as(admin.id); await db.query(`select delete_member($1)`, [g]);
  slip('Admin', 'Someone signed in and never filled anything', 'fixed', 'Admin deleted the empty member', (await q(`select 1 from profiles where id=$1`, [g])).length === 0);
  // wrong flat, pays, then corrects it
  const right = (await q(`select flat_no from profiles where id=$1`, [p.id]))[0].flat_no;
  await as(p.id); await db.query(`update profiles set flat_no='9999' where id=$1`, [p.id]);
  const id = await send(p, utr(hu++)); await verify(id, noon); donated(id, D, 'upi', 1100);
  await as(p.id); await db.query(`update profiles set flat_no=$1 where id=$2`, [right, p.id]);
  slip('Member', 'Saved the wrong flat number, paid, then corrected the flat', 'fixed', 'The ₹1,100 moved to the right flat by itself', await paid(p) === 1100);
}
{ // members: UPI payment
  const [, a, b, c, d] = human;
  slip('Member', 'Typed the mobile number in the UTR box', 'stopped', 'Asked for the full 12-digit UTR', normalizeUtr('9820012345') === null);
  slip('Member', 'Typed the amount (1100) in the UTR box', 'stopped', 'Asked for the full 12-digit UTR', normalizeUtr('1100') === null);
  slip('Member', 'Missed one digit of the UTR', 'stopped', 'Asked for the full 12-digit UTR', normalizeUtr('41235678901') === null);
  slip('Member', 'Pasted "UPI Ref No: 4123 5678 9012"', 'cleaned', 'Saved as 412356789012', normalizeUtr('UPI Ref No: 4123 5678 9012') === '412356789012');
  let id = await send(a, utr(hu)); await as(a.id);
  slip('Member', 'Pressed Submit twice for one payment', 'stopped', 'Second one refused; only one entry waiting', await denied(`insert into payments(utr) values ($1)`, [utr(hu)], 'already submitted') && (await q(`select 1 from payments`)).length === 1);
  await as(b.id);
  slip('Member', 'Sent the neighbour\'s UTR (screenshot was forwarded)', 'stopped', 'This UTR is already used', await denied(`insert into payments(utr) values ($1)`, [utr(hu)], 'payments_utr')); hu++;
  await as(admin.id); await verify(id, noon); donated(id, D, 'upi', 1100);
  id = await send(b, utr(hu++));                              // paid ₹1,000 by mistake
  await db.query(`update payments set amount=1000, status='verified', verified_at=$2 where id=$1`, [id, noon]); donated(id, D, 'upi', 1000); part++;
  slip('Member', 'Paid ₹1,000 instead of ₹1,100', 'fixed', 'Admin pressed "Part paid"; ₹1,000 in the ledger, ₹100 due', await paid(b) === 1000);
  id = await send(c, 'T2701221530987654321');                 // submitted without paying
  await db.query(`update payments set status='rejected', note='Payment not found' where id=$1`, [id]);
  slip('Member', 'Entered a UTR but the payment had failed', 'fixed', 'Admin rejected it; nothing in the ledger, flat still shows ₹1,100 due', await paid(c) === 0);
  id = await send(d, utr(hu++)); await as(d.id);
  slip('Member', 'Tried to change the amount after submitting', 'stopped', 'Members cannot edit a payment', (await db.query(`update payments set amount=1 where id=$1`, [id])).affectedRows === 0);
  await as(admin.id); await verify(id, noon); donated(id, D, 'upi', 1100);
}
{ // members: names
  const p = human[1]; await as(p.id);
  slip('Member', 'Left the name blank in a sign-up', 'stopped', 'Asked to enter the name', await denied(`insert into registrations(kind,participant) values ('singing','')`, [], 'participant_check'));
  const r = (await q(`insert into registrations(kind,participant) values ('solo_dance','Singing entry by mistake') returning id`))[0].id;
  slip('Member', 'Picked Dance instead of Singing', 'fixed', 'Member removed the entry and added it again', (await db.query(`delete from registrations where id=$1`, [r])).affectedRows === 1);
  await as(admin.id); const e = (await q(`insert into registrations(user_id,kind,participant,status) values ($1,'elder','श्री. चुकीने नाकारले','rejected') returning id`, [p.id]))[0].id;
  await db.query(`update registrations set status='approved' where id=$1`, [e]);
  slip('Admin', 'Rejected an elder\'s name by mistake', 'fixed', 'Pressed Approve; the name is back', (await q(`select status from registrations where id=$1`, [e]))[0].status === 'approved');
  await db.query(`update settings set reg_deadline='2026-01-10'`); await as(human[5].id);
  const shut = await denied(`insert into registrations(kind,participant) values ('elder','x')`, [], 'closed');
  await as(admin.id); await db.query(`update settings set reg_deadline='2099-01-01'`); await as(human[5].id);
  const open = (await q(`insert into registrations(kind,participant) values ('elder','सौ. आजी') returning id`)).length === 1; await as(admin.id);
  slip('Admin', 'Typed the wrong year in the last date (2026)', 'fixed', 'Sign-ups closed at once, opened again when corrected; nothing lost', shut && open);
}
{ // committee: donations
  const [, , , , , a, b, c, d, e, f] = human;
  let id = await cashIn(a, 1100, D);                          // cash was from b
  await db.query(`update payments set status='rejected', note='Entered for the wrong flat', verified_at=null where id=$1`, [id]);
  id = await cashIn(b, 1100, D); donated(id, D, 'cash', 1100);
  slip('Admin', 'Entered cash against the wrong flat', 'fixed', 'Rejected it and entered it for the right flat; counted once', await paid(a) === 0 && await paid(b) === 1100);
  slip('Admin', 'Entered the same cash twice', 'warned', '"Flat has only ₹0 due. Record anyway?" → Cancel', 1100 > 1100 - await paid(b));
  id = await cashIn(c, 11000, D);                             // ignored the warning, corrected next day
  await db.query(`update payments set amount=1100 where id=$1`, [id]); donated(id, D, 'cash', 1100);
  slip('Admin', 'Typed ₹11,000 instead of ₹1,100 and ignored the warning', 'fixed', '"Correct amount" → 1100; the date stays the same', await paid(c) === 1100);
  slip('Admin', 'Typed -500 or 0 as cash', 'stopped', 'Amount must be more than zero', await denied(`insert into payments(user_id,amount,method,status) values ($1,-500,'cash','verified')`, [d.id], 'amount_check') && await denied(`insert into payments(user_id,amount,method,status) values ($1,0,'cash','verified')`, [d.id], 'amount_check'));
  id = await send(d, utr(hu++)); await verify(id, noon);      // approved without checking the bank
  await db.query(`update payments set status='rejected', note='Not in bank', verified_at=null where id=$1`, [id]);
  slip('Admin', 'Approved a payment that never reached the bank', 'fixed', 'Rejected later; it left the ledger and the flat shows ₹1,100 due', await paid(d) === 0);
  const u = utr(hu++); id = await send(e, u);                 // rejected by mistake, then approved
  await db.query(`update payments set status='rejected', note='x' where id=$1`, [id]); await verify(id, noon); donated(id, D, 'upi', 1100);
  slip('Admin', 'Rejected a good payment by mistake', 'fixed', 'Pressed Verify; back in the ledger once', await paid(e) === 1100);
  const id1 = await send(f, utr(hu)); await db.query(`update payments set status='rejected' where id=$1`, [id1]);
  const id2 = await send(f, utr(hu++)); await verify(id2, noon); donated(id2, D, 'upi', 1100);
  slip('Admin', 'Approved both the old and the resent entry of one UTR', 'stopped', 'The UTR is already used by another payment', await denied(`update payments set status='verified' where id=$1`, [id1], 'payments_utr'));
  const k = human[0], extra = (await q(`insert into payments(user_id,amount,method,utr,status,verified_at) values ($1,100,'upi',$2,'verified',$3) returning id,method,utr,status`, [human[2].id, utr(hu), noon]))[0]; donated(extra.id, D, 'upi', 100); part++;
  slip('Member', 'Paid by UPI but never entered the UTR', 'fixed', 'Admin recorded it as UPI with the UTR; cash in hand is not touched', extra.method === 'upi' && extra.status === 'verified' && await paid(human[2]) === 1100);
  slip('Admin', 'Recorded a UPI payment whose UTR is already in the list', 'stopped', 'Told to find that entry and press Verify', await denied(`insert into payments(user_id,amount,method,utr,status) values ($1,1100,'upi',$2,'verified')`, [k.id, utr(hu++)], 'payments_utr'));
  slip('Admin', 'Tried to delete a member who has paid', 'stopped', 'A paid member stays in the accounts', await denied(`select delete_member($1)`, [e.id], 'verified donation'));
  slip('Admin', 'Tried to delete own login', 'stopped', 'You cannot delete your own account', await denied(`select delete_member($1)`, [admin.id], 'your own account'));
  const before = (await q(`select sum(amount) s from payments where status='verified'`))[0].s;
  await db.query(`update settings set fee=100`); const lower = await paid(b); await db.query(`update settings set fee=1100`);
  slip('Admin', 'Saved the donation as ₹100, then corrected it to ₹1,100', 'fixed', 'Money already received did not change', lower === 1100 && (await q(`select sum(amount) s from payments where status='verified'`))[0].s === before);
}
{ // committee: vouchers, through the same checks as the voucher form
  const bookNow = async () => [...fromLedger((await q(`select id, on_date::text on_date, kind, category, party, mode, amount, ref, note from ledger`))), ...fromPayments((await q(`select * from payments`)).map((r) => ({ ...r, verified_at: r.verified_at?.toISOString(), created_at: r.created_at.toISOString() })), () => '', 1100)];
  const save = async (v) => (await q(`insert into ledger(on_date,kind,category,party,mode,amount,ref,note) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [v.day, v.kind, v.cat, v.party, v.mode, (v.paise / 100).toFixed(2), v.ref, v.note ?? null]))[0].id;
  const keep = (v, id) => mine.push({ ...v, key: `l${id}` }), ask = async (v, skip) => voucherSlips({ date: v.day, kind: v.kind, amount: v.paise / 100, party: v.party, mode: v.mode }, (await bookNow()).filter((e) => e.id !== skip || e.auto), today).map((s) => s[0]).join(' ');
  const flowers = { day: D, kind: 'expense', cat: 'Decoration', party: 'Sai Flowers', mode: 'cash', paise: 450000, ref: 'SF-118' };
  slip('Admin', 'A correct bill, entered normally', 'cleaned', 'No false alarm', await ask(flowers) === '');
  let id = await save(flowers); keep(flowers, id);
  slip('Admin', 'Entered the same bill a second time', 'warned', '"The same entry is already in the book" → Cancel', (await ask({ ...flowers, party: 'sai flowers ' })).includes('already in the book'));
  const caterer = { day: D, kind: 'expense', cat: 'Mahaprasad / food', party: 'Annapurna Caterers', mode: 'upi', paise: 2500000, ref: 'AC-77' };
  slip('Admin', 'One zero extra: ₹2,50,000 for a ₹25,000 bill', 'warned', '"More than the balance left" → corrected before saving', (await ask({ ...caterer, paise: 25000000 })).includes('more than the balance'));
  const inHand = summary(await bookNow()).byMode.cash;
  slip('Admin', 'Marked a UPI payment as cash, more than the cash in hand', 'warned', '"More than the cash in hand. Was it paid by UPI or bank?" → changed to UPI', (await ask({ ...caterer, mode: 'cash', paise: paise(inHand) + 100 })).includes('cash in hand'));
  id = await save(caterer); keep(caterer, id);
  slip('Admin', 'Wrong year in the voucher date (2028)', 'warned', '"The date is in the future" → corrected', (await ask({ ...flowers, day: '2028-01-22' })).includes('future'));
  slip('Admin', 'Old year in the voucher date (2025)', 'warned', '"More than 6 months old" → corrected', (await ask({ ...flowers, day: '2025-01-22' })).includes('6 months'));
  slip('Admin', 'Typed the head as " decoration "', 'cleaned', 'Joined to the existing head "Decoration"', cleanHead(' decoration ', heads) === 'Decoration');
  slip('Admin', 'Entered a flat donation as a voucher too', 'stopped', 'Told to use the Donations page, or it counts twice', cleanHead('flat Donation', [DONATION]) === DONATION);
  const tent = { day: '2027-01-23', kind: 'income', cat: 'Miscellaneous', party: 'Ganesh Mandap', mode: 'cash', paise: 800000, ref: 'GM-9' };
  id = await save(tent); await db.query(`update ledger set kind='expense' where id=$1`, [id]); keep({ ...tent, kind: 'expense' }, id);
  slip('Admin', 'Saved an ₹8,000 expense as income', 'fixed', 'Edit → Expense; balance corrected by ₹16,000', (await bookNow()).find((e) => e.key === `l${id}`).kind === 'expense');
  const sound = { day: '2027-01-24', kind: 'expense', cat: 'Sound & lights', party: 'Om Sound', mode: 'upi', paise: 765050, ref: 'OS-31' };
  id = await save({ ...sound, paise: 756050 }); await db.query(`update ledger set amount=7650.50 where id=$1`, [id]); keep(sound, id);
  slip('Admin', 'Digits swapped: ₹7,560.50 for ₹7,650.50', 'fixed', 'Edited after matching the bill', (await bookNow()).find((e) => e.key === `l${id}`).amount === 7650.5);
  const gifts = { day: '2027-01-24', kind: 'expense', cat: 'Prizes & trophies', party: 'Trophy House', mode: 'cash', paise: 620000, ref: 'TH-5' };
  id = await save(gifts); await db.query(`delete from ledger where id=$1`, [id]); const again = await save({ ...gifts, note: 'Re-entered' }); keep(gifts, again);
  slip('Admin', 'Deleted the wrong voucher', 'fixed', 'Entered again from the bill (the app asks before deleting)', again !== id);
  slip('Admin', 'Left the amount or head blank', 'stopped', 'Not saved', await denied(`insert into ledger(kind,category,amount) values ('expense','',10)`, [], 'category_check') && await denied(`insert into ledger(kind,category,amount) values ('expense','x',0)`, [], 'amount_check'));
}
rep('Human mistakes: stopped / warned / cleaned up by the app / put right by a person', ['stopped', 'warned', 'cleaned', 'fixed'].map((k) => slips.filter((s) => s[2] === k).length).join(' / '));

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
if (process.argv[2]) { await as(admin.id); writeFileSync(process.argv[2], JSON.stringify({ profiles: M, payments: P, ledger: L, registrations: text(await q(`select * from registrations`)), items: await q(`select * from items`), settings: text(await q(`select *, reg_deadline::text reg_deadline from settings`)), slips, report, checks, expected: { income: b.income, expense: b.expense, closing: b.closing, upi, cash } })); }
console.log(fails ? `society: ${fails} of ${checks} FAILED` : `society: all ${checks} checks passed`);
process.exit(fails ? 1 : 0);
