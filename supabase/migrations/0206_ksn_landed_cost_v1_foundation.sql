-- Migration: 0206_ksn_landed_cost_v1_foundation.sql
-- Task ID: KSN-LC-001 (Project: KSN-LANDED-COST-V1)
-- Owner: Agent 1 (Shared Landed Cost Engine, Import Settings & Product Catalog)
-- Standards: DEPLOY-STD-001, CONCURRENT-DEV-001, DEV-SQL-MIGRATION-STD-001, AGENTS.md Rule 25 & 27
-- Mode: Safe forward additive idempotent migration. Preserves all existing product, curation, and trading cost columns.

BEGIN;

-- ==============================================================================
-- 1. TABLE: landed_cost_import_settings
-- Global Import Cost, Container Logistics, and Target Margin Settings
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.landed_cost_import_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  is_active BOOLEAN NOT NULL DEFAULT true,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),

  -- A. Default Import Settings
  default_duty_rate_pct NUMERIC(6, 3) NOT NULL DEFAULT 15.000
    CHECK (default_duty_rate_pct >= 0 AND default_duty_rate_pct < 100),
  default_shipping_method VARCHAR(32) NOT NULL DEFAULT 'OCEAN_FCL'
    CHECK (default_shipping_method IN ('OCEAN_FCL', 'EXPRESS_TWODAY')),
  default_container_type VARCHAR(16) NOT NULL DEFAULT '40HQ'
    CHECK (default_container_type IN ('20FT', '40FT', '40HQ')),
  duty_estimation_basis VARCHAR(32) NOT NULL DEFAULT 'FOB_VALUE'
    CHECK (duty_estimation_basis IN ('FOB_VALUE', 'CIF_ESTIMATE')),
  currency VARCHAR(8) NOT NULL DEFAULT 'USD'
    CHECK (currency = 'USD'),

  -- C. Target Gross Margins (Gross Margin, NOT markup)
  letusto_target_margin_pct NUMERIC(6, 3) NOT NULL DEFAULT 30.000
    CHECK (letusto_target_margin_pct >= 0 AND letusto_target_margin_pct < 100),
  retailer_target_margin_pct NUMERIC(6, 3) NOT NULL DEFAULT 60.000
    CHECK (retailer_target_margin_pct >= 0 AND retailer_target_margin_pct < 100),

  -- B. Container Settings (20FT, 40FT, 40HQ)
  -- Freight and maxPayloadKg are intentionally NULL ("Not Configured") until configured by Admin.
  -- availableCargoCbm (28/58/68) represents usable cargo CBM; loadingEfficiencyPct defaults to 100 to prevent double-discounting.
  container_configs JSONB NOT NULL DEFAULT '{
    "20FT": {
      "containerType": "20FT",
      "totalLogisticsCostUsd": null,
      "availableCargoCbm": 28,
      "maxPayloadKg": null,
      "loadingEfficiencyPct": 100,
      "internalDimensionsCm": null,
      "notes": "28 CBM reflects usable cargo space. Configure door-to-door logistics cost and max payload weight before auto estimation.",
      "updatedAt": null,
      "updatedBy": null
    },
    "40FT": {
      "containerType": "40FT",
      "totalLogisticsCostUsd": null,
      "availableCargoCbm": 58,
      "maxPayloadKg": null,
      "loadingEfficiencyPct": 100,
      "internalDimensionsCm": null,
      "notes": "58 CBM reflects usable cargo space. Configure door-to-door logistics cost and max payload weight before auto estimation.",
      "updatedAt": null,
      "updatedBy": null
    },
    "40HQ": {
      "containerType": "40HQ",
      "totalLogisticsCostUsd": null,
      "availableCargoCbm": 68,
      "maxPayloadKg": null,
      "loadingEfficiencyPct": 100,
      "internalDimensionsCm": null,
      "notes": "68 CBM reflects usable cargo space. Configure door-to-door logistics cost and max payload weight before auto estimation.",
      "updatedAt": null,
      "updatedBy": null
    }
  }'::jsonb,

  -- D. Logistics Cost Coverage Disclosure
  logistics_cost_coverage_notes TEXT NOT NULL DEFAULT
    'Total door-to-door logistics cost may include Korea factory pickup, origin inland transport, export handling, ocean freight, destination port charges, customs brokerage/clearance service fees, and final US warehouse trucking. Import duties are always calculated separately.',

  change_note TEXT,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ensure only one active settings row exists
CREATE UNIQUE INDEX IF NOT EXISTS uq_landed_cost_import_settings_single_active
  ON public.landed_cost_import_settings (is_active)
  WHERE (is_active = true);

-- ==============================================================================
-- 2. TABLE: landed_cost_import_settings_history
-- Append-only version audit trail for Import Cost & Pricing Settings
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.landed_cost_import_settings_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  settings_id UUID NOT NULL REFERENCES public.landed_cost_import_settings(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  snapshot JSONB NOT NULL,
  change_note TEXT,
  changed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  changed_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lc_import_settings_history_settings_ver
  ON public.landed_cost_import_settings_history (settings_id, version DESC);

-- ==============================================================================
-- 3. TABLE: product_landed_cost_estimates
-- Product Catalog Planning Landed Cost Overrides, Auto/Manual Estimates & Stale Detection
-- Does NOT modify Trading confirmed operational costs (products.override_landed_cost).
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.product_landed_cost_estimates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL UNIQUE REFERENCES public.products(id) ON DELETE CASCADE,

  estimation_mode VARCHAR(32) NOT NULL DEFAULT 'AUTO'
    CHECK (estimation_mode IN ('AUTO', 'MANUAL')),
  shipping_method VARCHAR(32) NOT NULL DEFAULT 'OCEAN_FCL'
    CHECK (shipping_method IN ('OCEAN_FCL', 'EXPRESS_TWODAY')),

  -- Product-level overrides (NULL = inherit from Global Default)
  override_container_type VARCHAR(16)
    CHECK (override_container_type IS NULL OR override_container_type IN ('20FT', '40FT', '40HQ')),
  override_duty_rate_pct NUMERIC(6, 3)
    CHECK (override_duty_rate_pct IS NULL OR (override_duty_rate_pct >= 0 AND override_duty_rate_pct < 100)),
  override_logistics_cost_usd NUMERIC(12, 2)
    CHECK (override_logistics_cost_usd IS NULL OR override_logistics_cost_usd >= 0),
  override_import_quantity INTEGER
    CHECK (override_import_quantity IS NULL OR override_import_quantity > 0),
  override_other_import_cost_total_usd NUMERIC(12, 2) NOT NULL DEFAULT 0
    CHECK (override_other_import_cost_total_usd >= 0),
  override_other_import_cost_note TEXT,
  override_loading_efficiency_pct NUMERIC(6, 3)
    CHECK (override_loading_efficiency_pct IS NULL OR (override_loading_efficiency_pct > 0 AND override_loading_efficiency_pct <= 100)),
  override_letusto_target_margin_pct NUMERIC(6, 3)
    CHECK (override_letusto_target_margin_pct IS NULL OR (override_letusto_target_margin_pct >= 0 AND override_letusto_target_margin_pct < 100)),
  override_retailer_target_margin_pct NUMERIC(6, 3)
    CHECK (override_retailer_target_margin_pct IS NULL OR (override_retailer_target_margin_pct >= 0 AND override_retailer_target_margin_pct < 100)),

  -- Manual Estimated Cost (preserved alongside auto calculation for comparison)
  manual_landed_cost_usd NUMERIC(12, 4)
    CHECK (manual_landed_cost_usd IS NULL OR manual_landed_cost_usd > 0),
  manual_reason TEXT,
  manual_source VARCHAR(64) DEFAULT 'MANUAL_ESTIMATE'
    CHECK (manual_source IS NULL OR manual_source IN ('MANUAL_ESTIMATE', 'LEGACY_MANUAL', 'SAVED_SIMULATION')),
  manual_updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  manual_updated_by_name TEXT,
  manual_updated_at TIMESTAMPTZ,

  -- Authoritative Auto-Calculated Snapshot & Stale Detection
  calculated_landed_cost_usd NUMERIC(12, 4),
  calculated_snapshot JSONB,
  settings_version_used INTEGER,
  inputs_fingerprint TEXT,

  -- Optional linkage to Pricing Simulator saved calculation (for Agent 2 handoff)
  source_simulation_id UUID,

  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_product_lc_estimates_product_id
  ON public.product_landed_cost_estimates (product_id);

-- ==============================================================================
-- 4. RLS & SECURITY POLICIES (Admin Staff Only — No Brand/Retailer Exposure)
-- ==============================================================================
ALTER TABLE public.landed_cost_import_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.landed_cost_import_settings_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_landed_cost_estimates ENABLE ROW LEVEL SECURITY;

-- Service role full access
DROP POLICY IF EXISTS "Service role full access landed_cost_import_settings" ON public.landed_cost_import_settings;
CREATE POLICY "Service role full access landed_cost_import_settings"
  ON public.landed_cost_import_settings
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Service role full access landed_cost_import_settings_history" ON public.landed_cost_import_settings_history;
CREATE POLICY "Service role full access landed_cost_import_settings_history"
  ON public.landed_cost_import_settings_history
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Service role full access product_landed_cost_estimates" ON public.product_landed_cost_estimates;
CREATE POLICY "Service role full access product_landed_cost_estimates"
  ON public.product_landed_cost_estimates
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- Authenticated active Admin Staff only (strictly excludes brand/retailer users)
DROP POLICY IF EXISTS "Admin staff access landed_cost_import_settings" ON public.landed_cost_import_settings;
CREATE POLICY "Admin staff access landed_cost_import_settings"
  ON public.landed_cost_import_settings
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff_members sm
      WHERE sm.user_id = auth.uid()
        AND sm.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.staff_members sm
      WHERE sm.user_id = auth.uid()
        AND sm.status = 'active'
    )
  );

DROP POLICY IF EXISTS "Admin staff read landed_cost_import_settings_history" ON public.landed_cost_import_settings_history;
CREATE POLICY "Admin staff read landed_cost_import_settings_history"
  ON public.landed_cost_import_settings_history
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff_members sm
      WHERE sm.user_id = auth.uid()
        AND sm.status = 'active'
    )
  );

DROP POLICY IF EXISTS "Admin staff access product_landed_cost_estimates" ON public.product_landed_cost_estimates;
CREATE POLICY "Admin staff access product_landed_cost_estimates"
  ON public.product_landed_cost_estimates
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff_members sm
      WHERE sm.user_id = auth.uid()
        AND sm.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.staff_members sm
      WHERE sm.user_id = auth.uid()
        AND sm.status = 'active'
    )
  );

-- ==============================================================================
-- 5. IDEMPOTENT INITIAL DEFAULT SEED (Owner-Approved Policies)
-- ==============================================================================
INSERT INTO public.landed_cost_import_settings (
  is_active,
  version,
  default_duty_rate_pct,
  default_shipping_method,
  default_container_type,
  duty_estimation_basis,
  currency,
  letusto_target_margin_pct,
  retailer_target_margin_pct,
  change_note,
  updated_by_name
)
SELECT
  true,
  1,
  15.000,
  'OCEAN_FCL',
  '40HQ',
  'FOB_VALUE',
  'USD',
  30.000,
  60.000,
  'Initial Owner-approved defaults (KSN-LC-001): 15% estimated duty, Ocean FCL / 40HQ, 30% Letusto / 60% Retailer target margins. Container freight and payload intentionally unconfigured.',
  'System Seed (KSN-LC-001)'
WHERE NOT EXISTS (
  SELECT 1 FROM public.landed_cost_import_settings WHERE is_active = true
);

COMMIT;
