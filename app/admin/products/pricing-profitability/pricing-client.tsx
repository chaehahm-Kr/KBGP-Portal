"use client";

import { useState, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { CalculatorTab } from "@/components/admin/pricing/calculator-tab";
import { SavedCalculationsTab } from "@/components/admin/pricing/saved-calculations-tab";
import { ScenarioSettingsTab } from "@/components/admin/pricing/scenario-settings-tab";
import { getPricingPresets } from "@/lib/pricing/actions";
import { getGlobalImportCostSettingsAction } from "@/lib/landed-cost-v1/server-actions";
import type { GlobalImportCostSettings } from "@/lib/landed-cost-v1";

interface Props {
  initialPresets: any[];
  initialScenarios: any[];
  initialSettings: any[];
  initialSavedCalculations: any[];
  initialProducts: any[];
  initialGlobalImportSettings: GlobalImportCostSettings;
}

export function PricingProfitabilityClient({
  initialPresets,
  initialScenarios,
  initialSettings,
  initialSavedCalculations,
  initialProducts,
  initialGlobalImportSettings,
}: Props) {
  const searchParams = useSearchParams();
  const initialTabParam = searchParams?.get("tab");
  const initialProductIdParam = searchParams?.get("productId") || null;

  // [개선 완료] Landed Cost & Cargo를 1차 대메뉴 탭으로 좌측 정렬 배치
  const [activeTab, setActiveTab] = useState<"calculator" | "landed_cost" | "saved" | "settings">(
    initialTabParam === "landed_cost" || initialTabParam === "saved" || initialTabParam === "settings"
      ? initialTabParam
      : initialProductIdParam
      ? "landed_cost"
      : "calculator"
  );

  useEffect(() => {
    if (initialTabParam === "landed_cost" || initialTabParam === "calculator" || initialTabParam === "saved" || initialTabParam === "settings") {
      setActiveTab(initialTabParam);
    }
  }, [initialTabParam]);
  
  const [presets, setPresets] = useState(initialPresets);
  const [savedCalcs, setSavedCalcs] = useState(initialSavedCalculations);
  const [settingsData, setSettingsData] = useState(initialSettings);
  const [globalImportSettings, setGlobalImportSettings] = useState<GlobalImportCostSettings>(initialGlobalImportSettings);

  const handleRefreshGlobalImportSettings = async () => {
    try {
      const refreshed = await getGlobalImportCostSettingsAction();
      setGlobalImportSettings(refreshed.settings);
    } catch (e) {
      console.error("Failed to refresh global import settings:", e);
    }
  };

  const [calculatorFormToLoad, setCalculatorFormToLoad] = useState<any | null>(null);

  const handleRefreshPresets = async () => {
    try {
      const refreshed = await getPricingPresets();
      setPresets(refreshed);
    } catch (e) {
      console.error("Failed to refresh presets:", e);
    }
  };

  // 한글 병기를 제거하고 영문 타이틀 단독 노출로 깔끔하게 변경
  const tabs = [
    { id: "calculator", label: "Calculator" },
    { id: "landed_cost", label: "Landed Cost & Cargo" },
    { id: "saved", label: "Saved Calculations" },
    { id: "settings", label: "Scenario Settings" },
  ] as const;

  return (
    <div className="space-y-6">
      {/* [개선 완료] 탭 네비게이션 좌측 정렬 */}
      <div className="border-b border-zinc-200 dark:border-zinc-800">
        <nav className="flex space-x-8 justify-start" aria-label="Tabs">
          {tabs.map((tab) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => {
                  setActiveTab(tab.id);
                  if (tab.id !== "calculator" && tab.id !== "landed_cost") {
                    setCalculatorFormToLoad(null);
                  }
                }}
                className={`
                  py-4 px-1 border-b-2 font-bold text-sm whitespace-nowrap transition-colors duration-200 cursor-pointer
                  ${
                    isSelected
                      ? "border-zinc-900 text-zinc-900 dark:border-white dark:text-white"
                      : "border-transparent text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700"
                  }
                `}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Tab Contents */}
      <div className="mt-4">
        {(activeTab === "calculator" || activeTab === "landed_cost") && (
          <CalculatorTab
            activeSubTab={activeTab}
            presets={presets}
            scenarios={initialScenarios}
            settings={settingsData}
            products={initialProducts}
            globalImportSettings={globalImportSettings}
            onRefreshGlobalImportSettings={handleRefreshGlobalImportSettings}
            initialProductIdFromUrl={initialProductIdParam}
            initialFormToLoad={calculatorFormToLoad}
            onSaveSuccess={(newCalc) => {
              setSavedCalcs([newCalc, ...savedCalcs]);
              setCalculatorFormToLoad(null);
              setActiveTab("saved");
            }}
          />
        )}

        {activeTab === "saved" && (
          <SavedCalculationsTab
            savedCalculations={savedCalcs}
            onUpdateList={(newList) => setSavedCalcs(newList)}
            onSelectCalculator={() => setActiveTab("calculator")}
            onLoadToCalculator={(formData) => {
              setCalculatorFormToLoad(formData);
              setActiveTab("calculator");
            }}
          />
        )}

        {activeTab === "settings" && (
          <ScenarioSettingsTab
            presets={presets}
            scenarios={initialScenarios}
            initialSettings={settingsData}
            onSettingsUpdate={(updated) => setSettingsData(updated)}
            onPresetsUpdate={handleRefreshPresets}
          />
        )}
      </div>
    </div>
  );
}
