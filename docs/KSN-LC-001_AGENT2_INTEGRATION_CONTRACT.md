# KSN-LANDED-COST-V1 — Shared Technical Integration Contract (Agent 1 → Agent 2)

- **Contract Version**: `1.1.0` (`LANDED_COST_CONTRACT_VERSION` — updated in `KSN-LC-001-R1`)
- **Producer**: Agent 1 (`KSN-LC-001` / `KSN-LC-001-R1` — Shared Engine, Scenario Settings, Logistics Validation & Product Catalog)
- **Consumer**: Agent 2 (`KSN-LC-002` — Pricing Simulator & Trading Products Integration + Final Integrated Release)
- **Latest Branch**: `task/ksn-lc-001-r1-catalog-estimate-capacity` (based on `23d299b`)

---

## 1. Shared Engine Module Paths (Zero Formula Duplication)
Agent 2 MUST import directly from `@/lib/landed-cost-v1` (pure logic) and `@/lib/landed-cost-v1/server-actions` (server-side persistence/retrieval):
- `lib/landed-cost-v1/index.ts` — Barrel export for types, constants, validator, engine
- `lib/landed-cost-v1/types.ts` — All TypeScript interfaces, validation codes, `OperationalCostCandidatePayload`
- `lib/landed-cost-v1/constants.ts` — Precision rules (`ceilToCents`, `floorToCents`, `roundTo`), Owner-approved defaults
- `lib/landed-cost-v1/logistics-validator.ts` — `computeCartonCbmFromDimensions`, `validateProductLogistics`, `calculateContainerCapacity`
- `lib/landed-cost-v1/engine.ts` — `calculateOceanFclLandedCost`, `calculateExpressLandedCost`, `calculateTargetMarginPricing`, `calculateReverseTargetFob`, `computeLandedCostInputsFingerprint`, `resolveEffectiveTargetMargins`
- `lib/landed-cost-v1/server-actions.ts` — `getGlobalImportCostSettingsAction`, `updateGlobalImportCostSettingsAction`, `getProductLandedCostEstimateAction`, `saveProductLandedCostEstimateAction`, `resetProductLandedCostOverridesAction`

---

## 2. Supported Shipping Methods & Container Schema
- `ShippingMethodId`: `"OCEAN_FCL" | "EXPRESS_TWODAY"`
  - Ocean LCL, mixed-SKU allocation, and actual PO/inbound accounting are explicitly OUT OF SCOPE for V1.
- `ContainerType`: `"20FT" | "40FT" | "40HQ"` (Default: `"40HQ"`)
- `ContainerSettingConfig`:
  - `totalLogisticsCostUsd: number | null` — `null` = `"Not Configured"` (NEVER treated as `$0`; blocks auto estimate with `CONTAINER_FREIGHT_NOT_CONFIGURED`)
  - `availableCargoCbm: number` — `28` / `58` / `68` (represents usable cargo CBM)
  - `maxPayloadKg: number | null` — `null` = `"Not Configured"` (never invented; emits `CONTAINER_MAX_PAYLOAD_NOT_CONFIGURED` warning and uses volume limit only until configured)
  - `loadingEfficiencyPct: number` — defaults to `100` to prevent double-discounting usable CBM

---

## 3. Input Precedence & Value Provenance (`ValueSource`)
1. `MANUAL_ESTIMATE` (Catalog planning manual override — NEVER confused with Trading confirmed operational cost!)
2. `SCENARIO_OVERRIDE` (Pricing Simulator scenario-specific override)
3. `PRODUCT_OVERRIDE` (Product Catalog product-level override in `product_landed_cost_estimates`)
4. `GLOBAL_DEFAULT` (`landed_cost_import_settings`)

- Legacy compatibility: Pre-V1 positive `product_curations.landed_cost` values without a `product_landed_cost_estimates` row are surfaced as `LEGACY_MANUAL` and NEVER silently overwritten.

---

## 4. Monetary Precision & Rounding Rules
- Intermediate math: full IEEE-754 precision with `1e-9` epsilon guards on `Math.floor` / `Math.ceil` to avoid float drift (`68 / 0.068 = 1000`, `$6.02 / 0.70 = $8.60`).
- Per-unit breakdown: `4` decimals (`MONETARY_PRECISION.UNIT_COST_DECIMALS`).
- Recommended Wholesale & SRP: `ceilToCents` (upward to `$0.01`); SRP is derived from the **rounded** recommended Wholesale.
- Reverse Target Cost / Max FOB: `floorToCents` (downward to `$0.01`) so rounded maximums never breach target margins; infeasible targets return `isFeasible: false` (`REVERSE_FOB_INFEASIBLE`) instead of negative FOB.

---

## 5. Validation Codes (`ValidationIssueCode`)
Blocking (`severity: "ERROR"`):
- `MISSING_FOB_PRICE`, `INVALID_FOB_PRICE`
- `MISSING_CARTON_PACK_QTY`, `INVALID_CARTON_PACK_QTY`
- `MISSING_CARTON_DIMENSIONS`, `INVALID_CARTON_DIMENSIONS`
- `MISSING_CARTON_WEIGHT`, `INVALID_CARTON_WEIGHT`
- `CARTON_WEIGHT_LESS_THAN_PACKAGES` (e.g., CABW-001: `598g * 20 = 11.96kg > 10kg`)
- `IMPOSSIBLE_CARTON_FIT`, `ZERO_CONTAINER_CAPACITY`, `OVER_CONTAINER_CAPACITY`
- `CONTAINER_FREIGHT_NOT_CONFIGURED`, `INVALID_MAX_PAYLOAD`, `INVALID_LOADING_EFFICIENCY`
- `EXPRESS_QUOTE_MISSING`, `INVALID_EXPRESS_QUOTE`, `REVERSE_FOB_INFEASIBLE`

Non-blocking (`severity: "WARNING"`):
- `CARTON_CBM_MISMATCH` (>5% difference between stored `carton_cbm` and derived CBM)
- `CONTAINER_MAX_PAYLOAD_NOT_CONFIGURED`

---

## 6. Saved Calculation Snapshot, Stale Detection & Operational Candidate Payload
- `ProductLandedCostEstimateRecord.calculatedSnapshot` stores the full `LandedCostCalculationResult`.
- Stale detection: compare saved `inputsFingerprint` against `computeLandedCostInputsFingerprint(...)`.
- **Trading Products Integration (`OperationalCostCandidatePayload`)**:
  - Agent 2 uses `OperationalCostCandidatePayload` to propose a Catalog Estimate or Pricing Simulator snapshot for **explicit authorized staff confirmation** into `products.override_landed_cost` + `trading_product_history`.
  - Confirming an operational cost recalculates Trading margins ONLY and **NEVER** silently overwrites `trading_wholesale_price`, `trading_srp_price`, `trading_map_price`, or live Retailer Hub prices.

---

## 7. Authorization & Database Migration Ownership
- **RLS & Auth**: All server actions enforce `verifyAdminSession()`; DB tables enforce active `staff_members` / `service_role` RLS (zero Brand/Retailer access).
- **Migration Owned by Agent 1**: `supabase/migrations/0206_ksn_landed_cost_v1_foundation.sql`
  - Tables: `landed_cost_import_settings`, `landed_cost_import_settings_history`, `product_landed_cost_estimates`
  - Agent 2 MUST NOT duplicate `0206` or modify these 3 tables without coordinating with Agent 1. If Agent 2 needs additional columns on `pricing_calculations` or `products`, use `0207_...sql`.

---

## 8. Contract v1.1.0 Additions (`KSN-LC-001-R1` — Backward Compatible)
- **`ContainerCapacityResult`**:
  - `isProvisional: boolean` — `true` when volume-only capacity is computed despite unconfigured `maxPayloadKg` OR missing/inconsistent carton/package weight (`CARTON_WEIGHT_LESS_THAN_PACKAGES`, `MISSING_CARTON_WEIGHT`, etc.).
  - `capacityStatus: "VERIFIED" | "PROVISIONAL_VOLUME_ONLY" | "UNAVAILABLE"`
  - `provisionalReason: string | null`
  - `limitingFactor` adds `"VOLUME_ONLY_WEIGHT_INVALID"`.
- **`LandedCostCalculationResult`**:
  - `isProvisional: boolean`
  - `eligibleForOperationalConfirmation: boolean` — `true` **ONLY** when `isReady === true` AND `!isProvisional` (Agent 2 can check `eligibleForOperationalConfirmation` as an extra operational confirmation guard; existing `if (!calc.isReady || !calc.breakdown)` already blocks weight-inconsistent products like CABW-001!).
  - `provisionalBreakdown`: populated for Catalog planning preview ONLY when volume, FOB, and freight are valid while carton/package weight has an error; always `null` when `isReady === true` or when volume/FOB/freight are invalid.
- **No DB Migration Required for R1**: Reuses existing `0206` / `0207` schema without changes.
