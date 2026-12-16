-- Photo of marksheet / certificate for Student Felicitation sign-ups. Private: only the member and admins can open it.
-- Run once in Supabase → SQL Editor. Safe to run again.

alter table registrations add column if not exists photo text check (length(photo) <= 200);   -- path in the 'docs' bucket

-- private bucket, 5 MB, images only
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('docs', 'docs', false, 5242880, array['image/jpeg','image/png','image/webp','image/heic','image/heif'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- each member writes only inside their own folder: docs/<user id>/...
drop policy if exists "docs own upload" on storage.objects;
drop policy if exists "docs own or admin read" on storage.objects;
drop policy if exists "docs own or admin delete" on storage.objects;
create policy "docs own upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'docs' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "docs own or admin read" on storage.objects for select to authenticated
  using (bucket_id = 'docs' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
create policy "docs own or admin delete" on storage.objects for delete to authenticated
  using (bucket_id = 'docs' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- a member can only attach a photo from their own folder
create or replace function check_registration() returns trigger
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
