/**
 * KSN-BM-EMAIL-004: Marketing Resources Types, Constants & Public URL Helpers
 * Central management of externally downloadable marketing PDFs with version control.
 */

export const MARKETING_RESOURCE_CATEGORIES = [
  "PARTNERSHIP_INTRODUCTION",
  "COMPANY_PROFILE",
  "PROGRAM_GUIDE",
  "RETAIL_NETWORK",
  "CASE_STUDY",
  "PRODUCT_BRAND_INFO",
  "OTHER",
] as const;

export type MarketingResourceCategory = (typeof MARKETING_RESOURCE_CATEGORIES)[number];

export const MARKETING_RESOURCE_CATEGORY_LABELS: Record<
  MarketingResourceCategory,
  { en: string; ko: string }
> = {
  PARTNERSHIP_INTRODUCTION: { en: "Partnership Introduction", ko: "파트너십 소개서" },
  COMPANY_PROFILE: { en: "Company Profile", ko: "회사 소개서" },
  PROGRAM_GUIDE: { en: "Program Guide", ko: "프로그램 가이드" },
  RETAIL_NETWORK: { en: "Retail Network", ko: "리테일 네트워크" },
  CASE_STUDY: { en: "Case Study", ko: "성공 사례" },
  PRODUCT_BRAND_INFO: { en: "Product & Brand Information", ko: "제품 & 브랜드 정보" },
  OTHER: { en: "Other", ko: "기타 자료" },
};

export const MARKETING_RESOURCE_LANGUAGES = ["KO", "EN", "KO_EN"] as const;
export type MarketingResourceLanguage = (typeof MARKETING_RESOURCE_LANGUAGES)[number];

export const MARKETING_RESOURCE_LANGUAGE_LABELS: Record<
  MarketingResourceLanguage,
  { en: string; ko: string }
> = {
  KO: { en: "Korean", ko: "한국어 (KO)" },
  EN: { en: "English", ko: "영어 (EN)" },
  KO_EN: { en: "Bilingual (KO/EN)", ko: "국영문 병기 (KO/EN)" },
};

export const MARKETING_RESOURCE_STATUSES = ["DRAFT", "PUBLISHED", "UNPUBLISHED"] as const;
export type MarketingResourceStatus = (typeof MARKETING_RESOURCE_STATUSES)[number];

export const MARKETING_RESOURCE_VERSION_STATUSES = ["DRAFT", "PUBLISHED", "ARCHIVED"] as const;
export type MarketingResourceVersionStatus = (typeof MARKETING_RESOURCE_VERSION_STATUSES)[number];

export interface MarketingResourceVersionItem {
  id: string;
  resource_id: string;
  version_number: number;
  version_label: string;
  status: MarketingResourceVersionStatus;
  file_name: string;
  storage_path: string;
  mime_type: string;
  file_size: number;
  file_sha256: string;
  page_count: number | null;
  change_notes: string | null;
  uploaded_by: string | null;
  uploaded_by_email: string | null;
  published_by: string | null;
  published_by_email: string | null;
  published_at: string | null;
  created_at: string;
}

export interface MarketingResourceAuditLogItem {
  id: string;
  resource_id: string;
  version_id: string | null;
  action: string;
  actor_id: string | null;
  actor_email: string | null;
  summary: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface MarketingResourceItem {
  id: string;
  slug: string;
  name: string;
  category: MarketingResourceCategory;
  description: string | null;
  language: MarketingResourceLanguage;
  status: MarketingResourceStatus;
  is_public_approved: boolean;
  current_published_version_id: string | null;
  published_at: string | null;
  unpublished_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  // Computed / joined fields
  public_url: string;
  current_published_version: MarketingResourceVersionItem | null;
  latest_version: MarketingResourceVersionItem | null;
  version_count: number;
  has_pending_draft_version: boolean;
}

export interface MarketingResourceDetailResponse {
  resource: MarketingResourceItem;
  versions: MarketingResourceVersionItem[];
  audit_logs: MarketingResourceAuditLogItem[];
}

export interface PublishedMarketingResourceOption {
  id: string;
  slug: string;
  name: string;
  category: MarketingResourceCategory;
  language: MarketingResourceLanguage;
  version_label: string;
  public_url: string;
  file_name: string;
}

export const MARKETING_RESOURCE_STORAGE_PREFIX = "brand-comms/marketing-resources/";
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function normalizeResourceSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-\s_]+/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 120);
}

export function isValidResourceSlug(slug: string): boolean {
  return typeof slug === "string" && slug.length >= 2 && slug.length <= 120 && SLUG_PATTERN.test(slug);
}

export function isValidMarketingResourceStoragePath(storagePath: string | null | undefined): boolean {
  if (!storagePath || typeof storagePath !== "string") return false;
  if (storagePath.includes("..") || storagePath.includes("\\")) return false;
  return storagePath.startsWith(MARKETING_RESOURCE_STORAGE_PREFIX) && storagePath.toLowerCase().endsWith(".pdf");
}

/**
 * Resolves the canonical public base URL for externally accessible marketing PDFs.
 * Defaults to https://portal.kselectnetwork.com (the live Vercel deployment serving /resources/[slug]),
 * and supports overriding via NEXT_PUBLIC_MARKETING_RESOURCES_BASE_URL if a custom proxy is configured.
 */
export function getMarketingResourcesPublicBaseUrl(): string {
  const configured =
    typeof process !== "undefined"
      ? process.env.NEXT_PUBLIC_MARKETING_RESOURCES_BASE_URL?.trim()
      : undefined;
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, "");
  }
  return "https://portal.kselectnetwork.com";
}

export function buildMarketingResourcePublicUrl(slug: string): string {
  const base = getMarketingResourcesPublicBaseUrl();
  return `${base}/resources/${encodeURIComponent(slug.trim().toLowerCase())}`;
}

export function formatMarketingResourceFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
