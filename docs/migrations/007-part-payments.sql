-- 007: part payments (a flat is "paid" only when the full donation is in) and elders' text for men and women.
-- Run once in Supabase → SQL Editor, after 006. Safe to run again.

-- one spelling per flat ("A-101", "a 101", "Wing A", "१०१" → wing A, flat 101), so a family's payments add up
update profiles set wing = nullif(trim(regexp_replace(upper(wing), 'WING|विंग', '', 'g')), ''), flat_no = upper(trim(translate(flat_no, '०१२३४५६७८९', '0123456789'))) where flat_no is not null;
update profiles set wing = substring(flat_no from '^([A-Z]{1,3})'), flat_no = substring(flat_no from '(\d+[A-Z]?)$')
where flat_no ~ '^[A-Z]{1,3}[\s/-]*\d+[A-Z]?$' and (wing is null or wing = substring(flat_no from '^([A-Z]{1,3})'));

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

create or replace function check_payment() returns trigger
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

update items set body_en = 'Please register the names of the elders (men and women) in your home who are above 75 years of age.',
  body_mr = 'आपल्या घरातील ७५ वर्षांवरील ज्येष्ठ स्त्री-पुरुषांची नावे येथे नोंदवा.'
where kind = 'schedule' and body_mr = 'आपल्या घरातील ७५ वर्षांवरील पुरुष मंडळींची नावे येथे नोंदवा.';
