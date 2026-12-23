"use client";

import React, { useState, useEffect, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { PRODUCT_CATEGORY_LABEL, type ProductCategory } from "@/lib/product/types";
import { adminUpdateProductOverrides, adminBulkSoftDeleteProducts, adminRestoreProduct } from "@/lib/product/admin-actions";
import { formatEasternDate } from "@/lib/utils/timezone";
import { NewBadge } from "@/components/admin/new-badge";
import { AdminBulkProductUploadModal } from "@/components/admin/admin-bulk-product-upload-modal";
import { buildEvaluationDeepLink, formatEvaluationScore } from "@/lib/evaluation/scoring";
import type { EvaluationStatus, ProductListingEvaluationSummary } from "@/lib/evaluation/types";

export type EvaluationStatusFilter = "all" | EvaluationStatus;
export type EvaluationSortOption = "default" | "score_desc" | "score_asc";

export interface AdminProductItem {
  id: string;
  name: string;
  display_name: string;
  manufacture_sku: string | null;
  display_manufacture_sku: string | null;
  letusto_sku: string | null;
  parent_sku: string | null;
  child_sku: string | null;
  category: string;
  brand_id: string;
  company_id: string;
  companyName: string;
  brandName: string;
  brandCode?: string | null;
  photoUrl: string | null;
  is_draft: boolean;
  deleted_at: string | null;
  selection_status: string;
  sales_status: string;
  trading_status: string;
  category_code?: string | null;
  category_full_path?: string | null;
  completeness_rate?: number;
  missing_fields?: string[];
  category_completion?: {
    categoryComplete: boolean;
    requiredAttributesComplete: boolean;
    missingRequiredAttributes?: { code: string; nameKo: string }[];
    completionPercent?: number;
    warningLabel?: string | null;
  } | null;
  updated_at?: string | null;
  last_updated_by_name?: string | null;
  last_updated_source?: string | null;
  admin_read_at?: string | null;
  evaluation?: ProductListingEvaluationSummary | null;
}

export interface ProductEvaluationDisplay {
  status: EvaluationStatus;
  completedScore: number | null;
  displayText: string;
  isCompleted: boolean;
  isClickable: boolean;
  deepLinkHref: string;
}

/**
 * Resolves listing display contract for a product's Evaluation column.
 * - COMPLETED: numeric string only (e.g. "87.5", "92", "100"), never "/100"
 * - IN_PROGRESS: "In Progress", never exposes partial score
 * - NOT_EVALUATED: "—"
 */
export function resolveProductEvaluationDisplay(
  productId: string,
  evaluation?: ProductListingEvaluationSummary | null
): ProductEvaluationDisplay {
  const deepLinkHref = buildEvaluationDeepLink(productId);
  const status: EvaluationStatus =
    evaluation?.status === "COMPLETED" || evaluation?.status === "IN_PROGRESS"
      ? evaluation.status
      : "NOT_EVALUATED";

  if (
    status === "COMPLETED" &&
    evaluation?.completedScore !== null &&
    evaluation?.completedScore !== undefined &&
    !Number.isNaN(Number(evaluation.completedScore))
  ) {
    const numericScore = Number(evaluation.completedScore);
    const rawDisplay = evaluation.displayScore?.trim();
    const displayText =
      rawDisplay && !rawDisplay.includes("/")
        ? rawDisplay
        : formatEvaluationScore(numericScore);

    return {
      status: "COMPLETED",
      completedScore: numericScore,
      displayText,
      isCompleted: true,
      isClickable: true,
      deepLinkHref,
    };
  }

  if (status === "IN_PROGRESS") {
    return {
      status: "IN_PROGRESS",
      completedScore: null,
      displayText: "In Progress",
      isCompleted: false,
      isClickable: true,
      deepLinkHref,
    };
  }

  return {
    status: "NOT_EVALUATED",
    completedScore: null,
    displayText: "—",
    isCompleted: false,
    isClickable: false,
    deepLinkHref,
  };
}

export interface AdminProductsFilterSortOptions {
  searchTerm: string;
  selectedBrandFilter: string;
  selectedCategory: string;
  selectedRegStatuses: string[];
  selectedSelectionStatus: string;
  selectedTradingStatus: string;
  selectedEvaluationStatus: EvaluationStatusFilter;
  evaluationSort: EvaluationSortOption;
}

/**
 * Pure filter + sort pipeline for Admin Products Listing.
 * Sorting by score only sorts COMPLETED evaluations by numeric completedScore,
 * while consistently placing non-completed products (IN_PROGRESS / NOT_EVALUATED)
 * after completed items in stable order.
 */
export function filterAndSortAdminProducts(
  products: AdminProductItem[],
  options: AdminProductsFilterSortOptions
): AdminProductItem[] {
  const {
    searchTerm,
    selectedBrandFilter,
    selectedCategory,
    selectedRegStatuses,
    selectedSelectionStatus,
    selectedTradingStatus,
    selectedEvaluationStatus,
    evaluationSort,
  } = options;

  const searchLower = searchTerm.toLowerCase();
  const brandLower = selectedBrandFilter.trim().toLowerCase();

  const filtered = products.filter((product) => {
    // 1. Search filter
    const matchesSearch =
      product.display_name.toLowerCase().includes(searchLower) ||
      (product.display_manufacture_sku || product.manufacture_sku || "").toLowerCase().includes(searchLower) ||
      (product.letusto_sku || "").toLowerCase().includes(searchLower) ||
      (product.parent_sku || "").toLowerCase().includes(searchLower) ||
      (product.child_sku || "").toLowerCase().includes(searchLower) ||
      product.companyName.toLowerCase().includes(searchLower) ||
      product.brandName.toLowerCase().includes(searchLower);

    // 1.5. Brand filter (UUID, brand_code, or brand name)
    const matchesBrand = (() => {
      if (!brandLower) return true;
      return (
        product.brand_id.toLowerCase() === brandLower ||
        (product.brandCode || "").toLowerCase() === brandLower ||
        product.brandName.toLowerCase().includes(brandLower)
      );
    })();

    // 2. Category filter
    const matchesCategory =
      selectedCategory === "all" || product.category === selectedCategory;

    // 3. 제품 등록 상태 복수 선택 필터링
    const matchesRegStatus = (() => {
      if (selectedRegStatuses.includes("active") && !product.deleted_at && !product.is_draft) return true;
      if (selectedRegStatuses.includes("draft") && !product.deleted_at && product.is_draft) return true;
      if (selectedRegStatuses.includes("deleted") && product.deleted_at) return true;
      return false;
    })();

    // 4. 제품 선정 상태 필터링
    const matchesSelectionStatus =
      selectedSelectionStatus === "all" || product.selection_status === selectedSelectionStatus;

    // 5. 운영 상태 필터링
    const matchesTradingStatus =
      selectedTradingStatus === "all" || product.trading_status === selectedTradingStatus;

    // 6. Evaluation 상태 필터링
    const evalDisplay = resolveProductEvaluationDisplay(product.id, product.evaluation);
    const matchesEvaluationStatus =
      selectedEvaluationStatus === "all" || evalDisplay.status === selectedEvaluationStatus;

    return (
      matchesSearch &&
      matchesBrand &&
      matchesCategory &&
      matchesRegStatus &&
      matchesSelectionStatus &&
      matchesTradingStatus &&
      matchesEvaluationStatus
    );
  });

  if (evaluationSort === "default") {
    return filtered;
  }

  return filtered
    .map((product, index) => {
      const evalDisplay = resolveProductEvaluationDisplay(product.id, product.evaluation);
      return {
        product,
        index,
        completedScore: evalDisplay.isCompleted ? evalDisplay.completedScore : null,
      };
    })
    .sort((a, b) => {
      const aHasScore = a.completedScore !== null;
      const bHasScore = b.completedScore !== null;

      // Completed evaluations always appear before non-completed items
      if (aHasScore && !bHasScore) return -1;
      if (!aHasScore && bHasScore) return 1;

      if (aHasScore && bHasScore) {
        const diff =
          evaluationSort === "score_desc"
            ? (b.completedScore as number) - (a.completedScore as number)
            : (a.completedScore as number) - (b.completedScore as number);
        if (diff !== 0) return diff;
      }

      // Consistent deterministic tie-break / order for non-completed products
      return a.index - b.index;
    })
    .map((entry) => entry.product);
}

interface AdminProductsListProps {
  initialProducts: AdminProductItem[];
  evaluationLoadError?: string | null;
  canBulkImport?: boolean;
}

// 6. 권장 배지/드롭다운 색상 맵
const SELECTION_COLORS: Record<string, string> = {
  UNREVIEWED: "bg-zinc-100 text-zinc-700 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700",
  UNDER_REVIEW: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/20 dark:text-blue-400 dark:border-blue-900/50",
  INFO_REQUESTED: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/20 dark:text-amber-400 dark:border-amber-900/50",
  SELECTED: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/20 dark:text-emerald-400 dark:border-emerald-900/50",
  NOT_SELECTED: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/20 dark:text-rose-400 dark:border-rose-900/50",
};

const SELECTION_LABELS: Record<string, string> = {
  UNREVIEWED: "미검토",
  UNDER_REVIEW: "검토 중",
  INFO_REQUESTED: "정보 요청",
  SELECTED: "선정",
  NOT_SELECTED: "미선정",
};

const TRADING_COLORS: Record<string, string> = {
  active: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/20 dark:text-blue-400 dark:border-blue-900/50",
  inactive: "bg-zinc-100 text-zinc-650 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700",
  historical: "bg-zinc-200 text-zinc-650 border-zinc-300 dark:bg-zinc-900 dark:text-zinc-500 dark:border-zinc-800",
};

const TRADING_LABELS: Record<string, string> = {
  active: "운영 중",
  inactive: "운영 중지",
  historical: "운영 종료",
};

export function AdminProductsList({
  initialProducts,
  evaluationLoadError = null,
  canBulkImport = true,
}: AdminProductsListProps) {
  const router = useRouter();
  const [isBulkUploadOpen, setIsBulkUploadOpen] = useState(false);
  const searchParams = useSearchParams();
  const paramBrandId = searchParams.get("brand_id") || searchParams.get("brandId") || "";
  const paramBrandCode = searchParams.get("brand_code") || searchParams.get("brandCode") || "";
  const paramBrandRaw = searchParams.get("brand") || "";
  const paramRegStatus = searchParams.get("reg_status") || searchParams.get("status") || "";
  const paramSearch = searchParams.get("search") || "";

  const initialBrandFilter = paramBrandId || paramBrandCode || paramBrandRaw || "";
  const initialRegStatuses = (() => {
    if (paramRegStatus === "active" || paramRegStatus === "complete") return ["active"];
    if (paramRegStatus === "draft") return ["draft"];
    if (paramRegStatus === "deleted") return ["deleted"];
    if (paramRegStatus === "all") return ["active", "draft", "deleted"];
    return ["active", "draft"];
  })();

  const [products, setProducts] = useState<AdminProductItem[]>(initialProducts);
  const [searchTerm, setSearchTerm] = useState(paramSearch);
  const [selectedBrandFilter, setSelectedBrandFilter] = useState<string>(initialBrandFilter);
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [isPending, startTransition] = useTransition();
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);

  // Multi-selection & Bulk action states
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isBulkDeleteModalOpen, setIsBulkDeleteModalOpen] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  // KSN-EVAL-007: SKU click-to-copy feedback state
  const [copiedSkuKey, setCopiedSkuKey] = useState<string | null>(null);

  const handleCopySku = async (
    e: React.MouseEvent,
    key: string,
    skuValue: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (!skuValue) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(skuValue);
      } else {
        const ta = document.createElement("textarea");
        ta.value = skuValue;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopiedSkuKey(key);
      window.setTimeout(() => {
        setCopiedSkuKey((prev) => (prev === key ? null : prev));
      }, 1600);
    } catch {
      // Ignore clipboard permission errors gracefully
    }
  };

  // Sync initialProducts props from server to local state
  useEffect(() => {
    setProducts(initialProducts);
  }, [initialProducts]);

  // Refresh server components to fetch fresh database state on page mount
  useEffect(() => {
    router.refresh();
  }, [router]);

  // 1. 제품 등록 상태 (복수 선택 가능, 디폴트: Active + Draft)
  const [selectedRegStatuses, setSelectedRegStatuses] = useState<string[]>(initialRegStatuses);

  // 2. 제품 선정 상태 필터 (디폴트: All)
  const [selectedSelectionStatus, setSelectedSelectionStatus] = useState<string>("all");

  // 3. 운영 상태 필터 (디폴트: All)
  const [selectedTradingStatus, setSelectedTradingStatus] = useState<string>("all");

  // 4. Evaluation 상태 필터 (디폴트: All) 및 점수 정렬 (디폴트: 기본순)
  const [selectedEvaluationStatus, setSelectedEvaluationStatus] = useState<EvaluationStatusFilter>("all");
  const [evaluationSort, setEvaluationSort] = useState<EvaluationSortOption>("default");

  // 복수 선택 토글 핸들러
  const handleRegStatusToggle = (status: string) => {
    if (status === "all") {
      if (selectedRegStatuses.length === 3) {
        setSelectedRegStatuses(["active", "draft"]); // 복원
      } else {
        setSelectedRegStatuses(["active", "draft", "deleted"]); // 전체 켜기
      }
      return;
    }

    setSelectedRegStatuses((prev) => {
      const next = prev.includes(status)
        ? prev.filter((s) => s !== status)
        : [...prev, status];
      return next.length === 0 ? ["active", "draft"] : next; // 최소 하나 이상은 켜두기 보정
    });
  };

  // 인라인 선정/운영 상태 변경 서버 액션 호출
  const handleInlineStatusChange = async (
    productId: string,
    field: "selection_status" | "trading_status",
    value: string
  ) => {
    const original = products.find((p) => p.id === productId);
    if (!original) return;

    const nextSelectionStatus = field === "selection_status" ? value : original.selection_status;
    let nextTradingStatus = field === "trading_status" ? value : original.trading_status;

    // 만약 선정 상태를 'SELECTED'로 변경하면 운영 상태는 자동으로 'active'로 승격
    if (field === "selection_status" && nextSelectionStatus === "SELECTED" && nextTradingStatus === "inactive") {
      nextTradingStatus = "active";
    }

    startTransition(async () => {
      try {
        const payload: Record<string, any> = {
          selection_status: nextSelectionStatus,
          trading_status: nextTradingStatus,
        };

        await adminUpdateProductOverrides(productId, payload);

        // 로컬 상태 즉각 동기화 반영
        setProducts((prev) =>
          prev.map((p) =>
            p.id === productId
              ? { ...p, selection_status: nextSelectionStatus, trading_status: nextTradingStatus }
              : p
          )
        );
      } catch (err: any) {
        alert(err.message || "상태 변경 실패");
      }
    });
  };

  // 단일 상품 복구 핸들러
  const handleRestore = async (productId: string) => {
    if (!confirm("해당 상품을 복구하시겠습니까? 다시 정상 카탈로그 및 발주 품목에 포함됩니다.")) return;
    setRestoringId(productId);
    try {
      const res = await adminRestoreProduct(productId);
      if (!res.success) {
        alert(res.error || "상품 복구 실패");
      } else {
        setProducts((prev) =>
          prev.map((p) => (p.id === productId ? { ...p, deleted_at: null } : p))
        );
        router.refresh();
      }
    } catch (err: any) {
      alert(err.message || "상품 복구 중 오류가 발생했습니다.");
    } finally {
      setRestoringId(null);
    }
  };

  // 일괄 삭제 핸들러
  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    setIsBulkDeleting(true);
    try {
      const ids = Array.from(selectedIds);
      const res = await adminBulkSoftDeleteProducts(ids);
      if (!res.success) {
        alert(res.error || "일괄 삭제 실패");
      } else {
        const now = new Date().toISOString();
        setProducts((prev) =>
          prev.map((p) => (ids.includes(p.id) ? { ...p, deleted_at: now } : p))
        );
        setSelectedIds(new Set());
        setIsBulkDeleteModalOpen(false);
        router.refresh();
      }
    } catch (err: any) {
      alert(err.message || "일괄 삭제 중 오류가 발생했습니다.");
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const filteredProducts = filterAndSortAdminProducts(products, {
    searchTerm,
    selectedBrandFilter,
    selectedCategory,
    selectedRegStatuses,
    selectedSelectionStatus,
    selectedTradingStatus,
    selectedEvaluationStatus,
    evaluationSort,
  });

  const allFilteredIds = filteredProducts.map((p) => p.id);
  const isAllSelected = allFilteredIds.length > 0 && allFilteredIds.every((id) => selectedIds.has(id));
  const isSomeSelected = allFilteredIds.some((id) => selectedIds.has(id)) && !isAllSelected;

  const handleToggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        allFilteredIds.forEach((id) => next.delete(id));
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        allFilteredIds.forEach((id) => next.add(id));
        return next;
      });
    }
  };

  const handleToggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const formatLastUpdated = (product: AdminProductItem) => {
    if (!product.updated_at && !product.last_updated_by_name) {
      return <span className="text-zinc-400 dark:text-zinc-600">-</span>;
    }
    const dateStr = product.updated_at ? formatEasternDate(product.updated_at) : "";
    const userName = product.last_updated_by_name || "";
    const sourceLabel =
      product.last_updated_source === "ADMIN"
        ? "어드민"
        : product.last_updated_source === "BRAND_PORTAL"
        ? "브랜드사"
        : product.last_updated_source === "SYSTEM"
        ? "시스템"
        : "";

    return (
      <div className="flex flex-col text-[11px] leading-tight">
        <span className="font-mono text-zinc-700 dark:text-zinc-300 font-medium">
          {dateStr || "-"}
        </span>
        {(userName || sourceLabel) && (
          <span
            title={`${userName}${sourceLabel ? ` (${sourceLabel})` : ""}`}
            className="text-[10px] text-zinc-450 dark:text-zinc-500 truncate max-w-[76px] pt-0.5"
          >
            {userName} {sourceLabel ? <span className="text-zinc-400">({sourceLabel})</span> : ""}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6 w-full text-zinc-900 dark:text-zinc-100">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-zinc-900 dark:text-white">제품 통합 관리</h1>
          <p className="text-xs text-zinc-550 dark:text-zinc-400">
            모든 브랜드사에서 포털에 등록한 제품 카탈로그 및 선정 상태와 운영 상태를 모니터링하고 제어합니다.
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          {canBulkImport && (
            <button
              type="button"
              onClick={() => setIsBulkUploadOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-zinc-900 dark:text-zinc-100 px-4 py-2.5 text-xs font-bold transition-all shadow-2xs cursor-pointer"
            >
              <span>📊</span> Excel 대량 등록
            </button>
          )}
          <button
            onClick={() => setIsConfirmModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-850 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 px-4 py-2.5 text-xs font-bold transition-all shadow-sm cursor-pointer"
          >
            <span className="text-sm font-bold">+</span> 신규 제품 등록
          </button>
        </div>
      </div>

      {/* Filter and Search Bar Card */}
      <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-5">
        <div className="flex flex-col md:flex-row gap-3">
          {/* Search bar */}
          <div className="relative flex-1">
            <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-550">
              🔍
            </span>
            <input
              type="text"
              placeholder="제품명, 브랜드 SKU, 회사명, 브랜드명 등으로 검색..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full rounded-lg border border-zinc-200 py-2.5 pl-10 pr-4 text-xs outline-none bg-zinc-50/50 focus:border-zinc-950 focus:bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white dark:focus:border-white dark:focus:bg-zinc-900 transition-all"
            />
          </div>

          {/* Category Dropdown */}
          <div className="w-full md:w-48">
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="w-full rounded-lg border border-zinc-200 p-2.5 text-xs outline-none bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 dark:focus:border-white transition-all"
            >
              <option value="all">모든 카테고리</option>
              {(Object.keys(PRODUCT_CATEGORY_LABEL) as ProductCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {PRODUCT_CATEGORY_LABEL[cat]}
                </option>
              ))}
            </select>
          </div>

          {/* Evaluation Score Sort Dropdown */}
          <div className="w-full md:w-48">
            <select
              aria-label="Evaluation 정렬"
              value={evaluationSort}
              onChange={(e) => setEvaluationSort(e.target.value as EvaluationSortOption)}
              className="w-full rounded-lg border border-zinc-200 p-2.5 text-xs outline-none bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 dark:focus:border-white transition-all"
            >
              <option value="default">정렬: 기본순</option>
              <option value="score_desc">Highest Score</option>
              <option value="score_asc">Lowest Score</option>
            </select>
          </div>
        </div>

        {/* 4. Overhauled Filters Grid (4 Columns on xl, 2 on md) */}
        <div className="border-t border-zinc-150 pt-4 dark:border-zinc-850 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
          
          {/* ① 제품 등록 상태 필터 */}
          <div className="flex flex-col gap-2 text-xs">
            <span className="font-bold text-zinc-400 dark:text-zinc-500">제품 등록 상태</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => handleRegStatusToggle("all")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border ${
                  selectedRegStatuses.length === 3
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-white dark:text-zinc-950"
                    : "bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-850"
                }`}
              >
                All
              </button>
              {[
                { id: "active", label: "Complete (등록 완료)" },
                { id: "draft", label: "Draft (보완 대기)" },
                { id: "deleted", label: "Deleted (삭제됨)" },
              ].map((tab) => {
                const isSelected = selectedRegStatuses.includes(tab.id);
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleRegStatusToggle(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border flex items-center gap-1 ${
                      isSelected
                        ? "bg-zinc-900 text-white border-zinc-900 dark:bg-zinc-100 dark:text-zinc-950"
                        : "bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-850"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      readOnly
                      className="mr-1 h-3 w-3 accent-zinc-950 pointer-events-none rounded border-zinc-300"
                    />
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* ② 제품 선정 상태 필터 */}
          <div className="flex flex-col gap-2 text-xs">
            <span className="font-bold text-zinc-400 dark:text-zinc-500">제품 선정 상태</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setSelectedSelectionStatus("all")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border ${
                  selectedSelectionStatus === "all"
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-white dark:text-zinc-950"
                    : "bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-850"
                }`}
              >
                All
              </button>
              {Object.entries(SELECTION_LABELS).map(([code, label]) => {
                const isSelected = selectedSelectionStatus === code;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setSelectedSelectionStatus(code)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border ${
                      isSelected
                        ? "bg-zinc-900 text-white border-zinc-900 dark:bg-zinc-100 dark:text-zinc-950"
                        : "bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-850"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* ③ Evaluation 상태 필터 */}
          <div className="flex flex-col gap-2 text-xs">
            <span className="font-bold text-zinc-400 dark:text-zinc-500">Evaluation Status</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {[
                { id: "all" as const, label: "All" },
                { id: "NOT_EVALUATED" as const, label: "Not Evaluated" },
                { id: "IN_PROGRESS" as const, label: "In Progress" },
                { id: "COMPLETED" as const, label: "Completed" },
              ].map((tab) => {
                const isSelected = selectedEvaluationStatus === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSelectedEvaluationStatus(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border ${
                      isSelected
                        ? "bg-zinc-900 text-white border-zinc-900 dark:bg-zinc-100 dark:text-zinc-950"
                        : "bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-850"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* ④ 운영 상태 필터 */}
          <div className="flex flex-col gap-2 text-xs">
            <span className="font-bold text-zinc-400 dark:text-zinc-500">운영 상태</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setSelectedTradingStatus("all")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border ${
                  selectedTradingStatus === "all"
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-white dark:text-zinc-950"
                    : "bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-850"
                }`}
              >
                All
              </button>
              {Object.entries(TRADING_LABELS).map(([code, label]) => {
                const isSelected = selectedTradingStatus === code;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setSelectedTradingStatus(code)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border ${
                      isSelected
                        ? "bg-zinc-900 text-white border-zinc-900 dark:bg-zinc-100 dark:text-zinc-950"
                        : "bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-850"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Quick Filter Info & Brand Tag */}
        <div className="text-[10px] text-zinc-455 dark:text-zinc-500 flex flex-wrap justify-between items-center gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800/80">
          <div className="flex items-center gap-2 flex-wrap">
            <span>검색 결과: <strong className="text-zinc-800 dark:text-zinc-200 font-bold">{filteredProducts.length}</strong> 건</span>
            {selectedBrandFilter && (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/60 font-bold text-[11px]">
                <span>브랜드 필터: {products.find(p => p.brand_id === selectedBrandFilter || p.brandCode === selectedBrandFilter)?.brandName || selectedBrandFilter}</span>
                <button
                  type="button"
                  onClick={() => setSelectedBrandFilter("")}
                  className="hover:text-indigo-900 dark:hover:text-white font-black ml-0.5 cursor-pointer"
                  title="브랜드 필터 해제"
                >
                  ✕
                </button>
              </span>
            )}
          </div>
          {(searchTerm || selectedBrandFilter || selectedCategory !== "all" || selectedRegStatuses.length !== 2 || !selectedRegStatuses.includes("active") || !selectedRegStatuses.includes("draft") || selectedSelectionStatus !== "all" || selectedTradingStatus !== "all" || selectedEvaluationStatus !== "all" || evaluationSort !== "default") && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm("");
                setSelectedBrandFilter("");
                setSelectedCategory("all");
                setSelectedRegStatuses(["active", "draft"]);
                setSelectedSelectionStatus("all");
                setSelectedTradingStatus("all");
                setSelectedEvaluationStatus("all");
                setEvaluationSort("default");
              }}
              className="text-zinc-900 hover:underline dark:text-zinc-250 font-semibold cursor-pointer"
            >
              필터 초기화
            </button>
          )}
        </div>
      </div>

      {/* Floating / Sticky Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div className="flex items-center justify-between bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 px-5 py-3 rounded-xl shadow-lg border border-zinc-800 dark:border-zinc-200 animate-in fade-in slide-in-from-top-2 duration-150">
          <div className="flex items-center gap-3">
            <span className="text-xs font-bold">
              총 <span className="underline font-black text-amber-400 dark:text-amber-600">{selectedIds.size}개</span> 상품 선택됨
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-[11px] text-zinc-300 dark:text-zinc-600 hover:text-white dark:hover:text-zinc-900 underline cursor-pointer"
            >
              선택 해제
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsBulkDeleteModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition shadow-sm cursor-pointer"
            >
              🗑️ 선택 삭제 (Soft Delete)
            </button>
          </div>
        </div>
      )}

      {/* Non-blocking Evaluation Load Error Banner (KSN-EVAL-005) */}
      {evaluationLoadError && (
        <div
          role="alert"
          data-testid="evaluation-load-error-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-200"
        >
          <div className="flex items-center gap-2">
            <span className="font-bold">⚠️ Evaluation 데이터 로드 오류:</span>
            <span>{evaluationLoadError}</span>
          </div>
          <button
            type="button"
            onClick={() => router.refresh()}
            className="rounded-md border border-amber-400/70 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100 dark:hover:bg-amber-900/60 transition-colors"
          >
            다시 불러오기
          </button>
        </div>
      )}

      {/* Products Table Card */}
      <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden shadow-sm dark:border-zinc-800 dark:bg-zinc-900 w-full max-w-full">
        <div className="overflow-x-auto w-full max-w-full">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-zinc-200 bg-zinc-50/50 text-zinc-500 font-bold dark:border-zinc-800 dark:bg-zinc-900/50 whitespace-nowrap text-[11px]">
                <th className="w-7 px-1 py-2.5 text-center">
                  <input
                    type="checkbox"
                    checked={isAllSelected}
                    ref={(input) => {
                      if (input) input.indeterminate = isSomeSelected;
                    }}
                    onChange={handleToggleSelectAll}
                    className="h-3.5 w-3.5 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 cursor-pointer"
                  />
                </th>
                <th className="w-10 px-1 py-2.5 whitespace-nowrap text-center">사진</th>
                <th className="px-1.5 py-2.5 whitespace-nowrap min-w-[120px]">Letusto SKU</th>
                <th className="px-1.5 py-2.5 whitespace-nowrap min-w-[116px]">브랜드 SKU</th>
                <th className="px-1.5 py-2.5 whitespace-nowrap min-w-[125px]">제품명</th>
                <th className="px-1 py-2.5 whitespace-nowrap">브랜드</th>
                <th className="px-1 py-2.5 whitespace-nowrap">속성 완성도</th>
                <th className="px-1 py-2.5 whitespace-nowrap">등록 상태</th>
                <th className="px-1 py-2.5 whitespace-nowrap">선정 상태</th>
                <th className="px-1 py-2.5 whitespace-nowrap text-center">Evaluation</th>
                <th className="px-1 py-2.5 whitespace-nowrap">운영 상태</th>
                <th className="px-1 py-2.5 whitespace-nowrap">최종 수정</th>
                <th className="sticky right-0 z-10 bg-zinc-50 dark:bg-zinc-900/95 px-1.5 py-2.5 whitespace-nowrap text-right shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.05)] dark:shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.3)]">
                  관리
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-150 dark:divide-zinc-800/80">
              {filteredProducts.map((product) => {
                const isSelected = product.selection_status === "SELECTED";
                const isChecked = selectedIds.has(product.id);
                const percent = product.category_completion?.completionPercent ?? product.completeness_rate ?? 0;
                const evalDisplay = resolveProductEvaluationDisplay(product.id, product.evaluation);
                return (
                  <tr
                    key={product.id}
                    className={`hover:bg-zinc-50/50 dark:hover:bg-zinc-850/20 transition-colors group ${
                      isChecked ? "bg-blue-50/30 dark:bg-blue-950/10" : ""
                    }`}
                  >
                    {/* Checkbox Column */}
                    <td className="w-7 px-1 py-2.5 text-center align-middle">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => handleToggleSelectRow(product.id)}
                        className="h-3.5 w-3.5 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 cursor-pointer"
                      />
                    </td>

                    {/* Photo Column */}
                    <td className="w-10 px-1 py-2.5 align-middle text-center">
                      {product.photoUrl ? (
                        <div className="h-8 w-8 mx-auto rounded-md bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex items-center justify-center p-0.5 shadow-xs overflow-hidden">
                          <img
                            src={product.photoUrl}
                            alt={product.display_name}
                            className="h-full w-full object-contain"
                          />
                        </div>
                      ) : (
                        <div className="h-8 w-8 mx-auto rounded-md bg-zinc-100 flex items-center justify-center text-zinc-400 dark:bg-zinc-800 text-[9px] font-bold border border-dashed border-zinc-200 dark:border-zinc-700">
                          No Pic
                        </div>
                      )}
                    </td>

                    {/* Letusto SKU (KSN-EVAL-007: Expanded width + hover full value + click-to-copy) */}
                    <td className="px-1.5 py-2.5 align-middle font-mono text-[11px] font-bold text-zinc-955 dark:text-white whitespace-nowrap min-w-[120px]">
                      {product.letusto_sku ? (
                        <button
                          type="button"
                          onClick={(e) => handleCopySku(e, `${product.id}:letusto`, product.letusto_sku!)}
                          data-testid={`copy-letusto-sku-${product.id}`}
                          title={`${product.letusto_sku} (클릭하여 복사)`}
                          className="group/sku inline-flex items-center gap-1 max-w-[144px] rounded px-1 py-0.5 -mx-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer text-left"
                        >
                          <span className="truncate">{product.letusto_sku}</span>
                          {copiedSkuKey === `${product.id}:letusto` ? (
                            <span
                              data-testid={`copied-letusto-sku-${product.id}`}
                              className="shrink-0 rounded bg-emerald-100 dark:bg-emerald-950/60 px-1 py-0.5 text-[9px] font-sans font-bold text-emerald-700 dark:text-emerald-300"
                            >
                              복사됨
                            </span>
                          ) : (
                            <svg
                              className="h-3 w-3 shrink-0 text-zinc-400 opacity-50 group-hover/sku:opacity-100 group-hover/sku:text-zinc-700 dark:group-hover/sku:text-zinc-200 transition-opacity"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              strokeWidth={2}
                              aria-hidden="true"
                            >
                              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                            </svg>
                          )}
                        </button>
                      ) : (
                        <span className="text-zinc-350 dark:text-zinc-650 italic font-sans font-normal">대기 중</span>
                      )}
                    </td>

                    {/* Brand SKU (KSN-EVAL-007: Expanded width + hover full value + click-to-copy) */}
                    <td className="px-1.5 py-2.5 align-middle font-mono text-[11px] font-semibold text-zinc-900 dark:text-white whitespace-nowrap min-w-[116px]">
                      {product.display_manufacture_sku ? (
                        <button
                          type="button"
                          onClick={(e) => handleCopySku(e, `${product.id}:brand`, product.display_manufacture_sku!)}
                          data-testid={`copy-brand-sku-${product.id}`}
                          title={`${product.display_manufacture_sku} (클릭하여 복사)`}
                          className="group/sku inline-flex items-center gap-1 max-w-[140px] rounded px-1 py-0.5 -mx-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer text-left"
                        >
                          <span className="truncate">{product.display_manufacture_sku}</span>
                          {copiedSkuKey === `${product.id}:brand` ? (
                            <span
                              data-testid={`copied-brand-sku-${product.id}`}
                              className="shrink-0 rounded bg-emerald-100 dark:bg-emerald-950/60 px-1 py-0.5 text-[9px] font-sans font-bold text-emerald-700 dark:text-emerald-300"
                            >
                              복사됨
                            </span>
                          ) : (
                            <svg
                              className="h-3 w-3 shrink-0 text-zinc-400 opacity-50 group-hover/sku:opacity-100 group-hover/sku:text-zinc-700 dark:group-hover/sku:text-zinc-200 transition-opacity"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              strokeWidth={2}
                              aria-hidden="true"
                            >
                              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                            </svg>
                          )}
                        </button>
                      ) : (
                        <span className="text-zinc-350 dark:text-zinc-650 italic">미입력</span>
                      )}
                    </td>

                    {/* Product Name (max 2 lines, compact width so SKUs stay readable) */}
                    <td className="px-1.5 py-2.5 align-middle font-bold text-zinc-900 dark:text-white min-w-[125px] max-w-[165px]">
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-start gap-1">
                          {!product.admin_read_at && <NewBadge />}
                          <Link
                            href={`/admin/products/${product.id}`}
                            title={product.display_name}
                            className="hover:text-zinc-950 dark:hover:text-white hover:underline transition-all text-xs font-bold leading-snug line-clamp-2"
                          >
                            {product.display_name}
                          </Link>
                        </div>
                        {product.category_code && product.category_full_path ? (
                          <span
                            className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400 block leading-tight truncate max-w-[150px]"
                            title={product.category_full_path}
                          >
                            {product.category_full_path}
                          </span>
                        ) : (
                          <Link
                            href={`/admin/products/${product.id}?tab=category_attributes`}
                            className="inline-flex items-center w-fit rounded bg-amber-500/10 hover:bg-amber-500/20 dark:bg-amber-950/30 dark:hover:bg-amber-950/50 px-1.5 py-0.5 text-[9px] font-bold text-amber-600 dark:text-amber-400 border border-amber-500/20 transition-colors cursor-pointer"
                          >
                            ⚠️ 카테고리 필요
                          </Link>
                        )}
                      </div>
                    </td>

                    {/* Brand Name */}
                    <td className="px-1 py-2.5 align-middle text-zinc-600 dark:text-zinc-300 font-medium whitespace-nowrap">
                      <Link
                        href={`/admin/brands?search=${encodeURIComponent(product.brandName)}`}
                        className="hover:underline hover:text-zinc-950 dark:hover:text-white cursor-pointer transition-colors block max-w-[66px] truncate"
                        title={product.brandName}
                      >
                        {product.brandName}
                      </Link>
                    </td>

                    {/* 속성 완성도 Column */}
                    <td className="px-1 py-2.5 align-middle whitespace-nowrap">
                      <div className="flex items-center gap-1">
                        <div className="w-6 bg-zinc-200 dark:bg-zinc-800 rounded-full h-1.5 overflow-hidden shrink-0">
                          <div
                            className={`h-full rounded-full transition-all ${
                              percent === 100
                                ? "bg-emerald-500"
                                : percent >= 50
                                ? "bg-indigo-500"
                                : "bg-amber-500"
                            }`}
                            style={{ width: `${percent}%` }}
                          />
                        </div>
                        <span className={`text-[11px] font-bold font-mono tabular-nums ${
                          percent === 100
                            ? "text-emerald-700 dark:text-emerald-400"
                            : "text-zinc-700 dark:text-zinc-300"
                        }`}>
                          {percent}%
                        </span>
                      </div>
                    </td>

                    {/* ① 제품 등록 상태 배지 */}
                    <td className="px-1 py-2.5 align-middle whitespace-nowrap">
                      {product.deleted_at ? (
                        <span
                          title="Deleted (삭제됨)"
                          className="inline-flex items-center rounded bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400 px-1.5 py-0.5 text-[10px] font-bold border border-zinc-200 dark:border-zinc-700 whitespace-nowrap"
                        >
                          삭제됨
                        </span>
                      ) : product.is_draft ? (
                        <div className="space-y-0.5">
                          <span
                            title="Draft (보완 대기)"
                            className="inline-flex items-center rounded bg-amber-50 text-amber-700 dark:bg-amber-950/20 dark:text-amber-400 px-1.5 py-0.5 text-[10px] font-bold border border-amber-200 dark:border-amber-900/50 whitespace-nowrap"
                          >
                            보완 대기
                          </span>
                          {product.missing_fields && product.missing_fields.length > 0 && (
                            <div className="text-[9px] text-amber-700 dark:text-amber-400 leading-tight max-w-[66px] truncate" title={product.missing_fields.join(", ")}>
                              *{product.missing_fields.join(", ")}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span
                          title="Complete (등록 완료)"
                          className="inline-flex items-center rounded bg-emerald-50 text-emerald-700 dark:bg-emerald-950/20 dark:text-emerald-400 px-1.5 py-0.5 text-[10px] font-bold border border-emerald-250 dark:border-emerald-900/50 whitespace-nowrap"
                        >
                          등록 완료
                        </span>
                      )}
                    </td>

                    {/* ② 제품 선정 상태 인라인 셀렉터 */}
                    <td className="px-1 py-2.5 align-middle whitespace-nowrap">
                      <select
                        value={product.selection_status}
                        onChange={(e) => handleInlineStatusChange(product.id, "selection_status", e.target.value)}
                        disabled={isPending}
                        className={`rounded border text-[11px] font-bold px-1 py-0.5 outline-none transition cursor-pointer select-none whitespace-nowrap ${
                          SELECTION_COLORS[product.selection_status]
                        }`}
                      >
                        {Object.entries(SELECTION_LABELS).map(([code, label]) => (
                          <option key={code} value={code} className="bg-white text-zinc-900 dark:bg-zinc-950 dark:text-white">
                            {label}
                          </option>
                        ))}
                      </select>
                    </td>

                    {/* ②-1 Evaluation 점수 / 상태 */}
                    <td className="px-1 py-2.5 align-middle whitespace-nowrap text-center">
                      {evaluationLoadError && !product.evaluation ? (
                        <span
                          data-testid={`evaluation-error-${product.id}`}
                          className="inline-flex items-center rounded border border-amber-200 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold text-amber-700 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-300 select-none"
                          title="평가 데이터를 불러오지 못했습니다"
                        >
                          불러오기 실패
                        </span>
                      ) : evalDisplay.isCompleted ? (
                        <Link
                          href={evalDisplay.deepLinkHref}
                          data-testid={`evaluation-score-${product.id}`}
                          className="inline-flex items-center justify-center rounded-md border border-indigo-200 bg-indigo-50/90 px-1.5 py-0.5 text-xs font-extrabold font-mono tabular-nums text-indigo-700 hover:bg-indigo-100 hover:border-indigo-300 dark:border-indigo-800/80 dark:bg-indigo-950/50 dark:text-indigo-300 dark:hover:bg-indigo-900/60 transition-colors"
                          title="Evaluation 상세 보기"
                        >
                          {evalDisplay.displayText}
                        </Link>
                      ) : evalDisplay.status === "IN_PROGRESS" ? (
                        <Link
                          href={evalDisplay.deepLinkHref}
                          data-testid={`evaluation-in-progress-${product.id}`}
                          className="inline-flex items-center justify-center rounded-md border border-amber-200 bg-amber-50/80 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 hover:bg-amber-100 hover:border-amber-300 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300 dark:hover:bg-amber-950/50 transition-colors whitespace-nowrap"
                          title="진행 중인 Evaluation 이어서 작성"
                        >
                          In Progress
                        </Link>
                      ) : (
                        <span
                          data-testid={`evaluation-empty-${product.id}`}
                          className="text-xs font-medium text-zinc-400 dark:text-zinc-600 select-none"
                        >
                          —
                        </span>
                      )}
                    </td>

                    {/* ③ 제품 운영 상태 인라인 셀렉터 */}
                    <td className="px-1 py-2.5 align-middle whitespace-nowrap">
                      <select
                        value={product.trading_status}
                        onChange={(e) => handleInlineStatusChange(product.id, "trading_status", e.target.value)}
                        disabled={isPending}
                        className={`rounded border text-[11px] font-bold px-1 py-0.5 outline-none transition select-none whitespace-nowrap cursor-pointer ${
                          TRADING_COLORS[product.trading_status] || TRADING_COLORS.inactive
                        }`}
                      >
                        {Object.entries(TRADING_LABELS).map(([code, label]) => (
                          <option key={code} value={code} className="bg-white text-zinc-900 dark:bg-zinc-950 dark:text-white">
                            {label}
                          </option>
                        ))}
                      </select>
                    </td>

                    {/* ④ 최종 수정 정보 */}
                    <td className="px-1 py-2.5 align-middle whitespace-nowrap">
                      {formatLastUpdated(product)}
                    </td>

                    {/* Actions (Sticky Right Column) */}
                    <td
                      className={`sticky right-0 z-10 px-1.5 py-2.5 align-middle text-right whitespace-nowrap shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.05)] dark:shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.3)] transition-colors ${
                        isChecked
                          ? "bg-blue-50 dark:bg-blue-950/80"
                          : "bg-white dark:bg-zinc-900 group-hover:bg-zinc-50 dark:group-hover:bg-zinc-850"
                      }`}
                    >
                      <div className="flex items-center justify-end gap-1 shrink-0">
                        {product.deleted_at ? (
                          <button
                            type="button"
                            disabled={restoringId === product.id}
                            onClick={() => handleRestore(product.id)}
                            className="inline-flex items-center justify-center shrink-0 rounded bg-emerald-600 hover:bg-emerald-700 text-white px-1.5 py-1 min-h-[26px] font-bold text-[11px] transition-all shadow-xs cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          >
                            {restoringId === product.id ? "복구 중..." : "복구"}
                          </button>
                        ) : null}
                        <Link
                          href={`/admin/products/${product.id}`}
                          className="inline-flex items-center justify-center shrink-0 rounded bg-zinc-900 hover:bg-zinc-850 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 border border-zinc-900 dark:border-zinc-100 px-2 py-1 min-h-[26px] font-bold text-[11px] transition-all whitespace-nowrap"
                        >
                          상세/수정
                        </Link>
                      </div>
                    </td>
                  </tr>
                );
              })}

              {filteredProducts.length === 0 && (
                <tr>
                  <td
                    colSpan={13}
                    className="px-6 py-12 text-center text-zinc-400 dark:text-zinc-500"
                  >
                    일치하는 등록 제품이 존재하지 않습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 일괄 삭제 모달 */}
      {isBulkDeleteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-zinc-100 bg-zinc-50/50 px-5 py-4 dark:border-zinc-800 dark:bg-zinc-950/20">
              <h3 className="text-sm font-bold text-rose-600 dark:text-rose-400 flex items-center gap-2">
                <span>⚠️</span> 상품 일괄 삭제 (Soft Delete)
              </h3>
              <button
                type="button"
                onClick={() => !isBulkDeleting && setIsBulkDeleteModalOpen(false)}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-150 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <p className="text-zinc-700 dark:text-zinc-300 font-medium">
                선택한 <span className="font-bold text-rose-600 dark:text-rose-400 text-sm">{selectedIds.size}개</span>의 상품을 삭제(비활성화)하시겠습니까?
              </p>

              <div className="rounded-xl bg-amber-50 p-3.5 text-amber-850 dark:bg-amber-950/30 dark:text-amber-300 border border-amber-200 dark:border-amber-900/50 space-y-1.5 text-[11px] leading-relaxed">
                <p className="font-bold">💡 삭제 시 유의사항:</p>
                <ul className="list-disc pl-4 space-y-1">
                  <li>과거 발주(PO), 출고, 정산 등 모든 거래 내역 데이터는 영구 보존됩니다.</li>
                  <li>일반 카탈로그 목록 및 신규 발주 생성 품목에서 즉시 제외됩니다.</li>
                  <li>언제든지 제품 목록 상단의 <span className="font-bold">Deleted 필터</span>를 통해 개별 복구할 수 있습니다.</li>
                </ul>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-zinc-100 dark:border-zinc-800">
                <button
                  type="button"
                  disabled={isBulkDeleting}
                  onClick={() => setIsBulkDeleteModalOpen(false)}
                  className="rounded-xl border border-zinc-300 bg-white px-4 py-2 font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 text-xs transition cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="button"
                  disabled={isBulkDeleting}
                  onClick={handleBulkDelete}
                  className="rounded-xl bg-rose-600 px-4 py-2 font-bold text-white hover:bg-rose-700 disabled:opacity-50 text-xs transition flex items-center gap-1.5 shadow-sm cursor-pointer"
                >
                  {isBulkDeleting ? "삭제 처리 중..." : `선택한 ${selectedIds.size}개 상품 삭제`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 회사 및 브랜드 등록 사전 질문 모달 */}
      {isConfirmModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 overflow-hidden animate-in fade-in zoom-in-95 duration-150 text-xs">
            <div className="flex items-center justify-between border-b border-zinc-100 bg-zinc-50/50 px-5 py-4 dark:border-zinc-800 dark:bg-zinc-950/20">
              <h3 className="text-sm font-bold text-zinc-900 dark:text-white">회사 및 브랜드 등록 확인</h3>
              <button
                type="button"
                onClick={() => setIsConfirmModalOpen(false)}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-150 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-zinc-600 dark:text-zinc-350 leading-relaxed text-[11px]">
                신규 제품을 등록하기 전에 해당 제품의 **회사 정보와 브랜드**가 어드민 시스템에 먼저 등록되어 있어야 합니다. 회사와 브랜드 정보가 이미 세팅되어 있습니까?
              </p>

              <div className="flex flex-col gap-2 pt-2">
                <button
                  onClick={() => {
                    setIsConfirmModalOpen(false);
                    router.push("/admin/products/new");
                  }}
                  className="w-full rounded-xl bg-zinc-950 px-4 py-2.5 font-bold text-white hover:bg-zinc-850 dark:bg-white dark:text-zinc-955 dark:hover:bg-zinc-100 text-xs transition-all cursor-pointer text-center"
                >
                  예, 등록되어 있습니다 (제품 등록으로 이동)
                </button>
                <button
                  onClick={() => {
                    setIsConfirmModalOpen(false);
                    router.push("/admin/companies/new");
                  }}
                  className="w-full rounded-xl border border-zinc-300 bg-white px-4 py-2.5 font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900 text-xs transition-all cursor-pointer text-center"
                >
                  아니오, 회사 정보를 먼저 세팅하겠습니다
                </button>
                <button
                  onClick={() => setIsConfirmModalOpen(false)}
                  className="w-full rounded-xl bg-zinc-100 px-4 py-2.5 font-semibold text-zinc-500 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-750 text-xs transition-all cursor-pointer text-center"
                >
                  취소
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* KSN-ADM-PROD-BULK-001: Admin Multi-Brand Excel Bulk Registration Modal */}
      {canBulkImport && (
        <AdminBulkProductUploadModal
          isOpen={isBulkUploadOpen}
          onClose={() => setIsBulkUploadOpen(false)}
          onImportSuccess={() => {
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
