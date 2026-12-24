alter table public.recordings
  add column if not exists archive_creator_raw text,
  add column if not exists archive_rights text,
  add column if not exists archive_license_url text,
  add column if not exists source_size_bytes bigint,
  add column if not exists source_md5 text;

insert into public.jamflow_discovery_state (artist, next_page, next_index)
values
  ('String Cheese Incident', 1, 0),
  ('Widespread Panic', 1, 0)
on conflict (artist) do nothing;
