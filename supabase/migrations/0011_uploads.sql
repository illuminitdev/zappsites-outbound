-- Lead uploads: one row per Excel/CSV import, so reports can be run per uploaded file.
create table if not exists uploads (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  source text not null default 'csv',
  rows int not null default 0,       -- data rows in the file
  inserted int not null default 0,   -- new leads created
  duplicates int not null default 0, -- rows already in the system
  skipped int not null default 0,    -- rows without company + website/email
  created_at timestamptz not null default now()
);
alter table uploads enable row level security;

alter table leads add column if not exists upload_id uuid references uploads(id) on delete set null;
create index if not exists leads_upload_id_idx on leads(upload_id);
