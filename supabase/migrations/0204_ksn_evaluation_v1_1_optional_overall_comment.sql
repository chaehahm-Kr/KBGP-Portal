-- ============================================================================
-- Migration: 0204_ksn_evaluation_v1_1_optional_overall_comment.sql
-- Project: KSN-EVALUATION-V1.1 (Task ID: KSN-EVAL-006)
-- Non-destructive, transactional, idempotent update to relax the COMPLETED
-- check constraint on public.product_evaluations so overall_comment is optional.
--
-- New COMPLETED requirements:
--   1. completed_item_count = 15
--   2. total_score IS NOT NULL
--   3. recommendation IN ('PRIORITY', 'CONDITIONAL', 'HOLD')
--
-- SAFETY GUARANTEES:
-- - Wrapped in BEGIN ... COMMIT.
-- - Zero DROP TABLE / DROP COLUMN / DELETE.
-- - Existing COMPLETED rows (with or without overall_comment) remain 100% valid.
-- - Existing 0203 migration file is untouched.
-- ============================================================================

begin;

alter table public.product_evaluations
  drop constraint if exists chk_product_evaluations_completed_requirements;

alter table public.product_evaluations
  add constraint chk_product_evaluations_completed_requirements check (
    status <> 'COMPLETED'
    or (
      completed_item_count = 15
      and total_score is not null
      and recommendation is not null
      and recommendation in ('PRIORITY', 'CONDITIONAL', 'HOLD')
    )
  );

commit;
