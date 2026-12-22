-- Migration: 0207_ksn_landed_cost_v1_trading_simulator.sql
-- Task ID: KSN-LC-002 (Project: KSN-LANDED-COST-V1)
-- Owner: Agent 2 (Pricing Simulator Ocean FCL Integration & Trading Operational Cost Confirmation)
-- Dependency: 0206_ksn_landed_cost_v1_foundation.sql (Agent 1 / KSN-LC-001)
-- Standards: DEPLOY-STD-001, CONCURRENT-DEV-001, DEV-SQL-MIGRATION-STD-001, AGENTS.md Rule 25 & 27
-- Mode: Safe forward additive idempotent migration. Zero destructive DDL; preserves all legacy pricing_calculations and products.override_landed_cost rows.

BEGIN;

-- ==============================================================================
-- 1. PRICING_CALCULATIONS — Additive Ocean FCL & Reproducible V1 Snapshot Fields
-- Existing saved Express calculations remain untouched and backward-compatible.
-- ==============================================================================
ALTER TABLE public.pricing_calculations
  ADD COLUMN IF NOT EXISTS shipping_method VARCHAR(32) DEFAULT 'EXPRESS_TWODAY',
  ADD COLUMN IF NOT EXISTS container_type VARCHAR(16),
  ADD COLUMN IF NOT EXISTS landed_cost_v1_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS settings_version_used INTEGER;

CREATE INDEX IF NOT EXISTS idx_pricing_calculations_product_shipping
  ON public.pricing_calculations (product_id, shipping_method, created_at DESC);

-- ==============================================================================
-- 2. TABLE: trading_landed_cost_candidates
-- Stores Pricing Simulator / Catalog review candidates sent to Trading Review.
-- Sending a candidate NEVER auto-creates a Trading Product and NEVER confirms
-- or overwrites operational landed cost or live selling prices.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.trading_landed_cost_candidates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  source_type VARCHAR(32) NOT NULL
    CHECK (source_type IN ('PRICING_SIMULATOR_SNAPSHOT', 'CATALOG_AUTO_ESTIMATE', 'CATALOG_MANUAL_ESTIMATE')),
  source_calculation_id UUID REFERENCES public.pricing_calculations(id) ON DELETE SET NULL,
  shipping_method VARCHAR(32) NOT NULL
    CHECK (shipping_method IN ('OCEAN_FCL', 'EXPRESS_TWODAY')),
  container_type VARCHAR(16)
    CHECK (container_type IS NULL OR container_type IN ('20FT', '40FT', '40HQ')),
  import_quantity INTEGER
    CHECK (import_quantity IS NULL OR import_quantity > 0),
  proposed_landed_cost_usd NUMERIC(12, 4) NOT NULL
    CHECK (proposed_landed_cost_usd > 0),
  snapshot JSONB NOT NULL,
  settings_version INTEGER,
  inputs_fingerprint TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_REVIEW'
    CHECK (status IN ('PENDING_REVIEW', 'CONFIRMED', 'SUPERSEDED', 'DISMISSED')),
  notes TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_by_name TEXT,
  reviewed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_trading_lc_candidates_product_status
  ON public.trading_landed_cost_candidates (product_id, status, created_at DESC);

-- ==============================================================================
-- 3. PRODUCTS — Additive Operational Cost Confirmation Metadata
-- Preserves all legacy products.override_landed_cost values without overwriting
-- or falsely claiming legacy rows were newly confirmed.
-- ==============================================================================
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS confirmed_landed_cost_source VARCHAR(48),
  ADD COLUMN IF NOT EXISTS confirmed_landed_cost_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS confirmed_landed_cost_fingerprint TEXT,
  ADD COLUMN IF NOT EXISTS confirmed_landed_cost_settings_version INTEGER,
  ADD COLUMN IF NOT EXISTS confirmed_landed_cost_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS confirmed_landed_cost_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS confirmed_landed_cost_by_name TEXT,
  ADD COLUMN IF NOT EXISTS confirmed_landed_cost_candidate_id UUID REFERENCES public.trading_landed_cost_candidates(id) ON DELETE SET NULL;

-- ==============================================================================
-- 4. RLS & SECURITY POLICIES (Admin Staff Only — Zero Brand/Retailer Exposure)
-- ==============================================================================
ALTER TABLE public.trading_landed_cost_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trading_landed_cost_candidates FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access trading_landed_cost_candidates" ON public.trading_landed_cost_candidates;
CREATE POLICY "Service role full access trading_landed_cost_candidates"
  ON public.trading_landed_cost_candidates
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Admin staff access trading_landed_cost_candidates" ON public.trading_landed_cost_candidates;
CREATE POLICY "Admin staff access trading_landed_cost_candidates"
  ON public.trading_landed_cost_candidates
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff_members sm
      WHERE sm.id = auth.uid()
        AND sm.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.staff_members sm
      WHERE sm.id = auth.uid()
        AND sm.status = 'active'
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.trading_landed_cost_candidates TO authenticated;
GRANT ALL ON public.trading_landed_cost_candidates TO service_role;

COMMIT;
