-- Public AI photos for hosted events. Authenticated users may upload or replace
-- only objects in their own user-id folder; anyone may read the pictures.
insert into storage.buckets (id, name, public)
values ('hosted-images', 'hosted-images', true)
on conflict (id) do nothing;

drop policy if exists "hosted_images_insert_own" on storage.objects;
create policy "hosted_images_insert_own" on storage.objects
for insert to authenticated
with check (bucket_id = 'hosted-images' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "hosted_images_update_own" on storage.objects;
create policy "hosted_images_update_own" on storage.objects
for update to authenticated
using (bucket_id = 'hosted-images' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'hosted-images' and (storage.foldername(name))[1] = auth.uid()::text);

-- The bucket is public, so pictures are served at /object/public/... without a
-- SELECT policy. SELECT is granted only on your own folder (upsert needs it),
-- so nobody can list other users' folders.
drop policy if exists "hosted_images_public_read" on storage.objects;
drop policy if exists "hosted_images_select_own" on storage.objects;
create policy "hosted_images_select_own" on storage.objects
for select to authenticated
using (bucket_id = 'hosted-images' and (storage.foldername(name))[1] = auth.uid()::text);
