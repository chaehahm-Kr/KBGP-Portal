"use client";

import React, { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  calculateOceanFclLandedCost,
  calculateExpressLandedCost,
  type ContainerType,
  type ShippingMethodId,
} from "@/lib/landed-cost-v1";
import {
  confirmTradingOperationalLandedCostAction,
  dismissTradingCostCandidateAction,
  type TradingLandedCostManagementData,
} from "@/lib/landed-cost-v1/trading-simulator-actions";
import {
  computeOperationalCostConfirmationPreview,
  type OperationalConfirmationMethod,
} from "@/lib/landed-cost-v1/trading-simulator-helpers";
import { TradingCanonicalLogisticsCard } from "@/components/admin/trading-canonical-logistics-card";

interface TradingLandedCostSectionProps {
  productId: string;
  initialData: TradingLandedCostManagementData;
  onOpenPricingModal: () => void;
}

export function TradingLandedCostSection({
  productId,
  initialData,
  onOpenPricingModal,
}: TradingLandedCostSectionProps) {
  const router = useRouter();
  const data = initialData;
  const eff = data.effectiveOperational;

  // 4 Confirmation Methods (A, B, C, D)
  const [selectedMethod, setSelectedMethod] = useState<OperationalConfirmationMethod>(
    data.pendingCandidate
      ? "SAVED_SIMULATION"
      : data.liveAutoEstimate.isReady || data.catalogResolved.costUsd !== null
      ? "CATALOG_ESTIMATE"
      : "MANUAL_OPERATIONAL"
  );

  // Method B selection (Candidate or Saved Simulation)
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>(data.pendingCandidate?.id || "");
  const [selectedSimulationId, setSelectedSimulationId] = useState<string>(
    !data.pendingCandidate && data.recentSimulations[0] ? data.recentSimulations[0].id : ""
  );

  // Method C (Recalculate Updated Conditions)
  const [recalcMethod, setRecalcMethod] = useState<ShippingMethodId>("OCEAN_FCL");
  const [recalcContainer, setRecalcContainer] = useState<ContainerType>(
    data.catalogEstimateRecord?.overrides.containerType || data.globalSettings.defaultContainerType || "40HQ"
  );
  const [recalcQtyStr, setRecalcQtyStr] = useState<string>("");
  const [recalcFreightStr, setRecalcFreightStr] = useState<string>("");
  const [recalcDutyStr, setRecalcDutyStr] = useState<string>("");
  const [recalcOtherStr, setRecalcOtherStr] = useState<string>("0");
  const [recalcExpressUsdStr, setRecalcExpressUsdStr] = useState<string>("");
  const [recalcMultiContainer, setRecalcMultiContainer] = useState<boolean>(false);

  // Method D (Manual Operational Cost)
  const [manualCostStr, setManualCostStr] = useState<string>(
    eff.effectiveCostUsd !== null ? eff.effectiveCostUsd.toFixed(2) : ""
  );

  // Shared Confirmation Form (KSN-LC-002-R2: reason is optional, technical details collapsed into help)
  const [confirmationReason, setConfirmationReason] = useState<string>("");
  const [showTechnicalHelp, setShowTechnicalHelp] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const parseOptNum = (s: string): number | null => {
    if (!s.trim()) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };

  // Live preview for Method C (using Agent 1's shared engine)
  const recalcResult = useMemo(() => {
    if (recalcMethod === "OCEAN_FCL") {
      return calculateOceanFclLandedCost({
        fobUnitCostUsd: data.productFobUsd,
        logistics: data.productLogistics,
        globalSettings: data.globalSettings,
        productOverrides: data.catalogEstimateRecord?.overrides || {},
        scenarioOverrides: {
          containerType: recalcContainer,
          importQuantity: parseOptNum(recalcQtyStr),
          logisticsCostUsd: parseOptNum(recalcFreightStr),
          dutyRatePct: parseOptNum(recalcDutyStr),
          otherImportCostTotalUsd: parseOptNum(recalcOtherStr) ?? 0,
        },
        allowMultiContainer: recalcMultiContainer,
        purpose: "CONFIRMED_OPERATIONAL",
      });
    }
    return calculateExpressLandedCost({
      fobUnitCostUsd: data.productFobUsd,
      importQuantity: parseOptNum(recalcQtyStr) || 1000,
      expressShippingTotalUsd: parseOptNum(recalcExpressUsdStr),
      shippingQuoteSource: "MANUAL_ESTIMATE",
      globalSettings: data.globalSettings,
      dutyRatePctOverride: parseOptNum(recalcDutyStr),
      otherImportCostTotalUsd: parseOptNum(recalcOtherStr) ?? 0,
      purpose: "CONFIRMED_OPERATIONAL",
    });
  }, [
    recalcMethod,
    recalcContainer,
    recalcQtyStr,
    recalcFreightStr,
    recalcDutyStr,
    recalcOtherStr,
    recalcExpressUsdStr,
    recalcMultiContainer,
    data,
  ]);

  // Resolve proposed cost for whichever method is selected (KSN-LC-002-R2: allows CBM provisional estimates with warnings)
  const liveCatalogBreakdown = data.liveAutoEstimate.breakdown ?? data.liveAutoEstimate.provisionalBreakdown ?? null;
  const recalcBreakdown = recalcResult.breakdown ?? recalcResult.provisionalBreakdown ?? null;

  const proposedCostUsd: number | null = useMemo(() => {
    if (selectedMethod === "CATALOG_ESTIMATE") {
      if (data.catalogEstimateRecord?.estimationMode === "MANUAL" && data.catalogEstimateRecord.manualLandedCostUsd) {
        return data.catalogEstimateRecord.manualLandedCostUsd;
      }
      if (liveCatalogBreakdown) {
        return liveCatalogBreakdown.landedCostPerUnitUsd;
      }
      return data.catalogResolved.costUsd;
    }
    if (selectedMethod === "SAVED_SIMULATION") {
      if (selectedCandidateId) {
        const c = data.recentCandidates.find((x) => x.id === selectedCandidateId);
        return c ? c.proposedLandedCostUsd : null;
      }
      if (selectedSimulationId) {
        const s = data.recentSimulations.find((x) => x.id === selectedSimulationId);
        return s?.landedCostPerUnit ?? null;
      }
      return null;
    }
    if (selectedMethod === "UPDATED_RECALCULATION") {
      return recalcBreakdown ? recalcBreakdown.landedCostPerUnitUsd : null;
    }
    const m = parseOptNum(manualCostStr);
    return m !== null && m > 0 ? m : null;
  }, [selectedMethod, data, liveCatalogBreakdown, selectedCandidateId, selectedSimulationId, recalcBreakdown, manualCostStr]);

  const activeWholesaleUsd =
    data.currentPricing.hasActivePromo && data.currentPricing.promoWholesaleUsd
      ? data.currentPricing.promoWholesaleUsd
      : data.currentPricing.wholesaleUsd;

  const confirmationPreview = useMemo(() => {
    if (proposedCostUsd === null || proposedCostUsd <= 0) return null;
    return computeOperationalCostConfirmationPreview({
      previousEffectiveCostUsd: eff.effectiveCostUsd,
      proposedCostUsd,
      currentWholesaleUsd: activeWholesaleUsd,
      currentSrpUsd: data.currentPricing.srpUsd,
      letustoTargetMarginPct: data.targetMargins.letustoTargetMarginPct,
      retailerTargetMarginPct: data.targetMargins.retailerTargetMarginPct,
    });
  }, [proposedCostUsd, eff.effectiveCostUsd, activeWholesaleUsd, data.currentPricing.srpUsd, data.targetMargins]);

  const handleConfirm = async () => {
    if (submitting || proposedCostUsd === null) return;

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await confirmTradingOperationalLandedCostAction({
        productId,
        method: selectedMethod,
        reason: confirmationReason.trim() || null,
        expectedPreviousEffectiveCostUsd: eff.effectiveCostUsd,
        manualCostUsd: selectedMethod === "MANUAL_OPERATIONAL" ? proposedCostUsd : undefined,
        candidateId: selectedMethod === "SAVED_SIMULATION" && selectedCandidateId ? selectedCandidateId : undefined,
        simulationId:
          selectedMethod === "SAVED_SIMULATION" && !selectedCandidateId && selectedSimulationId
            ? selectedSimulationId
            : undefined,
        recalcOverrides:
          selectedMethod === "UPDATED_RECALCULATION"
            ? {
                shippingMethod: recalcMethod,
                containerType: recalcContainer,
                importQuantity: parseOptNum(recalcQtyStr),
                dutyRatePct: parseOptNum(recalcDutyStr),
                logisticsCostUsd: parseOptNum(recalcFreightStr),
                otherImportCostTotalUsd: parseOptNum(recalcOtherStr) ?? 0,
                expressShippingTotalUsd: parseOptNum(recalcExpressUsdStr),
                allowMultiContainer: recalcMultiContainer,
              }
            : undefined,
      });

      if (res.success) {
        setFeedback({
          type: "success",
          text: `운영 수입원가가 $${res.confirmedCostUsd?.toFixed(2)}(으)로 확정되었습니다. 자사 마진이 재계산되었으며 판매가(Wholesale/MAP/SRP)는 변경되지 않았습니다.`,
        });
        setConfirmationReason("");
        router.refresh();
      } else {
        setFeedback({ type: "error", text: res.error || "운영 원가 확정에 실패했습니다." });
      }
    } catch (e: any) {
      setFeedback({ type: "error", text: e?.message || "운영 원가 확정 중 오류가 발생했습니다." });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDismissCandidate = async (candidateId: string) => {
    const res = await dismissTradingCostCandidateAction(productId, candidateId);
    if (res.success) {
      if (selectedCandidateId === candidateId) setSelectedCandidateId("");
      router.refresh();
    }
  };

  const catalogSnap = data.liveAutoEstimate.isReady ? data.liveAutoEstimate : data.catalogEstimateRecord?.calculatedSnapshot;

  return (
    <div
      data-testid="trading-landed-cost-management"
      className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-5"
    >
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-zinc-100 dark:border-zinc-800 pb-3">
        <div>
          <h3 className="text-xs font-bold text-zinc-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
            <span>🚢</span> LANDED COST MANAGEMENT (운영 수입원가 관리 · KSN-LANDED-COST-V1)
          </h3>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
            카탈로그 예상 원가 · 시뮬레이션 검토 후보 · 확정 운영 원가를 분리 관리합니다. 운영 원가 확정은 마진만 재계산하며 판매가(Wholesale/MAP/SRP)를 자동 변경하지 않습니다.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowTechnicalHelp((v) => !v)}
            className="px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-zinc-700 text-[10px] font-semibold text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
          >
            {showTechnicalHelp ? "도움말 닫기" : "ⓘ 계산 기준 · 도움말"}
          </button>
          {eff.state === "CONFIRMED_OPERATIONAL" && (
            <span className="px-2.5 py-1 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
              CONFIRMED OPERATIONAL
            </span>
          )}
          {eff.state === "LEGACY_UNCONFIRMED_OVERRIDE" && (
            <span className="px-2.5 py-1 rounded-full text-[10px] font-black bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
              LEGACY OVERRIDE (REVIEW NEEDED)
            </span>
          )}
          {eff.state === "UNCONFIRMED_NOT_AVAILABLE" && (
            <span className="px-2.5 py-1 rounded-full text-[10px] font-black bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300">
              NOT CONFIRMED
            </span>
          )}
        </div>
      </div>

      {/* Collapsible Technical Help & Policy Details */}
      {showTechnicalHelp && (
        <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-600 dark:text-zinc-400 space-y-1">
          <div>• <strong>운영 원가 성격</strong>: 운영 원가 확정은 가격·마진 관리용 기준 원가이며, 실제 인보이스/회계 정산 원가가 아닙니다.</div>
          <div>• <strong>CBM 기반 확정 허용</strong>: 중량/적재한도 경고가 있더라도 유효한 CBM 용적 기반 추정치는 경고·가정을 감사 기록에 남긴 채 명시적으로 확정할 수 있습니다.</div>
          <div>• <strong>판매가 보호</strong>: 원가 확정 시 현재 도매가·MAP·SRP·프로모션가·리테일러 허브 가격은 자동 변경되지 않습니다.</div>
          <div>• <strong>Settings</strong>: v{data.globalSettings.version} · Duty {data.globalSettings.defaultDutyRatePct}% ({data.globalSettings.dutyEstimationBasis}) · Target GM Letusto {data.targetMargins.letustoTargetMarginPct}% / Retailer {data.targetMargins.retailerTargetMarginPct}%</div>
        </div>
      )}

      {/* Section 16: Stale / Review Required Banner (Preserves Confirmed Cost!) */}
      {eff.reviewRequired && (
        <div
          data-testid="trading-cost-review-required-banner"
          className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs space-y-2"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="font-bold text-amber-900 dark:text-amber-200">
              ⚠️ Cost Review Required — 확정 이후 수입 원가 입력 조건이 변경되었습니다.
            </div>
            <button
              type="button"
              onClick={() => setSelectedMethod("CATALOG_ESTIMATE")}
              className="px-3 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-bold hover:bg-amber-700 cursor-pointer"
            >
              최신 예상 원가로 재검토 →
            </button>
          </div>
          <p className="text-amber-800 dark:text-amber-300">
            기존 확정 운영 원가(<strong>{eff.displayCost}</strong>)는 그대로 유지됩니다.
            {eff.latestAutoEstimateUsd !== null && (
              <>
                {" "}최신 자동 예상 원가: <strong>${eff.latestAutoEstimateUsd.toFixed(2)}</strong>
                {eff.estimateDeltaUsd !== null && (
                  <>
                    {" "}({eff.estimateDeltaUsd >= 0 ? "+" : ""}${eff.estimateDeltaUsd.toFixed(2)} /{" "}
                    {eff.estimateDeltaPct !== null ? `${eff.estimateDeltaPct >= 0 ? "+" : ""}${eff.estimateDeltaPct.toFixed(1)}%` : "—"})
                  </>
                )}
              </>
            )}
          </p>
        </div>
      )}

      {/* Shared Canonical Catalog Logistics (KSN-LC-002-R2 Item 1) */}
      {data.canonicalLogistics && (
        <TradingCanonicalLogisticsCard
          productId={productId}
          initialLogistics={data.canonicalLogistics}
        />
      )}

      {/* Section 13: Four Separate Cost Cards (A, B, C, D) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* A. Catalog Estimated Landed Cost */}
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 space-y-1.5">
          <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">A. Catalog Estimated Cost</div>
          <div className="text-2xl font-black text-zinc-900 dark:text-white" data-testid="lc-card-catalog">
            {liveCatalogBreakdown
              ? `$${liveCatalogBreakdown.landedCostPerUnitUsd.toFixed(2)}`
              : data.catalogResolved.costUsd !== null
              ? `$${data.catalogResolved.costUsd.toFixed(2)}`
              : "Not Available"}
          </div>
          <div className="text-[11px] text-zinc-500">
            {data.liveAutoEstimate.isProvisional && liveCatalogBreakdown ? "CBM 기반 추정치 (경고 포함 · 확정 가능)" : data.catalogResolved.label}
          </div>
          {liveCatalogBreakdown ? (
            <div className="text-[10px] text-zinc-500 pt-1 border-t border-zinc-200/60 dark:border-zinc-800 space-y-0.5">
              <div>
                {data.liveAutoEstimate.shippingMethod === "OCEAN_FCL" ? `Ocean FCL (${data.liveAutoEstimate.resolvedInputs.containerType?.value || "40HQ"})` : "Express"} · Qty {liveCatalogBreakdown.importQuantity.toLocaleString()}
              </div>
              <div>
                FOB ${liveCatalogBreakdown.fobUnitCostUsd.toFixed(2)} + Log ${liveCatalogBreakdown.logisticsPerUnitUsd.toFixed(2)} + Duty ${liveCatalogBreakdown.dutyPerUnitUsd.toFixed(2)}
              </div>
              {data.liveAutoEstimate.issues.length > 0 && (
                <div className="text-amber-600 dark:text-amber-400">
                  ⚠️ {data.liveAutoEstimate.issues[0]?.message}
                </div>
              )}
            </div>
          ) : (
            <div className="text-[10px] text-amber-600 dark:text-amber-400 pt-1 border-t border-zinc-200/60 dark:border-zinc-800">
              {data.liveAutoEstimate.issues[0]?.message || "자동 산출 불가 — 수동 검토 가능"}
            </div>
          )}
        </div>

        {/* B. Selected Simulation / Review Candidate */}
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">B. Review Candidate</span>
            {data.pendingCandidate && (
              <span className="px-1.5 py-0.5 text-[9px] font-black rounded bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">
                PENDING REVIEW
              </span>
            )}
          </div>
          {data.pendingCandidate ? (
            <>
              <div className="text-2xl font-black text-indigo-700 dark:text-indigo-300" data-testid="lc-card-candidate">
                ${data.pendingCandidate.proposedLandedCostUsd.toFixed(2)}
              </div>
              <div className="text-[11px] text-zinc-500">
                {data.pendingCandidate.shippingMethod === "OCEAN_FCL"
                  ? `Ocean FCL (${data.pendingCandidate.containerType || "40HQ"})`
                  : "Express"}{" "}
                · Qty {data.pendingCandidate.importQuantity?.toLocaleString() ?? "—"}
              </div>
              <div className="text-[10px] text-zinc-500 pt-1 border-t border-zinc-200/60 dark:border-zinc-800 flex items-center justify-between">
                <span>By {data.pendingCandidate.createdByName || "Admin"}</span>
                <button
                  type="button"
                  onClick={() => handleDismissCandidate(data.pendingCandidate!.id)}
                  className="text-zinc-400 hover:text-red-500 underline cursor-pointer"
                >
                  보류
                </button>
              </div>
            </>
          ) : (
            <div className="text-sm font-semibold text-zinc-400 pt-2">대기 중인 검토 후보 없음</div>
          )}
        </div>

        {/* C. Current Confirmed Operational Landed Cost */}
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 space-y-1.5">
          <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">C. Confirmed Operational Cost</div>
          <div className="text-2xl font-black text-emerald-700 dark:text-emerald-300" data-testid="lc-card-confirmed">
            {eff.state === "CONFIRMED_OPERATIONAL" ? eff.displayCost : "Unconfirmed"}
          </div>
          <div className="text-[11px] text-zinc-500">
            {eff.state === "CONFIRMED_OPERATIONAL"
              ? `${eff.confirmedByName || "Admin"} · ${eff.confirmedAt ? new Date(eff.confirmedAt).toLocaleDateString("ko-KR") : ""}`
              : eff.isLegacyUnconfirmed
              ? "레거시 수동 오버라이드 유지 중 (V1 미확정)"
              : "명시적 운영 원가 확정 필요"}
          </div>
          {eff.confirmationReason && (
            <div className="text-[10px] text-zinc-500 truncate pt-1 border-t border-zinc-200/60 dark:border-zinc-800" title={eff.confirmationReason}>
              사유: {eff.confirmationReason}
            </div>
          )}
        </div>

        {/* D. Effective Operational Cost & Source */}
        <div className="p-4 rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-1.5">
          <div className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider">D. Effective Operational Cost</div>
          <div className="text-2xl font-black text-indigo-900 dark:text-indigo-100" data-testid="lc-card-effective">
            {eff.displayCost}
          </div>
          <div className="text-[11px] text-indigo-700/80 dark:text-indigo-300/80">{eff.sourceLabel}</div>
          <div className="text-[10px] text-zinc-500 pt-1 border-t border-indigo-200/50 dark:border-indigo-900/50">
            권장 도매가({data.targetMargins.letustoTargetMarginPct}%):{" "}
            <strong>
              {data.recommendedFromEffective.recommendedWholesaleUsd !== null
                ? `$${data.recommendedFromEffective.recommendedWholesaleUsd.toFixed(2)}`
                : "—"}
            </strong>{" "}
            · 권장 SRP({data.targetMargins.retailerTargetMarginPct}%):{" "}
            <strong>
              {data.recommendedFromEffective.recommendedSrpUsd !== null
                ? `$${data.recommendedFromEffective.recommendedSrpUsd.toFixed(2)}`
                : "—"}
            </strong>
          </div>
        </div>
      </div>

      {/* Section 14: Inline Operational Cost Confirmation Workflow */}
      <div className="p-5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/30 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <h4 className="text-xs font-bold text-zinc-900 dark:text-white uppercase tracking-wider">
            Explicit Operational Cost Confirmation (운영 수입원가 확정)
          </h4>
          <span className="text-[10px] text-zinc-500">
            ※ 운영 원가 확정은 실제 인보이스/회계 정산 원가(Actual PO/Inbound Accounting Cost)가 아닙니다.
          </span>
        </div>

        {/* 4 Confirmation Method Tabs */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          {(
            [
              { id: "CATALOG_ESTIMATE", label: "A. Accept Catalog Estimate" },
              { id: "SAVED_SIMULATION", label: "B. Accept Saved Simulation" },
              { id: "UPDATED_RECALCULATION", label: "C. Recalculate Conditions" },
              { id: "MANUAL_OPERATIONAL", label: "D. Manual Operational Cost" },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              data-testid={`confirm-method-${m.id}`}
              onClick={() => {
                setSelectedMethod(m.id);
                setFeedback(null);
              }}
              className={`px-3 py-2 rounded-lg border text-xs font-bold text-left transition cursor-pointer ${
                selectedMethod === m.id
                  ? "border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-900"
                  : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Method-Specific Controls */}
        {selectedMethod === "SAVED_SIMULATION" && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 mb-1">
                Trading 검토 후보 선택 ({data.recentCandidates.length}건)
              </label>
              <select
                value={selectedCandidateId}
                onChange={(e) => {
                  setSelectedCandidateId(e.target.value);
                  if (e.target.value) setSelectedSimulationId("");
                }}
                className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900"
              >
                <option value="">-- 검토 후보 선택 안 함 --</option>
                {data.recentCandidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    [{c.status}] ${c.proposedLandedCostUsd.toFixed(2)} ({c.shippingMethod} {c.containerType || ""} · Qty {c.importQuantity ?? "-"})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 mb-1">
                또는 저장된 시뮬레이션 선택 ({data.recentSimulations.length}건)
              </label>
              <select
                value={selectedSimulationId}
                onChange={(e) => {
                  setSelectedSimulationId(e.target.value);
                  if (e.target.value) setSelectedCandidateId("");
                }}
                className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900"
              >
                <option value="">-- 저장 시뮬레이션 선택 안 함 --</option>
                {data.recentSimulations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} — ${s.landedCostPerUnit?.toFixed(2)} ({s.shippingMethod} {s.containerType || ""})
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {selectedMethod === "UPDATED_RECALCULATION" && (
          <div className="space-y-3 text-xs p-3.5 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <div>
                <label className="block text-[10px] text-zinc-500 mb-1">Shipping Method</label>
                <select
                  value={recalcMethod}
                  onChange={(e) => setRecalcMethod(e.target.value as ShippingMethodId)}
                  className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950"
                >
                  <option value="OCEAN_FCL">Ocean FCL</option>
                  <option value="EXPRESS_TWODAY">Express</option>
                </select>
              </div>
              {recalcMethod === "OCEAN_FCL" ? (
                <>
                  <div>
                    <label className="block text-[10px] text-zinc-500 mb-1">Container</label>
                    <select
                      value={recalcContainer}
                      onChange={(e) => setRecalcContainer(e.target.value as ContainerType)}
                      className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950"
                    >
                      <option value="20FT">20FT</option>
                      <option value="40FT">40FT</option>
                      <option value="40HQ">40HQ</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-zinc-500 mb-1">Container Freight ($)</label>
                    <input
                      type="number"
                      min="0"
                      value={recalcFreightStr}
                      onChange={(e) => setRecalcFreightStr(e.target.value)}
                      placeholder="Global"
                      className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                    />
                  </div>
                </>
              ) : (
                <div>
                  <label className="block text-[10px] text-zinc-500 mb-1">Express Shipping Total ($)</label>
                  <input
                    type="number"
                    min="0"
                    value={recalcExpressUsdStr}
                    onChange={(e) => setRecalcExpressUsdStr(e.target.value)}
                    placeholder="USD"
                    className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                  />
                </div>
              )}
              <div>
                <label className="block text-[10px] text-zinc-500 mb-1">Import Qty (EA)</label>
                <input
                  type="number"
                  min="1"
                  value={recalcQtyStr}
                  onChange={(e) => setRecalcQtyStr(e.target.value)}
                  placeholder="Auto"
                  className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                />
              </div>
              <div>
                <label className="block text-[10px] text-zinc-500 mb-1">Duty Rate (%)</label>
                <input
                  type="number"
                  min="0"
                  max="99.9"
                  step="0.5"
                  value={recalcDutyStr}
                  onChange={(e) => setRecalcDutyStr(e.target.value)}
                  placeholder={`${data.globalSettings.defaultDutyRatePct}%`}
                  className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                />
              </div>
              <div>
                <label className="block text-[10px] text-zinc-500 mb-1">Other Cost ($)</label>
                <input
                  type="number"
                  min="0"
                  value={recalcOtherStr}
                  onChange={(e) => setRecalcOtherStr(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                />
              </div>
            </div>
            {recalcMethod === "OCEAN_FCL" && (
              <label className="inline-flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-400">
                <input
                  type="checkbox"
                  checked={recalcMultiContainer}
                  onChange={(e) => setRecalcMultiContainer(e.target.checked)}
                />
                Multi-Container 허용
              </label>
            )}
            {!recalcResult.isReady && recalcResult.issues.length > 0 && (
              <div className="text-[11px] text-red-600 dark:text-red-400">
                {recalcResult.issues.map((i) => i.message).join(" · ")}
              </div>
            )}
          </div>
        )}

        {selectedMethod === "MANUAL_OPERATIONAL" && (
          <div className="max-w-xs text-xs">
            <label className="block text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 mb-1">
              Manual Operational Landed Cost (USD / EA)
            </label>
            <input
              type="number"
              min="0.01"
              step="0.01"
              data-testid="manual-operational-cost-input"
              value={manualCostStr}
              onChange={(e) => setManualCostStr(e.target.value)}
              placeholder="e.g. 6.02"
              className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900 font-mono font-bold text-right"
            />
          </div>
        )}

        {/* Before / After Impact Comparison & Selling Price Protection */}
        {confirmationPreview && (
          <div className="p-4 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div>
                <div className="text-[10px] text-zinc-400">Previous Effective Cost</div>
                <div className="font-mono font-bold text-sm mt-0.5">
                  {confirmationPreview.previousEffectiveCostUsd !== null
                    ? `$${confirmationPreview.previousEffectiveCostUsd.toFixed(2)}`
                    : "Unconfirmed"}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-zinc-400">Proposed Confirmed Cost</div>
                <div className="font-mono font-black text-sm text-indigo-600 dark:text-indigo-400 mt-0.5">
                  ${confirmationPreview.proposedCostUsd.toFixed(2)}
                </div>
                {confirmationPreview.deltaUsd !== null && (
                  <div className="text-[10px] text-zinc-500">
                    {confirmationPreview.deltaUsd >= 0 ? "+" : ""}${confirmationPreview.deltaUsd.toFixed(2)} (
                    {confirmationPreview.deltaPct !== null
                      ? `${confirmationPreview.deltaPct >= 0 ? "+" : ""}${confirmationPreview.deltaPct.toFixed(1)}%`
                      : "—"}
                    )
                  </div>
                )}
              </div>
              <div>
                <div className="text-[10px] text-zinc-400">Letusto GM (Existing → Proposed)</div>
                <div className="font-mono font-bold text-sm mt-0.5">
                  {confirmationPreview.existingPricing.existingComparison.letustoGrossMarginPct !== null
                    ? `${confirmationPreview.existingPricing.existingComparison.letustoGrossMarginPct.toFixed(1)}%`
                    : "—"}{" "}
                  →{" "}
                  <span className="text-indigo-600 dark:text-indigo-400">
                    {confirmationPreview.proposedPricing.existingComparison.letustoGrossMarginPct !== null
                      ? `${confirmationPreview.proposedPricing.existingComparison.letustoGrossMarginPct.toFixed(1)}%`
                      : "—"}
                  </span>
                </div>
                <div className="text-[10px] text-zinc-500">
                  Target: {data.targetMargins.letustoTargetMarginPct}%
                </div>
              </div>
              <div>
                <div className="text-[10px] text-zinc-400">Recommended Prices (참고용)</div>
                <div className="text-[11px] font-mono mt-0.5">
                  WS: <strong>${confirmationPreview.proposedPricing.recommendedWholesaleUsd?.toFixed(2) ?? "—"}</strong> · SRP:{" "}
                  <strong>${confirmationPreview.proposedPricing.recommendedSrpUsd?.toFixed(2) ?? "—"}</strong>
                </div>
                <button
                  type="button"
                  onClick={onOpenPricingModal}
                  className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  판매가 별도 승인 수정 →
                </button>
              </div>
            </div>

            <div className="text-[11px] text-emerald-700 dark:text-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-lg px-3 py-2">
              🔒 <strong>Selling Price Protection</strong>: 원가 확정 시 현재 도매가(${activeWholesaleUsd?.toFixed(2) ?? "—"}), MAP(${data.currentPricing.mapUsd?.toFixed(2) ?? "—"}), SRP(${data.currentPricing.srpUsd?.toFixed(2) ?? "—"}), 프로모션가, 리테일러 허브 가격 및 과거 주문 가격은 <strong>자동 변경되지 않습니다</strong>.
            </div>
          </div>
        )}

        {/* Reason (Optional) & Confirm Button */}
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
          <div className="flex-1">
            <label className="block text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 mb-1">
              Confirmation Reason (확정 사유 · 선택)
            </label>
            <input
              type="text"
              data-testid="confirm-cost-reason-input"
              value={confirmationReason}
              onChange={(e) => setConfirmationReason(e.target.value)}
              placeholder="선택 입력 (미입력 시에도 담당자·일시·이전/신규 원가·출처·경고가 자동 기록됩니다)"
              className="w-full px-3 py-2 text-xs border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900"
            />
          </div>
          <button
            type="button"
            data-testid="confirm-landed-cost-submit-btn"
            disabled={submitting || proposedCostUsd === null}
            onClick={handleConfirm}
            className="px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-40 transition cursor-pointer whitespace-nowrap"
          >
            {submitting ? "확정 저장 중..." : "✓ Confirm Landed Cost"}
          </button>
        </div>

        {feedback && (
          <div
            data-testid="confirm-cost-feedback"
            className={`p-3 rounded-lg border text-xs font-semibold ${
              feedback.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-300"
                : "bg-red-50 border-red-200 text-red-800 dark:bg-red-950/30 dark:border-red-800 dark:text-red-300"
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* Inline Prior Confirmation Audit History (KSN-LC-002-R2) */}
      <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800 space-y-2">
        <div className="text-[11px] font-bold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider">
          Recent Cost Confirmation History ({data.confirmationHistory?.length || 0}건)
        </div>
        {!data.confirmationHistory || data.confirmationHistory.length === 0 ? (
          <p className="text-[11px] text-zinc-400">아직 확정된 운영 원가 이력이 없습니다.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 text-[10px] text-zinc-400 uppercase">
                  <th className="py-1.5 pr-3">일시</th>
                  <th className="py-1.5 px-2">담당자</th>
                  <th className="py-1.5 px-2">출처</th>
                  <th className="py-1.5 px-2 text-right">이전 → 확정 원가</th>
                  <th className="py-1.5 pl-2">사유 / 경고</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
                {data.confirmationHistory.map((h) => (
                  <tr key={h.id}>
                    <td className="py-1.5 pr-3 font-mono text-zinc-500">
                      {new Date(h.timestamp).toLocaleString("ko-KR")}
                    </td>
                    <td className="py-1.5 px-2 font-semibold text-zinc-700 dark:text-zinc-300">{h.actor}</td>
                    <td className="py-1.5 px-2 text-zinc-500">{h.source}</td>
                    <td className="py-1.5 px-2 text-right font-mono font-bold text-indigo-700 dark:text-indigo-300">
                      {h.previousCostUsd !== null ? `$${h.previousCostUsd.toFixed(2)}` : "Not confirmed"} →{" "}
                      {h.newCostUsd !== null ? `$${h.newCostUsd.toFixed(2)}` : "—"}
                    </td>
                    <td className="py-1.5 pl-2 text-zinc-500">
                      {h.reason || "—"}
                      {h.warnings.length > 0 && (
                        <span className="ml-1.5 text-[10px] text-amber-600 dark:text-amber-400">
                          (⚠️ {h.warnings.length} warning{h.warnings.length > 1 ? "s" : ""})
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
