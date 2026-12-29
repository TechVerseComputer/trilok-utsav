-- 006: names for "ज्येष्ठांचा गौरव" (elders 75+), plus fixes found in the 200-family test.
-- Run once in Supabase → SQL Editor. Safe to run again.

-- new sign-up type
alter table registrations drop constraint if exists registrations_kind_check;
alter table registrations add constraint registrations_kind_check check (kind in ('puja','solo_dance','group_dance','singing','felicitation','elder'));

-- a donation can't be zero or negative
alter table payments drop constraint if exists payments_amount_check;
alter table payments add constraint payments_amount_check check (amount > 0);

-- the email is the sign-in Gmail: nobody can change it from the app
create or replace function guard_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and auth.uid() is not null and not is_admin() then raise exception 'Only an admin can change roles'; end if;
  if auth.uid() is not null then new.email := old.email; end if;
  return new;
end $$;

-- programme card: fix the English spelling (only if it hasn't been edited since)
update items set title_en = 'Felicitation of Our Elders (75+)',
  body_en = 'Please register the names of the men in your home who are above 75 years of age.',
  body_mr = 'आपल्या घरातील ७५ वर्षांवरील पुरुष मंडळींची नावे येथे नोंदवा.'
where kind = 'schedule' and title_en = 'Celebrating EildersOur';

-- rule "Last date for names": include elders (only if it still has the original text)
update items set body_en = 'Satyanarayan Puja, solo dance, group dance, singing, student felicitation and felicitation of elders (75+).',
  body_mr = 'सत्यनारायण पूजा, सोलो डान्स, ग्रुप डान्स, गायन, विद्यार्थी गौरव व ज्येष्ठांचा गौरव (७५+).'
where kind = 'rule' and body_en = 'Satyanarayan Puja, solo dance, group dance, singing and student felicitation.';
