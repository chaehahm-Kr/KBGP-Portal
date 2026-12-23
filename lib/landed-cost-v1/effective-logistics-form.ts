/**
 * KSN-LC-001-R3 — Effective Logistics Form Helpers
 * Pure helpers for displaying only currently effective values (admin_overrides ?? master),
 * preserving valid zero values and null/empty states, and avoiding redundant overrides on save.
 */

export function resolveEffectiveInputString(
  overrideVal: number | string | null | undefined,
  masterVal: number | string | null | undefined
): string {
  if (overrideVal !== undefined && overrideVal !== null && String(overrideVal).trim() !== "") {
    return String(overrideVal);
  }
  if (masterVal !== undefined && masterVal !== null && String(masterVal).trim() !== "") {
    return String(masterVal);
  }
  return "";
}

/**
 * Resolves the override payload value to persist in price_additional_info.admin_overrides.
 * - Never overwrites master DB columns.
 * - Preserves valid 0 values.
 * - Returns null (clear override) when input is blank OR explicitly matches master.
 */
export function resolveOverridePayloadNumber(
  inputStr: string,
  masterVal: number | string | null | undefined
): number | null {
  const trimmed = inputStr.trim();
  if (trimmed === "") return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;

  if (masterVal !== undefined && masterVal !== null && String(masterVal).trim() !== "") {
    const masterNum = Number(masterVal);
    if (Number.isFinite(masterNum) && Math.abs(masterNum - num) < 1e-9) {
      return null;
    }
  }
  return num;
}

export function formatMetricToImperial(
  valStr: string,
  factor: number,
  decimals: number
): string {
  if (valStr.trim() === "") return "";
  const num = Number(valStr);
  if (!Number.isFinite(num)) return "";
  return (num * factor).toFixed(decimals);
}

export interface LogisticsOverrideSourceItem {
  key: string;
  label: string;
  unit: string;
  effectiveValue: string;
  baseValue: string;
  sourceLabel: "어드민 수정값" | "등록 기준값";
}

/**
 * Builds on-demand source comparison rows ONLY for fields that have an active admin override.
 * Never claims "브랜드사 입력" unless provenance explicitly confirms brand submission.
 */
export function buildActiveLogisticsOverrideSummary(
  entries: Array<{
    key: string;
    label: string;
    unit: string;
    overrideVal: number | string | null | undefined;
    masterVal: number | string | null | undefined;
  }>
): LogisticsOverrideSourceItem[] {
  const rows: LogisticsOverrideSourceItem[] = [];
  for (const e of entries) {
    const hasOverride =
      e.overrideVal !== undefined &&
      e.overrideVal !== null &&
      String(e.overrideVal).trim() !== "";
    if (!hasOverride) continue;
    const baseStr =
      e.masterVal !== undefined && e.masterVal !== null && String(e.masterVal).trim() !== ""
        ? `${e.masterVal} ${e.unit}`.trim()
        : "미입력";
    rows.push({
      key: e.key,
      label: e.label,
      unit: e.unit,
      effectiveValue: `${e.overrideVal} ${e.unit}`.trim(),
      baseValue: baseStr,
      sourceLabel: "어드민 수정값",
    });
  }
  return rows;
}
