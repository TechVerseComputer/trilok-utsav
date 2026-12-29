// Runs docs/schema.sql in in-memory Postgres (Supabase parts stubbed) and checks the trigger rules. RLS is checked where the test switches to the 'authenticated' role.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';
const db = new PGlite();
await db.exec(`
create role anon; create role authenticated;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
create schema storage;
create table storage.buckets (id text primary key, name text, public bool, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id serial, bucket_id text, name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;`);
await db.exec(readFileSync(new URL('../docs/schema.sql', import.meta.url), 'utf8'));

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } };
const one = async (s) => (await db.query(s)).rows[0];
const as = (u) => db.exec(`select set_config('app.uid', '${u}', false)`);
const expectErr = async (s, msg) => { try { await db.exec(s); ok(false, 'expected error: ' + msg); } catch (e) { ok(e.message.includes(msg), msg + ' / got: ' + e.message); } };
const A = '00000000-0000-0000-0000-000000000001', M = '00000000-0000-0000-0000-000000000002';

await db.exec(`insert into auth.users(id,email) values ('${A}','Admin@Gmail.com'),('${M}','m@gmail.com'); update profiles set role='admin' where id='${A}';`);
await expectErr(`insert into auth.users(id,email) values ('00000000-0000-0000-0000-000000000099','x@yahoo.com')`, 'Only Gmail');
ok((await one(`select email from profiles where id='${A}'`)).email === 'admin@gmail.com', 'email lower-cased');

await as(M);
await expectErr(`update profiles set role='admin' where id='${M}'`, 'Only an admin');
await expectErr(`insert into payments(utr) values ('ABC123456')`, 'Complete your profile');
await expectErr(`insert into registrations(kind, participant) values ('singing','Me')`, 'Complete your profile');
await db.exec(`update profiles set full_name='Member', phone='+919876543210', wing='A', flat_no='702' where id='${M}'`);
await expectErr(`insert into payments(amount) values (1)`, 'UTR');
await db.exec(`insert into payments(amount, status, utr) values (1, 'verified', 'ABC123456')`);
const p = await one(`select amount, status from payments where user_id='${M}'`);
ok(Number(p.amount) === 1100 && p.status === 'pending', 'member payment forced to fee + pending');
await expectErr(`insert into payments(utr) values ('XYZ999999')`, 'already submitted');

await db.exec(`insert into registrations(kind, participant, status) values ('solo_dance','Riya','approved')`);
ok((await one(`select status from registrations where user_id='${M}'`)).status === 'pending', 'member sign-up stays pending');
await db.exec(`update settings set reg_deadline = '2020-01-01'`);
await expectErr(`insert into registrations(kind, participant) values ('singing','Me')`, 'Registration is closed');

await as(A);
await db.exec(`insert into registrations(user_id, kind, participant) values ('${M}','singing','Late entry by admin')`);
await db.exec(`update payments set status='verified' where user_id='${M}'`);
const s = await one(`select stats() s`);
ok(s.s.flats_paid === 1 && Number(s.s.collected) === 1100, 'stats: 1 flat, ₹1100');
await db.exec(`update profiles set role='admin' where id='${M}'`);

// pre-approved admins: listed before sign-in → admin at sign-up; listed after → promoted at once
await db.exec(`insert into admin_emails values ('pre@gmail.com'); insert into auth.users(id,email) values ('00000000-0000-0000-0000-000000000003','Pre@gmail.com')`);
ok((await one(`select role from profiles where email='pre@gmail.com'`)).role === 'admin', 'listed email is admin at sign-up');
await db.exec(`insert into auth.users(id,email) values ('00000000-0000-0000-0000-000000000004','late@gmail.com'); insert into admin_emails values ('late@gmail.com')`);
ok((await one(`select role from profiles where email='late@gmail.com'`)).role === 'admin', 'listing an existing member promotes them');

// accounts book: amount must be positive, kind/mode checked; migration file runs again cleanly
await db.exec(`insert into ledger(kind, category, party, mode, amount) values ('expense','Decoration','Shree Decorators','cash',4500)`);
await expectErr(`insert into ledger(kind, category, amount) values ('expense','X',0)`, 'ledger_amount_check');
await expectErr(`insert into ledger(kind, category, mode, amount) values ('income','X','card',10)`, 'ledger_mode_check');
await db.exec(readFileSync(new URL('../docs/migrations/002-ledger.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../docs/migrations/001-admin-emails.sql', import.meta.url), 'utf8'));
ok((await one(`select count(*)::int n from ledger`)).n === 1, 'ledger keeps its rows after re-running migrations');

// delete a member: admins only; never self, another admin, or someone whose donation is verified
const U5 = '00000000-0000-0000-0000-000000000005', U6 = '00000000-0000-0000-0000-000000000006';
await db.exec(`insert into auth.users(id,email) values ('${U5}','five@gmail.com'),('${U6}','six@gmail.com');
  update profiles set full_name='X', phone='+919876543215', flat_no='5' where id in ('${U5}','${U6}')`);
await as(U5); await db.exec(`insert into payments(utr) values ('FIVE123456')`);
await as(U6); await db.exec(`insert into payments(utr) values ('SIX1234567')`);
await expectErr(`select delete_member('${U5}')`, 'Only admins');
await as(A);
await db.exec(`update payments set status='verified' where user_id='${U6}'; insert into registrations(user_id, kind, participant) values ('${U5}','singing','Five')`);
await expectErr(`select delete_member('${A}')`, 'your own account');
await expectErr(`select delete_member('${M}')`, 'remove admin first');
await expectErr(`select delete_member('${U6}')`, 'verified donation');
await db.exec(`select delete_member('${U5}')`);
ok((await one(`select (select count(*) from auth.users where id='${U5}') + (select count(*) from profiles where id='${U5}') + (select count(*) from payments where user_id='${U5}') + (select count(*) from registrations where user_id='${U5}') n`)).n == 0, 'delete removes login, profile, payment, sign-up');
await db.exec(readFileSync(new URL('../docs/migrations/003-delete-member.sql', import.meta.url), 'utf8'));

// sign-up photo: member may attach only a file from their own folder; private 5 MB bucket
await db.exec(`update settings set reg_deadline = '2099-01-01'`);
await as(U6);
await expectErr(`insert into registrations(kind, participant, photo) values ('felicitation','Kid','${A}/x.jpg')`, 'your own upload');
await db.exec(`insert into registrations(kind, participant, photo) values ('felicitation','Kid','${U6}/123.jpg')`);
ok((await one(`select photo from registrations where user_id='${U6}'`)).photo === `${U6}/123.jpg`, 'own photo path saved');
// RLS as a signed-in member (the owner role skips RLS, so switch to 'authenticated' for this check)
await db.exec(`grant usage on schema auth to authenticated`);
ok((await one(`select count(*) n from registrations where user_id <> '${U6}'`)).n > 0, 'other members have sign-ups (test is meaningful)');
await db.exec(`set role authenticated`);
ok((await one(`select (select count(*) from registrations where user_id <> '${U6}') + (select count(*) from payments where user_id <> '${U6}') + (select count(*) from profiles where id <> '${U6}') n`)).n == 0, "member sees no one else's sign-ups, payments or profile");
ok((await one(`select count(*) n from registrations where user_id = '${U6}'`)).n == 1, 'member sees own sign-up');
await db.exec(`reset role`);
await as(A); await db.exec(`set role authenticated`);
ok((await one(`select count(*) n from registrations where user_id <> '${A}'`)).n > 0, 'admin sees everyone (why My Account must filter by user)');
await db.exec(`reset role`); await as(U6);
const bk = await one(`select public, file_size_limit from storage.buckets where id='docs'`);
ok(bk.public === false && Number(bk.file_size_limit) === 5242880, 'docs bucket private, 5 MB');
await as(A);
await db.exec(readFileSync(new URL('../docs/migrations/004-signup-photo.sql', import.meta.url), 'utf8'));

// gallery link: https only; migration re-runnable
await db.exec(readFileSync(new URL('../docs/migrations/005-gallery.sql', import.meta.url), 'utf8'));
await expectErr(`update settings set gallery_url = 'javascript:alert(1)'`, 'gallery_url');
await db.exec(`update settings set gallery_url = 'https://drive.google.com/drive/folders/abc'`);
ok((await one(`select gallery_url from settings`)).gallery_url.startsWith('https://'), 'gallery link saved');

// 006 on a database that still has the old sign-up list and texts; re-runnable
const m6 = readFileSync(new URL('../docs/migrations/006-elders.sql', import.meta.url), 'utf8');
await db.exec(`alter table registrations drop constraint registrations_kind_check; alter table registrations add constraint registrations_kind_check check (kind in ('puja','solo_dance','group_dance','singing','felicitation'));
  update items set title_en='Celebrating EildersOur' where title_mr='आमच्या ज्येष्ठांचा गौरव'`);
await expectErr(`insert into registrations(kind, participant) values ('elder','आजोबा')`, 'kind_check');
await db.exec(m6); await db.exec(m6);
await db.exec(`insert into registrations(kind, participant, details) values ('elder','आजोबा','वय ८०')`);
ok((await one(`select title_en from items where title_mr='आमच्या ज्येष्ठांचा गौरव'`)).title_en.startsWith('Felicitation'), '006 fixes the English title');
await expectErr(`insert into payments(user_id, amount, method) values ('${M}', 0, 'cash')`, 'amount_check');

// 007 re-runnable; old spellings of a flat become one; elders' text covers men and women
const m7 = readFileSync(new URL('../docs/migrations/007-part-payments.sql', import.meta.url), 'utf8');
await as('');
await db.exec(`update profiles set wing=null, flat_no='A-702' where id='${M}'; update profiles set wing='a wing', flat_no='702' where id='${U6}'; update items set body_mr='आपल्या घरातील ७५ वर्षांवरील पुरुष मंडळींची नावे येथे नोंदवा.' where title_mr='आमच्या ज्येष्ठांचा गौरव'`);
await db.exec(m7); await db.exec(m7);
ok((await one(`select count(*)::int n from profiles where wing='A' and flat_no='702'`)).n === 2, '007 joins different spellings of one flat');
ok((await one(`select body_mr from items where title_mr='आमच्या ज्येष्ठांचा गौरव'`)).body_mr.includes('स्त्री-पुरुष'), '007 elders text');
await as(M); ok(Number((await one(`select my_flat_paid() n`)).n) === 2200, 'flat total adds both members');

console.log(fails ? `${fails} failed` : 'schema: all passed');
process.exit(fails ? 1 : 0);
