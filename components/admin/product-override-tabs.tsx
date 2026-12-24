"use client";

import React, { useState, useTransition, useEffect, useRef, useMemo, useCallback } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { 
  type Product, 
  type ProductVideo,
  PRODUCT_CATEGORY_LABEL, 
  type ProductCategory,
  CERTIFICATE_TYPE_LABEL,
  type CertificateType,
  sanitizeSku,
  trimSkuSeparators,
  VOLUME_UNITS,
  type VolumeUnit,
  type LeadTimeUnit,
  parseVolume,
  formatVolume,
  parseLeadTime
} from "@/lib/product/types";
import { 
  adminUpdateProductOverrides, 
  adminUpdateProductCuration,
  adminAddProductImages,
  adminRemoveProductImage,
  adminUpdateProductImagesOrder,
  adminAddProductVideoUrl,
  adminAddProductVideoFile,
  adminRemoveProductVideo,
  adminAddProductCertificate,
  adminUploadIngredientsFile,
  adminDeleteIngredientsFile,
  adminSoftDeleteProduct,
  adminRestoreProduct
} from "@/lib/product/admin-actions";
import { updateProductSuppliers } from "@/lib/purchase-order/actions";
import { CategoryAttributeForm, type CategoryAttributeFormHandle, type CategoryCompletionStatus } from "@/components/product/category-attribute-form";
import { ProductRegulatoryComplianceTab } from "@/components/product/product-regulatory-compliance-tab";
import { isComplianceV1Enabled } from "@/lib/compliance/v1-feature-gate";
import { ProductChangeHistoryTab } from "@/components/product/product-change-history-tab";
import {
  ProductEvaluationTab,
  type ProductEvaluationTabHandle,
} from "@/components/admin/products/product-evaluation-tab";
import {
  EVALUATION_TAB_QUERY,
  type EvaluationErrorCode,
  type GetProductEvaluationResponse,
} from "@/lib/evaluation/types";
import type { ProductChangeLogItem } from "@/lib/product/audit";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { evaluateProductRegistrationStatus, type MissingFieldItem } from "@/lib/product/registration-status";
import type { CategoryCompletionResult } from "@/lib/product/attribute-completion";
import { formatEasternDate, getEasternTodayString } from "@/lib/utils/timezone";
import { LogisticsHelpModal, type LogisticsHelpSectionKey } from "@/components/product/logistics-help-modal";
import { ProductFacilitySelector } from "@/components/product/product-facility-selector";
import {
  getProductManufacturingFacilitiesAction,
  setProductManufacturingFacilitiesAction,
} from "@/lib/compliance/v1-product-actions";
import { stageLargeFiles } from "@/lib/files/stage-form-files";
import { CatalogLandedCostSection } from "@/components/admin/products/catalog-landed-cost-section";
import {
  buildActiveLogisticsOverrideSummary,
  computeCartonCbmFromDimensions,
  formatMetricToImperial,
  resolveEffectiveInputString,
  resolveOverridePayloadNumber,
  validateProductLogistics,
} from "@/lib/landed-cost-v1";

interface PendingImageFile {
  id: string;
  file: File;
  previewUrl: string;
  formattedSize: string;
  error?: string;
}

interface ProductOverrideTabsProps {
  product: Product;
  brandName: string;
  brands: { id: string; name: string }[];
  companyName: string;
  imageRows: { id: string; storage_path: string }[];
  imageUrls: (string | null)[];
  videoRows: ProductVideo[];
  videoUrls: (string | null)[];
  certificateRows: { id: string; certificate_type: string; storage_path: string; original_filename: string | null; version: number }[];
  certificateUrls: (string | null)[];
  ingredientsFileUrl: string | null;
  ingredientsFileUrlEn: string | null;
  curation: {
    status: string;
    curator: string | null;
    last_review_date: string | null;
    next_review_date: string | null;
    role: string;
  };
  matrix: Record<string, string>;
  curators: { id: string; name: string; email: string }[];
  apProfiles: { id: number; display_program: string; code: string; name: string; description: string | null; is_active: boolean }[];
  displayPrograms: { code: string; name: string; description: string | null; min_sku?: number; max_sku?: number; is_active: boolean }[];
  hasMissingRequiredAttributes?: boolean;
  initialCategoryCompletion?: CategoryCompletionResult | null;
  activeSuppliers?: { id: string; name: string }[];
  mappedSupplierIds?: string[];
  changeLogs?: ProductChangeLogItem[];
  companyId?: string;
  initialEvaluationData?: GetProductEvaluationResponse | null;
  initialEvaluationError?: { errorCode: EvaluationErrorCode; error: string } | null;
}

export function ProductOverrideTabs({
  product,
  brandName,
  brands,
  companyName,
  imageRows,
  imageUrls,
  videoRows,
  videoUrls,
  certificateRows,
  certificateUrls,
  ingredientsFileUrl,
  ingredientsFileUrlEn,
  curation,
  matrix,
  curators,
  apProfiles,
  displayPrograms,
  hasMissingRequiredAttributes = false,
  initialCategoryCompletion = null,
  activeSuppliers = [],
  mappedSupplierIds = [],
  changeLogs = [],
  companyId,
  initialEvaluationData = null,
  initialEvaluationError = null,
}: ProductOverrideTabsProps) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const tabQuery = searchParams.get("tab");
  const initialTab = (tabQuery === "category" || tabQuery === "category_attributes") 
    ? "category_attributes" 
    : (tabQuery && ["basic", "price", "logistics", "media", "certs", "curation", EVALUATION_TAB_QUERY, "history"].includes(tabQuery) ? tabQuery : "basic");
  const [activeTab, setActiveTab] = useState<"basic" | "category_attributes" | "price" | "logistics" | "media" | "certs" | "curation" | "evaluation" | "history">(initialTab as any);
  const [isEvaluationDirty, setIsEvaluationDirty] = useState(false);
  const evaluationTabRef = useRef<ProductEvaluationTabHandle>(null);

  useEffect(() => {
    if (!tabQuery) return;
    if (tabQuery === "category" || tabQuery === "category_attributes") {
      setActiveTab("category_attributes");
    } else if (
      ["basic", "price", "logistics", "media", "certs", "curation", EVALUATION_TAB_QUERY, "history"].includes(
        tabQuery
      )
    ) {
      setActiveTab(tabQuery as any);
    }
  }, [tabQuery]);

  // KSN-CMP-004: Product Manufacturing Facilities State
  const effectiveCompanyId = product.company_id || (product as any).brands?.company_id || companyId || "";
  const [primaryFacilityId, setPrimaryFacilityId] = useState<string | null>(null);
  const [additionalFacilityIds, setAdditionalFacilityIds] = useState<string[]>([]);
  const [isFacilityDirty, setIsFacilityDirty] = useState(false);

  useEffect(() => {
    if (product.id) {
      getProductManufacturingFacilitiesAction(product.id).then((res) => {
        if (res.ok) {
          setPrimaryFacilityId(res.primaryFacilityId);
          setAdditionalFacilityIds(res.additionalFacilityIds);
        }
      });
    }
  }, [product.id]);

  const handleFacilityChange = useCallback(
    (selection: { primaryFacilityId: string | null; additionalFacilityIds: string[] }) => {
      setPrimaryFacilityId(selection.primaryFacilityId);
      setAdditionalFacilityIds(selection.additionalFacilityIds);
      setIsFacilityDirty(true);
    },
    []
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncTabFromUrl = () => {
      const hash = window.location.hash;
      if (hash.startsWith("#attr-") || hash === "#category_attributes") {
        setActiveTab("category_attributes");
      }
    };
    syncTabFromUrl();
    window.addEventListener("hashchange", syncTabFromUrl);
    return () => window.removeEventListener("hashchange", syncTabFromUrl);
  }, []);

  // Soft Delete / Restore State
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [restorePending, setRestorePending] = useState(false);

  // Local state for media / cert updates loading
  const [mediaPending, setMediaPending] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  // Soft Delete Handler
  const handleDeleteProduct = async () => {
    setDeletePending(true);
    try {
      await adminSoftDeleteProduct(product.id);
      setIsDeleteModalOpen(false);
      setStatusMessage({ type: "success", text: "상품이 성공적으로 삭제되었습니다 (Soft Deleted)." });
      router.refresh();
    } catch (err: any) {
      alert(err.message || "상품 삭제 중 오류가 발생했습니다.");
    } finally {
      setDeletePending(false);
    }
  };

  // Restore Handler
  const handleRestoreProduct = async () => {
    if (!confirm("삭제된 상품을 정상 상태로 복구하시겠습니까?")) return;
    setRestorePending(true);
    try {
      await adminRestoreProduct(product.id);
      setStatusMessage({ type: "success", text: "상품이 정상 복구되었습니다." });
      router.refresh();
    } catch (err: any) {
      alert(err.message || "상품 복구 중 오류가 발생했습니다.");
    } finally {
      setRestorePending(false);
    }
  };

  // Product Images Drag & Drop Ordering State
  const [localImages, setLocalImages] = useState(() => {
    return imageRows.map((row, idx) => ({
      ...row,
      url: imageUrls[idx] || null
    }));
  });

  const [pendingImages, setPendingImages] = useState<PendingImageFile[]>([]);
  const [uploadingImages, setUploadingImages] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLocalImages(
      imageRows.map((row, idx) => ({
        ...row,
        url: imageUrls[idx] || null
      }))
    );
  }, [imageRows, imageUrls]);

  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

  const handleDragStart = (e: React.DragEvent, index: number) => {
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === index) return;
    
    const items = [...localImages];
    const draggedItem = items[draggedIndex];
    items.splice(draggedIndex, 1);
    items.splice(index, 0, draggedItem);
    
    setDraggedIndex(index);
    setLocalImages(items);
  };

  const handleDragEnd = async () => {
    setDraggedIndex(null);
    const orderedIds = localImages.map((img) => img.id);
    setMediaPending(true);
    setMediaError(null);
    try {
      await adminUpdateProductImagesOrder(product.id, orderedIds);
      router.refresh();
    } catch (err: any) {
      setMediaError(err.message || "이미지 순서 저장에 실패했습니다.");
    } finally {
      setMediaPending(false);
    }
  };

  // 1. Image select handler for staging pending files with validation
  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const fileList = Array.from(files);
    const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];
    const ALLOWED_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];
    const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
    const MAX_TOTAL_IMAGES = 10;

    let currentValidCount = localImages.length + pendingImages.filter((p) => !p.error).length;

    const newPending: PendingImageFile[] = fileList.map((file) => {
      const previewUrl = URL.createObjectURL(file);
      const sizeInKb = file.size / 1024;
      const formattedSize = sizeInKb > 1024 
        ? `${(sizeInKb / 1024).toFixed(1)} MB` 
        : `${Math.round(sizeInKb)} KB`;

      // Validation 1: Format
      const ext = file.name.substring(file.name.lastIndexOf(".")).toLowerCase();
      const isFormatAllowed = ALLOWED_MIME_TYPES.includes(file.type) || ALLOWED_EXTENSIONS.includes(ext);

      // Validation 2: Size
      const isSizeAllowed = file.size > 0 && file.size <= MAX_FILE_SIZE_BYTES;

      // Validation 3: Duplicate in pending
      const isDuplicate = pendingImages.some((p) => p.file.name === file.name && p.file.size === file.size);

      let validationError: string | undefined;
      if (!isFormatAllowed) {
        validationError = "지원하지 않는 형식 (JPG, PNG, WEBP만 가능)";
      } else if (!isSizeAllowed) {
        validationError = file.size === 0 ? "빈 파일 (0 바이트)" : "파일 크기 초과 (최대 10MB)";
      } else if (isDuplicate) {
        validationError = "이미 선택된 중복 파일";
      } else if (currentValidCount >= MAX_TOTAL_IMAGES) {
        validationError = `최대 ${MAX_TOTAL_IMAGES}장 등록 한도 초과`;
      } else {
        currentValidCount++;
      }

      return {
        id: Math.random().toString(36).substring(2, 9),
        file,
        previewUrl,
        formattedSize,
        error: validationError,
      };
    });

    setPendingImages((prev) => [...prev, ...newPending]);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // 2. Remove pending image handler
  const handleRemovePendingImage = (id: string) => {
    setPendingImages((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((item) => item.id !== id);
    });
  };

  // 3. Upload staged pending images
  const handleUploadPendingImages = async () => {
    const validPending = pendingImages.filter((item) => !item.error);
    if (validPending.length === 0) {
      setMediaError("업로드 가능한 유효한 이미지가 없습니다. 오류 항목을 확인해주세요.");
      return;
    }
    setUploadingImages(true);
    setMediaPending(true);
    setMediaError(null);
    try {
      const formData = new FormData();
      validPending.forEach((item) => {
        formData.append("images", item.file);
      });
      const res = await adminAddProductImages(product.id, await stageLargeFiles(formData));

      if (res.results && res.results.length > 0) {
        const succeededNames = new Set(res.results.filter((r) => r.success).map((r) => r.fileName));
        const failedMap = new Map(res.results.filter((r) => !r.success).map((r) => [r.fileName, r.error || "업로드 실패"]));

        // Revoke URLs for succeeded files
        pendingImages.forEach((item) => {
          if (succeededNames.has(item.file.name)) {
            URL.revokeObjectURL(item.previewUrl);
          }
        });

        // Keep remaining/failed items in pending with updated error message
        setPendingImages((prev) =>
          prev
            .filter((item) => !succeededNames.has(item.file.name))
            .map((item) => {
              if (failedMap.has(item.file.name)) {
                return { ...item, error: failedMap.get(item.file.name) };
              }
              return item;
            })
        );

        if (res.uploadedCount > 0 && res.uploadedCount === validPending.length) {
          setStatusMessage({ type: "success", text: `이미지 ${res.uploadedCount}장이 성공적으로 등록되었습니다.` });
        } else if (res.uploadedCount > 0) {
          setMediaError(`${res.uploadedCount}장 등록 완료, ${validPending.length - res.uploadedCount}장 업로드 실패. 오류 항목을 확인해주세요.`);
        } else {
          setMediaError(res.error || "이미지 업로드에 실패했습니다. 잠시 후 다시 시도해주세요.");
        }
      } else if (res.success) {
        validPending.forEach((item) => URL.revokeObjectURL(item.previewUrl));
        setPendingImages((prev) => prev.filter((item) => item.error));
        setStatusMessage({ type: "success", text: "이미지가 성공적으로 추가되었습니다." });
      } else {
        setMediaError(res.error || "이미지 업로드에 실패했습니다.");
      }
      router.refresh();
    } catch (err: any) {
      console.error("Admin upload error:", err);
      setMediaError(err.message || "이미지 업로드에 실패했습니다. 잠시 후 다시 시도해주세요.");
    } finally {
      setUploadingImages(false);
      setMediaPending(false);
    }
  };

  // 2. Image delete handler
  const handleImageDelete = (imageId: string) => {
    if (!confirm("정말 이 제품 이미지를 삭제하시겠습니까?")) return;
    setMediaPending(true);
    setMediaError(null);
    startTransition(async () => {
      try {
        await adminRemoveProductImage(product.id, imageId);
        router.refresh();
      } catch (err: any) {
        setMediaError(err.message || "이미지 삭제 실패");
      } finally {
        setMediaPending(false);
      }
    });
  };

  // 3. Video upload file handler
  const handleVideoFileUpload = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fileInput = form.querySelector('input[type="file"]') as HTMLInputElement;
    const file = fileInput?.files?.[0];
    if (!file) return;

    setMediaPending(true);
    setMediaError(null);
    startTransition(async () => {
      try {
        const formData = new FormData();
        formData.append("video", file);
        await adminAddProductVideoFile(product.id, await stageLargeFiles(formData));
        form.reset();
        router.refresh();
      } catch (err: any) {
        setMediaError(err.message || "동영상 업로드 실패");
      } finally {
        setMediaPending(false);
      }
    });
  };

  // 4. Video Link upload handler
  const [videoLinkInput, setVideoLinkInput] = useState("");
  const handleVideoLinkUpload = (e: React.FormEvent) => {
    e.preventDefault();
    if (!videoLinkInput.trim()) return;

    setMediaPending(true);
    setMediaError(null);
    startTransition(async () => {
      try {
        await adminAddProductVideoUrl(product.id, videoLinkInput.trim());
        setVideoLinkInput("");
        router.refresh();
      } catch (err: any) {
        setMediaError(err.message || "동영상 링크 등록 실패");
      } finally {
        setMediaPending(false);
      }
    });
  };

  // 5. Video delete handler
  const handleVideoDelete = (videoId: string) => {
    if (!confirm("정말 이 동영상을 삭제하시겠습니까?")) return;
    setMediaPending(true);
    setMediaError(null);
    startTransition(async () => {
      try {
        await adminRemoveProductVideo(product.id, videoId);
        router.refresh();
      } catch (err: any) {
        setMediaError(err.message || "동영상 삭제 실패");
      } finally {
        setMediaPending(false);
      }
    });
  };

  // 6. Ingredients File Upload handler
  const handleIngredientsUpload = (lang: "ko" | "en", file: File) => {
    setMediaPending(true);
    setMediaError(null);
    startTransition(async () => {
      try {
        const formData = new FormData();
        formData.append("file", file);
        await adminUploadIngredientsFile(product.id, lang, await stageLargeFiles(formData));
        router.refresh();
      } catch (err: any) {
        setMediaError(err.message || "성분표 업로드 실패");
      } finally {
        setMediaPending(false);
      }
    });
  };

  // 7. Ingredients File Delete handler
  const handleIngredientsDelete = (lang: "ko" | "en") => {
    if (!confirm("정말 성분표 문서를 삭제하시겠습니까?")) return;
    setMediaPending(true);
    setMediaError(null);
    startTransition(async () => {
      try {
        await adminDeleteIngredientsFile(product.id, lang);
        router.refresh();
      } catch (err: any) {
        setMediaError(err.message || "성분표 삭제 실패");
      } finally {
        setMediaPending(false);
      }
    });
  };

  // 8. General Certificate Upload handler
  const [certTypeInput, setCertTypeInput] = useState("ingredient_certification");
  const handleCertificateUpload = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fileInput = form.querySelector('input[type="file"]') as HTMLInputElement;
    const file = fileInput?.files?.[0];
    if (!file) return;

    setMediaPending(true);
    setMediaError(null);
    startTransition(async () => {
      try {
        const formData = new FormData();
        formData.append("file", file);
        await adminAddProductCertificate(product.id, certTypeInput, file.name, await stageLargeFiles(formData));
        form.reset();
        router.refresh();
      } catch (err: any) {
        setMediaError(err.message || "인허가 서류 업로드 실패");
      } finally {
        setMediaPending(false);
      }
    });
  };
  const [isPending, startTransition] = useTransition();
  const [isSaving, setIsSaving] = useState(false);
  const isSavingRef = useRef(false);
  const [statusMessage, setStatusMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // 90 days calculator helper (Eastern Time standardized)
  const get90DaysLater = (dateStr?: string | null) => {
    const baseDate = dateStr ? new Date(dateStr) : new Date();
    baseDate.setDate(baseDate.getDate() + 90);
    return formatEasternDate(baseDate);
  };

  // Automated date helper from intervals
  const updateNextReviewDate = (days: number, baseDateStr?: string | null) => {
    const base = baseDateStr ? new Date(baseDateStr) : new Date();
    base.setDate(base.getDate() + days);
    setOvNextReviewDate(formatEasternDate(base));
  };

  // Curation States
  const [curationStatus, setCurationStatus] = useState(curation.status || "NOT_REVIEWED");
  const [ovCurator, setOvCurator] = useState(curation.curator || ""); // Stores Curator UUID (staff_members.id)
  const [isCuratorOpen, setIsCuratorOpen] = useState(false);
  const [curatorSearch, setCuratorSearch] = useState("");
  const [ovLastReviewDate, setOvLastReviewDate] = useState(curation.last_review_date || "");
  const [reviewInterval, setReviewInterval] = useState<string>("90");
  const [customReviewDays, setCustomReviewDays] = useState<number>(90);
  const [ovNextReviewDate, setOvNextReviewDate] = useState(
    curation.next_review_date || get90DaysLater(curation.last_review_date || getEasternTodayString())
  );
  const [curationRole, setCurationRole] = useState(curation.role || "SUPPORT");
  const [ovMatrix, setOvMatrix] = useState<Record<string, string>>(matrix || {});

  // Admin Curation Pricing States
  const [ovLandedCost, setOvLandedCost] = useState<string>((curation as any).landed_cost?.toString() || "");
  const [ovWholesalePrice, setOvWholesalePrice] = useState<string>((curation as any).wholesale_price?.toString() || "");
  const [ovSuggestRetailPrice, setOvSuggestRetailPrice] = useState<string>((curation as any).suggest_retail_price?.toString() || "");
  const [ovMapPrice, setOvMapPrice] = useState<string>((curation as any).map_price?.toString() || "");

  // Load existing overrides
  const overrides = (product.price_additional_info as any)?.admin_overrides || {};

  // Form States for Overrides
  const [selectedSupplierIds, setSelectedSupplierIds] = useState<string[]>(mappedSupplierIds);
  const [ovName, setOvName] = useState(overrides.name || "");
  const [ovNameEn, setOvNameEn] = useState(overrides.name_en || "");
  const [ovBrandId, setOvBrandId] = useState(product.brand_id);
  const [ovCategory, setOvCategory] = useState(overrides.category || "");
  const parsedOverrideVolume = parseVolume(overrides.volume);
  const [ovVolumeValue, setOvVolumeValue] = useState(parsedOverrideVolume.value);
  const [ovVolumeUnit, setOvVolumeUnit] = useState<VolumeUnit>(overrides.volume ? parsedOverrideVolume.unit : "ml");
  const [ovOrigin, setOvOrigin] = useState(overrides.origin || "");
  
  const parsedOverrideLeadTime = parseLeadTime(overrides.lead_time);
  const [ovLeadTimeValue, setOvLeadTimeValue] = useState(parsedOverrideLeadTime.value);
  const [ovLeadTimeUnit, setOvLeadTimeUnit] = useState(parsedOverrideLeadTime.unit);
  const [ovColor, setOvColor] = useState(overrides.color || "");
  const [ovColorMap, setOvColorMap] = useState(overrides.color_map || "");
  const [ovDescription, setOvDescription] = useState(overrides.description || "");
  const [ovHowToUse, setOvHowToUse] = useState(overrides.how_to_use || product.how_to_use || "");
  const [ovBullets, setOvBullets] = useState<string[]>(
    overrides.bullet_points && overrides.bullet_points.length > 0
      ? overrides.bullet_points
      : ["", "", "", "", ""]
  );

  // SKU overrides
  const [ovManufactureSku, setOvManufactureSku] = useState(overrides.manufacture_sku || "");
  const [ovLetustoSku, setOvLetustoSku] = useState(overrides.letusto_sku || product.letusto_sku || "");
  const [ovParentSku, setOvParentSku] = useState(overrides.parent_sku || "");
  const [ovChildSku, setOvChildSku] = useState(overrides.child_sku || "");

  const getInitialSkuTypeOverride = () => {
    if (overrides.parent_sku === "Y") return "parent";
    if (overrides.child_sku === "Y") return "child";
    if (overrides.parent_sku === "N" || overrides.child_sku === "N" || overrides.parent_sku === "none" || overrides.child_sku === "none") return "none";
    return "";
  };
  const [skuTypeOverride, setSkuTypeOverride] = useState(getInitialSkuTypeOverride());

  const handleSkuTypeOverrideChange = (val: string) => {
    setSkuTypeOverride(val);
    if (val === "parent") {
      setOvParentSku("Y");
      setOvChildSku("N");
    } else if (val === "child") {
      setOvParentSku("N");
      setOvChildSku("Y");
    } else if (val === "none") {
      setOvParentSku("N");
      setOvChildSku("N");
    } else {
      setOvParentSku("");
      setOvChildSku("");
    }
  };
  const [ovUpc, setOvUpc] = useState(overrides.upc || "");
  const [ovEan, setOvEan] = useState(overrides.ean || "");

  // Selection & Sales Statuses (Single Source of Truth shared with Evaluation Tab — KSN-EVAL-006)
  const initialSelectionStatus = product.selection_status || "UNREVIEWED";
  const defaultTradingStatus = product.trading_status || (product.selection_status === "SELECTED" ? "active" : "inactive");
  const [selectionStatus, setSelectionStatus] = useState(initialSelectionStatus);
  const [savedSelectionStatus, setSavedSelectionStatus] = useState(initialSelectionStatus);
  const [salesStatus, setSalesStatus] = useState(product.sales_status || "PREPARING");
  const [tradingStatus, setTradingStatus] = useState(defaultTradingStatus);
  const [savedTradingStatus, setSavedTradingStatus] = useState(defaultTradingStatus);
  const [isUpdatingProductStatus, setIsUpdatingProductStatus] = useState(false);
  const [productStatusFeedback, setProductStatusFeedback] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);

  useEffect(() => {
    const nextSel = product.selection_status || "UNREVIEWED";
    const nextTrd = product.trading_status || (product.selection_status === "SELECTED" ? "active" : "inactive");
    setSelectionStatus(nextSel);
    setSavedSelectionStatus(nextSel);
    setTradingStatus(nextTrd);
    setSavedTradingStatus(nextTrd);
  }, [product.selection_status, product.trading_status]);

  const handleSelectionStatusChange = (val: string) => {
    setSelectionStatus(val);
    if (val !== "SELECTED") {
      setSalesStatus("PREPARING");
    }
  };

  // Instant-save synchronized status handler used by Evaluation Tab (reuses adminUpdateProductOverrides)
  const handleSyncProductStatus = useCallback(
    async (field: "selection_status" | "trading_status", nextValue: string) => {
      const VALID_SELECTION = ["UNREVIEWED", "UNDER_REVIEW", "INFO_REQUESTED", "SELECTED", "NOT_SELECTED"];
      const VALID_TRADING = ["active", "inactive", "historical"];

      if (field === "selection_status" && !VALID_SELECTION.includes(nextValue)) {
        const err = "유효하지 않은 제품 선정 상태입니다.";
        setProductStatusFeedback({ kind: "error", message: err });
        return { ok: false, error: err };
      }
      if (field === "trading_status" && !VALID_TRADING.includes(nextValue)) {
        const err = "유효하지 않은 운영 상태입니다.";
        setProductStatusFeedback({ kind: "error", message: err });
        return { ok: false, error: err };
      }

      const prevSelection = selectionStatus;
      const prevTrading = tradingStatus;
      const prevSales = salesStatus;

      setIsUpdatingProductStatus(true);
      setProductStatusFeedback(null);

      if (field === "selection_status") {
        setSelectionStatus(nextValue);
        if (nextValue !== "SELECTED") setSalesStatus("PREPARING");
      } else {
        setTradingStatus(nextValue);
      }

      try {
        const payload: Record<string, any> = { [field]: nextValue };
        if (field === "selection_status" && nextValue !== "SELECTED") {
          payload.sales_status = "PREPARING";
        }
        await adminUpdateProductOverrides(product.id, payload);
        if (field === "selection_status") {
          setSavedSelectionStatus(nextValue);
        } else {
          setSavedTradingStatus(nextValue);
        }
        setProductStatusFeedback({
          kind: "success",
          message:
            field === "selection_status"
              ? "제품 선정 상태가 저장되었습니다. (기본 정보 및 상품 목록에 동기화됨)"
              : "운영 상태가 저장되었습니다. (기본 정보 및 상품 목록에 동기화됨)",
        });
        router.refresh();
        return { ok: true };
      } catch (err: any) {
        // Restore original values on failure
        setSelectionStatus(prevSelection);
        setTradingStatus(prevTrading);
        setSalesStatus(prevSales);
        const msg = err?.message || "상태 저장에 실패했습니다. 원래 값으로 복원되었습니다.";
        setProductStatusFeedback({ kind: "error", message: msg });
        return { ok: false, error: msg };
      } finally {
        setIsUpdatingProductStatus(false);
      }
    },
    [product.id, router, selectionStatus, tradingStatus, salesStatus]
  );

  // Price overrides
  const [ovPriceKrwRetail, setOvPriceKrwRetail] = useState(overrides.price_krw_retail?.toString() || "");
  const [ovPriceKrwWholesale, setOvPriceKrwWholesale] = useState(overrides.price_krw_wholesale?.toString() || "");
  const [ovPriceUsdFob, setOvPriceUsdFob] = useState(overrides.price_usd_fob?.toString() || "");
  const [ovEstimatedRetailPrice, setOvEstimatedRetailPrice] = useState(overrides.estimated_retail_price?.toString() || "");

  // Tiered Pricing State (Canonical editing)
  const initialTiersList = useMemo(() => {
    const raw = (product.price_additional_info as any)?.price_tiers || (product.price_additional_info as any)?.tiered_prices || [];
    if (Array.isArray(raw) && raw.length > 0) {
      return raw.map((t: any) => ({
        qty: t.qty !== undefined && t.qty !== null ? String(t.qty) : "",
        price: t.price !== undefined && t.price !== null ? String(t.price) : "",
      })).filter((t: any) => t.qty !== "" || t.price !== "");
    }
    return [];
  }, [product.price_additional_info]);

  const [priceTiers, setPriceTiers] = useState<{ qty: string | number; price: string | number }[]>(initialTiersList);

  useEffect(() => {
    setPriceTiers(initialTiersList);
  }, [initialTiersList]);

  const addPriceTier = () => setPriceTiers((prev) => [...prev, { qty: "", price: "" }]);
  const removePriceTier = (idx: number) => {
    setPriceTiers((prev) => prev.filter((_, i) => i !== idx));
  };
  const updatePriceTier = (idx: number, field: "qty" | "price", val: string | number) => {
    setPriceTiers((prev) => {
      const updated = [...prev];
      updated[idx] = { ...updated[idx], [field]: val };
      return updated;
    });
  };

  const initialTiersNormalized = useMemo(() => {
    return JSON.stringify(
      initialTiersList
        .map((t) => ({ qty: Number(t.qty || 0), price: Number(t.price || 0) }))
        .filter((t) => t.qty > 0 && t.price >= 0)
        .sort((a, b) => a.qty - b.qty)
    );
  }, [initialTiersList]);

  const currentTiersNormalized = useMemo(() => {
    return JSON.stringify(
      priceTiers
        .map((t) => ({ qty: Number(t.qty || 0), price: Number(t.price || 0) }))
        .filter((t) => t.qty > 0 && t.price >= 0)
        .sort((a, b) => a.qty - b.qty)
    );
  }, [priceTiers]);

  const isPriceTiersDirty = currentTiersNormalized !== initialTiersNormalized;

  // KSN-LC-001-R3: Effective Logistics Values (admin_overrides ?? master, preserving valid 0 & null)
  const initEffItemWidth = resolveEffectiveInputString(overrides.item_width, product.item_width);
  const initEffItemDepth = resolveEffectiveInputString(overrides.item_depth, product.item_depth);
  const initEffItemHeight = resolveEffectiveInputString(overrides.item_height, product.item_height);
  const initEffItemWeight = resolveEffectiveInputString(overrides.item_weight, product.item_weight);

  const initEffPkgWidth = resolveEffectiveInputString(overrides.package_width, product.package_width);
  const initEffPkgDepth = resolveEffectiveInputString(overrides.package_depth, product.package_depth);
  const initEffPkgHeight = resolveEffectiveInputString(overrides.package_height, product.package_height);
  const initEffPkgWeight = resolveEffectiveInputString(overrides.package_weight, product.package_weight);

  const initEffCartonPackQty = resolveEffectiveInputString(overrides.carton_pack_qty, product.carton_pack_qty);
  const initEffCartonWidth = resolveEffectiveInputString(overrides.carton_width, product.carton_width);
  const initEffCartonDepth = resolveEffectiveInputString(overrides.carton_depth, product.carton_depth);
  const initEffCartonHeight = resolveEffectiveInputString(overrides.carton_height, product.carton_height);
  const initEffCartonWeight = resolveEffectiveInputString(overrides.carton_weight, product.carton_weight);
  const initDerivedCartonCbm = computeCartonCbmFromDimensions(
    initEffCartonWidth !== "" ? Number(initEffCartonWidth) : null,
    initEffCartonDepth !== "" ? Number(initEffCartonDepth) : null,
    initEffCartonHeight !== "" ? Number(initEffCartonHeight) : null
  );
  const initEffCartonCbm =
    initDerivedCartonCbm !== null
      ? initDerivedCartonCbm.toFixed(5)
      : resolveEffectiveInputString(overrides.carton_cbm, product.carton_cbm);

  const initEffPaletteCartonQty = resolveEffectiveInputString(overrides.palette_carton_qty, product.palette_carton_qty);
  const initEffPaletteWidth = resolveEffectiveInputString(overrides.palette_width, product.palette_width);
  const initEffPaletteDepth = resolveEffectiveInputString(overrides.palette_depth, product.palette_depth);
  const initEffPaletteHeight = resolveEffectiveInputString(overrides.palette_height, product.palette_height);
  const initEffPaletteWeight = resolveEffectiveInputString(overrides.palette_weight, product.palette_weight);

  const initEffC20Qty = resolveEffectiveInputString(overrides.container_20ft_qty, product.container_20ft_qty);
  const initEffC20Weight = resolveEffectiveInputString(overrides.container_20ft_weight, product.container_20ft_weight);
  const initEffC20Cbm = resolveEffectiveInputString(overrides.container_20ft_cbm, product.container_20ft_cbm);

  const initEffC40Qty = resolveEffectiveInputString(overrides.container_40ft_qty, (product.price_additional_info as any)?.container_40ft_qty);
  const initEffC40Weight = resolveEffectiveInputString(overrides.container_40ft_weight, (product.price_additional_info as any)?.container_40ft_weight);
  const initEffC40Cbm = resolveEffectiveInputString(overrides.container_40ft_cbm, (product.price_additional_info as any)?.container_40ft_cbm);

  const initEffC40hqQty = resolveEffectiveInputString(overrides.container_40fthc_qty, product.container_40fthc_qty);
  const initEffC40hqWeight = resolveEffectiveInputString(overrides.container_40fthc_weight, product.container_40fthc_weight);
  const initEffC40hqCbm = resolveEffectiveInputString(overrides.container_40fthc_cbm, product.container_40fthc_cbm);

  const [showLogisticsSourceInfo, setShowLogisticsSourceInfo] = useState(false);

  const [ovItemWidth, setOvItemWidth] = useState(initEffItemWidth);
  const [ovItemDepth, setOvItemDepth] = useState(initEffItemDepth);
  const [ovItemHeight, setOvItemHeight] = useState(initEffItemHeight);
  const [ovItemWeight, setOvItemWeight] = useState(initEffItemWeight);

  const [ovPackageWidth, setOvPackageWidth] = useState(initEffPkgWidth);
  const [ovPackageDepth, setOvPackageDepth] = useState(initEffPkgDepth);
  const [ovPackageHeight, setOvPackageHeight] = useState(initEffPkgHeight);
  const [ovPackageWeight, setOvPackageWeight] = useState(initEffPkgWeight);

  const [ovPackageWidthInch, setOvPackageWidthInch] = useState(
    formatMetricToImperial(initEffPkgWidth, 0.393701, 2)
  );
  const [ovPackageDepthInch, setOvPackageDepthInch] = useState(
    formatMetricToImperial(initEffPkgDepth, 0.393701, 2)
  );
  const [ovPackageHeightInch, setOvPackageHeightInch] = useState(
    formatMetricToImperial(initEffPkgHeight, 0.393701, 2)
  );
  const [ovPackageWeightLb, setOvPackageWeightLb] = useState(
    formatMetricToImperial(initEffPkgWeight, 0.00220462, 3)
  );
  const [ovPackageWeightOz, setOvPackageWeightOz] = useState(
    formatMetricToImperial(initEffPkgWeight, 0.035274, 2)
  );

  const handleWidthCmChange = (val: string) => {
    setOvPackageWidth(val);
    if (val === "") {
      setOvPackageWidthInch("");
    } else {
      const num = parseFloat(val);
      if (!isNaN(num)) {
        setOvPackageWidthInch((num * 0.393701).toFixed(2));
      }
    }
  };

  const handleWidthInchChange = (val: string) => {
    setOvPackageWidthInch(val);
    if (val === "") {
      setOvPackageWidth("");
    } else {
      const num = parseFloat(val);
      if (!isNaN(num)) {
        setOvPackageWidth((num * 2.54).toFixed(1));
      }
    }
  };

  const handleDepthCmChange = (val: string) => {
    setOvPackageDepth(val);
    if (val === "") {
      setOvPackageDepthInch("");
    } else {
      const num = parseFloat(val);
      if (!isNaN(num)) {
        setOvPackageDepthInch((num * 0.393701).toFixed(2));
      }
    }
  };

  const handleDepthInchChange = (val: string) => {
    setOvPackageDepthInch(val);
    if (val === "") {
      setOvPackageDepth("");
    } else {
      const num = parseFloat(val);
      if (!isNaN(num)) {
        setOvPackageDepth((num * 2.54).toFixed(1));
      }
    }
  };

  const handleHeightCmChange = (val: string) => {
    setOvPackageHeight(val);
    if (val === "") {
      setOvPackageHeightInch("");
    } else {
      const num = parseFloat(val);
      if (!isNaN(num)) {
        setOvPackageHeightInch((num * 0.393701).toFixed(2));
      }
    }
  };

  const handleHeightInchChange = (val: string) => {
    setOvPackageHeightInch(val);
    if (val === "") {
      setOvPackageHeight("");
    } else {
      const num = parseFloat(val);
      if (!isNaN(num)) {
        setOvPackageHeight((num * 2.54).toFixed(1));
      }
    }
  };

  const handleWeightGChange = (val: string) => {
    setOvPackageWeight(val);
    if (val === "") {
      setOvPackageWeightLb("");
      setOvPackageWeightOz("");
    } else {
      const num = parseFloat(val);
      if (!isNaN(num)) {
        setOvPackageWeightLb((num * 0.00220462).toFixed(3));
        setOvPackageWeightOz((num * 0.035274).toFixed(2));
      }
    }
  };

  const handleWeightLbChange = (val: string) => {
    setOvPackageWeightLb(val);
    if (val === "") {
      setOvPackageWeight("");
      setOvPackageWeightOz("");
    } else {
      const num = parseFloat(val);
      if (!isNaN(num)) {
        setOvPackageWeight((num * 453.59237).toFixed(1));
        setOvPackageWeightOz((num * 16).toFixed(2));
      }
    }
  };

  const handleWeightOzChange = (val: string) => {
    setOvPackageWeightOz(val);
    if (val === "") {
      setOvPackageWeight("");
      setOvPackageWeightLb("");
    } else {
      const num = parseFloat(val);
      if (!isNaN(num)) {
        setOvPackageWeight((num * 28.349523).toFixed(1));
        setOvPackageWeightLb((num * 0.0625).toFixed(3));
      }
    }
  };

  const [ovCartonPackQty, setOvCartonPackQty] = useState(initEffCartonPackQty);
  const [ovCartonWidth, setOvCartonWidth] = useState(initEffCartonWidth);
  const [ovCartonDepth, setOvCartonDepth] = useState(initEffCartonDepth);
  const [ovCartonHeight, setOvCartonHeight] = useState(initEffCartonHeight);
  const [ovCartonWeight, setOvCartonWeight] = useState(initEffCartonWeight);
  const [ovCartonCbm, setOvCartonCbm] = useState(initEffCartonCbm);

  const [ovPaletteCartonQty, setOvPaletteCartonQty] = useState(initEffPaletteCartonQty);
  const [ovPaletteWidth, setOvPaletteWidth] = useState(initEffPaletteWidth);
  const [ovPaletteDepth, setOvPaletteDepth] = useState(initEffPaletteDepth);
  const [ovPaletteHeight, setOvPaletteHeight] = useState(initEffPaletteHeight);
  const [ovPaletteWeight, setOvPaletteWeight] = useState(initEffPaletteWeight);

  const [ovC20Qty, setOvC20Qty] = useState(initEffC20Qty);
  const [ovC20Weight, setOvC20Weight] = useState(initEffC20Weight);
  const [ovC20Cbm, setOvC20Cbm] = useState(initEffC20Cbm);

  const [ovC40Qty, setOvC40Qty] = useState(initEffC40Qty);
  const [ovC40Weight, setOvC40Weight] = useState(initEffC40Weight);
  const [ovC40Cbm, setOvC40Cbm] = useState(initEffC40Cbm);

  const [ovC40hqQty, setOvC40hqQty] = useState(initEffC40hqQty);
  const [ovC40hqWeight, setOvC40hqWeight] = useState(initEffC40hqWeight);
  const [ovC40hqCbm, setOvC40hqCbm] = useState(initEffC40hqCbm);

  const [categoryCompletion, setCategoryCompletion] = useState<CategoryCompletionStatus | CategoryCompletionResult | null>(initialCategoryCompletion);
  const [isLogisticsHelpOpen, setIsLogisticsHelpOpen] = useState(false);
  const [activeLogisticsHelpSection, setActiveLogisticsHelpSection] = useState<LogisticsHelpSectionKey>("item");

  const getMissingContainerSimFields = () => {
    const missing = [];
    const packQty = Number(ovCartonPackQty || product.carton_pack_qty || 0);
    const cw = Number(ovCartonWidth || product.carton_width || 0);
    const cd = Number(ovCartonDepth || product.carton_depth || 0);
    const ch = Number(ovCartonHeight || product.carton_height || 0);
    const manualCbm = Number(ovCartonCbm || product.carton_cbm || 0);
    const calcCbm = (cw > 0 && cd > 0 && ch > 0) ? (cw * cd * ch) / 1000000 : 0;
    const cbm = calcCbm > 0 ? calcCbm : manualCbm;
    const weight = Number(ovCartonWeight || product.carton_weight || 0);

    if (!cbm || cbm <= 0) missing.push("마스터 카톤 규격 (CBM)");
    if (!packQty || packQty <= 0) missing.push("마스터 카톤 입수 수량");
    if (!weight || weight <= 0) missing.push("마스터 카톤 무게");
    return missing;
  };

  const computeContainerSim = (maxCbm: number) => {
    const packQty = Number(ovCartonPackQty || product.carton_pack_qty || 0);
    const cw = Number(ovCartonWidth || product.carton_width || 0);
    const cd = Number(ovCartonDepth || product.carton_depth || 0);
    const ch = Number(ovCartonHeight || product.carton_height || 0);
    const weight = Number(ovCartonWeight || product.carton_weight || 0);
    const calcCbm = (cw > 0 && cd > 0 && ch > 0) ? (cw * cd * ch) / 1000000 : 0;
    const manualCbm = Number(ovCartonCbm || product.carton_cbm || 0);
    const cbm = calcCbm > 0 ? calcCbm : manualCbm;

    if (cbm <= 0) {
      return {
        isValid: false,
        cartons: 0,
        products: 0,
        totalWeight: "0",
        totalCbm: "0",
        maxCbm,
      };
    }

    const cartons = Math.floor(maxCbm / cbm);
    const products = packQty > 0 ? cartons * packQty : 0;
    const totalWeight = weight > 0 ? (cartons * weight).toFixed(2) : "0";
    const totalCbm = (cartons * cbm).toFixed(3);

    return {
      isValid: true,
      cartons,
      products,
      totalWeight,
      totalCbm,
      maxCbm,
    };
  };

  const sim20FT = computeContainerSim(28);
  const sim40FT = computeContainerSim(58);
  const sim40HQ = computeContainerSim(68);

  const apply20ftSimulation = () => {
    setOvC20Qty(sim20FT.cartons.toString());
    setOvC20Weight(sim20FT.totalWeight);
    setOvC20Cbm(sim20FT.totalCbm);
  };

  const apply40ftSimulation = () => {
    setOvC40Qty(sim40FT.cartons.toString());
    setOvC40Weight(sim40FT.totalWeight);
    setOvC40Cbm(sim40FT.totalCbm);
  };

  const apply40hqSimulation = () => {
    setOvC40hqQty(sim40HQ.cartons.toString());
    setOvC40hqWeight(sim40HQ.totalWeight);
    setOvC40hqCbm(sim40HQ.totalCbm);
  };

  const hasImages = imageUrls.length > 0 && imageUrls[0] !== null;

  // Unified Single Source of Truth Registration Evaluation (with real-time overrides)
  const cleanedBulletsForEvaluation = ovBullets.map((b) => b.trim()).filter((b) => b !== "");
  const currentOverrides = {
    brand_id: ovBrandId || undefined,
    name_en: ovNameEn.trim() !== "" ? ovNameEn : undefined,
    manufacture_sku: ovManufactureSku.trim() !== "" ? ovManufactureSku : undefined,
    origin: ovOrigin.trim() !== "" ? ovOrigin : undefined,
    description: ovDescription.trim() !== "" ? ovDescription : undefined,
    how_to_use: ovHowToUse.trim() !== "" ? ovHowToUse : undefined,
    bullet_points: cleanedBulletsForEvaluation.length > 0 ? cleanedBulletsForEvaluation : undefined,
    price_krw_retail: ovPriceKrwRetail.trim() !== "" ? ovPriceKrwRetail : undefined,
    price_usd_fob: ovPriceUsdFob.trim() !== "" ? ovPriceUsdFob : undefined,
    upc: ovUpc.trim() !== "" ? ovUpc : undefined,
    ean: ovEan.trim() !== "" ? ovEan : undefined,
    item_width: ovItemWidth.trim() !== "" ? ovItemWidth : undefined,
    item_depth: ovItemDepth.trim() !== "" ? ovItemDepth : undefined,
    item_height: ovItemHeight.trim() !== "" ? ovItemHeight : undefined,
    item_weight: ovItemWeight.trim() !== "" ? ovItemWeight : undefined,
    package_width: ovPackageWidth.trim() !== "" ? ovPackageWidth : undefined,
    package_depth: ovPackageDepth.trim() !== "" ? ovPackageDepth : undefined,
    package_height: ovPackageHeight.trim() !== "" ? ovPackageHeight : undefined,
    package_weight: ovPackageWeight.trim() !== "" ? ovPackageWeight : undefined,
    carton_pack_qty: ovCartonPackQty.trim() !== "" ? ovCartonPackQty : undefined,
    carton_width: ovCartonWidth.trim() !== "" ? ovCartonWidth : undefined,
    carton_depth: ovCartonDepth.trim() !== "" ? ovCartonDepth : undefined,
    carton_height: ovCartonHeight.trim() !== "" ? ovCartonHeight : undefined,
    carton_weight: ovCartonWeight.trim() !== "" ? ovCartonWeight : undefined,
  };

  const registrationEvaluation = evaluateProductRegistrationStatus({
    id: product.id,
    name: product.name,
    name_en: product.name_en,
    brand_id: product.brand_id,
    category_code: (product as any).category_code,
    manufacture_sku: product.manufacture_sku,
    origin: product.origin,
    description: product.description,
    how_to_use: product.how_to_use,
    bullet_points: product.bullet_points,
    price_krw_retail: product.price_krw_retail,
    price_usd_fob: product.price_usd_fob,
    item_width: product.item_width,
    item_depth: product.item_depth,
    item_height: product.item_height,
    item_weight: product.item_weight,
    package_width: product.package_width,
    package_depth: product.package_depth,
    package_height: product.package_height,
    package_weight: product.package_weight,
    carton_pack_qty: product.carton_pack_qty,
    carton_width: product.carton_width,
    carton_depth: product.carton_depth,
    carton_height: product.carton_height,
    carton_weight: product.carton_weight,
    upc: product.upc,
    ean: product.ean,
    selling_online: product.selling_online,
    sales_link_1: product.sales_link_1,
    deleted_at: product.deleted_at,
    adminOverrides: currentOverrides,
    hasImages,
    categoryCompletion: categoryCompletion || initialCategoryCompletion || {
      categoryComplete: Boolean((product as any).category_code),
      requiredAttributesComplete: !hasMissingRequiredAttributes,
    },
  });

  const missingFields = registrationEvaluation.missingFields;
  const missingFieldItems = registrationEvaluation.missingFieldItems || [];
  const isDraft = registrationEvaluation.isDraft;

  // ADM-PROD-UI-002: 포털과 같은 동작 — 누락 항목 배지를 누르면 해당 탭의 입력칸으로 이동한다
  const handleMissingBadgeClick = (item: MissingFieldItem) => {
    setActiveTab(item.tab);
    setTimeout(() => {
      let el: HTMLElement | null = item.targetId ? document.getElementById(item.targetId) : null;
      if (!el && item.inputName) {
        el = (document.getElementsByName(item.inputName)[0] as HTMLElement) || null;
      }
      if (!el) return;

      el.scrollIntoView({ behavior: "smooth", block: "center" });
      const highlight = ["ring-4", "ring-rose-500/70", "border-rose-500"];
      el.classList.add(...highlight);
      const targetEl = el;
      setTimeout(() => targetEl.classList.remove(...highlight), 2500);

      const focusable =
        targetEl instanceof HTMLInputElement || targetEl instanceof HTMLSelectElement || targetEl instanceof HTMLTextAreaElement
          ? targetEl
          : (targetEl.querySelector("input, select, textarea") as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null);
      if (focusable && focusable.type !== "file") focusable.focus();
    }, 80);
  };

  const effectiveBrandId = ovBrandId || product.brand_id;
  const effectiveNameEn = ovNameEn.trim() !== "" ? ovNameEn : product.name_en;
  const effectiveManufactureSku = ovManufactureSku.trim() !== "" ? ovManufactureSku : product.manufacture_sku;
  const effectiveOrigin = ovOrigin.trim() !== "" ? ovOrigin : product.origin;
  const effectivePriceKrwRetail = ovPriceKrwRetail.trim() !== "" ? parseFloat(ovPriceKrwRetail) : (product.price_krw_retail || 0);
  const effectivePriceUsdFob = ovPriceUsdFob.trim() !== "" ? parseFloat(ovPriceUsdFob) : (product.price_usd_fob || 0);
  const effectiveUpc = ovUpc.trim() !== "" ? ovUpc : product.upc;
  const effectiveEan = ovEan.trim() !== "" ? ovEan : product.ean;

  const pkgWidth = ovPackageWidth.trim() !== "" ? parseFloat(ovPackageWidth) : Number(product.package_width || 0);
  const pkgDepth = ovPackageDepth.trim() !== "" ? parseFloat(ovPackageDepth) : Number(product.package_depth || 0);
  const pkgHeight = ovPackageHeight.trim() !== "" ? parseFloat(ovPackageHeight) : Number(product.package_height || 0);
  const pkgWeight = ovPackageWeight.trim() !== "" ? parseFloat(ovPackageWeight) : Number(product.package_weight || 0);

  // 탭별 실시간 필수 항목 누락 여부 연산 (단일 진실 공급원 registrationEvaluation.missingFieldItems 기준 동기화)
  const isBasicTabMissing = missingFieldItems.some((item) => item.tab === "basic");
  const isCategoryTabMissing = missingFieldItems.some((item) => item.tab === "category_attributes");
  const isPriceTabMissing = missingFieldItems.some((item) => item.tab === "price");
  const isLogisticsTabMissing = missingFieldItems.some((item) => item.tab === "logistics");
  const isMediaTabMissing = missingFieldItems.some((item) => item.tab === "media");

  const categoryAttrRef = useRef<CategoryAttributeFormHandle>(null);
  const [isCatAttrDirty, setIsCatAttrDirty] = useState(false);

  const handleCatAttrDirtyChange = useCallback((isDirty: boolean) => {
    setIsCatAttrDirty((prev) => (prev === isDirty ? prev : isDirty));
  }, []);

  // Baseline initial state snapshots for dirty comparison
  const initialBullets = useMemo(() => {
    return overrides.bullet_points && overrides.bullet_points.length > 0
      ? overrides.bullet_points
      : ["", "", "", "", ""];
  }, [overrides.bullet_points]);

  const initialSuppliersStr = useMemo(() => {
    return JSON.stringify([...mappedSupplierIds].sort());
  }, [mappedSupplierIds]);

  const initialMatrixStr = useMemo(() => {
    return JSON.stringify(matrix || {});
  }, [matrix]);

  // Tab dirty checks
  const isBasicDirty = useMemo(() => {
    if (selectionStatus !== savedSelectionStatus) return true;
    if (salesStatus !== (product.sales_status || "PREPARING")) return true;
    if (tradingStatus !== savedTradingStatus) return true;
    if (JSON.stringify([...selectedSupplierIds].sort()) !== initialSuppliersStr) return true;
    if (ovName !== (overrides.name || "")) return true;
    if (ovNameEn !== (overrides.name_en || "")) return true;
    if (ovBrandId !== product.brand_id) return true;
    if (ovCategory !== (overrides.category || "")) return true;
    if (ovVolumeValue !== parsedOverrideVolume.value) return true;
    if (ovVolumeUnit !== parsedOverrideVolume.unit) return true;
    if (ovOrigin !== (overrides.origin || "")) return true;
    if (ovLeadTimeValue !== parsedOverrideLeadTime.value) return true;
    if (ovLeadTimeUnit !== parsedOverrideLeadTime.unit) return true;
    if (ovColor !== (overrides.color || "")) return true;
    if (ovColorMap !== (overrides.color_map || "")) return true;
    if (ovDescription !== (overrides.description || "")) return true;
    if (ovHowToUse !== (overrides.how_to_use || product.how_to_use || "")) return true;
    if (JSON.stringify(ovBullets) !== JSON.stringify(initialBullets)) return true;
    if (ovManufactureSku !== (overrides.manufacture_sku || "")) return true;
    if (ovLetustoSku !== (product.letusto_sku || "")) return true;
    if (ovParentSku !== (overrides.parent_sku || "")) return true;
    if (ovChildSku !== (overrides.child_sku || "")) return true;
    if (skuTypeOverride !== getInitialSkuTypeOverride()) return true;
    if (ovUpc !== (overrides.upc || "")) return true;
    if (ovEan !== (overrides.ean || "")) return true;
    return false;
  }, [
    selectionStatus, savedSelectionStatus,
    salesStatus, product.sales_status,
    tradingStatus, savedTradingStatus,
    selectedSupplierIds, initialSuppliersStr,
    ovName, overrides.name,
    ovNameEn, overrides.name_en,
    ovBrandId, product.brand_id,
    ovCategory, overrides.category,
    ovVolumeValue, parsedOverrideVolume.value,
    ovVolumeUnit, parsedOverrideVolume.unit,
    ovOrigin, overrides.origin,
    ovLeadTimeValue, parsedOverrideLeadTime.value,
    ovLeadTimeUnit, parsedOverrideLeadTime.unit,
    ovColor, overrides.color,
    ovColorMap, overrides.color_map,
    ovDescription, overrides.description,
    ovHowToUse, overrides.how_to_use, product.how_to_use,
    ovBullets, initialBullets,
    ovManufactureSku, overrides.manufacture_sku,
    ovLetustoSku, product.letusto_sku,
    ovParentSku, overrides.parent_sku,
    ovChildSku, overrides.child_sku,
    skuTypeOverride,
    ovUpc, overrides.upc,
    ovEan, overrides.ean,
  ]);

  const isCategoryDirty = isCatAttrDirty;

  const isPriceDirty = useMemo(() => {
    if (ovPriceKrwRetail !== (overrides.price_krw_retail?.toString() || "")) return true;
    if (ovPriceKrwWholesale !== (overrides.price_krw_wholesale?.toString() || "")) return true;
    if (ovPriceUsdFob !== (overrides.price_usd_fob?.toString() || "")) return true;
    if (ovEstimatedRetailPrice !== (overrides.estimated_retail_price?.toString() || "")) return true;
    if (isPriceTiersDirty) return true;
    return false;
  }, [
    ovPriceKrwRetail, overrides.price_krw_retail,
    ovPriceKrwWholesale, overrides.price_krw_wholesale,
    ovPriceUsdFob, overrides.price_usd_fob,
    ovEstimatedRetailPrice, overrides.estimated_retail_price,
    isPriceTiersDirty,
  ]);

  const isLogisticsDirty = useMemo(() => {
    if (ovItemWidth !== initEffItemWidth) return true;
    if (ovItemDepth !== initEffItemDepth) return true;
    if (ovItemHeight !== initEffItemHeight) return true;
    if (ovItemWeight !== initEffItemWeight) return true;
    if (ovPackageWidth !== initEffPkgWidth) return true;
    if (ovPackageDepth !== initEffPkgDepth) return true;
    if (ovPackageHeight !== initEffPkgHeight) return true;
    if (ovPackageWeight !== initEffPkgWeight) return true;
    if (ovCartonPackQty !== initEffCartonPackQty) return true;
    if (ovCartonWidth !== initEffCartonWidth) return true;
    if (ovCartonDepth !== initEffCartonDepth) return true;
    if (ovCartonHeight !== initEffCartonHeight) return true;
    if (ovCartonWeight !== initEffCartonWeight) return true;
    if (ovCartonCbm !== initEffCartonCbm) return true;
    if (ovPaletteCartonQty !== initEffPaletteCartonQty) return true;
    if (ovPaletteWidth !== initEffPaletteWidth) return true;
    if (ovPaletteDepth !== initEffPaletteDepth) return true;
    if (ovPaletteHeight !== initEffPaletteHeight) return true;
    if (ovPaletteWeight !== initEffPaletteWeight) return true;
    if (ovC20Qty !== initEffC20Qty) return true;
    if (ovC20Weight !== initEffC20Weight) return true;
    if (ovC20Cbm !== initEffC20Cbm) return true;
    if (ovC40Qty !== initEffC40Qty) return true;
    if (ovC40Weight !== initEffC40Weight) return true;
    if (ovC40Cbm !== initEffC40Cbm) return true;
    if (ovC40hqQty !== initEffC40hqQty) return true;
    if (ovC40hqWeight !== initEffC40hqWeight) return true;
    if (ovC40hqCbm !== initEffC40hqCbm) return true;
    return false;
  }, [
    ovItemWidth, initEffItemWidth,
    ovItemDepth, initEffItemDepth,
    ovItemHeight, initEffItemHeight,
    ovItemWeight, initEffItemWeight,
    ovPackageWidth, initEffPkgWidth,
    ovPackageDepth, initEffPkgDepth,
    ovPackageHeight, initEffPkgHeight,
    ovPackageWeight, initEffPkgWeight,
    ovCartonPackQty, initEffCartonPackQty,
    ovCartonWidth, initEffCartonWidth,
    ovCartonDepth, initEffCartonDepth,
    ovCartonHeight, initEffCartonHeight,
    ovCartonWeight, initEffCartonWeight,
    ovCartonCbm, initEffCartonCbm,
    ovPaletteCartonQty, initEffPaletteCartonQty,
    ovPaletteWidth, initEffPaletteWidth,
    ovPaletteDepth, initEffPaletteDepth,
    ovPaletteHeight, initEffPaletteHeight,
    ovPaletteWeight, initEffPaletteWeight,
    ovC20Qty, initEffC20Qty,
    ovC20Weight, initEffC20Weight,
    ovC20Cbm, initEffC20Cbm,
    ovC40Qty, initEffC40Qty,
    ovC40Weight, initEffC40Weight,
    ovC40Cbm, initEffC40Cbm,
    ovC40hqQty, initEffC40hqQty,
    ovC40hqWeight, initEffC40hqWeight,
    ovC40hqCbm, initEffC40hqCbm,
  ]);

  const isCurationDirty = useMemo(() => {
    if (curationStatus !== (curation.status || "NOT_REVIEWED")) return true;
    if (ovCurator !== (curation.curator || "")) return true;
    if (ovNextReviewDate !== (curation.next_review_date || get90DaysLater(curation.last_review_date || getEasternTodayString()))) return true;
    if (curationRole !== (curation.role || "SUPPORT")) return true;
    if (ovLandedCost !== ((curation as any).landed_cost?.toString() || "")) return true;
    if (ovWholesalePrice !== ((curation as any).wholesale_price?.toString() || "")) return true;
    if (ovSuggestRetailPrice !== ((curation as any).suggest_retail_price?.toString() || "")) return true;
    if (ovMapPrice !== ((curation as any).map_price?.toString() || "")) return true;
    if (JSON.stringify(ovMatrix) !== initialMatrixStr) return true;
    return false;
  }, [
    curationStatus, curation.status,
    ovCurator, curation.curator,
    ovNextReviewDate, curation.next_review_date, curation.last_review_date,
    curationRole, curation.role,
    ovLandedCost, (curation as any).landed_cost,
    ovWholesalePrice, (curation as any).wholesale_price,
    ovSuggestRetailPrice, (curation as any).suggest_retail_price,
    ovMapPrice, (curation as any).map_price,
    ovMatrix, initialMatrixStr,
  ]);

  const isMediaDirty = pendingImages.length > 0;
  const isAnyDirty = isBasicDirty || isCategoryDirty || isPriceDirty || isLogisticsDirty || isCurationDirty || isMediaDirty || isFacilityDirty;

  const handleSave = async (): Promise<{ success: boolean; error?: string }> => {
    setStatusMessage(null);
    try {
      // 1. Auto-upload valid pending images if any
      const validPending = pendingImages.filter((p) => !p.error);
      if (validPending.length > 0) {
        const formData = new FormData();
        validPending.forEach((item) => {
          formData.append("images", item.file);
        });
        const uploadRes = await adminAddProductImages(product.id, await stageLargeFiles(formData));
        if (uploadRes.results && uploadRes.results.length > 0) {
          const succeededNames = new Set(uploadRes.results.filter((r) => r.success).map((r) => r.fileName));
          pendingImages.forEach((item) => {
            if (succeededNames.has(item.file.name)) {
              URL.revokeObjectURL(item.previewUrl);
            }
          });
          setPendingImages((prev) => prev.filter((item) => !succeededNames.has(item.file.name)));
        } else if (uploadRes.success) {
          validPending.forEach((item) => URL.revokeObjectURL(item.previewUrl));
          setPendingImages((prev) => prev.filter((item) => item.error));
        }
      }

      // 2. Save Category & Attributes if mounted
      if (categoryAttrRef.current) {
        const catRes = await categoryAttrRef.current.save();
        if (!catRes.success) {
          setStatusMessage({
            type: "error",
            text: catRes.error || "카테고리 및 속성 저장 중 오류가 발생했습니다.",
          });
          return { success: false, error: catRes.error };
        }
      }

      const payload: Record<string, any> = {};

      // Parse helper
      const addString = (key: string, val: string) => {
        if (val.trim() !== "") payload[key] = val.trim();
        else payload[key] = null; // Clear override
      };
      const addNum = (key: string, val: string) => {
        if (val.trim() !== "") payload[key] = parseFloat(val);
        else payload[key] = null; // Clear override
      };

      payload.selection_status = selectionStatus;
      payload.sales_status = salesStatus;
      payload.trading_status = tradingStatus;

      addString("name", ovName);
      addString("name_en", ovNameEn);
      payload.brand_id = ovBrandId;
      addString("category", ovCategory);
      if (ovVolumeValue.trim() !== "") {
        payload["volume"] = formatVolume(ovVolumeValue, ovVolumeUnit);
      } else {
        payload["volume"] = null;
      }
      addString("origin", ovOrigin);
      if (ovLeadTimeValue.trim() !== "") {
        payload["lead_time"] = `${ovLeadTimeValue.trim()} ${ovLeadTimeUnit}`;
      } else {
        payload["lead_time"] = null;
      }
      addString("color", ovColor);
      addString("color_map", ovColorMap);
      addString("description", ovDescription);
      addString("how_to_use", ovHowToUse);

      // Filter and clean bullet points
      const cleanedBullets = ovBullets.map((b) => b.trim()).filter((b) => b !== "");
      if (cleanedBullets.length > 0) payload["bullet_points"] = cleanedBullets;
      else payload["bullet_points"] = null;

      addString("manufacture_sku", trimSkuSeparators(ovManufactureSku));
      addString("letusto_sku", trimSkuSeparators(ovLetustoSku));
      addString("parent_sku", ovParentSku);
      addString("child_sku", ovChildSku);
      addString("upc", ovUpc);
      addString("ean", ovEan);

      addNum("price_krw_retail", ovPriceKrwRetail);
      addNum("price_krw_wholesale", ovPriceKrwWholesale);
      addNum("price_usd_fob", ovPriceUsdFob);
      addNum("estimated_retail_price", ovEstimatedRetailPrice);

      // Save canonical tiered supply prices
      const validTiers = priceTiers
        .map((t) => ({
          qty: Number(t.qty || 0),
          price: Number(t.price || 0),
        }))
        .filter((t) => t.qty > 0 && t.price >= 0)
        .sort((a, b) => a.qty - b.qty);

      // Deduplicate MOQ preserving the last specified price
      const uniqueMap = new Map<number, number>();
      validTiers.forEach((t) => uniqueMap.set(t.qty, t.price));
      const sortedUniqueTiers = Array.from(uniqueMap.entries())
        .map(([qty, price]) => ({ qty, price }))
        .sort((a, b) => a.qty - b.qty);

      payload["canonical_price_tiers"] = sortedUniqueTiers;
      payload["price_tiers"] = sortedUniqueTiers;

      // KSN-LC-001-R3: Save only genuine overrides (never overwrite master data or create redundant overrides)
      payload["item_width"] = resolveOverridePayloadNumber(ovItemWidth, product.item_width);
      payload["item_depth"] = resolveOverridePayloadNumber(ovItemDepth, product.item_depth);
      payload["item_height"] = resolveOverridePayloadNumber(ovItemHeight, product.item_height);
      payload["item_weight"] = resolveOverridePayloadNumber(ovItemWeight, product.item_weight);

      payload["package_width"] = resolveOverridePayloadNumber(ovPackageWidth, product.package_width);
      payload["package_depth"] = resolveOverridePayloadNumber(ovPackageDepth, product.package_depth);
      payload["package_height"] = resolveOverridePayloadNumber(ovPackageHeight, product.package_height);
      payload["package_weight"] = resolveOverridePayloadNumber(ovPackageWeight, product.package_weight);

      payload["carton_pack_qty"] = resolveOverridePayloadNumber(ovCartonPackQty, product.carton_pack_qty);
      payload["carton_width"] = resolveOverridePayloadNumber(ovCartonWidth, product.carton_width);
      payload["carton_depth"] = resolveOverridePayloadNumber(ovCartonDepth, product.carton_depth);
      payload["carton_height"] = resolveOverridePayloadNumber(ovCartonHeight, product.carton_height);
      payload["carton_weight"] = resolveOverridePayloadNumber(ovCartonWeight, product.carton_weight);

      // KSN-LC-001-R2/R3: Always persist dimension-consistent CBM without fabricating values on incomplete dimensions
      const effCartonW = ovCartonWidth.trim() !== "" ? parseFloat(ovCartonWidth) : Number(product.carton_width);
      const effCartonD = ovCartonDepth.trim() !== "" ? parseFloat(ovCartonDepth) : Number(product.carton_depth);
      const effCartonH = ovCartonHeight.trim() !== "" ? parseFloat(ovCartonHeight) : Number(product.carton_height);
      const derivedCbmOnSave = computeCartonCbmFromDimensions(
        Number.isFinite(effCartonW) ? effCartonW : null,
        Number.isFinite(effCartonD) ? effCartonD : null,
        Number.isFinite(effCartonH) ? effCartonH : null
      );
      if (derivedCbmOnSave !== null) {
        payload["carton_cbm"] = resolveOverridePayloadNumber(derivedCbmOnSave.toFixed(6), product.carton_cbm);
      } else {
        payload["carton_cbm"] = resolveOverridePayloadNumber(ovCartonCbm, product.carton_cbm);
      }

      payload["palette_carton_qty"] = resolveOverridePayloadNumber(ovPaletteCartonQty, product.palette_carton_qty);
      payload["palette_width"] = resolveOverridePayloadNumber(ovPaletteWidth, product.palette_width);
      payload["palette_depth"] = resolveOverridePayloadNumber(ovPaletteDepth, product.palette_depth);
      payload["palette_height"] = resolveOverridePayloadNumber(ovPaletteHeight, product.palette_height);
      payload["palette_weight"] = resolveOverridePayloadNumber(ovPaletteWeight, product.palette_weight);

      payload["container_20ft_qty"] = resolveOverridePayloadNumber(ovC20Qty, product.container_20ft_qty);
      payload["container_20ft_weight"] = resolveOverridePayloadNumber(ovC20Weight, product.container_20ft_weight);
      payload["container_20ft_cbm"] = resolveOverridePayloadNumber(ovC20Cbm, product.container_20ft_cbm);

      payload["container_40ft_qty"] = resolveOverridePayloadNumber(ovC40Qty, (product.price_additional_info as any)?.container_40ft_qty);
      payload["container_40ft_weight"] = resolveOverridePayloadNumber(ovC40Weight, (product.price_additional_info as any)?.container_40ft_weight);
      payload["container_40ft_cbm"] = resolveOverridePayloadNumber(ovC40Cbm, (product.price_additional_info as any)?.container_40ft_cbm);

      payload["container_40fthc_qty"] = resolveOverridePayloadNumber(ovC40hqQty, product.container_40fthc_qty);
      payload["container_40fthc_weight"] = resolveOverridePayloadNumber(ovC40hqWeight, product.container_40fthc_weight);
      payload["container_40fthc_cbm"] = resolveOverridePayloadNumber(ovC40hqCbm, product.container_40fthc_cbm);

      await adminUpdateProductOverrides(product.id, payload);
      await updateProductSuppliers(product.id, selectedSupplierIds);
      await adminUpdateProductCuration(
        product.id,
        {
          status: curationStatus,
          curator: ovCurator,
          last_review_date: ovLastReviewDate || null,
          next_review_date: ovNextReviewDate || null,
          role: curationRole,
          landed_cost: ovLandedCost.trim() !== "" ? parseFloat(ovLandedCost) : null,
          wholesale_price: ovWholesalePrice.trim() !== "" ? parseFloat(ovWholesalePrice) : null,
          suggest_retail_price: ovSuggestRetailPrice.trim() !== "" ? parseFloat(ovSuggestRetailPrice) : null,
          map_price: ovMapPrice.trim() !== "" ? parseFloat(ovMapPrice) : null,
        },
        ovMatrix
      );

      // KSN-CMP-004: Save product manufacturing facilities if modified and feature gate is active
      if (isFacilityDirty && isComplianceV1Enabled()) {
        const facRes = await setProductManufacturingFacilitiesAction(product.id, {
          primaryFacilityId,
          additionalFacilityIds,
        });
        if (!facRes.ok) {
          setStatusMessage({ type: "error", text: facRes.error || "제조시설 정보 저장 실패" });
          return { success: false, error: facRes.error };
        }
        setIsFacilityDirty(false);
      }

      setSavedSelectionStatus(selectionStatus);
      setSavedTradingStatus(tradingStatus);
      setStatusMessage({ type: "success", text: "어드민 변경사항이 성공적으로 저장되었습니다." });
      // Decouple RSC refresh from save spinner so spinner ends immediately on save completion
      startTransition(() => {
        router.refresh();
      });
      return { success: true };
    } catch (err: any) {
      const msg = err?.message || "저장 중 오류가 발생했습니다. 입력값은 유지되니 다시 시도해 주세요.";
      setStatusMessage({ type: "error", text: msg });
      return { success: false, error: msg };
    }
  };

  const handleSaveClick = async () => {
    if (isSavingRef.current) return;
    isSavingRef.current = true;
    setIsSaving(true);
    try {
      await handleSave();
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleSaveForNavigationGuard = useCallback(async (): Promise<{
    success: boolean;
    error?: string;
  }> => {
    if (isEvaluationDirty && evaluationTabRef.current) {
      const evalRes = await evaluationTabRef.current.saveDraft();
      if (!evalRes.success) {
        return evalRes;
      }
    }
    if (isAnyDirty) {
      const prodRes = await handleSave();
      if (!prodRes.success) {
        return prodRes;
      }
    }
    return { success: true };
  }, [isEvaluationDirty, isAnyDirty, handleSave]);

  const handleDiscardForNavigationGuard = useCallback(() => {
    if (isEvaluationDirty && evaluationTabRef.current) {
      evaluationTabRef.current.discardChanges();
    }
  }, [isEvaluationDirty]);

  const { guardModalNode, confirmNavigation } = useUnsavedChangesGuard({
    isDirty: isAnyDirty || isEvaluationDirty,
    onSave: handleSaveForNavigationGuard,
    onDiscard: handleDiscardForNavigationGuard,
    interceptLinks: true,
    interceptBackForward: true,
    modalTitle: "저장되지 않은 변경사항이 있습니다.",
    modalDescription: "저장되지 않은 변경사항이 있습니다. 저장한 후 이동하시겠습니까?",
    saveButtonLabel: "저장 후 이동",
    discardButtonLabel: "저장하지 않고 이동",
    cancelButtonLabel: "취소",
  });

  const handleTabSwitch = useCallback(
    (
      nextTab:
        | "basic"
        | "category_attributes"
        | "price"
        | "logistics"
        | "media"
        | "certs"
        | "curation"
        | "evaluation"
        | "history"
    ) => {
      if (nextTab === activeTab) return;
      if (activeTab === "evaluation" && isEvaluationDirty) {
        confirmNavigation(() => setActiveTab(nextTab));
        return;
      }
      setActiveTab(nextTab);
    },
    [activeTab, isEvaluationDirty, confirmNavigation]
  );

  return (
    <div className="space-y-6 w-full max-w-7xl pb-12">
      {guardModalNode}

      {/* Back button and breadcrumb (Sticky float header) */}
      <div className="sticky top-0 z-30 bg-zinc-50/90 dark:bg-zinc-950/90 backdrop-blur-md py-4 border-b border-zinc-200/50 dark:border-zinc-800/50 flex items-center justify-between transition-colors mb-2">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => confirmNavigation("/admin/products")}
            className="text-xs font-bold text-zinc-550 hover:underline flex items-center gap-1 dark:text-zinc-400 cursor-pointer bg-transparent border-none p-0"
          >
            ← 전체 제품 목록으로 돌아가기
          </button>
          {isAnyDirty && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border border-amber-200 dark:border-amber-800/80">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
              <span>저장되지 않은 변경사항이 있습니다.</span>
            </span>
          )}
        </div>
        <div className="flex gap-2 items-center">
          {/* ADM-PROD-001: Soft Delete & Restore Buttons */}
          {product.deleted_at ? (
            <button
              type="button"
              onClick={handleRestoreProduct}
              disabled={restorePending}
              className="rounded bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50 transition-colors shadow-sm cursor-pointer"
            >
              {restorePending ? "복구 중..." : "🔄 상품 복구 (Restore)"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setIsDeleteModalOpen(true)}
              className="rounded bg-rose-600 hover:bg-rose-700 px-3.5 py-2 text-xs font-bold text-white transition-colors shadow-sm cursor-pointer"
            >
              🗑️ 상품 삭제
            </button>
          )}

          <button
            onClick={handleSaveClick}
            disabled={isSaving}
            className="rounded bg-zinc-950 px-4 py-2 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-100 transition-colors shadow-md cursor-pointer"
          >
            {isSaving ? "저장 중..." : "변경사항 저장"}
          </button>
        </div>
      </div>

      {/* Main product summary card */}
      <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 flex flex-col sm:flex-row gap-6 items-start justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2 items-center text-xs text-zinc-500 dark:text-zinc-400 font-medium">
            <span>브랜드: <Link href={`/admin/brands?search=${encodeURIComponent(brandName)}`} className="text-zinc-700 dark:text-zinc-300 font-bold hover:underline hover:text-zinc-950 dark:hover:text-white transition-colors">{brandName}</Link></span>
            <span className="opacity-40">•</span>
            <span>Letusto SKU: <strong className="text-indigo-650 dark:text-indigo-400 font-mono font-bold">{ovLetustoSku || product.letusto_sku || "지정 대기 중"}</strong></span>
            <span className="opacity-40">•</span>
            <span>브랜드 SKU: <strong className="text-zinc-700 dark:text-zinc-300 font-mono font-bold">{ovManufactureSku || product.manufacture_sku || "-"}</strong></span>
            <span className="opacity-40">•</span>
            <span>제조사: <Link href={`/admin/companies/${product.company_id}`} className="text-zinc-700 dark:text-zinc-300 font-bold hover:underline hover:text-zinc-950 dark:hover:text-white transition-colors">{companyName}</Link></span>
            <span className="opacity-40">•</span>
            {(() => {
              const percent = categoryCompletion?.completionPercent ?? initialCategoryCompletion?.completionPercent ?? 0;
              const is100 = percent === 100;
              const isHalf = percent >= 50;
              return (
                <span
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold border whitespace-nowrap font-mono ${
                    is100
                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/20 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/50"
                      : isHalf
                      ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/20 dark:text-indigo-400 border-indigo-200 dark:border-indigo-900/50"
                      : "bg-amber-50 text-amber-700 dark:bg-amber-950/20 dark:text-amber-400 border-amber-200 dark:border-amber-900/50"
                  }`}
                  title="카테고리 필수/권장 속성 입력 완성도"
                >
                  <span>속성 완성도</span>
                  <span>{percent}%</span>
                </span>
              );
            })()}
          </div>
          <h1 className="text-xl font-bold text-zinc-900 dark:text-white">
            {ovNameEn || product.name_en || ovName || product.name}
            {(ovNameEn || ovName) && (
              <span className="ml-2 inline-block rounded bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 px-2 py-0.5 text-[10px] font-bold border border-indigo-100 dark:border-indigo-900">
                어드민 명칭 적용됨
              </span>
            )}
          </h1>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            포털에서 입력한 모든 정보들을 검토하고 어드민 측에서 필요 시 커스텀 오버라이드 값을 씌울 수 있습니다.
          </p>
        </div>
        <div className="flex gap-2 items-center">
          {imageUrls[0] ? (
            <div className="relative group">
              <img
                src={imageUrls[0]}
                alt={ovNameEn || product.name_en || ovName || product.name}
                className="h-20 w-20 object-cover rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-md ring-4 ring-zinc-50 dark:ring-zinc-800/30 transition-transform duration-300 hover:scale-105"
              />
            </div>
          ) : (
            <div className="h-20 w-20 rounded-xl bg-zinc-50 dark:bg-zinc-950 flex flex-col items-center justify-center border border-dashed border-zinc-200 dark:border-zinc-800 text-zinc-400 dark:text-zinc-500 shadow-inner">
              <span className="text-[20px] mb-1">🖼️</span>
              <span className="text-[9px] font-bold uppercase tracking-wider">No Image</span>
            </div>
          )}
        </div>
      </div>

      {isDraft && (
        <div className="rounded-xl border border-amber-250 bg-amber-50/55 p-5 shadow-sm dark:border-amber-900/50 dark:bg-amber-950/20 text-xs space-y-2">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-bold">
            <span>⚠️ 정보 보완 필요 (Draft 상태)</span>
            <span className="text-[10px] font-normal px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300">
              미입력 항목 {missingFields.length}개
            </span>
          </div>
          <p className="text-[11px] text-zinc-550 dark:text-zinc-400">
            브랜드사(제조사) 또는 어드민 관리자가 아래 필수 항목들을 보완 완료해야만 최종 'Complete (등록 완료)' 상태로 전환할 수 있습니다:
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            {missingFieldItems.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => handleMissingBadgeClick(item)}
                title="클릭하면 해당 입력 항목으로 이동합니다"
                className="inline-flex items-center rounded-md bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-700 ring-1 ring-inset ring-amber-600/10 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-450 dark:ring-amber-900/30 dark:hover:bg-amber-900/40 cursor-pointer transition-colors"
              >
                • {item.section}: {item.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {statusMessage && (
        <div className={`p-3.5 rounded-lg border text-xs font-semibold ${
          statusMessage.type === "success"
            ? "bg-emerald-50 border-emerald-250 text-emerald-800 dark:bg-emerald-950/20 dark:border-emerald-900 dark:text-emerald-300"
            : "bg-red-50 border-red-250 text-red-800 dark:bg-red-950/20 dark:border-red-900 dark:text-red-300"
        }`}>
          {statusMessage.text}
        </div>
      )}

      {/* Tabs list */}
      <div className="flex overflow-x-auto border-b border-zinc-200 dark:border-zinc-800">
        <button
          onClick={() => handleTabSwitch("basic")}
          data-testid="product-detail-tab-basic"
          className={`px-4 py-2.5 text-xs font-bold transition-all border-b-2 -mb-[2px] cursor-pointer ${
            activeTab === "basic"
              ? "border-zinc-950 text-zinc-955 dark:border-white dark:text-white"
              : "border-transparent text-zinc-400 hover:text-zinc-650"
          }`}
        >
          <span className="flex items-center gap-1.5">
            기본 정보
            {isBasicDirty && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-sm" title="저장되지 않은 변경사항" />
            )}
            {isBasicTabMissing && (
              <span className="w-2 h-2 rounded-full bg-rose-500 dark:bg-rose-400 animate-pulse shadow-sm border border-rose-300 dark:border-rose-600" title="필수 항목 누락" />
            )}
          </span>
        </button>
        <button
          onClick={() => handleTabSwitch("category_attributes")}
          className={`px-4 py-2.5 text-xs font-bold transition-all border-b-2 -mb-[2px] cursor-pointer ${
            activeTab === "category_attributes"
              ? "border-zinc-950 text-zinc-955 dark:border-white dark:text-white"
              : "border-transparent text-zinc-400 hover:text-zinc-650"
          }`}
        >
          <span className="flex items-center gap-1.5">
            카테고리 & 속성
            {isCategoryDirty && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-sm" title="저장되지 않은 변경사항" />
            )}
            {isCategoryTabMissing && (
              <span className="w-2 h-2 rounded-full bg-rose-500 dark:bg-rose-400 animate-pulse shadow-sm border border-rose-300 dark:border-rose-600" title="필수 항목 누락" />
            )}
          </span>
        </button>
        <button
          onClick={() => handleTabSwitch("logistics")}
          className={`px-4 py-2.5 text-xs font-bold transition-all border-b-2 -mb-[2px] cursor-pointer ${
            activeTab === "logistics"
              ? "border-zinc-950 text-zinc-955 dark:border-white dark:text-white"
              : "border-transparent text-zinc-400 hover:text-zinc-650"
          }`}
        >
          <span className="flex items-center gap-1.5">
            로지스틱스
            {isLogisticsDirty && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-sm" title="저장되지 않은 변경사항" />
            )}
            {isLogisticsTabMissing && (
              <span className="w-2 h-2 rounded-full bg-rose-500 dark:bg-rose-400 animate-pulse shadow-sm border border-rose-300 dark:border-rose-600" title="필수 항목 누락" />
            )}
          </span>
        </button>
        <button
          onClick={() => handleTabSwitch("price")}
          className={`px-4 py-2.5 text-xs font-bold transition-all border-b-2 -mb-[2px] cursor-pointer ${
            activeTab === "price"
              ? "border-zinc-950 text-zinc-955 dark:border-white dark:text-white"
              : "border-transparent text-zinc-400 hover:text-zinc-650"
          }`}
        >
          <span className="flex items-center gap-1.5">
            가격 정보
            {isPriceDirty && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-sm" title="저장되지 않은 변경사항" />
            )}
            {isPriceTabMissing && (
              <span className="w-2 h-2 rounded-full bg-rose-500 dark:bg-rose-400 animate-pulse shadow-sm border border-rose-300 dark:border-rose-600" title="필수 항목 누락" />
            )}
          </span>
        </button>
        <button
          onClick={() => handleTabSwitch("media")}
          className={`px-4 py-2.5 text-xs font-bold transition-all border-b-2 -mb-[2px] cursor-pointer ${
            activeTab === "media"
              ? "border-zinc-950 text-zinc-955 dark:border-white dark:text-white"
              : "border-transparent text-zinc-400 hover:text-zinc-650"
          }`}
        >
          <span className="flex items-center gap-1.5">
            미디어 (이미지/비디오)
            {isMediaTabMissing && (
              <span className="w-2 h-2 rounded-full bg-rose-500 dark:bg-rose-400 animate-pulse shadow-sm border border-rose-300 dark:border-rose-600" title="필수 항목 누락" />
            )}
          </span>
        </button>
        <button
          onClick={() => handleTabSwitch("certs")}
          className={`px-4 py-2.5 text-xs font-bold transition-all border-b-2 -mb-[2px] cursor-pointer ${
            activeTab === "certs"
              ? "border-zinc-950 text-zinc-955 dark:border-white dark:text-white"
              : "border-transparent text-zinc-400 hover:text-zinc-650"
          }`}
        >
          {isComplianceV1Enabled() ? "규제 및 인허가" : "인허가 & 보증서"}
        </button>
        <button
          onClick={() => handleTabSwitch("curation")}
          className={`px-4 py-2.5 text-xs font-bold transition-all border-b-2 -mb-[2px] cursor-pointer whitespace-nowrap ${
            activeTab === "curation"
              ? "border-zinc-950 text-zinc-955 dark:border-white dark:text-white"
              : "border-transparent text-zinc-400 hover:text-zinc-650"
          }`}
        >
          <span className="flex items-center gap-1.5">
            큐레이션 (Curation)
            {isCurationDirty && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-sm" title="저장되지 않은 변경사항" />
            )}
          </span>
        </button>
        <button
          onClick={() => handleTabSwitch("evaluation")}
          data-testid="product-detail-tab-evaluation"
          className={`px-4 py-2.5 text-xs font-bold transition-all border-b-2 -mb-[2px] cursor-pointer whitespace-nowrap ${
            activeTab === "evaluation"
              ? "border-zinc-950 text-zinc-955 dark:border-white dark:text-white"
              : "border-transparent text-zinc-400 hover:text-zinc-650"
          }`}
        >
          <span className="flex items-center gap-1.5">
            평가 (Evaluation)
            {isEvaluationDirty && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-sm" title="저장되지 않은 평가 변경사항" />
            )}
          </span>
        </button>
        <button
          onClick={() => handleTabSwitch("history")}
          className={`px-4 py-2.5 text-xs font-bold transition-all border-b-2 -mb-[2px] cursor-pointer ${
            activeTab === "history"
              ? "border-zinc-950 text-zinc-955 dark:border-white dark:text-white"
              : "border-transparent text-zinc-400 hover:text-zinc-650"
          }`}
        >
          <span className="flex items-center gap-1.5">
            📜 변경 이력
            {changeLogs.length > 0 && (
              <span className="rounded-full bg-zinc-200 dark:bg-zinc-800 px-1.5 py-0.2 text-[10px] font-bold text-zinc-700 dark:text-zinc-300">
                {changeLogs.length}
              </span>
            )}
          </span>
        </button>
      </div>

      {/* Tabs Panels Container */}
      <div className="space-y-6">
        {/* Basic & SKU Tab */}
        {activeTab === "basic" && (
          <div className="space-y-6">
            {/* 제품 관리 상태 설정 (선정 및 거래 운영 상태) */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <h3 className="text-xs font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-wider border-b border-zinc-100 pb-2 dark:border-zinc-800">
                제품 관리 상태 설정 (선정 및 거래 운영 상태)
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* 제품 선정 상태 */}
                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-400">제품 선정 상태</label>
                  <select
                    data-testid="basic-selection-status-select"
                    value={selectionStatus}
                    onChange={(e) => handleSelectionStatusChange(e.target.value)}
                    className="w-full rounded border border-zinc-200 p-2.5 text-xs text-zinc-900 bg-white dark:border-zinc-850 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none font-bold"
                  >
                    <option value="UNREVIEWED">미검토</option>
                    <option value="UNDER_REVIEW">검토 중</option>
                    <option value="INFO_REQUESTED">정보 요청</option>
                    <option value="SELECTED">선정</option>
                    <option value="NOT_SELECTED">미선정</option>
                  </select>
                  <p className="text-[10px] text-zinc-400">최초 등록 제품의 기본값은 '미검토'입니다.</p>
                </div>

                {/* 운영 상태 (Trading Product) */}
                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-455">운영 상태 (Operational Status)</label>
                  <select
                    data-testid="basic-trading-status-select"
                    value={tradingStatus}
                    onChange={(e) => setTradingStatus(e.target.value)}
                    className="w-full rounded border border-zinc-200 p-2.5 text-xs text-zinc-900 bg-white dark:border-zinc-850 dark:bg-zinc-955 dark:text-white focus:border-zinc-950 outline-none font-bold"
                  >
                    <option value="active">운영 중 (Active)</option>
                    <option value="inactive">운영 중지 (Inactive)</option>
                    <option value="historical">운영 종료 (Historical)</option>
                  </select>
                  <p className="text-[10px] text-zinc-455 dark:text-zinc-500">
                    실제 Letusto/K SELECT의 구매, 입고, 재고, 판매 운영 대상 여부를 관리합니다.
                  </p>
                </div>
              </div>
            </div>

            {/* 발주 대상 공급사 매핑 (Order Suppliers Mapping) */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <h3 className="text-xs font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-wider border-b border-zinc-100 pb-2 dark:border-zinc-800">
                발주 대상 공급사 매핑 (Order Suppliers Mapping)
              </h3>
              <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-1">
                이 상품을 발주할 수 있는 공급사(Supplier)들을 지정합니다. 체크된 공급사의 발주서(Purchase Order) 생성 시에만 본 제품이 노출됩니다.
              </p>
              {activeSuppliers.length === 0 ? (
                <div className="text-xs text-zinc-400 dark:text-zinc-500 italic">
                  등록된 활성 공급사(Supplier)가 없습니다. 공급사 프로필을 활성화해 주세요.
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 text-xs">
                  {activeSuppliers.map((sup: any) => {
                    const isChecked = selectedSupplierIds.includes(sup.id);
                    return (
                      <label
                        key={sup.id}
                        className={`flex items-center gap-2 p-2.5 rounded-lg border cursor-pointer transition-all ${
                          isChecked
                            ? "bg-zinc-950 text-white border-zinc-950 dark:bg-white dark:text-zinc-950 dark:border-white font-bold"
                            : "bg-zinc-50 border-zinc-200 text-zinc-750 hover:bg-zinc-100 dark:bg-zinc-955 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedSupplierIds([...selectedSupplierIds, sup.id]);
                            } else {
                              setSelectedSupplierIds(selectedSupplierIds.filter((id) => id !== sup.id));
                            }
                          }}
                          className="accent-indigo-650 rounded border-zinc-300"
                        />
                        <span className="truncate">{sup.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <h3 className="text-xs font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-wider border-b border-zinc-100 pb-2 dark:border-zinc-800">
                제품 기본 정보 비교 및 오버라이드
              </h3>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Manufacture SKU */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">
                    브랜드 SKU <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850 font-mono">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase font-sans">포털 원본</span>
                      {product.manufacture_sku || "-"}
                    </div>
                    <input
                      type="text"
                      id="manufactureSku-field" value={ovManufactureSku}
                      onChange={(e) => setOvManufactureSku(sanitizeSku(e.target.value))}
                      onBlur={(e) => setOvManufactureSku(trimSkuSeparators(e.target.value))}
                      placeholder="브랜드 SKU 오버라이드..."
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none font-mono"
                    />
                  </div>
                  <p className="text-[9px] text-zinc-400 dark:text-zinc-500 leading-normal">
                    ※ 대문자, 숫자, -, _만 허용 (소문자 자동 변환, 공백/특수문자 제한)
                  </p>
                </div>

                {/* Letusto SKU */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">Letusto SKU</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-955/40 dark:border-zinc-850 font-mono">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase font-sans">포털 원본</span>
                      {product.letusto_sku || <span className="text-zinc-400 italic font-sans font-normal">지정 대기 중</span>}
                    </div>
                    <input
                      type="text"
                      value={ovLetustoSku}
                      onChange={(e) => setOvLetustoSku(sanitizeSku(e.target.value))}
                      onBlur={(e) => setOvLetustoSku(trimSkuSeparators(e.target.value))}
                      placeholder="Letusto SKU 오버라이드..."
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none font-mono"
                    />
                  </div>
                  <p className="text-[9px] text-zinc-400 dark:text-zinc-550 leading-normal">
                    ※ 대문자, 숫자, -, _만 허용 (소문자 자동 변환, 공백/특수문자 제한)
                  </p>
                </div>

                {/* Product Name (EN) */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">
                    제품명 (영문) <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.name_en || "-"}
                    </div>
                    <input
                      type="text"
                      id="nameEn-field" value={ovNameEn}
                      onChange={(e) => setOvNameEn(e.target.value)}
                      placeholder="English Product Name"
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>
                </div>

                {/* Product Name (KR) */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">제품명 (한글)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.name || "-"}
                    </div>
                    <input
                      type="text"
                      value={ovName}
                      onChange={(e) => setOvName(e.target.value)}
                      placeholder="한글 제품명"
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>
                </div>

                {/* Brand */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">
                    브랜드 <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {brandName}
                    </div>
                    <select
                      id="brandId-field" value={ovBrandId}
                      onChange={(e) => setOvBrandId(e.target.value)}
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    >
                      {(() => {
                        const hasCurrentBrand = brands.some((b) => b.id === product.brand_id);
                        const selectableBrands = hasCurrentBrand
                          ? brands
                          : [{ id: product.brand_id, name: brandName }, ...brands];
                        return selectableBrands.map((b) => (
                          <option key={b.id} value={b.id}>{b.name}</option>
                        ));
                      })()}
                    </select>
                  </div>
                </div>

                {/* Category */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">
                    카테고리 <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {PRODUCT_CATEGORY_LABEL[product.category as ProductCategory] || product.category}
                    </div>
                    <select
                      value={ovCategory}
                      onChange={(e) => setOvCategory(e.target.value)}
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    >
                      <option value="">-- 오버라이드 안 함 --</option>
                      {Object.entries(PRODUCT_CATEGORY_LABEL).map(([val, label]) => (
                        <option key={val} value={val}>{label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Volume */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">규격/용량 (Volume)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.volume || "-"}
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        inputMode={ovVolumeUnit === "Other" ? "text" : "decimal"}
                        value={ovVolumeValue}
                        onChange={(e) => setOvVolumeValue(e.target.value)}
                        placeholder={ovVolumeUnit === "Other" ? "직접 입력 (예: 60 pads)" : "숫자/값 입력 (예: 250, 50)"}
                        className="w-2/3 rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                      />
                      <select
                        value={ovVolumeUnit}
                        onChange={(e) => setOvVolumeUnit(e.target.value as VolumeUnit)}
                        className="w-1/3 rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                      >
                        {VOLUME_UNITS.map((u) => (
                          <option key={u.value} value={u.value}>
                            {u.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                {/* Origin */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">
                    원산지 (Origin) <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.origin || "-"}
                    </div>
                    <select
                      id="origin-field" value={ovOrigin}
                      onChange={(e) => setOvOrigin(e.target.value)}
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    >
                      <option value="">-- 오버라이드 안 함 --</option>
                      <optgroup label="주요 국가 (Major Countries)">
                        <option value="대한민국">대한민국 (South Korea)</option>
                        <option value="미국">미국 (United States)</option>
                        <option value="중국">중국 (China)</option>
                        <option value="베트남">베트남 (Vietnam)</option>
                      </optgroup>
                      <optgroup label="기타 국가 (Other Countries)">
                        <option value="일본">일본 (Japan)</option>
                        <option value="대만">대만 (Taiwan)</option>
                        <option value="태국">태국 (Thailand)</option>
                        <option value="인도네시아">인도네시아 (Indonesia)</option>
                        <option value="말레이시아">말레이시아 (Malaysia)</option>
                        <option value="필리핀">필리핀 (Philippines)</option>
                        <option value="싱가포르">싱가포르 (Singapore)</option>
                        <option value="프랑스">프랑스 (France)</option>
                        <option value="독일">독일 (Germany)</option>
                        <option value="영국">영국 (United Kingdom)</option>
                        <option value="이탈리아">이탈리아 (Italy)</option>
                        <option value="캐나다">캐나다 (Canada)</option>
                        <option value="호주">호주 (Australia)</option>
                      </optgroup>
                    </select>
                  </div>
                </div>

                {/* Lead Time */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">리드 타임 (Lead Time)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.lead_time || "-"}
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        value={ovLeadTimeValue}
                        onChange={(e) => setOvLeadTimeValue(e.target.value)}
                        placeholder="숫자 입력"
                        className="w-2/3 rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                      />
                      <select
                        value={ovLeadTimeUnit}
                        onChange={(e) => setOvLeadTimeUnit(e.target.value as "일" | "주" | "개월")}
                        className="w-1/3 rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                      >
                        <option value="일">일</option>
                        <option value="주">주</option>
                        <option value="개월">개월</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Color */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">컬러 (Color)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.color || "-"}
                    </div>
                    <input
                      type="text"
                      value={ovColor}
                      onChange={(e) => setOvColor(e.target.value)}
                      placeholder="예: Coral Pink"
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>
                </div>

                {/* Color Map dropdown */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">컬러 맵 (Color Map)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.color_map || "-"}
                    </div>
                    <select
                      value={ovColorMap}
                      onChange={(e) => setOvColorMap(e.target.value)}
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    >
                      <option value="">선택 안 함 (None)</option>
                      {[
                        "White", "Black", "Grey", "Silver", "Gold", "Red", "Pink", "Coral", "Orange", 
                        "Yellow", "Green", "Blue", "Purple", "Brown", "Beige", "Ivory", "Clear", "Multi-Color"
                      ].map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Description */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">제품 상세 설명 (Description)</label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850 whitespace-pre-wrap leading-relaxed">
                    <span className="text-[8px] font-bold text-zinc-400 block mb-1 uppercase font-sans">포털 원본</span>
                    {product.description || "등록된 설명 없음"}
                  </div>
                  <textarea
                    value={ovDescription}
                    onChange={(e) => setOvDescription(e.target.value)}
                    placeholder="제품 상세 설명 오버라이드 작성..."
                    rows={4}
                    className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none resize-none"
                  />
                </div>
              </div>

              {/* Bullet Points */}
              <div className="space-y-3">
                <h4 className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">주요 특장점 (Bullet Points - 최대 5개)</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="p-3 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850 space-y-1">
                    <span className="text-[8px] font-bold text-zinc-400 block mb-1 uppercase font-sans">포털 원본</span>
                    {product.bullet_points && product.bullet_points.length > 0 ? (
                      <ul className="list-disc list-inside space-y-0.5">
                        {product.bullet_points.map((pt, idx) => <li key={idx}>{pt}</li>)}
                      </ul>
                    ) : (
                      <p className="italic text-zinc-400">설정된 주요 특장점이 없습니다.</p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {ovBullets.map((bullet, idx) => (
                      <div key={idx} className="flex items-center gap-1">
                        <span className="text-[10px] font-bold text-zinc-400 w-4">{idx + 1}.</span>
                        <input
                          type="text"
                          value={bullet}
                          onChange={(e) => {
                            const newB = [...ovBullets];
                            newB[idx] = e.target.value;
                            setOvBullets(newB);
                          }}
                          placeholder={`제품 특징 또는 장점 ${idx + 1}`}
                          className="flex-1 rounded border border-zinc-200 p-1.5 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* How to Use */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">사용 방법 (How to Use)</label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850 whitespace-pre-wrap leading-relaxed">
                    <span className="text-[8px] font-bold text-zinc-400 block mb-1 uppercase font-sans">포털 원본</span>
                    {product.how_to_use || "등록된 사용 방법 없음"}
                  </div>
                  <textarea
                    id="howToUse-field" value={ovHowToUse}
                    onChange={(e) => setOvHowToUse(e.target.value)}
                    placeholder="제품 사용 방법 오버라이드 작성..."
                    rows={3}
                    className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none resize-none"
                  />
                </div>
              </div>
            </div>

            {/* Identification Numbers Section */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <h3 className="text-xs font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-wider border-b border-zinc-100 pb-2 dark:border-zinc-800">
                식별 관리 번호 비교 및 오버라이드
              </h3>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* SKU 구분 (Parent / Child SKU) */}
                <div className="space-y-1 sm:col-span-2">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">SKU 구분 (Parent / Child SKU)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase font-sans">포털 원본</span>
                      {product.parent_sku === "Y" || product.parent_sku === "true" || product.parent_sku === "yes"
                        ? "Parent SKU (상위 대표 상품)"
                        : product.child_sku === "Y" || product.child_sku === "true" || product.child_sku === "yes"
                        ? "Child SKU (하위 옵션 상품)"
                        : "일반 단품 (해당 없음)"}
                    </div>
                    <select
                      value={skuTypeOverride}
                      onChange={(e) => handleSkuTypeOverrideChange(e.target.value)}
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    >
                      <option value="">-- 오버라이드 안 함 --</option>
                      <option value="parent">Parent SKU (상위 대표 상품)</option>
                      <option value="child">Child SKU (하위 옵션 상품)</option>
                      <option value="none">일반 단품 (해당 없음)</option>
                    </select>
                  </div>
                </div>

                {/* UPC */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">UPC (미국식 바코드)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850 font-mono">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase font-sans">포털 원본</span>
                      {product.upc || "-"}
                    </div>
                    <input
                      type="text"
                      id="upc-field" value={ovUpc}
                      onChange={(e) => setOvUpc(e.target.value)}
                      placeholder="UPC 번호 오버라이드..."
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none font-mono"
                    />
                  </div>
                </div>

                {/* EAN */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">EAN (유럽/글로벌 바코드)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850 font-mono">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase font-sans">포털 원본</span>
                      {product.ean || "-"}
                    </div>
                    <input
                      type="text"
                      value={ovEan}
                      onChange={(e) => setOvEan(e.target.value)}
                      placeholder="EAN 번호 오버라이드..."
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none font-mono"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* [신규 카드]: 제조사 및 제조시설 정보 (MoCRA / FDA) */}
            {isComplianceV1Enabled() && (
              <div id="primary-facility-field" className="mt-6">
                <ProductFacilitySelector
                  productId={product.id}
                  companyId={effectiveCompanyId}
                  primaryFacilityId={primaryFacilityId}
                  additionalFacilityIds={additionalFacilityIds}
                  onChange={handleFacilityChange}
                  isGrandfathered={Boolean((product as any).compliance_facility_grandfathered)}
                  manageOriginsUrl={effectiveCompanyId ? `/admin/companies/${effectiveCompanyId}?tab=shipping-origin` : undefined}
                />
              </div>
            )}
          </div>
        )}

        {/* Category & Dynamic Attributes Tab */}
        <div className={activeTab === "category_attributes" ? "space-y-6" : "hidden"}>
          <CategoryAttributeForm
            ref={categoryAttrRef}
            productId={product.id}
            initialCategoryCode={(product as any).category_code || null}
            brandName={brandName}
            companyName={companyName}
            productName={ovName || product.name}
            productNameEn={ovNameEn || product.name_en || null}
            manufactureSku={ovManufactureSku || product.manufacture_sku || null}
            letustoSku={ovLetustoSku || product.letusto_sku || null}
            origin={ovOrigin || product.origin || null}
            volume={formatVolume(ovVolumeValue, ovVolumeUnit) || product.volume || null}
            colorMap={ovColorMap || product.color_map || null}
            isAdmin={true}
            onCompletionChange={setCategoryCompletion}
            onDirtyChange={handleCatAttrDirtyChange}
          />
        </div>

        {/* Price Tab */}
        {activeTab === "price" && (
          <div className="space-y-6">
            {(product.selection_status === "SELECTED" || (product as any).trading_status === "active") && (
              <div className="p-4 rounded-xl bg-indigo-50/70 border border-indigo-200 dark:bg-indigo-950/40 dark:border-indigo-900/60 flex items-center justify-between text-xs text-indigo-900 dark:text-indigo-200">
                <div className="space-y-0.5">
                  <div className="font-bold text-sm flex items-center gap-1.5">
                    <span>⚡ Trading Product 실시간 운영 가격 (Live Operational Pricing)</span>
                  </div>
                  <p className="text-indigo-700 dark:text-indigo-300">
                    현재 마켓 거래 중인 실시간 도매가, 프로모션가, MAP/SRP 오버라이드 및 원가 3-Layer는 상품 운영 (Product Operations) 화면에서 관리됩니다.
                  </p>
                </div>
                <Link
                  href={`/admin/products/trading/${product.id}`}
                  className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold whitespace-nowrap shadow-sm transition-colors"
                >
                  상품 운영으로 이동 →
                </Link>
              </div>
            )}

            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-100 pb-2 dark:border-zinc-800">
                <h3 className="text-xs font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">
                  SECTION 1: 제품 기준/기본 가격 정보 (Default / Master Pricing)
                </h3>
                <span className="text-[10px] text-zinc-400 font-semibold uppercase">Catalog Master Reference</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* KRW Retail */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">
                    한국 소비자가 (Retail KRW) <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.price_krw_retail ? `${product.price_krw_retail.toLocaleString()} 원` : "-"}
                    </div>
                    <input
                      type="number"
                      id="priceKrwRetail-field" value={ovPriceKrwRetail}
                      onChange={(e) => setOvPriceKrwRetail(e.target.value)}
                      placeholder="소비자가 오버라이드..."
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>
                </div>

                {/* KRW Wholesale */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">도매 공급가 (Wholesale KRW)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.price_krw_wholesale ? `${product.price_krw_wholesale.toLocaleString()} 원` : "-"}
                    </div>
                    <input
                      type="number"
                      value={ovPriceKrwWholesale}
                      onChange={(e) => setOvPriceKrwWholesale(e.target.value)}
                      placeholder="도매가 오버라이드..."
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>
                </div>

                {/* FOB supply price (USD) */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">
                    FOB 공급 가격 (USD) <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.price_usd_fob ? `$ ${product.price_usd_fob.toLocaleString()}` : "-"}
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      id="priceUsdFob-field" value={ovPriceUsdFob}
                      onChange={(e) => setOvPriceUsdFob(e.target.value)}
                      placeholder="FOB 공급가 오버라이드..."
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>
                </div>

                {/* Estimated Retail Price (USD) */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">예상 미국 소비자가 (MSRP USD)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded bg-zinc-50 border border-zinc-150 text-zinc-500 dark:bg-zinc-950/40 dark:border-zinc-850">
                      <span className="text-[8px] font-bold text-zinc-400 block mb-0.5 uppercase">포털 원본</span>
                      {product.estimated_retail_price ? `$ ${product.estimated_retail_price.toLocaleString()}` : "-"}
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      value={ovEstimatedRetailPrice}
                      onChange={(e) => setOvEstimatedRetailPrice(e.target.value)}
                      placeholder="예상 미국 소비자가 오버라이드..."
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Canonical Tiered Supply Prices (Editable) */}
              <div className="pt-6 border-t border-zinc-100 dark:border-zinc-850 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-zinc-100 pb-3 dark:border-zinc-850 gap-2">
                  <div>
                    <h4 className="text-xs font-bold text-zinc-900 dark:text-zinc-100 uppercase tracking-wider">
                      수량별 B2B 공급 가격 (Tiered Supply Prices)
                    </h4>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                      바이어가 발주하는 최소 주문 수량(MOQ)에 따른 구간별 단가를 관리합니다. 포털과 동일한 마스터 데이터를 공유합니다.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addPriceTier}
                    className="rounded bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/60 px-3 py-1.5 text-xs font-bold text-indigo-600 dark:text-indigo-400 cursor-pointer transition-colors w-fit shrink-0"
                  >
                    + 공급가 구간 추가
                  </button>
                </div>

                {priceTiers.length > 0 ? (
                  <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-zinc-50 dark:bg-zinc-850/60 text-[11px] font-bold text-zinc-600 dark:text-zinc-400 border-b border-zinc-200 dark:border-zinc-800">
                        <tr>
                          <th className="py-2.5 px-4">최소 주문 수량 (MOQ, 개 이상)</th>
                          <th className="py-2.5 px-4">구간별 공급 단가 (Unit Price, $)</th>
                          <th className="py-2.5 px-4">FOB 대비 할인율</th>
                          <th className="py-2.5 px-4 text-center w-24">작업</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-150 dark:divide-zinc-850 font-mono">
                        {priceTiers.map((tier, idx) => {
                          const effectiveFobPrice = ovPriceUsdFob.trim() !== "" ? parseFloat(ovPriceUsdFob) : (product.price_usd_fob || 0);
                          const tierPriceNum = Number(tier.price) || 0;
                          const discountPercent = effectiveFobPrice > 0 && tierPriceNum > 0 && effectiveFobPrice > tierPriceNum
                            ? (((effectiveFobPrice - tierPriceNum) / effectiveFobPrice) * 100).toFixed(1)
                            : null;

                          return (
                            <tr key={idx} className="hover:bg-zinc-50/60 dark:hover:bg-zinc-900/40 transition-colors">
                              <td className="py-2.5 px-4">
                                <div className="flex items-center gap-1.5 max-w-[180px]">
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    value={tier.qty}
                                    onFocus={(e) => e.target.select()}
                                    onChange={(e) => updatePriceTier(idx, "qty", e.target.value.replace(/[^0-9]/g, ""))}
                                    placeholder="100"
                                    className="block w-full rounded-lg border border-zinc-300 px-3 py-1.5 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500 font-sans"
                                  />
                                  <span className="text-zinc-400 text-xs shrink-0 font-sans">개+</span>
                                </div>
                              </td>
                              <td className="py-2.5 px-4">
                                <div className="relative max-w-[160px]">
                                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-xs text-zinc-400">$</span>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={tier.price}
                                    onFocus={(e) => e.target.select()}
                                    onChange={(e) => updatePriceTier(idx, "price", e.target.value.replace(/[^0-9.]/g, ""))}
                                    placeholder="0.00"
                                    className="block w-full rounded-lg border border-zinc-300 pl-8 pr-3 py-1.5 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                                  />
                                </div>
                              </td>
                              <td className="py-2.5 px-4 font-sans">
                                {discountPercent ? (
                                  <span className="inline-flex items-center rounded px-2 py-0.5 text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400 border border-emerald-100 dark:border-emerald-900/60">
                                    {discountPercent}% 할인
                                  </span>
                                ) : (
                                  <span className="text-zinc-400 text-[11px]">-</span>
                                )}
                              </td>
                              <td className="py-2.5 px-4 text-center">
                                <button
                                  type="button"
                                  onClick={() => removePriceTier(idx)}
                                  className="text-rose-500 hover:text-rose-700 font-bold px-3 py-1 text-xs cursor-pointer transition-colors"
                                >
                                  제거
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/40 flex items-center justify-between">
                    <p className="text-xs text-zinc-400 italic">
                      등록된 수량별 B2B 공급 가격 구간이 없습니다.
                    </p>
                    <button
                      type="button"
                      onClick={addPriceTier}
                      className="rounded bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/60 px-3 py-1.5 text-xs font-bold text-indigo-600 dark:text-indigo-400 cursor-pointer transition-colors"
                    >
                      + 첫 공급가 구간 추가
                    </button>
                  </div>
                )}
              </div>

              {/* KSN-LC-001: SECTION 2 (Estimated Landed Cost) & SECTION 3 (Target Margin, Recommended Pricing & Reverse FOB) */}
              <CatalogLandedCostSection
                productId={product.id}
                fobUnitCostUsd={(() => {
                  const raw = ovPriceUsdFob.trim() !== "" ? Number(ovPriceUsdFob) : Number(product.price_usd_fob);
                  return Number.isFinite(raw) && raw > 0 ? raw : null;
                })()}
                logistics={{
                  packageWidthCm: Number(ovPackageWidth || product.package_width) || null,
                  packageDepthCm: Number(ovPackageDepth || product.package_depth) || null,
                  packageHeightCm: Number(ovPackageHeight || product.package_height) || null,
                  packageWeightG: Number(ovPackageWeight || product.package_weight) || null,
                  cartonPackQty: Number(ovCartonPackQty || product.carton_pack_qty) || null,
                  cartonWidthCm: Number(ovCartonWidth || product.carton_width) || null,
                  cartonDepthCm: Number(ovCartonDepth || product.carton_depth) || null,
                  cartonHeightCm: Number(ovCartonHeight || product.carton_height) || null,
                  cartonWeightKg: Number(ovCartonWeight || product.carton_weight) || null,
                  storedCartonCbm: Number(ovCartonCbm || product.carton_cbm) || null,
                }}
                curationLandedCostUsd={(() => {
                  const n = Number(ovLandedCost);
                  return ovLandedCost.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
                })()}
                curationWholesaleUsd={(() => {
                  const n = Number(ovWholesalePrice);
                  return ovWholesalePrice.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
                })()}
                curationSrpUsd={(() => {
                  const n = Number(ovSuggestRetailPrice);
                  return ovSuggestRetailPrice.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
                })()}
                curationMapUsd={(() => {
                  const n = Number(ovMapPrice);
                  return ovMapPrice.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
                })()}
                onNavigateToLogistics={() => setActiveTab("logistics")}
                onApplyRecommendedPrices={({ wholesaleUsd, srpUsd, landedCostUsd }) => {
                  setOvLandedCost(landedCostUsd.toFixed(2));
                  setOvWholesalePrice(wholesaleUsd.toFixed(2));
                  setOvSuggestRetailPrice(srpUsd.toFixed(2));
                }}
                onLandedCostSynced={(cost) => setOvLandedCost(cost.toFixed(2))}
              />

              {/* Admin Curation Pricing & Realtime Margin Calculator */}
              <div className="pt-6 border-t border-zinc-100 dark:border-zinc-800 space-y-4">
                <div className="border-b border-zinc-100 pb-2 dark:border-zinc-800 flex items-center gap-2">
                  <span className="text-xs font-bold text-zinc-700 dark:text-zinc-300 uppercase tracking-wider">
                    어드민 핵심 가격 책정 & 마진 계산기 (Curation Base)
                  </span>
                  <span className="inline-flex rounded-full bg-indigo-50 px-2 py-0.5 text-[9px] font-bold text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-400 border border-indigo-100 dark:border-indigo-900">
                    어드민 전용
                  </span>
                </div>
                <p className="text-[10px] text-zinc-400">
                  당사의 실질 수입 원가, 뷰티 서플라이 공급가, 권장 소비자가를 책정하여 당사 도매 마진과 소매점 마진을 실시간으로 확인하고 큐레이션 가격 원천으로 사용합니다.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                  {/* Landed Cost */}
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-450 block">
                      Landed Cost ($)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      placeholder="수입 원가 (배송/통관 포함)..."
                      value={ovLandedCost}
                      onChange={(e) => setOvLandedCost(e.target.value)}
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>

                  {/* MAP Price */}
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-450 block">
                      MAP Price ($)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      placeholder="최저 판매 제한가..."
                      value={ovMapPrice}
                      onChange={(e) => setOvMapPrice(e.target.value)}
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>

                  {/* Beauty Supply Wholesale Price */}
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-455 block">
                      Beauty Supply 공급가 ($)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      placeholder="뷰티 서플라이 납품 도매가..."
                      value={ovWholesalePrice}
                      onChange={(e) => setOvWholesalePrice(e.target.value)}
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>

                  {/* Suggested Retail Price */}
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-455 block">
                      Suggested Retail Price (SRP, $)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      placeholder="권장 미국 소비자가 (MSRP)..."
                      value={ovSuggestRetailPrice}
                      onChange={(e) => setOvSuggestRetailPrice(e.target.value)}
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none"
                    />
                  </div>
                </div>

                {/* Margin Calculator Gauge / Cards */}
                {(() => {
                  const landed = parseFloat(ovLandedCost) || 0;
                  const wholesale = parseFloat(ovWholesalePrice) || 0;
                  const srp = parseFloat(ovSuggestRetailPrice) || 0;

                  const ourMargin = wholesale > 0 ? ((wholesale - landed) / wholesale) * 100 : 0;
                  const retailMargin = srp > 0 ? ((srp - wholesale) / srp) * 100 : 0;

                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                      {/* Our Margin Card */}
                      <div className="p-3.5 rounded-lg border border-indigo-100 bg-indigo-50/20 dark:border-indigo-950/40 dark:bg-indigo-950/10 space-y-1.5 shadow-sm">
                        <div className="flex justify-between items-center text-xs">
                          <span className="font-bold text-indigo-800 dark:text-indigo-300">당사 도매 마진 (Our Margin)</span>
                          <span className="text-[9px] text-zinc-400 font-mono">((공급가 - 원가) / 공급가)</span>
                        </div>
                        <div className="flex items-baseline gap-2 pt-1">
                          <span className="text-xl font-extrabold text-indigo-750 dark:text-indigo-400">
                            {ourMargin > 0 ? `${ourMargin.toFixed(1)}%` : "0.0%"}
                          </span>
                          <span className="text-sm font-bold text-zinc-700 dark:text-zinc-300 ml-1.5">
                            (수익: ${wholesale > landed ? (wholesale - landed).toFixed(2) : "0.00"})
                          </span>
                        </div>
                      </div>

                      {/* Retailer Margin Card */}
                      <div className="p-3.5 rounded-lg border border-emerald-100 bg-emerald-50/20 dark:border-emerald-950/40 dark:bg-emerald-950/10 space-y-1.5 shadow-sm">
                        <div className="flex justify-between items-center text-xs">
                          <span className="font-bold text-emerald-800 dark:text-emerald-300">소매상 마진 (Retailer Margin)</span>
                          <span className="text-[9px] text-zinc-400 font-mono">((SRP - 공급가) / SRP)</span>
                        </div>
                        <div className="flex items-baseline gap-2 pt-1">
                          <span className="text-xl font-extrabold text-emerald-700 dark:text-emerald-450">
                            {retailMargin > 0 ? `${retailMargin.toFixed(1)}%` : "0.0%"}
                          </span>
                          <span className="text-sm font-bold text-zinc-750 dark:text-zinc-300 ml-1.5">
                            (수익: ${srp > wholesale ? (srp - wholesale).toFixed(2) : "0.00"})
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        )}

        {/* Logistics Tab */}
        {activeTab === "logistics" && (
          <div className="space-y-6">
            {/* Compact On-Demand Source Info Popover Bar (KSN-LC-001-R3) */}
            {(() => {
              const activeOverrideRows = buildActiveLogisticsOverrideSummary([
                { key: "item_width", label: "단품 가로", unit: "mm", overrideVal: overrides.item_width, masterVal: product.item_width },
                { key: "item_depth", label: "단품 세로", unit: "mm", overrideVal: overrides.item_depth, masterVal: product.item_depth },
                { key: "item_height", label: "단품 높이", unit: "mm", overrideVal: overrides.item_height, masterVal: product.item_height },
                { key: "item_weight", label: "단품 중량", unit: "g", overrideVal: overrides.item_weight, masterVal: product.item_weight },
                { key: "package_width", label: "패키지 가로", unit: "cm", overrideVal: overrides.package_width, masterVal: product.package_width },
                { key: "package_depth", label: "패키지 세로", unit: "cm", overrideVal: overrides.package_depth, masterVal: product.package_depth },
                { key: "package_height", label: "패키지 높이", unit: "cm", overrideVal: overrides.package_height, masterVal: product.package_height },
                { key: "package_weight", label: "패키지 무게", unit: "g", overrideVal: overrides.package_weight, masterVal: product.package_weight },
                { key: "carton_pack_qty", label: "카톤 입수량", unit: "개", overrideVal: overrides.carton_pack_qty, masterVal: product.carton_pack_qty },
                { key: "carton_width", label: "카톤 가로", unit: "cm", overrideVal: overrides.carton_width, masterVal: product.carton_width },
                { key: "carton_depth", label: "카톤 세로", unit: "cm", overrideVal: overrides.carton_depth, masterVal: product.carton_depth },
                { key: "carton_height", label: "카톤 높이", unit: "cm", overrideVal: overrides.carton_height, masterVal: product.carton_height },
                { key: "carton_weight", label: "카톤 중량", unit: "kg", overrideVal: overrides.carton_weight, masterVal: product.carton_weight },
                { key: "carton_cbm", label: "카톤 CBM", unit: "CBM", overrideVal: overrides.carton_cbm, masterVal: product.carton_cbm },
                { key: "palette_carton_qty", label: "팔레트 박스수량", unit: "박스", overrideVal: overrides.palette_carton_qty, masterVal: product.palette_carton_qty },
                { key: "palette_width", label: "팔레트 가로", unit: "mm", overrideVal: overrides.palette_width, masterVal: product.palette_width },
                { key: "palette_depth", label: "팔레트 세로", unit: "mm", overrideVal: overrides.palette_depth, masterVal: product.palette_depth },
                { key: "palette_height", label: "팔레트 높이", unit: "mm", overrideVal: overrides.palette_height, masterVal: product.palette_height },
                { key: "palette_weight", label: "팔레트 중량", unit: "kg", overrideVal: overrides.palette_weight, masterVal: product.palette_weight },
              ]);
              return (
                <div className="relative flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => setShowLogisticsSourceInfo((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer transition-colors"
                  >
                    <span>ⓘ</span>
                    <span>값 출처 정보</span>
                    {activeOverrideRows.length > 0 && (
                      <span className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400">
                        ({activeOverrideRows.length})
                      </span>
                    )}
                  </button>
                  {showLogisticsSourceInfo && (
                    <div className="absolute right-0 top-9 z-30 w-80 sm:w-96 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-4 shadow-xl text-xs space-y-2.5">
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-2">
                        <span className="font-bold text-zinc-900 dark:text-white">현재 적용값 출처 정보</span>
                        <button
                          type="button"
                          onClick={() => setShowLogisticsSourceInfo(false)}
                          className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                        >
                          ✕
                        </button>
                      </div>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                        화면에는 현재 유효한 적용값(어드민 수정값 우선, 미수정 시 등록 기준값)만 표시됩니다. 등록 기준 데이터는 보존됩니다.
                      </p>
                      {activeOverrideRows.length === 0 ? (
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 py-1">
                          어드민 수정값이 적용된 물류 항목이 없습니다.
                        </p>
                      ) : (
                        <div className="max-h-56 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800">
                          {activeOverrideRows.map((row) => (
                            <div key={row.key} className="py-1.5 flex items-center justify-between gap-2 text-[11px]">
                              <span className="font-medium text-zinc-700 dark:text-zinc-300">{row.label}</span>
                              <span className="font-mono text-zinc-900 dark:text-white">
                                <strong>{row.effectiveValue}</strong>
                                <span className="text-zinc-400 ml-1.5">(기준: {row.baseValue})</span>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Item Spec Card */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <div className="space-y-1.5 border-b border-zinc-100 pb-2.5 dark:border-zinc-800">
                <h3 className="text-xs font-bold text-zinc-700 dark:text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                  <svg className="w-4 h-4 text-indigo-500 shrink-0" viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M28 20V12h8v8" strokeLinecap="round"/>
                    <path d="M24 20h16v32a4 4 0 0 1-4 4H28a4 4 0 0 1-4-4V20z"/>
                    <line x1="32" y1="6" x2="32" y2="12" strokeLinecap="round"/>
                    <path d="M32 20v28" strokeDasharray="3 3"/>
                    <circle cx="32" cy="36" r="3" fill="currentColor"/>
                  </svg>
                  <span>1. 단품 아이템 스펙 (Item Spec)</span>
                </h3>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 font-normal leading-relaxed">
                  제품 자체의 실제 크기와 무게를 입력합니다. 튜브, 병, 용기 등 제품 본체 기준입니다.
                </p>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {/* Width */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">가로 (Width, mm)</label>
                  <input type="number" step="0.1" placeholder="0" id="itemWidth-field" value={ovItemWidth} onChange={(e) => setOvItemWidth(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
                {/* Depth */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">세로 (Depth, mm)</label>
                  <input type="number" step="0.1" placeholder="0" value={ovItemDepth} onChange={(e) => setOvItemDepth(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
                {/* Height */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">높이 (Height, mm)</label>
                  <input type="number" step="0.1" placeholder="0" value={ovItemHeight} onChange={(e) => setOvItemHeight(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
                {/* Weight */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">중량 (Weight, g)</label>
                  <input type="number" step="0.1" placeholder="0" value={ovItemWeight} onChange={(e) => setOvItemWeight(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
              </div>
            </div>

            {/* Package Spec Card */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <div className="space-y-1.5 border-b border-zinc-100 pb-2.5 dark:border-zinc-800">
                <h3 className="text-xs font-bold text-zinc-700 dark:text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                  <svg className="w-4 h-4 text-indigo-500 shrink-0" viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M16 12l16-6 16 6v36l-16 6-16-6V12z"/>
                    <path d="M16 12l16 6 16-6"/>
                    <path d="M32 18v38"/>
                    <path d="M16 22l16 6 16-6" opacity="0.6"/>
                  </svg>
                  <span>2. 단품 포장 패키지 스펙 (Package Spec)</span>
                </h3>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 font-normal leading-relaxed">
                  제품 1개의 최종 판매 포장 상태의 크기와 무게를 입력합니다. 단상자 등 판매용 포장은 포함하며, 택배·배송용 외부 박스는 포함하지 않습니다.
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {/* Width */}
                <div className="space-y-2 p-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/30 dark:bg-zinc-950/20">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">
                    가로 (Width, cm / inch) <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block mb-1">cm</span>
                      <input
                        type="number"
                        step="0.1"
                        placeholder="0.0"
                        id="packageWidth-field"
                        value={ovPackageWidth}
                        onChange={(e) => handleWidthCmChange(e.target.value)}
                        className="block w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </div>
                    <div>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block mb-1">inch (자동)</span>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        value={ovPackageWidthInch}
                        onChange={(e) => handleWidthInchChange(e.target.value)}
                        className="block w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </div>
                  </div>
                </div>

                {/* Depth */}
                <div className="space-y-2 p-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/30 dark:bg-zinc-950/20">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">
                    세로 (Depth, cm / inch) <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block mb-1">cm</span>
                      <input
                        type="number"
                        step="0.1"
                        placeholder="0.0"
                        value={ovPackageDepth}
                        onChange={(e) => handleDepthCmChange(e.target.value)}
                        className="block w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </div>
                    <div>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block mb-1">inch (자동)</span>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        value={ovPackageDepthInch}
                        onChange={(e) => handleDepthInchChange(e.target.value)}
                        className="block w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </div>
                  </div>
                </div>

                {/* Height */}
                <div className="space-y-2 p-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/30 dark:bg-zinc-950/20">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">
                    높이 (Height, cm / inch) <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block mb-1">cm</span>
                      <input
                        type="number"
                        step="0.1"
                        placeholder="0.0"
                        value={ovPackageHeight}
                        onChange={(e) => handleHeightCmChange(e.target.value)}
                        className="block w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </div>
                    <div>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block mb-1">inch (자동)</span>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        value={ovPackageHeightInch}
                        onChange={(e) => handleHeightInchChange(e.target.value)}
                        className="block w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </div>
                  </div>
                </div>

                {/* Weight */}
                <div className="space-y-2 p-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/30 dark:bg-zinc-950/20">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">
                    무게 (Weight, g / lb / oz) <span className="text-rose-500 dark:text-rose-400 font-bold ml-0.5">*</span>
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block mb-1">g</span>
                      <input
                        type="number"
                        step="0.1"
                        placeholder="0.0"
                        value={ovPackageWeight}
                        onChange={(e) => handleWeightGChange(e.target.value)}
                        className="block w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </div>
                    <div>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block mb-1">lb (자동)</span>
                      <input
                        type="number"
                        step="0.001"
                        placeholder="0.000"
                        value={ovPackageWeightLb}
                        onChange={(e) => handleWeightLbChange(e.target.value)}
                        className="block w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </div>
                    <div>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block mb-1">oz (자동)</span>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        value={ovPackageWeightOz}
                        onChange={(e) => handleWeightOzChange(e.target.value)}
                        className="block w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Master Carton Spec Card */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <div className="border-b border-zinc-100 pb-2.5 dark:border-zinc-850 space-y-1.5">
                <div className="flex justify-between items-center">
                  <h3 className="text-xs font-bold text-zinc-700 dark:text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                    <svg className="w-4 h-4 text-indigo-500 shrink-0" viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M10 18l22-8 22 8v28l-22 8-22-8V18z"/>
                      <path d="M10 18l22 8 22-8"/>
                      <path d="M32 26v28"/>
                      <path d="M32 10l11 4M32 10L21 14" opacity="0.8"/>
                      <path d="M21 21.5l11 4 11-4" strokeDasharray="2 2"/>
                    </svg>
                    <span>3. 마스터 카톤 규격 (Master Carton Specs)</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveLogisticsHelpSection("carton");
                      setIsLogisticsHelpOpen(true);
                    }}
                    className="px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/60 text-indigo-650 dark:text-indigo-300 text-[11px] font-bold transition-colors border border-indigo-200 dark:border-indigo-800"
                  >
                    ? 가이드
                  </button>
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 font-normal leading-relaxed">
                  여러 개의 단품 판매 패키지를 담아 보관·운송하는 카톤의 입수 수량, 크기와 총중량을 입력합니다.
                </p>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                {/* Qty */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">입수량 (Qty, 개)</label>
                  <input type="number" placeholder="예: 24" id="cartonPackQty-field" value={ovCartonPackQty} onChange={(e) => setOvCartonPackQty(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
                {/* Width */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">가로 (Width, cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    placeholder="0"
                    value={ovCartonWidth}
                    onChange={(e) => {
                      const nextW = e.target.value;
                      setOvCartonWidth(nextW);
                      const w = nextW.trim() !== "" ? parseFloat(nextW) : NaN;
                      const d = ovCartonDepth.trim() !== "" ? parseFloat(ovCartonDepth) : NaN;
                      const h = ovCartonHeight.trim() !== "" ? parseFloat(ovCartonHeight) : NaN;
                      const cbm = computeCartonCbmFromDimensions(
                        Number.isFinite(w) ? w : null,
                        Number.isFinite(d) ? d : null,
                        Number.isFinite(h) ? h : null
                      );
                      setOvCartonCbm(cbm !== null ? cbm.toFixed(5) : "");
                    }}
                    className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                  />
                </div>
                {/* Depth */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">세로 (Depth, cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    placeholder="0"
                    value={ovCartonDepth}
                    onChange={(e) => {
                      const nextD = e.target.value;
                      setOvCartonDepth(nextD);
                      const w = ovCartonWidth.trim() !== "" ? parseFloat(ovCartonWidth) : NaN;
                      const d = nextD.trim() !== "" ? parseFloat(nextD) : NaN;
                      const h = ovCartonHeight.trim() !== "" ? parseFloat(ovCartonHeight) : NaN;
                      const cbm = computeCartonCbmFromDimensions(
                        Number.isFinite(w) ? w : null,
                        Number.isFinite(d) ? d : null,
                        Number.isFinite(h) ? h : null
                      );
                      setOvCartonCbm(cbm !== null ? cbm.toFixed(5) : "");
                    }}
                    className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                  />
                </div>
                {/* Height */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">높이 (Height, cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    placeholder="0"
                    value={ovCartonHeight}
                    onChange={(e) => {
                      const nextH = e.target.value;
                      setOvCartonHeight(nextH);
                      const w = ovCartonWidth.trim() !== "" ? parseFloat(ovCartonWidth) : NaN;
                      const d = ovCartonDepth.trim() !== "" ? parseFloat(ovCartonDepth) : NaN;
                      const h = nextH.trim() !== "" ? parseFloat(nextH) : NaN;
                      const cbm = computeCartonCbmFromDimensions(
                        Number.isFinite(w) ? w : null,
                        Number.isFinite(d) ? d : null,
                        Number.isFinite(h) ? h : null
                      );
                      setOvCartonCbm(cbm !== null ? cbm.toFixed(5) : "");
                    }}
                    className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300"
                  />
                </div>
                {/* Weight */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">중량 (Weight, kg)</label>
                  <input type="number" step="0.1" placeholder="0" value={ovCartonWeight} onChange={(e) => setOvCartonWeight(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
                {/* CBM (Auto-recalculated from W × D × H / 1,000,000) */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">부피 (CBM, 자동)</label>
                  <input type="number" step="0.00001" readOnly placeholder="자동계산" value={ovCartonCbm} className="w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100 outline-none font-mono" title="가로 × 세로 × 높이(cm) ÷ 1,000,000 자동 계산" />
                </div>
              </div>
            </div>

            {/* Palette Spec Card */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <div className="border-b border-zinc-100 pb-2.5 dark:border-zinc-850 space-y-1.5">
                <div className="flex justify-between items-center">
                  <h3 className="text-xs font-bold text-zinc-700 dark:text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                    <svg className="w-4 h-4 text-indigo-500 shrink-0" viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M8 50h48v4H8z"/>
                      <path d="M14 50v4M32 50v4M50 50v4"/>
                      <path d="M12 24h18v22H12zm22 6h18v16H34zM20 12h24v12H20z"/>
                    </svg>
                    <span>4. 적재 단위 팔레트 스펙 (Palette Spec)</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveLogisticsHelpSection("pallet");
                      setIsLogisticsHelpOpen(true);
                    }}
                    className="px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/60 text-indigo-650 dark:text-indigo-300 text-[11px] font-bold transition-colors border border-indigo-200 dark:border-indigo-800"
                  >
                    ? 가이드
                  </button>
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 font-normal leading-relaxed">
                  여러 마스터 카톤을 팔레트에 적재한 최종 출고 상태의 정보를 입력합니다. 팔레트 자체를 포함한 전체 크기, 총중량, 적재 카톤 수를 기준으로 합니다.
                </p>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                {/* Qty */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">박스수량 (Cartons)</label>
                  <input type="number" placeholder="0" value={ovPaletteCartonQty} onChange={(e) => setOvPaletteCartonQty(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
                {/* Width */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">가로 (Width, mm)</label>
                  <input type="number" placeholder="0" value={ovPaletteWidth} onChange={(e) => setOvPaletteWidth(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
                {/* Depth */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">세로 (Depth, mm)</label>
                  <input type="number" placeholder="0" value={ovPaletteDepth} onChange={(e) => setOvPaletteDepth(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
                {/* Height */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">높이 (Height, mm)</label>
                  <input type="number" placeholder="0" value={ovPaletteHeight} onChange={(e) => setOvPaletteHeight(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
                {/* Weight */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">중량 (Weight, kg)</label>
                  <input type="number" placeholder="0" value={ovPaletteWeight} onChange={(e) => setOvPaletteWeight(e.target.value)} className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-2 text-sm font-medium text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-300" />
                </div>
              </div>
            </div>

            {/* Container Loading Card */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <div className="flex flex-col md:flex-row gap-4 items-start justify-between border-b border-zinc-100 pb-3 dark:border-zinc-800">
                <div className="space-y-1 flex-1">
                  <h3 className="text-xs font-bold text-zinc-700 dark:text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                    <svg className="w-6 h-4 text-indigo-500 shrink-0" viewBox="0 0 80 40" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M8 15l20-6 44 6v18l-40 6-24-6V15z"/>
                      <path d="M8 15l20 6 44-6"/>
                      <path d="M28 21v18"/>
                      <path d="M13 16.5v16.5M18 18v16M23 19.5v15.5" opacity="0.6"/>
                      <path d="M36 20v17M44 19v15M52 18v13M60 17v11" opacity="0.6"/>
                    </svg>
                    <span>5. 컨테이너 적재 시뮬레이터 및 저장 정보</span>
                  </h3>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 font-normal leading-relaxed">
                    본 시뮬레이터는 입력된 마스터 카톤 규격을 기준으로 한 <strong>이론적 적재 추정치</strong>입니다. 20FT(28 CBM), 40FT(58 CBM), 40HQ(68 CBM) 규격별 예상 상품 및 카톤 적재량을 제공합니다.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setActiveLogisticsHelpSection("all");
                    setIsLogisticsHelpOpen(true);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/60 text-indigo-650 dark:text-indigo-300 text-xs font-bold transition-colors flex items-center gap-1 border border-indigo-200 dark:border-indigo-800 whitespace-nowrap"
                >
                  <span>❓ 컨테이너 규격 가이드</span>
                </button>
              </div>

              {/* KSN-LC-001: Cross-Field Logistics Validation Banner (e.g. CABW-001 Carton vs Package Weight) */}
              {(() => {
                const logCheck = validateProductLogistics({
                  packageWidthCm: Number(ovPackageWidth || product.package_width) || null,
                  packageDepthCm: Number(ovPackageDepth || product.package_depth) || null,
                  packageHeightCm: Number(ovPackageHeight || product.package_height) || null,
                  packageWeightG: Number(ovPackageWeight || product.package_weight) || null,
                  cartonPackQty: Number(ovCartonPackQty || product.carton_pack_qty) || null,
                  cartonWidthCm: Number(ovCartonWidth || product.carton_width) || null,
                  cartonDepthCm: Number(ovCartonDepth || product.carton_depth) || null,
                  cartonHeightCm: Number(ovCartonHeight || product.carton_height) || null,
                  cartonWeightKg: Number(ovCartonWeight || product.carton_weight) || null,
                  storedCartonCbm: Number(ovCartonCbm || product.carton_cbm) || null,
                });
                const weightWarnings = logCheck.issues.filter(
                  (i) => i.code === "CARTON_WEIGHT_LESS_THAN_PACKAGES" || i.code === "MISSING_CARTON_WEIGHT" || i.code === "INVALID_CARTON_WEIGHT"
                );
                const dimErrors = logCheck.issues.filter(
                  (i) => i.code === "INVALID_CARTON_DIMENSIONS" || i.code === "INVALID_CARTON_PACK_QTY"
                );
                const cbmWarnings = logCheck.issues.filter((i) => i.code === "CARTON_CBM_MISMATCH");
                if (weightWarnings.length === 0 && dimErrors.length === 0 && cbmWarnings.length === 0) return null;
                return (
                  <div className="space-y-2">
                    {dimErrors.length > 0 && (
                      <div className="p-3.5 rounded-lg border border-red-300 dark:border-red-900 bg-red-50/80 dark:bg-red-950/30 text-xs text-red-800 dark:text-red-200 space-y-1">
                        <div className="font-bold text-red-900 dark:text-red-100">
                          🚨 카톤 규격 오류 (용적 계산 불가)
                        </div>
                        {dimErrors.map((err, i) => (
                          <p key={i} className="text-[11px] leading-relaxed">• {err.message}</p>
                        ))}
                      </div>
                    )}
                    {weightWarnings.length > 0 && (
                      <div className="p-3.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                        <div className="font-bold text-amber-950 dark:text-amber-100">
                          ⚠️ 물류 중량 경고 (용적 기준 추정 가능 · 저장/확정 차단 없음 · 물리 하중 미검증)
                        </div>
                        {weightWarnings.map((w, i) => (
                          <p key={i} className="text-[11px] leading-relaxed">• {w.message}</p>
                        ))}
                      </div>
                    )}
                    {cbmWarnings.length > 0 && (
                      <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-200">
                        {cbmWarnings.map((w, i) => (
                          <p key={i}>ℹ️ {w.message}</p>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Missing specs guidance banner */}
              {getMissingContainerSimFields().length > 0 && (
                <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                  <svg className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                  <div>
                    <span className="font-bold block text-amber-950 dark:text-amber-100">컨테이너 적재 시뮬레이션을 위한 필수 미입력 항목</span>
                    <p className="text-[11px] mt-0.5 text-amber-800 dark:text-amber-300">
                      시뮬레이션 자동 계산을 위해 상단 3. 마스터 카톤 규격 섹션에서 <strong>{getMissingContainerSimFields().join(", ")}</strong> 정보를 입력해 주세요.
                    </p>
                  </div>
                </div>
              )}

              <div className="grid gap-6 md:grid-cols-3 text-xs">
                {/* 20FT Container */}
                <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/30 dark:bg-zinc-950/20 space-y-4 flex flex-col justify-between">
                  <div>
                    <div className="flex justify-between items-center border-b border-zinc-200 dark:border-zinc-850 pb-2 mb-3">
                      <div>
                        <span className="font-extrabold text-xs text-zinc-900 dark:text-white block">20FT Container</span>
                        <span className="text-[10px] text-zinc-450 dark:text-zinc-500 font-semibold">최대 28 CBM</span>
                      </div>
                      <button
                        type="button"
                        onClick={apply20ftSimulation}
                        disabled={!sim20FT.isValid}
                        className="rounded bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-indigo-950 dark:hover:bg-indigo-900 text-indigo-700 dark:text-indigo-300 font-bold text-[10px] px-2 py-1 cursor-pointer transition-colors"
                      >
                        시뮬레이션 값 적용
                      </button>
                    </div>
                    
                    {/* Simulator output */}
                    <div className="space-y-2 bg-white dark:bg-zinc-950 p-3 rounded-lg border border-zinc-200/80 dark:border-zinc-900 text-xs">
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">예상 상품 수량</span>
                        <span className="font-extrabold font-mono text-indigo-650 dark:text-indigo-400 text-xs">
                          {sim20FT.isValid ? `${sim20FT.products.toLocaleString()} 개` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">예상 카톤 수량</span>
                        <span className="font-extrabold font-mono text-zinc-800 dark:text-zinc-200 text-xs">
                          {sim20FT.isValid ? `${sim20FT.cartons.toLocaleString()} 카톤` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">예상 총 중량</span>
                        <span className="font-bold font-mono text-zinc-800 dark:text-zinc-200 text-xs">
                          {sim20FT.isValid ? `${sim20FT.totalWeight} kg` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">예상 총 CBM</span>
                        <span className="font-bold font-mono text-zinc-800 dark:text-zinc-200 text-xs">
                          {sim20FT.isValid ? `${sim20FT.totalCbm} CBM` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between pt-0.5">
                        <span className="text-[10px] text-zinc-450 dark:text-zinc-500">컨테이너 용량</span>
                        <span className="font-semibold text-[11px] text-zinc-600 dark:text-zinc-400">
                          28 CBM
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Effective Saved Values Input */}
                  <div className="space-y-2 mt-4 pt-3 border-t border-zinc-200 dark:border-zinc-850">
                    <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">저장된 컨테이너 적재값:</p>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">수량(카톤)</label>
                        <input
                          type="number"
                          value={ovC20Qty}
                          onChange={(e) => setOvC20Qty(e.target.value)}
                          placeholder="0"
                          className="block w-full text-center rounded-md border border-zinc-300 py-1.5 text-sm font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">중량(kg)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={ovC20Weight}
                          onChange={(e) => setOvC20Weight(e.target.value)}
                          placeholder="0.00"
                          className="block w-full text-center rounded-md border border-zinc-300 py-1.5 text-sm font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">총 CBM</label>
                        <input
                          type="number"
                          step="0.001"
                          value={ovC20Cbm}
                          onChange={(e) => setOvC20Cbm(e.target.value)}
                          placeholder="0.000"
                          className="block w-full text-center rounded-md border border-zinc-300 py-1.5 text-sm font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* 40FT Container */}
                <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/30 dark:bg-zinc-950/20 space-y-4 flex flex-col justify-between">
                  <div>
                    <div className="flex justify-between items-center border-b border-zinc-200 dark:border-zinc-850 pb-2 mb-3">
                      <div>
                        <span className="font-extrabold text-xs text-zinc-900 dark:text-white block">40FT Container</span>
                        <span className="text-[10px] text-zinc-450 dark:text-zinc-500 font-semibold">최대 58 CBM</span>
                      </div>
                      <button
                        type="button"
                        onClick={apply40ftSimulation}
                        disabled={!sim40FT.isValid}
                        className="rounded bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-indigo-950 dark:hover:bg-indigo-900 text-indigo-700 dark:text-indigo-300 font-bold text-[10px] px-2 py-1 cursor-pointer transition-colors"
                      >
                        시뮬레이션 값 적용
                      </button>
                    </div>
                    
                    {/* Simulator output */}
                    <div className="space-y-2 bg-white dark:bg-zinc-950 p-3 rounded-lg border border-zinc-200/80 dark:border-zinc-900 text-xs">
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">예상 상품 수량</span>
                        <span className="font-extrabold font-mono text-indigo-650 dark:text-indigo-400 text-xs">
                          {sim40FT.isValid ? `${sim40FT.products.toLocaleString()} 개` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">예상 카톤 수량</span>
                        <span className="font-extrabold font-mono text-zinc-800 dark:text-zinc-200 text-xs">
                          {sim40FT.isValid ? `${sim40FT.cartons.toLocaleString()} 카톤` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">예상 총 중량</span>
                        <span className="font-bold font-mono text-zinc-800 dark:text-zinc-200 text-xs">
                          {sim40FT.isValid ? `${sim40FT.totalWeight} kg` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">예상 총 CBM</span>
                        <span className="font-bold font-mono text-zinc-800 dark:text-zinc-200 text-xs">
                          {sim40FT.isValid ? `${sim40FT.totalCbm} CBM` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between pt-0.5">
                        <span className="text-[10px] text-zinc-450 dark:text-zinc-500">컨테이너 용량</span>
                        <span className="font-semibold text-[11px] text-zinc-600 dark:text-zinc-400">
                          58 CBM
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Effective Saved Values Input */}
                  <div className="space-y-2 mt-4 pt-3 border-t border-zinc-200 dark:border-zinc-850">
                    <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">저장된 컨테이너 적재값:</p>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">수량(카톤)</label>
                        <input
                          type="number"
                          value={ovC40Qty}
                          onChange={(e) => setOvC40Qty(e.target.value)}
                          placeholder="0"
                          className="block w-full text-center rounded-md border border-zinc-300 py-1.5 text-sm font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">중량(kg)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={ovC40Weight}
                          onChange={(e) => setOvC40Weight(e.target.value)}
                          placeholder="0.00"
                          className="block w-full text-center rounded-md border border-zinc-300 py-1.5 text-sm font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">총 CBM</label>
                        <input
                          type="number"
                          step="0.001"
                          value={ovC40Cbm}
                          onChange={(e) => setOvC40Cbm(e.target.value)}
                          placeholder="0.000"
                          className="block w-full text-center rounded-md border border-zinc-300 py-1.5 text-sm font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* 40HQ Container */}
                <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/30 dark:bg-zinc-950/20 space-y-4 flex flex-col justify-between">
                  <div>
                    <div className="flex justify-between items-center border-b border-zinc-200 dark:border-zinc-850 pb-2 mb-3">
                      <div>
                        <span className="font-extrabold text-xs text-zinc-900 dark:text-white block">40HQ Container</span>
                        <span className="text-[10px] text-zinc-450 dark:text-zinc-500 font-semibold">최대 68 CBM</span>
                      </div>
                      <button
                        type="button"
                        onClick={apply40hqSimulation}
                        disabled={!sim40HQ.isValid}
                        className="rounded bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-indigo-950 dark:hover:bg-indigo-900 text-indigo-700 dark:text-indigo-300 font-bold text-[10px] px-2 py-1 cursor-pointer transition-colors"
                      >
                        시뮬레이션 값 적용
                      </button>
                    </div>
                    
                    {/* Simulator output */}
                    <div className="space-y-2 bg-white dark:bg-zinc-950 p-3 rounded-lg border border-zinc-200/80 dark:border-zinc-900 text-xs">
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">예상 상품 수량</span>
                        <span className="font-extrabold font-mono text-indigo-650 dark:text-indigo-400 text-xs">
                          {sim40HQ.isValid ? `${sim40HQ.products.toLocaleString()} 개` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">예상 카톤 수량</span>
                        <span className="font-extrabold font-mono text-zinc-800 dark:text-zinc-200 text-xs">
                          {sim40HQ.isValid ? `${sim40HQ.cartons.toLocaleString()} 카톤` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">예상 총 중량</span>
                        <span className="font-bold font-mono text-zinc-800 dark:text-zinc-200 text-xs">
                          {sim40HQ.isValid ? `${sim40HQ.totalWeight} kg` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-900 pb-1.5">
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">예상 총 CBM</span>
                        <span className="font-bold font-mono text-zinc-800 dark:text-zinc-200 text-xs">
                          {sim40HQ.isValid ? `${sim40HQ.totalCbm} CBM` : "-"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between pt-0.5">
                        <span className="text-[10px] text-zinc-450 dark:text-zinc-500">컨테이너 용량</span>
                        <span className="font-semibold text-[11px] text-zinc-600 dark:text-zinc-400">
                          68 CBM
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Effective Saved Values Input */}
                  <div className="space-y-2 mt-4 pt-3 border-t border-zinc-200 dark:border-zinc-850">
                    <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">저장된 컨테이너 적재값:</p>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">수량(카톤)</label>
                        <input
                          type="number"
                          value={ovC40hqQty}
                          onChange={(e) => setOvC40hqQty(e.target.value)}
                          placeholder="0"
                          className="block w-full text-center rounded-md border border-zinc-300 py-1.5 text-sm font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">중량(kg)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={ovC40hqWeight}
                          onChange={(e) => setOvC40hqWeight(e.target.value)}
                          placeholder="0.00"
                          className="block w-full text-center rounded-md border border-zinc-300 py-1.5 text-sm font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">총 CBM</label>
                        <input
                          type="number"
                          step="0.001"
                          value={ovC40hqCbm}
                          onChange={(e) => setOvC40hqCbm(e.target.value)}
                          placeholder="0.000"
                          className="block w-full text-center rounded-md border border-zinc-300 py-1.5 text-sm font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Media Tab */}
        {activeTab === "media" && (
          <div className="space-y-6">
            {/* Product Images Card */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-zinc-100 dark:border-zinc-850 pb-3 gap-3">
                <h3 className="text-sm font-bold text-zinc-900 dark:text-white flex items-center gap-2">
                  <span>제품 이미지 관리 (최대 10장)</span>
                  {mediaPending && (
                    <span className="text-[10px] text-indigo-650 dark:text-indigo-400 font-bold animate-pulse">
                      처리 중...
                    </span>
                  )}
                </h3>
                <div className="flex items-center gap-3 text-xs font-semibold text-zinc-600 dark:text-zinc-400 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800">
                  <span>등록된 이미지: <strong className="text-zinc-900 dark:text-white font-bold">{localImages.length}개</strong></span>
                  <span className="text-zinc-300 dark:text-zinc-700">|</span>
                  <span>추가 대기 이미지: <strong className="text-indigo-650 dark:text-indigo-400 font-bold">{pendingImages.length}개</strong></span>
                  <span className="text-zinc-300 dark:text-zinc-700">|</span>
                  <span>최대: <strong className="text-zinc-700 dark:text-zinc-300 font-bold">10개</strong></span>
                </div>
              </div>

              {/* Upload Guidelines Helper Section */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold text-zinc-900 dark:text-zinc-100">
                  <span>💡</span>
                  <span>제품 이미지 업로드 가이드 (Upload Guidelines)</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2 text-[11px] text-zinc-600 dark:text-zinc-400">
                  <div className="flex items-center gap-1.5 bg-white dark:bg-zinc-950 p-2 rounded-lg border border-zinc-200/70 dark:border-zinc-850">
                    <span className="font-semibold text-zinc-700 dark:text-zinc-300">최대 등록 수:</span>
                    <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">최대 10장</span>
                  </div>
                  <div className="flex items-center gap-1.5 bg-white dark:bg-zinc-950 p-2 rounded-lg border border-zinc-200/70 dark:border-zinc-850">
                    <span className="font-semibold text-zinc-700 dark:text-zinc-300">허용 확장자:</span>
                    <span className="font-mono font-bold text-zinc-800 dark:text-zinc-200">JPG, PNG, WEBP</span>
                  </div>
                  <div className="flex items-center gap-1.5 bg-white dark:bg-zinc-950 p-2 rounded-lg border border-zinc-200/70 dark:border-zinc-850">
                    <span className="font-semibold text-zinc-700 dark:text-zinc-300">파일당 용량:</span>
                    <span className="font-mono font-bold text-zinc-800 dark:text-zinc-200">최대 10MB</span>
                  </div>
                  <div className="flex items-center gap-1.5 bg-white dark:bg-zinc-950 p-2 rounded-lg border border-zinc-200/70 dark:border-zinc-850">
                    <span className="font-semibold text-zinc-700 dark:text-zinc-300">권장 해상도:</span>
                    <span className="font-mono font-bold text-zinc-800 dark:text-zinc-200">1000×1000px 이상 (1:1)</span>
                  </div>
                </div>
              </div>

              {mediaError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs font-semibold dark:bg-rose-950/20 dark:border-rose-900 dark:text-rose-450">
                  ⚠️ {mediaError}
                </div>
              )}

              {/* Images list */}
              {localImages.length === 0 ? (
                <p className="mt-4 text-xs text-zinc-400 dark:text-zinc-500 py-6 text-center">등록된 제품 이미지가 없습니다. 아래에서 이미지를 추가해 주세요.</p>
              ) : (
                <div className="space-y-3">
                  <p className="text-[11px] text-zinc-500 flex items-center gap-1.5 bg-zinc-50 dark:bg-zinc-950/40 p-2.5 rounded-lg border border-zinc-150 dark:border-zinc-850">
                    <span>💡</span>
                    <span>이미지를 마우스로 드래그 앤 드롭하여 순서를 변경할 수 있습니다. <strong>(1번 이미지가 자동으로 대표 이미지로 설정됩니다)</strong></span>
                  </p>
                  <div className="flex flex-wrap gap-4 pt-1">
                    {localImages.map((img, i) => (
                      <div
                        key={img.id}
                        draggable
                        onDragStart={(e) => handleDragStart(e, i)}
                        onDragOver={(e) => handleDragOver(e, i)}
                        onDragEnd={handleDragEnd}
                        className={`relative group border rounded-lg p-1.5 bg-zinc-50/50 dark:bg-zinc-950 shadow-sm transition-all hover:shadow cursor-grab active:cursor-grabbing ${
                          draggedIndex === i
                            ? "opacity-40 border-dashed border-indigo-500 ring-2 ring-indigo-500/20"
                            : i === 0
                              ? "border-amber-500 dark:border-amber-400 border-2 shadow-amber-100/50 dark:shadow-none ring-2 ring-amber-500/10"
                              : "border-zinc-150 dark:border-zinc-800"
                        }`}
                      >
                        {img.url ? (
                          <img
                            src={img.url}
                            alt={`제품 이미지 ${i + 1}`}
                            className="h-28 w-28 rounded-lg object-cover pointer-events-none select-none"
                          />
                        ) : (
                          <div className="h-28 w-28 rounded-lg flex items-center justify-center text-[10px] text-rose-500 font-bold bg-zinc-100 dark:bg-zinc-800">로딩 실패</div>
                        )}
                        {/* Position Badge */}
                        {i === 0 ? (
                          <span className="absolute top-2 left-2 rounded bg-amber-500 text-white px-2 py-0.5 text-[9px] font-extrabold shadow-sm border border-amber-400">
                            대표 이미지
                          </span>
                        ) : (
                          <span className="absolute top-2 left-2 rounded bg-zinc-900/70 backdrop-blur px-1.5 py-0.5 text-[9px] font-bold text-white">
                            서브 {i}
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => handleImageDelete(img.id)}
                          disabled={mediaPending}
                          className="mt-2 w-full text-center text-[10px] font-bold text-rose-600 hover:text-rose-800 hover:underline cursor-pointer disabled:opacity-50 py-1"
                        >
                          이미지 삭제
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Staging Area for Selected Pending Files */}
              {pendingImages.length > 0 && (
                <div className="mt-4 p-4 rounded-xl border-2 border-indigo-500 bg-indigo-50/50 dark:border-indigo-900/60 dark:bg-indigo-950/30 shadow-md space-y-4">
                  <div className="flex items-center justify-between border-b border-indigo-100 dark:border-indigo-900/60 pb-2.5">
                    <span className="text-xs font-bold text-indigo-950 dark:text-indigo-200 flex items-center gap-2">
                      <span className="text-base">📸</span>
                      <span>
                        추가 대기 목록 ({pendingImages.length}개 선택됨
                        {pendingImages.some((p) => p.error) && (
                          <span className="text-rose-600 dark:text-rose-400 font-bold ml-1.5 text-[11px]">
                            • {pendingImages.filter((p) => p.error).length}개 오류
                          </span>
                        )}
                        )
                      </span>
                    </span>
                    <span className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                      아래 [선택한 이미지 {pendingImages.filter((p) => !p.error).length}개 추가] 버튼을 눌러야 저장됩니다.
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-3 pt-1">
                    {pendingImages.map((img) => (
                      <div
                        key={img.id}
                        className={`relative group border rounded-xl p-2 bg-white dark:bg-zinc-900 shadow-sm w-36 flex flex-col items-center text-center ${
                          img.error
                            ? "border-rose-400 dark:border-rose-700 ring-2 ring-rose-400/20 bg-rose-50/20 dark:bg-rose-950/20"
                            : "border-indigo-200 dark:border-indigo-800"
                        }`}
                      >
                        <div className="relative w-full h-24">
                          <img
                            src={img.previewUrl}
                            alt={img.file.name}
                            className="h-24 w-full rounded-lg object-cover border border-zinc-100 dark:border-zinc-800"
                          />
                          {img.error && (
                            <div className="absolute inset-0 bg-black/50 rounded-lg flex items-center justify-center p-1">
                              <span className="text-[10px] font-extrabold text-white bg-rose-600/90 px-1.5 py-0.5 rounded shadow">
                                업로드 불가
                              </span>
                            </div>
                          )}
                        </div>
                        <p className="mt-1.5 text-[11px] font-bold text-zinc-900 dark:text-white truncate w-full px-1" title={img.file.name}>
                          {img.file.name}
                        </p>
                        <p className="text-[10px] text-zinc-500 dark:text-zinc-400 font-mono">
                          {img.formattedSize}
                        </p>

                        {img.error && (
                          <p className="mt-1 text-[10px] font-bold text-rose-600 dark:text-rose-400 leading-tight px-1 break-words w-full">
                            ⚠️ {img.error}
                          </p>
                        )}

                        <button
                          type="button"
                          onClick={() => handleRemovePendingImage(img.id)}
                          className="mt-2 w-full rounded-md bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 text-[10px] font-bold py-1 border border-rose-200 dark:border-rose-900/60 transition-colors cursor-pointer flex items-center justify-center gap-1"
                          title="이 선택 파일 제외"
                        >
                          <span>✕</span>
                          <span>제외</span>
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="pt-3 border-t border-indigo-100 dark:border-indigo-900/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <p className="text-xs text-indigo-900 dark:text-indigo-200 font-semibold">
                      {pendingImages.filter((p) => !p.error).length > 0
                        ? `유효한 ${pendingImages.filter((p) => !p.error).length}개의 이미지를 업로드할 수 있습니다.`
                        : "선택된 파일 중 업로드 가능한 파일이 없습니다. 오류 항목을 확인해주세요."}
                    </p>
                    <button
                      type="button"
                      onClick={handleUploadPendingImages}
                      disabled={uploadingImages || pendingImages.filter((p) => !p.error).length === 0}
                      className="rounded-xl bg-indigo-650 hover:bg-indigo-700 active:scale-95 text-white px-6 py-2.5 text-xs font-extrabold shadow-lg transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 border border-indigo-500 ring-2 ring-indigo-500/30 shrink-0"
                    >
                      {uploadingImages ? (
                        <>
                          <svg className="animate-spin h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                          </svg>
                          <span>이미지 업로드 중...</span>
                        </>
                      ) : (
                        <>
                          <span>📤</span>
                          <span>선택한 이미지 {pendingImages.filter((p) => !p.error).length}개 추가</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {localImages.length + pendingImages.length < 10 && (
                <div className="mt-6 border-t border-zinc-100 dark:border-zinc-850 pt-4 flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="flex-1">
                    <label className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      컴퓨터에서 이미지 선택 (다중 선택 가능)
                    </label>
                    <input
                      id="product-images-dropzone"
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      multiple
                      disabled={mediaPending}
                      onChange={handleImageSelect}
                      className="block w-full text-xs text-zinc-500 dark:text-zinc-400 file:mr-4 file:py-1.5 file:px-3.5 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-zinc-100 file:text-zinc-700 dark:file:bg-zinc-800 dark:file:text-zinc-300 hover:file:bg-zinc-200 dark:hover:file:bg-zinc-750 cursor-pointer disabled:opacity-50"
                    />
                  </div>
                  <div className="text-[11px] text-zinc-400 self-end pb-1.5 font-medium">
                    (등록 가능: <strong className="text-zinc-700 dark:text-zinc-300 font-mono">{10 - localImages.length - pendingImages.length}</strong>장 남음)
                  </div>
                </div>
              )}

              {/* Videos list */}
              <div className="pt-6 border-t border-zinc-100 dark:border-zinc-850 space-y-4">
                <h4 className="text-xs font-bold text-zinc-800 dark:text-white font-sans">등록 상품 홍보 동영상 ({videoUrls.length}개)</h4>
                {videoUrls.length > 0 ? (
                  <div className="grid gap-6 sm:grid-cols-2">
                    {videoRows.map((v, idx) => {
                      const url = videoUrls[idx];
                      return (
                        <div key={v.id} className="p-3.5 rounded-lg border border-zinc-150 bg-zinc-50/50 dark:border-zinc-800 dark:bg-zinc-950/40 flex flex-col justify-between gap-3 shadow-sm">
                          <div className="space-y-2 text-xs">
                            {v.video_url ? (
                              <p className="truncate">외부 링크: <a href={v.video_url} target="_blank" rel="noreferrer" className="text-indigo-650 hover:underline font-mono dark:text-indigo-400">{v.video_url}</a></p>
                            ) : (
                              <p className="text-zinc-650 dark:text-zinc-400">직접 업로드 비디오 파일</p>
                            )}
                            {v.video_url ? (
                              <div className="aspect-video w-full rounded-lg overflow-hidden border border-zinc-200 bg-black flex items-center justify-center text-xs text-zinc-400">
                                {v.video_url.includes("youtube.com") || v.video_url.includes("youtu.be") ? (
                                  <iframe
                                    width="100%"
                                    height="100%"
                                    src={`https://www.youtube.com/embed/${
                                      v.video_url.includes("watch?v=")
                                        ? v.video_url.split("watch?v=")[1]?.split("&")[0]
                                        : v.video_url.split("/").pop()
                                    }`}
                                    title="YouTube video"
                                    frameBorder="0"
                                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                    allowFullScreen
                                  ></iframe>
                                ) : (
                                  <a href={v.video_url} target="_blank" rel="noreferrer" className="text-indigo-650 hover:underline font-bold px-2 py-1 dark:text-indigo-400">
                                    외부 동영상 링크 열기 ↗
                                  </a>
                                )}
                              </div>
                            ) : (
                              url && (
                                <div className="max-w-md rounded border border-zinc-200 overflow-hidden shadow-sm aspect-video">
                                  <video src={url} controls className="w-full h-full object-contain bg-black" />
                                </div>
                              )
                            )}
                          </div>
                          <div className="flex justify-between items-center pt-2 border-t border-zinc-100 dark:border-zinc-800">
                            <span className="text-[9px] font-bold text-zinc-400 uppercase tracking-wider">
                              {v.video_url ? "외부 링크" : "직접 업로드"}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleVideoDelete(v.id)}
                              disabled={mediaPending}
                              className="text-[10px] font-bold text-rose-600 hover:text-rose-800 hover:underline cursor-pointer disabled:opacity-50"
                            >
                              동영상 삭제
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-zinc-400 italic py-3 text-center">등록된 홍보 동영상이 없습니다.</p>
                )}

                {/* Add Video Options */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t border-zinc-100 dark:border-zinc-850 pt-4">
                  {/* Video Link form */}
                  <form onSubmit={handleVideoLinkUpload} className="space-y-2">
                    <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-450 block">
                      방법 A: 외부 동영상 링크 등록 (YouTube 등)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        placeholder="https://www.youtube.com/watch?v=..."
                        value={videoLinkInput}
                        onChange={(e) => setVideoLinkInput(e.target.value)}
                        disabled={mediaPending}
                        className="flex-1 rounded border border-zinc-200 px-3 py-1.5 text-xs text-zinc-900 bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:text-white outline-none focus:border-zinc-950 disabled:opacity-50"
                      />
                      <button
                        type="submit"
                        disabled={mediaPending}
                        className="rounded-lg border border-zinc-300 px-4 py-1.5 text-xs font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-850 cursor-pointer disabled:opacity-50"
                      >
                        링크 등록
                      </button>
                    </div>
                  </form>

                  {/* Video File form */}
                  <form onSubmit={handleVideoFileUpload} className="space-y-2">
                    <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-455 block">
                      방법 B: 동영상 파일 직접 업로드 (MP4 등)
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="file"
                        accept="video/mp4,video/quicktime,video/webm"
                        disabled={mediaPending}
                        className="block text-xs text-zinc-500 dark:text-zinc-400 file:mr-4 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-zinc-100 file:text-zinc-700 dark:file:bg-zinc-800 dark:file:text-zinc-300 hover:file:bg-zinc-200 dark:hover:file:bg-zinc-750 cursor-pointer disabled:opacity-50"
                      />
                      <button
                        type="submit"
                        disabled={mediaPending}
                        className="rounded-lg border border-zinc-300 px-4 py-1.5 text-xs font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-850 cursor-pointer disabled:opacity-50"
                      >
                        비디오 파일 업로드
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Regulatory & Compliance Tab */}
        {activeTab === "certs" && (
          <div className="space-y-6">
            <ProductRegulatoryComplianceTab
              productId={product.id}
              companyId={product.company_id}
              isAdmin={true}
              readOnly={false}
              product={product}
            />
          </div>
        )}

        {/* Curation Tab */}
        {activeTab === "curation" && (
          <div className="space-y-6">
            {/* 1. 큐레이션 기본 정보 설정 */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <h3 className="text-xs font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-wider border-b border-zinc-100 pb-2 dark:border-zinc-800">
                큐레이션 기본 설정
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* 큐레이션 상태 */}
                <div className="space-y-1.5">
                  <div className="flex items-center">
                    <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-450">큐레이션 상태 (Curation Status)</label>
                    <div className="relative group/tooltip inline-block ml-1.5 align-middle cursor-pointer">
                      <span className="text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-350 text-xs">ⓘ</span>
                      <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 w-64 p-3 bg-zinc-950 text-white rounded-lg shadow-xl text-[10px] leading-relaxed transition-all duration-200 opacity-0 invisible group-hover/tooltip:opacity-100 group-hover/tooltip:visible z-50 font-normal">
                        <p className="font-bold border-b border-zinc-800 pb-1 mb-1">Curation Status 안내</p>
                        <ul className="space-y-1">
                          <li><strong>Not Reviewed</strong>: 아직 검토하지 않은 상품</li>
                          <li><strong>Candidate</strong>: 큐레이션 후보로 평가 중</li>
                          <li><strong>Approved</strong>: 큐레이션 사용 승인 완료</li>
                          <li><strong>Active</strong>: 현재 실제 Curation Set에서 사용 중</li>
                          <li><strong>Hold</strong>: 일시적으로 사용 보류</li>
                          <li><strong>Removed</strong>: 큐레이션 대상에서 제외</li>
                        </ul>
                      </div>
                    </div>
                  </div>
                  <select
                    value={curationStatus}
                    onChange={(e) => {
                      setCurationStatus(e.target.value);
                      // Update next review automatically if empty or unset
                      if (!ovNextReviewDate) {
                        setOvNextReviewDate(get90DaysLater(ovLastReviewDate || getEasternTodayString()));
                      }
                    }}
                    className="w-full rounded border border-zinc-200 p-2.5 text-xs text-zinc-900 bg-white dark:border-zinc-850 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none font-bold"
                  >
                    <option value="NOT_REVIEWED">Not Reviewed (미검토)</option>
                    <option value="CANDIDATE">Candidate (후보)</option>
                    <option value="APPROVED">Approved (승인)</option>
                    <option value="ACTIVE">Active (활성)</option>
                    <option value="HOLD">Hold (보류)</option>
                    <option value="REMOVED">Removed (제외)</option>
                  </select>
                </div>

                {/* 큐레이션 역할 */}
                <div className="space-y-1.5">
                  <div className="flex items-center">
                    <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-450">큐레이션 역할 (Curation Role)</label>
                    <div className="relative group/tooltip inline-block ml-1.5 align-middle cursor-pointer">
                      <span className="text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-350 text-xs">ⓘ</span>
                      <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 w-64 p-3 bg-zinc-950 text-white rounded-lg shadow-xl text-[10px] leading-relaxed transition-all duration-200 opacity-0 invisible group-hover/tooltip:opacity-100 group-hover/tooltip:visible z-50 font-normal">
                        <p className="font-bold border-b border-zinc-800 pb-1 mb-1">Curation Role 안내</p>
                        <ul className="space-y-1">
                          <li><strong>Hero</strong>: 카테고리를 대표하는 핵심/추천 상품</li>
                          <li><strong>Core</strong>: 지속적으로 유지해야 하는 기본 상품</li>
                          <li><strong>Traffic</strong>: 고객 유입과 구매를 유도하는 상품</li>
                          <li><strong>Trend</strong>: 현재 K-Beauty 트렌드를 반영하는 상품</li>
                          <li><strong>Margin</strong>: Retailer 수익성이 높은 상품</li>
                          <li><strong>Trial</strong>: 시장 반응 테스트용 상품</li>
                          <li><strong>Support</strong>: 카테고리 구성을 보완하는 상품</li>
                        </ul>
                      </div>
                    </div>
                  </div>
                  <select
                    value={curationRole}
                    onChange={(e) => setCurationRole(e.target.value)}
                    className="w-full rounded border border-zinc-200 p-2.5 text-xs text-zinc-900 bg-white dark:border-zinc-850 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none font-bold"
                  >
                    <option value="HERO">Hero (핵심 유입 제품)</option>
                    <option value="CORE">Core (표준 구성)</option>
                    <option value="TRAFFIC">Traffic (볼륨 및 인지도 유도)</option>
                    <option value="TREND">Trend (시즌 트렌드 대응)</option>
                    <option value="MARGIN">Margin (수익률 특화)</option>
                    <option value="TRIAL">Trial (초기 매대 진입 테스트)</option>
                    <option value="SUPPORT">Support (기타 보완 제품)</option>
                  </select>
                </div>

                {/* 담당 큐레이터 (Searchable Dropdown) */}
                <div className="space-y-1.5 relative">
                  <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-455">담당 큐레이터 (Curator)</label>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setIsCuratorOpen(!isCuratorOpen)}
                      className="w-full rounded border border-zinc-200 p-2.5 text-xs text-left text-zinc-900 bg-white dark:border-zinc-850 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none font-medium flex items-center justify-between cursor-pointer"
                    >
                      <span className="truncate">
                        {curators.find((c) => c.id === ovCurator)
                          ? `${curators.find((c) => c.id === ovCurator)?.name} (${curators.find((c) => c.id === ovCurator)?.email})`
                          : "담당 큐레이터 선택 (미지정)"}
                      </span>
                      <span className="text-zinc-400 text-[10px]">▼</span>
                    </button>

                    {isCuratorOpen && (
                      <div className="absolute left-0 right-0 mt-1 z-50 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-md shadow-lg max-h-60 flex flex-col overflow-hidden">
                        <div className="p-2 border-b border-zinc-100 dark:border-zinc-800">
                          <input
                            type="text"
                            value={curatorSearch}
                            onChange={(e) => setCuratorSearch(e.target.value)}
                            placeholder="이름 또는 이메일 검색..."
                            className="w-full p-1.5 text-xs rounded border border-zinc-200 dark:border-zinc-800 dark:bg-zinc-950 dark:text-white outline-none focus:border-zinc-950"
                          />
                        </div>
                        <div className="overflow-y-auto flex-1 divide-y divide-zinc-55 dark:divide-zinc-850">
                          <button
                            type="button"
                            onClick={() => {
                              setOvCurator("");
                              setIsCuratorOpen(false);
                              setCuratorSearch("");
                            }}
                            className="w-full text-left p-2.5 text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800/40 text-red-600 dark:text-red-400 font-bold"
                          >
                            비우기 (미지정)
                          </button>
                          {curators
                            .filter(
                              (c) =>
                                c.name.toLowerCase().includes(curatorSearch.toLowerCase()) ||
                                c.email.toLowerCase().includes(curatorSearch.toLowerCase())
                            )
                            .map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => {
                                  setOvCurator(c.id);
                                  setIsCuratorOpen(false);
                                  setCuratorSearch("");
                                }}
                                className={`w-full text-left p-2.5 text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800/40 ${
                                  ovCurator === c.id
                                    ? "bg-zinc-55 font-bold text-zinc-900 dark:bg-zinc-800 dark:text-white"
                                    : "text-zinc-700 dark:text-zinc-350"
                                }`}
                              >
                                {c.name} ({c.email})
                              </button>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* 검토 일자 피커 및 간편 일수 입력 툴 */}
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">최종 검토일</label>
                    <input
                      type="date"
                      value={ovLastReviewDate}
                      disabled
                      className="w-full rounded border border-zinc-200 p-2 text-xs text-zinc-400 bg-zinc-50 dark:border-zinc-850 dark:bg-zinc-950 dark:text-zinc-500 focus:outline-none cursor-not-allowed font-medium"
                    />
                    <span className="text-[9px] text-zinc-400 dark:text-zinc-500 block">* 저장 시 당일로 자동 갱신됩니다.</span>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-bold text-zinc-650 dark:text-zinc-450">차기 검토 예정일 설정</label>
                    <div className="flex gap-2">
                      <select
                        value={reviewInterval}
                        onChange={(e) => {
                          const val = e.target.value;
                          setReviewInterval(val);
                          if (val !== "custom") {
                            const days = parseInt(val);
                            setCustomReviewDays(days);
                            updateNextReviewDate(days, ovLastReviewDate || getEasternTodayString());
                          }
                        }}
                        className="rounded border border-zinc-200 p-1.5 text-xs text-zinc-900 bg-white dark:border-zinc-850 dark:bg-zinc-950 dark:text-white outline-none font-semibold flex-1"
                      >
                        <option value="14">14일 후</option>
                        <option value="30">30일 후</option>
                        <option value="90">90일 후 (기본)</option>
                        <option value="120">120일 후</option>
                        <option value="custom">직접 일수 입력</option>
                      </select>
                      {reviewInterval === "custom" && (
                        <div className="flex items-center gap-1 shrink-0">
                          <input
                            type="number"
                            min="1"
                            value={customReviewDays}
                            onChange={(e) => {
                              const days = parseInt(e.target.value) || 0;
                              setCustomReviewDays(days);
                              updateNextReviewDate(days, ovLastReviewDate || getEasternTodayString());
                            }}
                            className="w-16 rounded border border-zinc-200 dark:border-zinc-800 dark:bg-zinc-950 dark:text-white p-1 text-xs outline-none focus:border-zinc-950 font-bold"
                          />
                          <span className="text-[10px] text-zinc-400">일 후</span>
                        </div>
                      )}
                    </div>
                    <input
                      type="date"
                      value={ovNextReviewDate}
                      onChange={(e) => {
                        setOvNextReviewDate(e.target.value);
                        setReviewInterval("custom"); // Manually chosen date -> set custom
                      }}
                      className="w-full rounded border border-zinc-200 p-1.5 text-xs text-zinc-900 bg-white dark:border-zinc-850 dark:bg-zinc-950 dark:text-white focus:border-zinc-950 outline-none font-medium mt-1.5"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* 2. Display Program & AP 3x6 설정 Matrix */}
            <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
              <div className="border-b border-zinc-100 pb-2 dark:border-zinc-800">
                <h3 className="text-xs font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">
                  Display Program Assortment Matrix
                </h3>
                <p className="text-[10px] text-zinc-400 dark:text-zinc-500 mt-1">각 6개 AP별로 이 상품이 가질 진열 역할(Required / Core / Optional / Test)을 정하고 미진열은 Exclude로 선택합니다.</p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/50">
                      <th className="p-3 font-bold text-zinc-500 dark:text-zinc-455 w-1/4">Assortment Profile (AP)</th>
                      {(() => {
                        const order: Record<string, number> = { START_4FT: 1, GROW_8FT: 2, EXPAND_12FT: 3 };
                        const sortedProgs = [...displayPrograms].sort((a, b) => {
                          const orderA = order[a.code] || 999;
                          const orderB = order[b.code] || 999;
                          return orderA !== orderB ? orderA - orderB : a.code.localeCompare(b.code);
                        });
                        return sortedProgs.map((p) => (
                          <th key={p.code} className="p-3 font-bold text-zinc-550 dark:text-zinc-350 text-center w-1/4">
                            <div className="flex flex-col items-center gap-1">
                              <span className="whitespace-nowrap">{p.name}</span>
                              <button
                                type="button"
                                onClick={() => {
                                  const apCodes = Array.from(new Set(apProfiles.map((ap) => ap.code))).sort((a, b) => a.localeCompare(b));
                                  const firstApCode = apCodes[0];
                                  if (firstApCode) {
                                    const sourceKey = `${p.code}:${firstApCode}`;
                                    const sourceVal = ovMatrix[sourceKey] || "EXCLUDE";
                                    setOvMatrix((prev) => {
                                      const next = { ...prev };
                                      apCodes.forEach((code) => {
                                        next[`${p.code}:${code}`] = sourceVal;
                                      });
                                      return next;
                                    });
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded bg-zinc-100 hover:bg-zinc-200 px-1.5 py-0.5 text-[9px] font-bold text-zinc-600 transition-colors border border-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 dark:border-zinc-700 dark:text-zinc-400 mt-1 cursor-pointer"
                                title="AP-01 설정을 하위 모든 AP에 일괄 복사합니다."
                              >
                                <span>⬇️ 일괄 적용</span>
                              </button>
                            </div>
                          </th>
                        ));
                      })()}
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const apCodes = Array.from(new Set(apProfiles.map((p) => p.code))).sort((a, b) => a.localeCompare(b));
                      return apCodes.map((apCode) => {
                        const order: Record<string, number> = { START_4FT: 1, GROW_8FT: 2, EXPAND_12FT: 3 };
                        const sortedProgs = [...displayPrograms].sort((a, b) => {
                          const orderA = order[a.code] || 999;
                          const orderB = order[b.code] || 999;
                          return orderA !== orderB ? orderA - orderB : a.code.localeCompare(b.code);
                        });

                        const sampleProfile = apProfiles.find((p) => p.code === apCode);
                        const nameLabel = sampleProfile?.name
                          .replace(/^(START|GROW|EXPAND)[-\s]?(4FT|8FT|12FT)[-\s]*/i, "") || apCode;

                        return (
                          <tr key={apCode} className="border-b border-zinc-100 dark:border-zinc-850 hover:bg-zinc-50/20 dark:hover:bg-zinc-950/20">
                            <td className="p-3 font-bold text-zinc-800 dark:text-zinc-200">
                              <div className="flex items-center gap-1.5">
                                <span>{apCode} · {nameLabel}</span>
                                <div className="relative group/ap-tooltip inline-block cursor-pointer align-middle">
                                  <span className="text-zinc-400 hover:text-zinc-650 dark:text-zinc-500 text-xs">ⓘ</span>
                                  <div className="absolute left-full top-1/2 -translate-y-1/2 ml-2 w-72 p-3 bg-zinc-950 text-white rounded-lg shadow-xl text-[10px] leading-relaxed transition-all duration-200 opacity-0 invisible group-hover/ap-tooltip:opacity-100 group-hover/ap-tooltip:visible z-50 font-normal normal-case">
                                    <p className="font-bold border-b border-zinc-800 pb-1 mb-1.5">AP 세부 설명 ({apCode})</p>
                                    <div className="space-y-1.5">
                                      {sortedProgs.map((p) => {
                                        const apProfile = apProfiles.find((ap) => ap.display_program === p.code && ap.code === apCode);
                                        return apProfile ? (
                                          <p key={p.code}><strong>{p.name}:</strong> {apProfile.description || "설명 없음"}</p>
                                        ) : null;
                                      })}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </td>
                            {sortedProgs.map((prog) => {
                              const matrixKey = `${prog.code}:${apCode}`;
                              const val = ovMatrix[matrixKey] || "EXCLUDE";
                              return (
                                <td key={prog.code} className="p-2 text-center">
                                  <select
                                    value={val}
                                    onChange={(e) => {
                                      const newVal = e.target.value;
                                      setOvMatrix((prev) => ({ ...prev, [matrixKey]: newVal }));
                                    }}
                                    className={`rounded border p-1.5 text-xs focus:border-zinc-950 outline-none w-[90%] font-semibold ${
                                      val === "EXCLUDE"
                                        ? "border-zinc-200 bg-zinc-50 text-zinc-400 dark:border-zinc-850 dark:bg-zinc-950 dark:text-zinc-600"
                                        : val === "REQUIRED"
                                        ? "border-emerald-250 bg-emerald-50 text-emerald-800 dark:border-emerald-950 dark:bg-emerald-950/20 dark:text-emerald-450"
                                        : val === "CORE"
                                        ? "border-indigo-250 bg-indigo-50 text-indigo-800 dark:border-indigo-950 dark:bg-indigo-950/20 dark:text-indigo-450"
                                        : val === "OPTIONAL"
                                        ? "border-amber-250 bg-amber-50 text-amber-800 dark:border-amber-950 dark:bg-amber-950/20 dark:text-amber-450"
                                        : "border-sky-250 bg-sky-50 text-sky-800 dark:border-sky-950 dark:bg-sky-950/20 dark:text-sky-450"
                                    }`}
                                  >
                                    <option value="EXCLUDE">Exclude (미진열)</option>
                                    <option value="REQUIRED">Required (필수 진열)</option>
                                    <option value="CORE">Core (표준 진열)</option>
                                    <option value="OPTIONAL">Optional (선택 진열)</option>
                                    <option value="TEST">Test (임시 테스트)</option>
                                  </select>
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })
                    })()}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Evaluation Tab (KSN-EVAL-003 / KSN-EVAL-006) */}
        {activeTab === "evaluation" && (
          <div className="space-y-6">
            <ProductEvaluationTab
              ref={evaluationTabRef}
              productId={product.id}
              initialData={initialEvaluationData}
              initialLoadError={initialEvaluationError}
              onDirtyChange={setIsEvaluationDirty}
              onOpenComplianceTab={() => handleTabSwitch("certs")}
              selectionStatus={selectionStatus}
              tradingStatus={tradingStatus}
              onUpdateProductStatus={handleSyncProductStatus}
              isUpdatingProductStatus={isUpdatingProductStatus}
              productStatusFeedback={productStatusFeedback}
            />
          </div>
        )}

        {/* History / Audit Log Tab */}
        {activeTab === "history" && (
          <div className="space-y-6">
            <ProductChangeHistoryTab logs={changeLogs} />
          </div>
        )}
      </div>

      {/* Bottom Save Button Row (Product Overrides — hidden on independent Evaluation tab) */}
      {activeTab !== "evaluation" && (
        <div className="flex items-center justify-between pt-4 border-t border-zinc-200 dark:border-zinc-800">
          <div>
            {isAnyDirty && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border border-amber-200 dark:border-amber-800/80">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                <span>저장되지 않은 변경사항이 있습니다.</span>
              </span>
            )}
          </div>
          <button
            onClick={handleSaveClick}
            disabled={isSaving}
            className="rounded bg-zinc-950 px-6 py-2.5 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-100 transition-colors shadow-md cursor-pointer flex items-center gap-1.5"
          >
            {isSaving ? "저장 중..." : "변경사항 저장"}
          </button>
        </div>
      )}

      {/* ADM-PROD-001: Delete Product Confirmation Modal */}
      {isDeleteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-fadeIn">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 space-y-5">
            <div className="flex items-center gap-3 text-rose-600 dark:text-rose-400">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-100 dark:bg-rose-950/50 text-xl">
                ⚠️
              </span>
              <div>
                <h3 className="text-base font-bold text-zinc-900 dark:text-white">
                  이 상품을 삭제하시겠습니까?
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Soft Delete 확인 안내
                </p>
              </div>
            </div>

            {/* Product Detail Card */}
            <div className="rounded-xl border border-zinc-150 bg-zinc-50/80 p-3.5 text-xs space-y-1.5 dark:border-zinc-800 dark:bg-zinc-950/50">
              <p className="font-bold text-zinc-900 dark:text-white">
                {product.name || product.name_en || "(상품명 없음)"}
              </p>
              <div className="flex flex-wrap gap-2 text-zinc-500 dark:text-zinc-400 font-mono text-[11px]">
                <span>Letusto SKU: <strong className="text-zinc-800 dark:text-zinc-200">{product.letusto_sku || "N/A"}</strong></span>
                <span>•</span>
                <span>브랜드 SKU: <strong className="text-zinc-800 dark:text-zinc-200">{product.manufacture_sku || "N/A"}</strong></span>
              </div>
            </div>

            <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
              삭제된 상품은 일반 상품 목록과 신규 발주/큐레이션 대상에서 제외되지만, 기존 주문(PO), 재고, 입고 및 거래 이력은 안전하게 유지됩니다.
            </p>

            <div className="flex justify-end gap-2.5 pt-2 border-t border-zinc-150 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setIsDeleteModalOpen(false)}
                disabled={deletePending}
                className="rounded-xl border border-zinc-200 bg-white px-4 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                취소 (Cancel)
              </button>
              <button
                type="button"
                onClick={handleDeleteProduct}
                disabled={deletePending}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50 transition-colors shadow-sm cursor-pointer"
              >
                {deletePending ? "삭제 중..." : "상품 삭제 (Delete Product)"}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Logistics Help Modal */}
      <LogisticsHelpModal
        isOpen={isLogisticsHelpOpen}
        onClose={() => setIsLogisticsHelpOpen(false)}
        initialSection={activeLogisticsHelpSection}
      />
    </div>
  );
}
