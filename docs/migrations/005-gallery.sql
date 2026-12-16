-- 005: photo gallery link (Google Drive folder) set by admin, shown on the home page.
alter table settings add column if not exists gallery_url text check (gallery_url ~ '^https://\S+$');
