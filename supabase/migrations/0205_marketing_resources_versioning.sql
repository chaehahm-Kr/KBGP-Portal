-- 0205_marketing_resources_versioning.sql
-- TASK ID: KSN-BM-EMAIL-004
-- Marketing Resources Central Management, PDF Versioning & Public Download
-- Additive-only migration (zero destructive DDL; preserves brand_resources & Brand Portal ACL).

-- 1. Marketing Resources (External Marketing PDFs, strictly isolated from Brand Portal brand_resources)
create table if not exists public.marketing_resources (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique
    check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(slug) between 2 and 120),
  name text not null,
  category text not null default 'PARTNERSHIP_INTRODUCTION'
    check (category in (
      'PARTNERSHIP_INTRODUCTION',
      'COMPANY_PROFILE',
      'PROGRAM_GUIDE',
      'RETAIL_NETWORK',
      'CASE_STUDY',
      'PRODUCT_BRAND_INFO',
      'OTHER'
    )),
  description text,
  language text not null default 'KO'
    check (language in ('KO', 'EN', 'KO_EN')),
  status text not null default 'DRAFT'
    check (status in ('DRAFT', 'PUBLISHED', 'UNPUBLISHED')),
  is_public_approved boolean not null default false,
  current_published_version_id uuid,
  published_at timestamptz,
  unpublished_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_marketing_resources_status_category
  on public.marketing_resources (status, category, updated_at desc);

create index if not exists idx_marketing_resources_public_slug
  on public.marketing_resources (slug)
  where status = 'PUBLISHED' and is_public_approved = true;

-- 2. Marketing Resource Versions (Draft -> Published -> Archived lifecycle)
create table if not exists public.marketing_resource_versions (
  id uuid primary key default gen_random_uuid(),
  resource_id uuid not null references public.marketing_resources(id) on delete cascade,
  version_number integer not null check (version_number >= 1),
  version_label text not null,
  status text not null default 'DRAFT'
    check (status in ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  file_name text not null,
  storage_path text not null,
  mime_type text not null default 'application/pdf',
  file_size bigint not null check (file_size > 0),
  file_sha256 text not null,
  page_count integer,
  change_notes text,
  uploaded_by uuid references auth.users(id) on delete set null,
  uploaded_by_email text,
  published_by uuid references auth.users(id) on delete set null,
  published_by_email text,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (resource_id, version_number)
);

create index if not exists idx_marketing_resource_versions_resource_num
  on public.marketing_resource_versions (resource_id, version_number desc);

-- Link current_published_version_id safely (idempotent FK)
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'fk_marketing_resources_current_published_version'
  ) then
    alter table public.marketing_resources
      add constraint fk_marketing_resources_current_published_version
      foreign key (current_published_version_id)
      references public.marketing_resource_versions(id)
      on delete set null;
  end if;
end $$;

-- 3. Marketing Resource Audit Logs
create table if not exists public.marketing_resource_audit_logs (
  id uuid primary key default gen_random_uuid(),
  resource_id uuid not null references public.marketing_resources(id) on delete cascade,
  version_id uuid references public.marketing_resource_versions(id) on delete set null,
  action text not null,
  actor_id uuid references auth.users(id) on delete set null,
  actor_email text,
  summary text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_marketing_resource_audit_resource
  on public.marketing_resource_audit_logs (resource_id, created_at desc);

-- ============================================================================
-- Row Level Security (ENABLE + FORCE)
-- All writes and public download resolution run server-side via service_role.
-- Direct authenticated reads are restricted to K SELECT Admins only.
-- ============================================================================

alter table public.marketing_resources enable row level security;
alter table public.marketing_resources force row level security;

drop policy if exists "marketing_resources_admin_select" on public.marketing_resources;
create policy "marketing_resources_admin_select" on public.marketing_resources
  for select to authenticated
  using (public.auth_is_admin());

alter table public.marketing_resource_versions enable row level security;
alter table public.marketing_resource_versions force row level security;

drop policy if exists "marketing_resource_versions_admin_select" on public.marketing_resource_versions;
create policy "marketing_resource_versions_admin_select" on public.marketing_resource_versions
  for select to authenticated
  using (public.auth_is_admin());

alter table public.marketing_resource_audit_logs enable row level security;
alter table public.marketing_resource_audit_logs force row level security;

drop policy if exists "marketing_resource_audit_logs_admin_select" on public.marketing_resource_audit_logs;
create policy "marketing_resource_audit_logs_admin_select" on public.marketing_resource_audit_logs
  for select to authenticated
  using (public.auth_is_admin());

grant select on
  public.marketing_resources,
  public.marketing_resource_versions,
  public.marketing_resource_audit_logs
to authenticated;

grant all on
  public.marketing_resources,
  public.marketing_resource_versions,
  public.marketing_resource_audit_logs
to service_role;
