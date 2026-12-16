-- Accounts book (Admin → Accounts): every receipt and payment besides the per-flat donations,
-- which the dashboard adds automatically from verified payments. Admins only.
-- Run once in Supabase → SQL Editor. Safe to run again.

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
