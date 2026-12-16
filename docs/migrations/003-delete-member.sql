-- Admin → Members → Delete. Removes the person's login, profile, sign-ups and unpaid/rejected payment entries.
-- Refuses for: yourself, an admin (remove admin first), or anyone with a verified donation (it is in the accounts).
-- They can sign in again later and start fresh. Run once in Supabase → SQL Editor. Safe to run again.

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
