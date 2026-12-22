"use client";

import React, { useEffect, useState } from "react";
import {
  DEFAULT_GLOBAL_IMPORT_SETTINGS,
  type ContainerSettingConfig,
  type ContainerType,
  type DutyEstimationBasis,
  type GlobalImportCostSettings,
  type ShippingMethodId,
} from "@/lib/landed-cost-v1";
import {
  getGlobalImportCostSettingsAction,
  getGlobalImportCostSettingsHistoryAction,
  updateGlobalImportCostSettingsAction,
} from "@/lib/landed-cost-v1/server-actions";

const CONTAINER_TYPES: ContainerType[] = ["20FT", "40FT", "40HQ"];

export function ImportCostSettingsSection() {
  const [settings, setSettings] = useState<GlobalImportCostSettings>(DEFAULT_GLOBAL_IMPORT_SETTINGS);
  const [tableReady, setTableReady] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [changeNote, setChangeNote] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [historyRows, setHistoryRows] = useState<
    Array<{
      id: string;
      version: number;
      changeNote: string | null;
      changedByName: string | null;
      createdAt: string;
    }>
  >([]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await getGlobalImportCostSettingsAction();
        if (!active) return;
        setSettings(res.settings);
        setTableReady(res.tableReady);
      } catch (err) {
        console.error("Failed to load Import Cost Settings:", err);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const updateContainerField = (
    type: ContainerType,
    field: keyof ContainerSettingConfig,
    rawVal: string
  ) => {
    setSettings((prev) => {
      const current = prev.containers[type];
      let nextVal: any = rawVal;
      if (field === "totalLogisticsCostUsd" || field === "maxPayloadKg") {
        nextVal = rawVal.trim() === "" ? null : Number(rawVal);
      } else if (field === "availableCargoCbm" || field === "loadingEfficiencyPct") {
        nextVal = rawVal.trim() === "" ? 0 : Number(rawVal);
      }
      return {
        ...prev,
        containers: {
          ...prev.containers,
          [type]: {
            ...current,
            [field]: nextVal,
          },
        },
      };
    });
  };

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await updateGlobalImportCostSettingsAction({
        defaultDutyRatePct: settings.defaultDutyRatePct,
        defaultShippingMethod: settings.defaultShippingMethod,
        defaultContainerType: settings.defaultContainerType,
        dutyEstimationBasis: settings.dutyEstimationBasis,
        letustoTargetMarginPct: settings.letustoTargetMarginPct,
        retailerTargetMarginPct: settings.retailerTargetMarginPct,
        containers: settings.containers,
        logisticsCostCoverageNotes: settings.logisticsCostCoverageNotes,
        changeNote: changeNote.trim() || undefined,
      });

      if (res.success && res.settings) {
        setSettings(res.settings);
        setChangeNote("");
        setTableReady(true);
        setStatusMsg({
          type: "success",
          text: `Import Cost & Pricing Settings v${res.settings.version}이(가) 저장되었습니다. (확정된 Trading 운영 원가는 자동 변경되지 않습니다.)`,
        });
        if (showHistory) {
          const hist = await getGlobalImportCostSettingsHistoryAction();
          setHistoryRows(hist);
        }
      } else {
        setStatusMsg({ type: "error", text: res.error || "설정 저장에 실패했습니다." });
      }
    } catch (err: any) {
      setStatusMsg({ type: "error", text: err?.message || "설정 저장 중 오류가 발생했습니다." });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleHistory = async () => {
    const next = !showHistory;
    setShowHistory(next);
    if (next) {
      const hist = await getGlobalImportCostSettingsHistoryAction();
      setHistoryRows(hist);
    }
  };

  return (
    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xs overflow-hidden">
      {/* Header */}
      <div className="p-5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-start justify-between gap-4 bg-zinc-50/70 dark:bg-zinc-950/40">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base font-bold text-zinc-950 dark:text-white">
              Import Cost &amp; Pricing Settings (KSN Landed Cost V1)
            </h2>
            <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              v{settings.version}
            </span>
            {!tableReady && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                Migration 0206 Pending (Read-Only Defaults)
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Product Catalog, Pricing Simulator, Trading Products가 공통으로 참조하는 수입 원가 및 목표 마진 기준입니다.
            글로벌 설정을 변경해도 이미 확정(Confirmed)된 Trading 운영 원가나 판매가는 자동으로 덮어쓰지 않습니다.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleHistory}
            className="px-3 py-1.5 text-xs font-semibold rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
          >
            {showHistory ? "이력 닫기" : "변경 이력 (History)"}
          </button>
          <button
            type="button"
            disabled={saving || loading}
            onClick={handleSave}
            className="px-4 py-1.5 text-xs font-bold rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 cursor-pointer"
          >
            {saving ? "저장 중..." : "Import Settings 저장"}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`mx-5 mt-4 p-3 rounded-lg text-xs border ${
            statusMsg.type === "success"
              ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800"
              : "bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 border-red-200 dark:border-red-800"
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="p-5 space-y-6">
        {/* A. Default Import Settings & C. Target Margins */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* A. Default Import Settings */}
          <div className="p-4 rounded-lg border border-zinc-200 dark:border-zinc-800 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
              A. Default Import Settings
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Default Estimated Duty Rate (%)
                </label>
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  max={99.9}
                  value={settings.defaultDutyRatePct}
                  onChange={(e) =>
                    setSettings((p) => ({ ...p, defaultDutyRatePct: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                />
                <p className="text-[10px] text-zinc-400 mt-1">
                  내부 추정 기본값(15%)이며 법적 확정 HTS 관세율이 아닙니다.
                </p>
              </div>
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Default Shipping Method
                </label>
                <select
                  value={settings.defaultShippingMethod}
                  onChange={(e) =>
                    setSettings((p) => ({
                      ...p,
                      defaultShippingMethod: e.target.value as ShippingMethodId,
                    }))
                  }
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                >
                  <option value="OCEAN_FCL">Ocean FCL (Default)</option>
                  <option value="EXPRESS_TWODAY">Express (TwoDay Rate Adapter)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Default Container
                </label>
                <select
                  value={settings.defaultContainerType}
                  onChange={(e) =>
                    setSettings((p) => ({
                      ...p,
                      defaultContainerType: e.target.value as ContainerType,
                    }))
                  }
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                >
                  <option value="40HQ">40HQ (Default)</option>
                  <option value="40FT">40FT</option>
                  <option value="20FT">20FT</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Duty Estimation Basis / Currency
                </label>
                <div className="flex gap-2">
                  <select
                    value={settings.dutyEstimationBasis}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        dutyEstimationBasis: e.target.value as DutyEstimationBasis,
                      }))
                    }
                    className="flex-1 px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                  >
                    <option value="FOB_VALUE">FOB Value (Planning Default)</option>
                    <option value="CIF_ESTIMATE">CIF Estimate (FOB + Logistics)</option>
                  </select>
                  <span className="px-2.5 py-1.5 rounded bg-zinc-100 dark:bg-zinc-800 font-mono font-bold text-zinc-700 dark:text-zinc-300">
                    USD
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* C. Target Gross Margins */}
          <div className="p-4 rounded-lg border border-zinc-200 dark:border-zinc-800 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
              C. Target Gross Margins (Gross Margin, Not Markup)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Letusto Target Gross Margin (%)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={99.9}
                  value={settings.letustoTargetMarginPct}
                  onChange={(e) =>
                    setSettings((p) => ({ ...p, letustoTargetMarginPct: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                />
                <p className="text-[10px] text-zinc-400 mt-1">
                  기본 30% · 권장 도매가 = Landed Cost / (1 - 0.30)
                </p>
              </div>
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Retailer Target Gross Margin (%)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={99.9}
                  value={settings.retailerTargetMarginPct}
                  onChange={(e) =>
                    setSettings((p) => ({ ...p, retailerTargetMarginPct: Number(e.target.value) }))
                  }
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                />
                <p className="text-[10px] text-zinc-400 mt-1">
                  기본 60% · 권장 SRP = 권장 도매가 / (1 - 0.60)
                </p>
              </div>
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 bg-zinc-50 dark:bg-zinc-950 p-2.5 rounded border border-zinc-200 dark:border-zinc-800">
              Gross Margin 기준이며 광고비·풀필먼트·결제 수수료·반품·세금 등 추가 판매 비용은 별도입니다.
            </p>
          </div>
        </div>

        {/* B. Container Settings (20FT, 40FT, 40HQ) */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
              B. Container Settings (Ocean FCL — 20FT / 40FT / 40HQ)
            </h3>
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              * Available Cargo CBM(28/58/68)은 실가용 용적이므로 추가 효율 기본값은 100%(이중 차감 방지)입니다.
            </span>
          </div>

          <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-lg">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-50 dark:bg-zinc-800/60 text-zinc-600 dark:text-zinc-400 border-b border-zinc-200 dark:border-zinc-800">
                <tr>
                  <th className="p-3">Container</th>
                  <th className="p-3">Total Door-to-Door Logistics (USD)</th>
                  <th className="p-3">Available Cargo CBM</th>
                  <th className="p-3">Max Payload (kg)</th>
                  <th className="p-3">Loading Efficiency (%)</th>
                  <th className="p-3">Last Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {CONTAINER_TYPES.map((type) => {
                  const cfg = settings.containers[type];
                  const freightUnconfigured = cfg.totalLogisticsCostUsd === null;
                  const payloadUnconfigured = cfg.maxPayloadKg === null;
                  return (
                    <tr key={type} className="hover:bg-zinc-50/50 dark:hover:bg-zinc-800/30">
                      <td className="p-3 font-bold text-zinc-900 dark:text-white">
                        {type}
                        {settings.defaultContainerType === type && (
                          <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                            Default
                          </span>
                        )}
                      </td>
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            step="1"
                            min={0}
                            placeholder="Not Configured"
                            value={cfg.totalLogisticsCostUsd ?? ""}
                            onChange={(e) =>
                              updateContainerField(type, "totalLogisticsCostUsd", e.target.value)
                            }
                            className="w-36 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                          />
                          {freightUnconfigured && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-800 whitespace-nowrap">
                              Not Configured
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-3">
                        <input
                          type="number"
                          step="0.1"
                          min={1}
                          value={cfg.availableCargoCbm}
                          onChange={(e) =>
                            updateContainerField(type, "availableCargoCbm", e.target.value)
                          }
                          className="w-24 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                        />
                      </td>
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            step="100"
                            min={0}
                            placeholder="Not Configured"
                            value={cfg.maxPayloadKg ?? ""}
                            onChange={(e) =>
                              updateContainerField(type, "maxPayloadKg", e.target.value)
                            }
                            className="w-32 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                          />
                          {payloadUnconfigured && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400 whitespace-nowrap">
                              Not Configured
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-3">
                        <input
                          type="number"
                          step="1"
                          min={1}
                          max={100}
                          value={cfg.loadingEfficiencyPct}
                          onChange={(e) =>
                            updateContainerField(type, "loadingEfficiencyPct", e.target.value)
                          }
                          className="w-20 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                        />
                      </td>
                      <td className="p-3 text-[11px] text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                        {cfg.updatedAt
                          ? `${new Date(cfg.updatedAt).toLocaleDateString()} (${cfg.updatedBy || "Admin"})`
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* D. Logistics Cost Coverage & E. Governance Change Note */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div>
            <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
              D. Door-to-Door Logistics Cost Coverage (Import Duty Excluded)
            </label>
            <textarea
              rows={3}
              value={settings.logisticsCostCoverageNotes}
              onChange={(e) =>
                setSettings((p) => ({ ...p, logisticsCostCoverageNotes: e.target.value }))
              }
              className="w-full px-3 py-2 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white text-xs"
            />
          </div>
          <div>
            <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
              E. Governance — Change Note (선택)
            </label>
            <textarea
              rows={3}
              value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)}
              placeholder="예: 2026 Q4 포워더 40HQ 견적 반영 및 최대 적재 중량 설정"
              className="w-full px-3 py-2 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white text-xs"
            />
            {settings.updatedAt && (
              <p className="text-[10px] text-zinc-400 mt-1">
                최근 수정: {new Date(settings.updatedAt).toLocaleString()} · {settings.updatedByName || "Admin"}
              </p>
            )}
          </div>
        </div>

        {/* Version History */}
        {showHistory && (
          <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4 space-y-2">
            <h4 className="text-xs font-bold text-zinc-700 dark:text-zinc-300">
              Settings Version History (최근 20건)
            </h4>
            {historyRows.length === 0 ? (
              <p className="text-xs text-zinc-400">저장된 변경 이력이 없습니다.</p>
            ) : (
              <div className="space-y-1.5 max-h-52 overflow-y-auto">
                {historyRows.map((h) => (
                  <div
                    key={h.id}
                    className="p-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div>
                      <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400 mr-2">
                        v{h.version}
                      </span>
                      <span className="text-zinc-700 dark:text-zinc-300">
                        {h.changeNote || "Updated Import Cost & Pricing Settings"}
                      </span>
                    </div>
                    <span className="text-zinc-400">
                      {h.changedByName || "Admin"} · {new Date(h.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
