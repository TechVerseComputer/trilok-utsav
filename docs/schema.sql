-- Trilok Utsav 2027 — Supabase schema. Paste into Supabase → SQL Editor → Run (fresh project).
-- Security: RLS on every table. Members see only their own data; admins (profiles.role = 'admin') see and manage everything.

-- ───────────── Profiles ─────────────
create table profiles (
  id         uuid primary key references auth.users on delete cascade,
  email      text not null check (email ~* '^[^@\s]+@gmail\.com$'),   -- Gmail only (Google sign-in)
  full_name  text not null default '' check (length(full_name) <= 80),
  phone      text check (phone ~ '^\+91[6-9][0-9]{9}$'),
  wing       text check (length(wing) <= 20),                          -- building / wing
  flat_no    text check (length(flat_no) between 1 and 20),
  role       text not null default 'member' check (role in ('member','admin')),
  created_at timestamptz not null default now()
);

create function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin')
$$;

-- Pre-approved admins (docs/migrations/001-admin-emails.sql): listed Gmails become admin at first sign-in, or at once if already signed in.
create table admin_emails (email text primary key check (email = lower(email)));
alter table admin_emails enable row level security;   -- no policies: SQL Editor only

create function promote_listed_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update profiles set role = 'admin' where email = new.email;
  return new;
end $$;
create trigger admin_emails_promote after insert on admin_emails for each row execute function promote_listed_admin();

create function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is null or new.email !~* '^[^@\s]+@gmail\.com$' then
    raise exception 'Only Gmail accounts can register';
  end if;
  insert into profiles (id, email, full_name, role)
    values (new.id, lower(new.email), coalesce(new.raw_user_meta_data->>'full_name', ''),
            case when exists (select 1 from admin_emails where email = lower(new.email)) then 'admin' else 'member' end);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- members can't make themselves admin (auth.uid() is null in the SQL editor, which may)
create function guard_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and auth.uid() is not null and not is_admin() then raise exception 'Only an admin can change roles'; end if;
  if auth.uid() is not null then new.email := old.email; end if;   -- the email is the sign-in Gmail, never edited
  return new;
end $$;
create trigger profiles_guard before update on profiles for each row execute function guard_role();

-- ───────────── Settings (single row, editable by admin) ─────────────
create table settings (
  id            int primary key default 1 check (id = 1),
  event_at      timestamptz not null default '2027-01-26 07:00+05:30',
  reg_deadline  date not null default '2027-01-10',     -- last day for puja / dance / singing / felicitation / elders' names
  fee           numeric(10,2) not null default 1100 check (fee >= 0),   -- donation per flat
  upi_vpa       text,                                    -- optional: UPI ID for the "Pay with UPI app" button
  payee_name    text not null default 'Trilok Heights',
  qr_url        text,                                    -- scanner image uploaded by admin
  venue_en      text not null default 'Society premises',
  venue_mr      text not null default 'सोसायटी परिसर',
  theme_en      text not null default 'Bhakticha Jagar — an evening of devotional songs, dance and music',
  theme_mr      text not null default 'भक्तीचा जागर — भक्तिगीते, नृत्य आणि संगीताचा सोहळा',
  contact       text,                                    -- cultural committee phone / names
  gallery_url   text check (gallery_url ~ '^https://\S+$')   -- Google Drive photos folder, shown on home page
);
insert into settings default values;

-- ───────────── Programme content: schedule, games, rules, notices (bilingual) ─────────────
create table items (
  id       bigint generated always as identity primary key,
  kind     text not null check (kind in ('schedule','game','rule','notice')),
  at_time  text check (length(at_time) <= 30),          -- e.g. '7:00 AM'
  title_en text not null check (length(title_en) between 1 and 200),
  title_mr text not null check (length(title_mr) between 1 and 200),
  body_en  text not null default '' check (length(body_en) <= 2000),
  body_mr  text not null default '' check (length(body_mr) <= 2000),
  sort     int not null default 0
);

-- ───────────── Donation payments ─────────────
create table payments (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references profiles on delete cascade,
  amount      numeric(10,2) not null check (amount > 0),
  method      text not null default 'upi' check (method in ('upi','cash')),
  utr         text check (utr ~ '^[A-Z0-9]{6,35}$'),
  status      text not null default 'pending' check (status in ('pending','verified','rejected')),
  note        text check (length(note) <= 200),          -- admin's note, e.g. why rejected
  created_at  timestamptz not null default now(),
  verified_at timestamptz
);
create unique index payments_utr on payments (utr) where status <> 'rejected';

-- verified donations of a member's whole flat (internal), and the same for the signed-in member
create or replace function flat_paid(uid uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(x.amount), 0) from payments x join profiles p on p.id = x.user_id join profiles me on me.id = uid
  where x.status = 'verified' and (p.id = me.id or (p.flat_no = me.flat_no and coalesce(p.wing, '') = coalesce(me.wing, '')))
$$;
revoke all on function flat_paid(uuid) from public, anon, authenticated;
create or replace function my_flat_paid() returns numeric
language sql stable security definer set search_path = public as $$ select flat_paid(auth.uid()) $$;
revoke all on function my_flat_paid() from public, anon;
grant execute on function my_flat_paid() to authenticated;

create function check_payment() returns trigger
language plpgsql security definer set search_path = public as $$
declare due numeric;
begin
  if is_admin() then return new; end if;   -- admin records cash / corrections freely
  new.method := 'upi'; new.status := 'pending'; new.note := null; new.verified_at := null;
  if new.utr is null then raise exception 'Enter the UPI transaction ID (UTR)'; end if;
  if not exists (select 1 from profiles where id = new.user_id and full_name <> '' and phone is not null and flat_no is not null) then
    raise exception 'Complete your profile (name, phone, flat) first';
  end if;
  if exists (select 1 from payments where user_id = new.user_id and status = 'pending') then
    raise exception 'You have already submitted a payment; please wait for the committee to check it';
  end if;
  due := (select fee from settings) - flat_paid(new.user_id);   -- after a part payment, the balance
  if due <= 0 then raise exception 'The donation for your flat is already received. Please contact the committee if this is a mistake.'; end if;
  new.amount := due;
  return new;
end $$;
create trigger payments_check before insert on payments for each row execute function check_payment();

-- ───────────── Sign-ups: puja, dance, singing, student and elders' (75+) felicitation ─────────────
create table registrations (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references profiles on delete cascade,
  kind        text not null check (kind in ('puja','solo_dance','group_dance','singing','felicitation','elder')),
  participant text not null check (length(participant) between 1 and 120),   -- who takes part (name / group name)
  details     text not null default '' check (length(details) <= 500),       -- song, members, exam & marks, achievement…
  photo       text check (length(photo) <= 200),                              -- marksheet / certificate in private 'docs' bucket
  status      text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at  timestamptz not null default now()
);

create function check_registration() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if is_admin() then return new; end if;
  new.status := 'pending';
  if (now() at time zone 'Asia/Kolkata')::date > (select reg_deadline from settings) then
    raise exception 'Registration is closed';
  end if;
  if not exists (select 1 from profiles where id = new.user_id and full_name <> '' and phone is not null and flat_no is not null) then
    raise exception 'Complete your profile (name, phone, flat) first';
  end if;
  if new.photo is not null and new.photo not like new.user_id::text || '/%' then
    raise exception 'Photo must be your own upload';
  end if;
  return new;
end $$;
create trigger registrations_check before insert on registrations for each row execute function check_registration();

-- ───────────── Accounts book (docs/migrations/002-ledger.sql) ─────────────
create table if not exists ledger (
  id         bigint generated always as identity primary key,
  on_date    date not null default (now() at time zone 'Asia/Kolkata')::date,
  kind       text not null check (kind in ('income','expense')),      -- receipt / payment voucher
  category   text not null check (length(category) between 1 and 60), -- Sponsorship, Decoration, Mahaprasad…
  party      text check (length(party) <= 120),                       -- received from / paid to
  mode       text not null default 'cash' check (mode in ('cash','upi','bank','cheque')),
  amount     numeric(12,2) not null check (amount > 0),
  ref        text check (length(ref) <= 60),                          -- bill no., UTR, cheque no.
  note       text check (length(note) <= 300),
  created_by uuid default auth.uid() references profiles on delete set null,
  created_at timestamptz not null default now()
);
alter table ledger enable row level security;
drop policy if exists "admin all" on ledger;
create policy "admin all" on ledger for all using (is_admin()) with check (is_admin());
grant select, insert, update, delete on ledger to authenticated;

-- ───────────── Delete a member (docs/migrations/003-delete-member.sql) ─────────────
create or replace function delete_member(uid uuid) returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if not is_admin() then raise exception 'Only admins can delete members'; end if;
  if uid = auth.uid() then raise exception 'You cannot delete your own account'; end if;
  if exists (select 1 from profiles where id = uid and role = 'admin') then
    raise exception 'This member is an admin — remove admin first';
  end if;
  if exists (select 1 from payments where user_id = uid and status = 'verified') then
    raise exception 'This member has a verified donation, so it stays in the accounts. Reject that payment first if it was a mistake.';
  end if;
  delete from auth.users where id = uid;   -- cascades to profiles → payments, registrations
  if not found then raise exception 'Member not found'; end if;
end $$;
revoke all on function delete_member(uuid) from public, anon;
grant execute on function delete_member(uuid) to authenticated;

-- ───────────── Row Level Security ─────────────
alter table profiles      enable row level security;
alter table settings      enable row level security;
alter table items         enable row level security;
alter table payments      enable row level security;
alter table registrations enable row level security;

create policy "self or admin read" on profiles for select using (id = auth.uid() or is_admin());
create policy "self or admin edit" on profiles for update using (id = auth.uid() or is_admin());

create policy "public read" on settings for select using (true);
create policy "admin edit"  on settings for update using (is_admin());

create policy "public read" on items for select using (true);
create policy "admin all"   on items for all using (is_admin()) with check (is_admin());

create policy "own or admin read" on payments for select using (user_id = auth.uid() or is_admin());
create policy "own or admin add"  on payments for insert with check (user_id = auth.uid() or is_admin());
create policy "admin edit"        on payments for update using (is_admin());
create policy "admin delete"      on payments for delete using (is_admin());

create policy "own or admin read" on registrations for select using (user_id = auth.uid() or is_admin());
create policy "own or admin add"  on registrations for insert with check (user_id = auth.uid() or is_admin());
create policy "admin edit"        on registrations for update using (is_admin());
create policy "own pending or admin delete" on registrations for delete using ((user_id = auth.uid() and status = 'pending') or is_admin());

grant select on settings, items to anon;
grant select, insert, update, delete on profiles, settings, items, payments, registrations to authenticated;

-- Public totals for the home page (no names)
create function stats() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'flats_paid', (select count(distinct (coalesce(p.wing,''), p.flat_no)) from payments x join profiles p on p.id = x.user_id where x.status = 'verified'),
    'collected',  (select coalesce(sum(amount), 0) from payments where status = 'verified'),
    'entries',    (select count(*) from registrations where status <> 'rejected'))
$$;
grant execute on function stats() to anon, authenticated;

-- ───────────── Storage: payment QR image (public) ─────────────
insert into storage.buckets (id, name, public) values ('public', 'public', true);
create policy "admin upload" on storage.objects for insert to authenticated with check (bucket_id = 'public' and public.is_admin());
create policy "admin update" on storage.objects for update to authenticated using (bucket_id = 'public' and public.is_admin());

-- private bucket, 5 MB, images only
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('docs', 'docs', false, 5242880, array['image/jpeg','image/png','image/webp','image/heic','image/heif'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- each member writes only inside their own folder: docs/<user id>/...
create policy "docs own upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'docs' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "docs own or admin read" on storage.objects for select to authenticated
  using (bucket_id = 'docs' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
create policy "docs own or admin delete" on storage.objects for delete to authenticated
  using (bucket_id = 'docs' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));


-- ───────────── Starting content (admin can edit everything in the dashboard) ─────────────
insert into items (kind, sort, at_time, title_en, title_mr, body_en, body_mr) values
 ('schedule', 1, '7:30 AM',  'Flag Hoisting',                       'ध्वजारोहण',                              'Republic Day flag hoisting.',                         'प्रजासत्ताक दिन ध्वजारोहण.'),
 ('schedule', 2, '9:00 AM',  'Satyanarayan Puja & Aarti',           'सत्यनारायण पूजा व आरती',                  '',                                                    ''),
 ('schedule', 3, '3:00 PM',  'Games for All',                       'सर्वांसाठी विविध मनोरंजक खेळ',              'Fun games for kids and adults.',                     'लहान-मोठ्या सर्वांसाठी खेळ.'),
 ('schedule', 4, '5:00 PM',  'Haldi-Kunku for Women',               'महिलांसाठी हळदी-कुंकू समारंभ',              '',                                                    ''),
 ('schedule', 5, '6:00 PM',  'Lucky Draw for Women & Men',          'महिला व पुरुषांसाठी स्वतंत्र लकी ड्रॉ',        'Separate draws for women and men.',                  'महिला व पुरुषांसाठी स्वतंत्र सोडत.'),
 ('schedule', 6, '7:00 PM',  'Cultural Programme – Bhakticha Jagar', 'सांस्कृतिक कार्यक्रम – भक्तीचा जागर',       'Devotional songs, dance and music.',                 'भक्तिगीते, नृत्य आणि संगीत सादरीकरण.'),
 ('schedule', 7, '9:00 PM',  'Dance & Singing Prizes',              'डान्स व गायन स्पर्धा पारितोषिक वितरण',        'Prizes for the best dance and singing performances.', 'सर्वोत्कृष्ट डान्स व गायन परफॉर्मन्सला पारितोषिके.'),
 ('schedule', 8, null, 'Felicitation of Our Elders (75+)', 'आमच्या ज्येष्ठांचा गौरव', 'Please register the names of the elders (men and women) in your home who are above 75 years of age.', 'आपल्या घरातील ७५ वर्षांवरील ज्येष्ठ स्त्री-पुरुषांची नावे येथे नोंदवा.'),
 ('schedule', 9, '9:30 PM',  'Mahaprasad',                          'महाप्रसाद',                               '',                                                    ''),
 ('rule', 1, null, 'Donation ₹1,100 per flat',     'प्रत्येक फ्लॅटकडून ₹१,१००/- देणगी',   'Compulsory for every flat; covers this programme and the cultural events through the year. Pay by the QR code and enter the transaction ID in the app.', 'वर्षभरातील सांस्कृतिक व मनोरंजनात्मक कार्यक्रमांसाठी प्रत्येक फ्लॅटकडून देणगी अनिवार्य. QR कोडद्वारे पे करून ॲपमध्ये ट्रान्झॅक्शन आयडी नोंदवा.'),
 ('rule', 2, null, 'Last date for names: 10 Jan 2027', 'नावनोंदणीची अंतिम तारीख: १० जानेवारी २०२७', 'Satyanarayan Puja, solo dance, group dance, singing, student felicitation and felicitation of elders (75+).', 'सत्यनारायण पूजा, सोलो डान्स, ग्रुप डान्स, गायन, विद्यार्थी गौरव व ज्येष्ठांचा गौरव (७५+).'),
 ('rule', 3, null, 'No late dance entries',        'उशिरा डान्स नोंदणी नाही',              'Solo and group dance entries received after 10 Jan will not be considered.', '१० जानेवारीनंतर प्राप्त होणाऱ्या सोलो व ग्रुप डान्स नोंदणीचा विचार केला जाणार नाही.'),
 ('rule', 4, null, 'Theme: Bhakticha Jagar',        'थीम: भक्तीचा जागर',                    'Performances should be based on devotional music.', 'सादरीकरण भक्तिसंगीतावर आधारित असावे.'),
 ('rule', 5, null, 'Student felicitation',          'विद्यार्थी गौरव',                       'Students who passed 10th / 12th this year, and children who won State or International level championships: give name and achievement details by 10 Jan.', 'यावर्षी १० वी / १२ वी उत्तीर्ण विद्यार्थी व राज्यस्तरीय / आंतरराष्ट्रीय स्तरावर विजेतेपद मिळवलेल्या मुलांनी नाव व यशाचा तपशील १० जानेवारीपर्यंत द्यावा.'),
 ('game', 1, null, 'Games for kids & adults', 'मुले व मोठ्यांसाठी खेळ', 'The committee will announce the games list soon.', 'खेळांची यादी लवकरच जाहीर केली जाईल.');

-- Admins: add their Gmail (works before or after they first sign in):
-- insert into admin_emails values ('you@gmail.com');
