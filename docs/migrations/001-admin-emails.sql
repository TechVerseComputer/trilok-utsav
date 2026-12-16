-- Pre-approved admins: add a Gmail here and that person is admin — at their first sign-in,
-- or straight away if they have already signed in. No admin login to the app needed.
-- Run once in Supabase → SQL Editor. Then, any time:
--   insert into admin_emails values ('someone@gmail.com');
--   delete from admin_emails where email = 'someone@gmail.com';   -- stops future auto-admin; demote in Admin → Members

create table if not exists admin_emails (email text primary key check (email = lower(email)));
alter table admin_emails enable row level security;   -- no policies: only the SQL Editor can read or change it

create or replace function handle_new_user() returns trigger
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

-- already signed in? promote now
create or replace function promote_listed_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update profiles set role = 'admin' where email = new.email;
  return new;
end $$;
drop trigger if exists admin_emails_promote on admin_emails;
create trigger admin_emails_promote after insert on admin_emails for each row execute function promote_listed_admin();

insert into admin_emails values ('sushantmatal4@gmail.com'), ('shreekantpashte@gmail.com') on conflict do nothing;
