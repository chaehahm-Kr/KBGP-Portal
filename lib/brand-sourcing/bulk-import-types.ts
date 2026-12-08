/**
 * Brand Marketing Excel Bulk Import — Canonical Domain Types & Constants
 * Task ID: KSN-BM-BULK-001
 *
 * Reuses existing Brand Sourcing canonical types (BusinessType, PrimaryProductCategory,
 * SourcingProvider, FieldOrigin) and maps 1:1 to existing sourcing_* tables.
 */

import type {
  BusinessType,
  PrimaryProductCategory,
  SourcingProvider,
} from "./types";

export const BM_BULK_MAX_COMPANIES = 1000;
export const BM_BULK_MAX_ADDITIONAL_CONTACTS = 5000;
export const BM_BULK_MAX_BRANDS = 5000;
export const BM_BULK_MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export const BM_BULK_SHEET_NAMES = {
  COMPANIES: "Companies",
  ADDITIONAL_CONTACTS: "Additional_Contacts",
  BRANDS: "Brands",
  ALLOWED_VALUES: "Allowed_Values",
  INSTRUCTIONS: "Instructions",
} as const;

export type BmBulkGrade = "A" | "B" | "C" | "UNRATED";
export type BmBulkWorkflowStatus = "DRAFT" | "REVIEWED" | "SAVED" | "ARCHIVED";

export type BmBulkRowClassification =
  | "NEW"
  | "UPDATE"
  | "DUPLICATE"
  | "REVIEW_REQUIRED"
  | "ERROR"
  | "EXCLUDED";

export type BmBulkResolutionAction =
  | "CREATE_NEW"
  | "ENRICH_EXISTING"
  | "EXPLICIT_FIELD_UPDATE"
  | "CREATE_SEPARATE"
  | "EXCLUDE";

export interface BmBulkColumnSpec {
  index: number;
  key: string;
  headerEn: string;
  headerKr: string;
  required: boolean;
  conditionalRequired?: boolean;
  textFormat?: boolean;
  multiValue?: boolean;
  width: number;
}

/**
 * Exact 24 approved columns for the Companies sheet.
 */
export const BM_COMPANIES_COLUMNS: BmBulkColumnSpec[] = [
  { index: 1, key: "companyReference", headerEn: "Company Reference", headerKr: "회사 참조 코드", required: false, conditionalRequired: true, textFormat: true, width: 20 },
  { index: 2, key: "companyName", headerEn: "Company Name", headerKr: "회사명", required: true, width: 26 },
  { index: 3, key: "companyNameEn", headerEn: "Company Name (EN)", headerKr: "영문 회사명", required: false, width: 26 },
  { index: 4, key: "officialWebsite", headerEn: "Official Website", headerKr: "공식 웹사이트", required: false, width: 28 },
  { index: 5, key: "businessRegistrationNo", headerEn: "Business Registration No.", headerKr: "사업자등록번호", required: false, textFormat: true, width: 20 },
  { index: 6, key: "representative", headerEn: "Representative", headerKr: "대표자명", required: false, width: 16 },
  { index: 7, key: "legalAddress", headerEn: "Legal Address", headerKr: "회사 주소", required: false, width: 32 },
  { index: 8, key: "companyPhone", headerEn: "Company Phone", headerKr: "대표 전화번호", required: false, textFormat: true, width: 18 },
  { index: 9, key: "corporateDescription", headerEn: "Corporate Description", headerKr: "회사 소개", required: false, width: 34 },
  { index: 10, key: "contactEmail", headerEn: "Contact Email", headerKr: "담당자 이메일", required: true, width: 28 },
  { index: 11, key: "contactName", headerEn: "Contact Name", headerKr: "담당자 이름", required: false, width: 18 },
  { index: 12, key: "contactPosition", headerEn: "Contact Position", headerKr: "담당자 직책", required: false, width: 18 },
  { index: 13, key: "contactPhone", headerEn: "Contact Phone", headerKr: "담당자 전화번호", required: false, textFormat: true, width: 18 },
  { index: 14, key: "department", headerEn: "Department", headerKr: "담당 부서 및 업무", required: false, width: 20 },
  { index: 15, key: "brandNameKr", headerEn: "Brand Name (KR)", headerKr: "한글 브랜드명", required: false, width: 22 },
  { index: 16, key: "brandNameEn", headerEn: "Brand Name (EN)", headerKr: "영문 브랜드명", required: false, width: 22 },
  { index: 17, key: "companyCategories", headerEn: "Company Categories", headerKr: "회사 카테고리", required: false, multiValue: true, width: 26 },
  { index: 18, key: "primaryProductCategory", headerEn: "Primary Product Category", headerKr: "주력 상품 분야", required: false, multiValue: true, width: 28 },
  { index: 19, key: "grade", headerEn: "Grade", headerKr: "평가 등급", required: false, width: 14 },
  { index: 20, key: "workflowStatus", headerEn: "Workflow Status", headerKr: "검토 상태", required: false, width: 16 },
  { index: 21, key: "companyType", headerEn: "Company Type", headerKr: "회사 유형", required: false, multiValue: true, width: 30 },
  { index: 22, key: "discoverySource", headerEn: "Discovery Source", headerKr: "발굴 경로", required: false, width: 20 },
  { index: 23, key: "sourceUrl", headerEn: "Source URL", headerKr: "원본 정보 URL", required: false, width: 30 },
  { index: 24, key: "internalNotes", headerEn: "Internal Notes", headerKr: "내부 메모", required: false, width: 30 },
];

/**
 * Exact 8 approved columns for the Additional_Contacts sheet.
 */
export const BM_ADDITIONAL_CONTACTS_COLUMNS: BmBulkColumnSpec[] = [
  { index: 1, key: "companyReference", headerEn: "Company Reference", headerKr: "회사 참조 코드", required: true, textFormat: true, width: 22 },
  { index: 2, key: "contactEmail", headerEn: "Contact Email", headerKr: "담당자 이메일", required: true, width: 28 },
  { index: 3, key: "contactName", headerEn: "Contact Name", headerKr: "담당자 이름", required: false, width: 18 },
  { index: 4, key: "contactPosition", headerEn: "Contact Position", headerKr: "담당자 직책", required: false, width: 18 },
  { index: 5, key: "contactPhone", headerEn: "Contact Phone", headerKr: "담당자 전화번호", required: false, textFormat: true, width: 18 },
  { index: 6, key: "department", headerEn: "Department", headerKr: "담당 부서 및 업무", required: false, width: 20 },
  { index: 7, key: "primaryContact", headerEn: "Primary Contact", headerKr: "주 담당자 여부", required: false, width: 16 },
  { index: 8, key: "contactSource", headerEn: "Contact Source", headerKr: "연락처 출처", required: false, width: 20 },
];

/**
 * Exact 3 approved columns for the Brands sheet.
 */
export const BM_BRANDS_COLUMNS: BmBulkColumnSpec[] = [
  { index: 1, key: "companyReference", headerEn: "Company Reference", headerKr: "회사 참조 코드", required: true, textFormat: true, width: 22 },
  { index: 2, key: "brandNameKr", headerEn: "Brand Name (KR)", headerKr: "한글 브랜드명", required: true, width: 26 },
  { index: 3, key: "brandNameEn", headerEn: "Brand Name (EN)", headerKr: "영문 브랜드명", required: false, width: 26 },
];

export const BM_GRADE_OPTIONS: Array<{ value: BmBulkGrade; labelEn: string; labelKr: string; aliases: string[] }> = [
  { value: "A", labelEn: "Grade A", labelKr: "A등급", aliases: ["a", "grade a", "grade_a", "a등급", "등급 a"] },
  { value: "B", labelEn: "Grade B", labelKr: "B등급", aliases: ["b", "grade b", "grade_b", "b등급", "등급 b"] },
  { value: "C", labelEn: "Grade C", labelKr: "C등급", aliases: ["c", "grade c", "grade_c", "c등급", "등급 c"] },
  { value: "UNRATED", labelEn: "Unrated", labelKr: "미평가", aliases: ["unrated", "미평가", "등급없음", "none"] },
];

export const BM_WORKFLOW_STATUS_OPTIONS: Array<{ value: BmBulkWorkflowStatus; labelEn: string; labelKr: string; aliases: string[] }> = [
  { value: "DRAFT", labelEn: "Draft (New / Unreviewed)", labelKr: "신규 / 미검토 (DRAFT)", aliases: ["draft", "new", "unreviewed", "신규", "미검토", "초안"] },
  { value: "REVIEWED", labelEn: "Reviewed", labelKr: "검토 완료 (REVIEWED)", aliases: ["reviewed", "검토완료", "검토 완료"] },
  { value: "SAVED", labelEn: "Saved", labelKr: "저장됨 (SAVED)", aliases: ["saved", "저장됨", "등록완료"] },
  { value: "ARCHIVED", labelEn: "Archived", labelKr: "보관됨 (ARCHIVED)", aliases: ["archived", "보관", "보관됨"] },
];

export const BM_COMPANY_TYPE_ALIASES: Record<BusinessType, string[]> = {
  BRAND_OWNER: ["brand_owner", "brand owner", "브랜드 보유사", "브랜드보유사", "브랜드사", "브랜드"],
  MANUFACTURER: ["manufacturer", "제조사", "제조"],
  DISTRIBUTOR: ["distributor", "유통사", "유통"],
  IMPORTER_EXPORTER: ["importer_exporter", "importer / exporter", "importer/exporter", "수출입업체", "수출입", "무역"],
  OEM_ODM: ["oem_odm", "oem / odm", "oem/odm", "oem", "odm", "위탁생산 / 개발생산", "위탁생산/개발생산", "위탁생산", "개발생산"],
  OTHER: ["other", "기타"],
};

export const BM_PRIMARY_CATEGORY_ALIASES: Record<PrimaryProductCategory, string[]> = {
  SKINCARE: ["skincare", "skin care", "스킨케어", "기초"],
  HAIRCARE: ["haircare", "hair care", "헤어케어", "헤어"],
  MAKEUP: ["makeup", "make up", "메이크업", "색조"],
  BODYCARE: ["bodycare", "body care", "바디케어", "바디"],
  PERSONAL_CARE: ["personal_care", "personal care", "퍼스널케어"],
  BEAUTY_TOOLS: ["beauty_tools", "beauty tools", "beauty tool", "뷰티툴", "미용도구"],
};

export const BM_CONTACT_SOURCE_OPTIONS = [
  { value: "MANUAL", labelKr: "직접 입력 / 엑셀", labelEn: "Manual / Excel" },
  { value: "OFFICIAL_WEBSITE", labelKr: "공식 웹사이트", labelEn: "Official Website" },
  { value: "SOURCE_EXHIBITION", labelKr: "전시회 / 외부 소스", labelEn: "Exhibition / Source" },
] as const;

export interface BmFieldValidationIssue {
  sheet: string;
  rowNumber: number;
  field: string;
  message: string;
  severity: "ERROR" | "WARNING";
}

export interface BmStagedContact {
  id: string;
  excelRowNumber?: number;
  email: string;
  name: string;
  position: string;
  phone: string;
  department: string;
  isPrimary: boolean;
  source: "MANUAL" | "OFFICIAL_WEBSITE" | "SOURCE_EXHIBITION";
  isSuppressed?: boolean;
}

export interface BmStagedBrand {
  id: string;
  excelRowNumber?: number;
  nameKr: string;
  nameEn: string;
}

export interface BmExistingCompanySnapshot {
  id: string;
  companyNameKr: string;
  companyNameEn: string | null;
  businessRegistrationNumber: string | null;
  representativeName: string | null;
  legalAddress: string | null;
  companyPhone: string | null;
  corporateDescription: string | null;
  officialWebsite: string | null;
  websites: string[];
  grade: BmBulkGrade;
  status: BmBulkWorkflowStatus;
  businessTypes: BusinessType[];
  primaryProductCategories: PrimaryProductCategory[];
  companyCategories: string[];
  internalNotes: string | null;
  contacts: Array<{
    id: string;
    email: string;
    name: string | null;
    jobTitle: string | null;
    phone: string | null;
    department: string | null;
    isPrimary: boolean;
  }>;
  brands: Array<{
    id: string;
    nameKr: string;
    nameEn: string | null;
  }>;
  updatedAt: string;
}

export interface BmDuplicateMatchSummary {
  existingCompanyId: string;
  existingCompanyName: string;
  matchBasis: Array<"BRN" | "EMAIL" | "WEBSITE" | "NAME_KR" | "NAME_EN" | "SIMILAR_NAME">;
  confidence: "EXACT_ENTITY" | "PROBABLE" | "AMBIGUOUS";
  reason: string;
  snapshot: BmExistingCompanySnapshot;
}

export interface BmStagedCompanyRow {
  rowId: string;
  excelRowNumber: number;
  companyReference: string;
  companyName: string;
  companyNameEn: string;
  officialWebsite: string;
  businessRegistrationNo: string;
  representative: string;
  legalAddress: string;
  companyPhone: string;
  corporateDescription: string;
  contactEmail: string;
  contactName: string;
  contactPosition: string;
  contactPhone: string;
  department: string;
  brandNameKr: string;
  brandNameEn: string;
  companyCategories: string[];
  primaryProductCategories: PrimaryProductCategory[];
  grade: BmBulkGrade;
  gradeExplicitlyProvided: boolean;
  workflowStatus: BmBulkWorkflowStatus;
  workflowStatusExplicitlyProvided: boolean;
  companyTypes: BusinessType[];
  discoverySource: string;
  resolvedProvider: SourcingProvider;
  sourceUrl: string;
  internalNotes: string;

  // Linked child rows from Additional_Contacts & Brands sheets (+ main contact/brand merged for preview)
  additionalContacts: BmStagedContact[];
  brands: BmStagedBrand[];

  // Raw unparsed strings preserved for error reporting & edit recovery
  rawInputs?: {
    grade?: string;
    workflowStatus?: string;
    companyType?: string;
    primaryProductCategory?: string;
    companyCategories?: string;
  };

  // Validation & Classification
  classification: BmBulkRowClassification;
  previousClassification?: BmBulkRowClassification;
  eligible: boolean;
  selected: boolean;
  excluded: boolean;
  issues: BmFieldValidationIssue[];
  suppressedEmails: string[];

  // Duplicate / Conflict State
  inWorkbookDuplicateRows: number[];
  existingMatches: BmDuplicateMatchSummary[];
  duplicateSummary: string;
  conflictingFields: string[];

  // Admin Resolution Decision
  resolutionAction: BmBulkResolutionAction;
  targetExistingCompanyId: string | null;
  approvedUpdateFields: string[];
  separateCompanyConfirmed?: boolean;
  separateCompanyReason?: string;
}

export interface BmBulkValidationSummary {
  totalUploadedCompanies: number;
  totalAdditionalContacts: number;
  totalBrands: number;
  skippedSampleRows: number;
  counts: {
    NEW: number;
    UPDATE: number;
    DUPLICATE: number;
    REVIEW_REQUIRED: number;
    ERROR: number;
    EXCLUDED: number;
  };
  eligibleCount: number;
  selectedCount: number;
  orphanContacts: BmFieldValidationIssue[];
  orphanBrands: BmFieldValidationIssue[];
}

export interface BmBulkUploadPreviewResult {
  success: boolean;
  error?: string;
  fileName?: string;
  fileSize?: number;
  previewToken?: string;
  previewedAt?: string;
  rows?: BmStagedCompanyRow[];
  summary?: BmBulkValidationSummary;
}

export interface BmBulkRowExecutionOutcome {
  rowId: string;
  excelRowNumber: number;
  companyName: string;
  contactEmail: string;
  action: BmBulkResolutionAction;
  status: "CREATED" | "UPDATED" | "SKIPPED" | "EXCLUDED" | "FAILED";
  companyId?: string;
  contactsAdded: number;
  brandsAdded: number;
  reason?: string;
  originalRow?: BmStagedCompanyRow;
}

export interface BmBulkRegistrationResult {
  success: boolean;
  error?: string;
  importId: string;
  idempotencyKey: string;
  fileName: string;
  importedAt: string;
  importedBy: string;
  counts: {
    uploadedCompanies: number;
    newCompaniesCreated: number;
    existingCompaniesUpdated: number;
    newContactsAdded: number;
    newBrandsAdded: number;
    duplicatesSkipped: number;
    excludedRows: number;
    validationErrors: number;
    persistenceFailures: number;
    finalSuccessfulCompanies: number;
  };
  outcomes: BmBulkRowExecutionOutcome[];
}

export interface BmBulkImportHistoryItem {
  importId: string;
  idempotencyKey: string;
  fileName: string;
  importedBy: string;
  importedByName: string;
  importedAt: string;
  status: "COMPLETED" | "PARTIAL" | "FAILED";
  counts: BmBulkRegistrationResult["counts"];
}
