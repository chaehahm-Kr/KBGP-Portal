-- ============================================================================
-- Migration: 0203_ksn_evaluation_v1_foundation.sql
-- Project: KSN-EVALUATION-V1 (Task ID: KSN-EVAL-002)
-- Additive-only, transactional database foundation for Admin Product Evaluation.
--
-- SAFETY & SECURITY GUARANTEES:
-- - Wrapped in BEGIN ... COMMIT for atomic all-or-nothing execution.
-- - Zero destructive DDL (no DROP TABLE / DROP COLUMN / DELETE).
-- - Zero modifications to existing products, product_regulatory_compliance,
--   product_curations, or company_shipping_origins tables.
-- - Strictly Admin-only access: RLS ENABLE + FORCE using public.auth_is_admin().
-- - Brand Portal and Retailer users have zero read/write access.
-- - Optimistic concurrency control via version integer column.
-- ============================================================================

begin;

create table if not exists public.product_evaluations (
  product_id uuid primary key references public.products(id) on delete cascade,
  status text not null default 'NOT_EVALUATED'
    check (status in ('NOT_EVALUATED', 'IN_PROGRESS', 'COMPLETED')),
  -- Map of criterionId (CF-01..UC-03) -> { grade: 'A'|'B'|'C'|'D'|'F', memo?: string | null, score?: number }
  item_scores jsonb not null default '{}'::jsonb,
  -- Server-computed category score summary: { [categoryId]: number }
  category_scores jsonb not null default '{}'::jsonb,
  -- Server-computed total score (0..100). Exposed as final score in Listing ONLY when status = 'COMPLETED'.
  total_score numeric(5,2)
    check (total_score is null or (total_score >= 0 and total_score <= 100)),
  -- Number of criteria with a valid A/B/C/D/F grade (0..15)
  completed_item_count integer not null default 0
    check (completed_item_count >= 0 and completed_item_count <= 15),
  -- Required for COMPLETED status
  overall_comment text,
  -- Required for COMPLETED status (advisory recommendation; never auto-mutates products.selection_status)
  recommendation text
    check (recommendation is null or recommendation in ('PRIORITY', 'CONDITIONAL', 'HOLD')),
  -- Evaluation-scoped regulatory judgment (isolated from product_regulatory_compliance)
  regulatory_status text not null default 'PENDING'
    check (regulatory_status in ('PENDING', 'PASS', 'FAIL')),
  regulatory_updated_by uuid references public.staff_members(id) on delete set null,
  regulatory_updated_at timestamptz,
  -- Optimistic concurrency lock version
  version integer not null default 1
    check (version >= 1),
  -- Last modifier tracking (latest overwrite only; no revision history table)
  last_modified_by uuid references public.staff_members(id) on delete set null,
  last_modified_by_name text,
  last_saved_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- DB-level integrity guard for COMPLETED records
  constraint chk_product_evaluations_completed_requirements check (
    status <> 'COMPLETED'
    or (
      completed_item_count = 15
      and total_score is not null
      and nullif(btrim(coalesce(overall_comment, '')), '') is not null
      and recommendation in ('PRIORITY', 'CONDITIONAL', 'HOLD')
    )
  )
);

comment on table public.product_evaluations is
  'KSN-EVALUATION-V1: Admin-only current product evaluation (15 criteria / 100 pts, 1 row per product, overwrite with optimistic locking).';

-- Indexes for Admin Products Listing sort & filter performance
create index if not exists idx_product_evaluations_status_score
  on public.product_evaluations (status, total_score desc nulls last);

create index if not exists idx_product_evaluations_regulatory_status
  on public.product_evaluations (regulatory_status);

create index if not exists idx_product_evaluations_last_saved_at
  on public.product_evaluations (last_saved_at desc nulls last);

-- Row Level Security: STRICTLY ADMIN-ONLY (Zero Brand Portal / Retailer / anon access)
alter table public.product_evaluations enable row level security;
alter table public.product_evaluations force row level security;

drop policy if exists "product_evaluations_admin_select" on public.product_evaluations;
create policy "product_evaluations_admin_select"
  on public.product_evaluations for select to authenticated
  using (public.auth_is_admin());

-- Strict least-privilege table grants (all writes go through verified server actions using service_role)
revoke all on public.product_evaluations from public, anon, authenticated;
grant select on public.product_evaluations to authenticated;
grant all on public.product_evaluations to service_role;

commit;
