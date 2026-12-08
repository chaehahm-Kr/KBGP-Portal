/**
 * Brand Marketing Excel Bulk Import — Canonical Server-Side Parser, Validator & Duplicate Matcher
 * Task ID: KSN-BM-BULK-001
 *
 * Pure, deterministic validation and duplicate matching reused across:
 * 1. Stage 1/2 Upload & Validation
 * 2. Stage 3 Review & Edit real-time revalidation
 * 3. Stage 4 Pre-commit live DB revalidation
 */

import * as XLSX from "xlsx";
import {
  BM_ADDITIONAL_CONTACTS_COLUMNS,
  BM_BRANDS_COLUMNS,
  BM_BULK_MAX_ADDITIONAL_CONTACTS,
  BM_BULK_MAX_BRANDS,
  BM_BULK_MAX_COMPANIES,
  BM_BULK_SHEET_NAMES,
  BM_COMPANIES_COLUMNS,
  BM_COMPANY_TYPE_ALIASES,
  BM_GRADE_OPTIONS,
  BM_PRIMARY_CATEGORY_ALIASES,
  BM_WORKFLOW_STATUS_OPTIONS,
  type BmBulkGrade,
  type BmBulkRowClassification,
  type BmBulkValidationSummary,
  type BmBulkWorkflowStatus,
  type BmDuplicateMatchSummary,
  type BmExistingCompanySnapshot,
  type BmFieldValidationIssue,
  type BmStagedBrand,
  type BmStagedCompanyRow,
  type BmStagedContact,
} from "./bulk-import-types";
import type { BusinessType, PrimaryProductCategory, SourcingProvider } from "./types";
import {
  areCompanyNamesSimilar,
  normalizeBrandName,
  normalizeEnglishCompanyName,
  normalizeKoreanCompanyName,
  normalizeWebsiteDomain,
} from "./duplicate-detector";

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

/**
 * Normalizes Unicode whitespace (NBSP, ideographic space, zero-width space) and trims.
 */
export function normalizeUnicodeText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/[\u00A0\u200B\u200C\u200D\uFEFF\u3000]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeEmail(raw: string): string {
  return normalizeUnicodeText(raw).toLowerCase();
}

export function isValidEmailSyntax(email: string): boolean {
  const norm = normalizeEmail(email);
  if (!norm || norm.length > 254) return false;
  return EMAIL_REGEX.test(norm);
}

export function normalizeBrnDigits(raw: string): string {
  return normalizeUnicodeText(raw).replace(/\D/g, "");
}

export function isSafeHttpUrl(raw: string): boolean {
  const clean = normalizeUnicodeText(raw);
  if (!clean) return true;
  try {
    const withProto = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
    const u = new URL(withProto);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeWebsiteUrl(raw: string): string {
  const clean = normalizeUnicodeText(raw);
  if (!clean) return "";
  if (/^https?:\/\//i.test(clean)) return clean;
  return `https://${clean}`;
}

export function parseGradeValue(raw: string): {
  grade: BmBulkGrade;
  explicitlyProvided: boolean;
  error?: string;
} {
  const clean = normalizeUnicodeText(raw);
  if (!clean) {
    return { grade: "UNRATED", explicitlyProvided: false };
  }
  const lower = clean.toLowerCase();
  for (const opt of BM_GRADE_OPTIONS) {
    if (opt.value.toLowerCase() === lower || opt.aliases.includes(lower)) {
      return { grade: opt.value, explicitlyProvided: true };
    }
  }
  return {
    grade: "UNRATED",
    explicitlyProvided: true,
    error: `허용되지 않는 평가 등급입니다: "${clean}" (허용값: Grade A, Grade B, Grade C, Unrated)`,
  };
}

export function parseWorkflowStatusValue(raw: string): {
  status: BmBulkWorkflowStatus;
  explicitlyProvided: boolean;
  error?: string;
} {
  const clean = normalizeUnicodeText(raw);
  if (!clean) {
    return { status: "DRAFT", explicitlyProvided: false };
  }
  const lower = clean.toLowerCase();
  for (const opt of BM_WORKFLOW_STATUS_OPTIONS) {
    if (opt.value.toLowerCase() === lower || opt.aliases.includes(lower)) {
      return { status: opt.value, explicitlyProvided: true };
    }
  }
  return {
    status: "DRAFT",
    explicitlyProvided: true,
    error: `허용되지 않는 검토 상태입니다: "${clean}" (허용값: DRAFT, REVIEWED, SAVED, ARCHIVED)`,
  };
}

export function parseCompanyTypesValue(raw: string): {
  types: BusinessType[];
  unknownTokens: string[];
} {
  const clean = normalizeUnicodeText(raw);
  if (!clean) return { types: [], unknownTokens: [] };

  const tokens = clean
    .split(";")
    .map((t) => normalizeUnicodeText(t))
    .filter(Boolean);

  const matched = new Set<BusinessType>();
  const unknownTokens: string[] = [];

  for (const token of tokens) {
    const lower = token.toLowerCase();
    let found: BusinessType | null = null;
    for (const [canonical, aliases] of Object.entries(BM_COMPANY_TYPE_ALIASES) as Array<[BusinessType, string[]]>) {
      if (canonical.toLowerCase() === lower || aliases.includes(lower)) {
        found = canonical;
        break;
      }
    }
    if (found) {
      matched.add(found);
    } else {
      unknownTokens.push(token);
    }
  }

  return { types: Array.from(matched), unknownTokens };
}

export function parsePrimaryProductCategoriesValue(raw: string): {
  categories: PrimaryProductCategory[];
  unknownTokens: string[];
} {
  const clean = normalizeUnicodeText(raw);
  if (!clean) return { categories: [], unknownTokens: [] };

  const tokens = clean
    .split(";")
    .map((t) => normalizeUnicodeText(t))
    .filter(Boolean);

  const matched = new Set<PrimaryProductCategory>();
  const unknownTokens: string[] = [];

  for (const token of tokens) {
    const lower = token.toLowerCase();
    let found: PrimaryProductCategory | null = null;
    for (const [canonical, aliases] of Object.entries(BM_PRIMARY_CATEGORY_ALIASES) as Array<[PrimaryProductCategory, string[]]>) {
      if (canonical.toLowerCase() === lower || aliases.includes(lower)) {
        found = canonical;
        break;
      }
    }
    if (found) {
      matched.add(found);
    } else {
      unknownTokens.push(token);
    }
  }

  return { categories: Array.from(matched), unknownTokens };
}

export function parseSemicolonTags(raw: string): string[] {
  const clean = normalizeUnicodeText(raw);
  if (!clean) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of clean.split(";")) {
    const trimmed = normalizeUnicodeText(part);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export function resolveDiscoveryProvider(raw: string): SourcingProvider {
  const clean = normalizeUnicodeText(raw).toUpperCase().replace(/[\s-]+/g, "_");
  if (!clean) return "MANUAL";
  if (clean.includes("INTERCHARM") || clean.includes("인터참")) return "INTERCHARM";
  if (clean.includes("COSMOPROF") || clean.includes("코스모프로프")) return "COSMOPROF";
  if (clean.includes("INDIE") || clean.includes("인디뷰티")) return "INDIE_BEAUTY_SHOW";
  if (clean.includes("NAVER") || clean.includes("스마트스토어") || clean.includes("네이버")) return "NAVER_SMARTSTORE";
  if (clean === "MANUAL" || clean.includes("EXCEL") || clean.includes("엑셀")) return "MANUAL";
  return "OTHER";
}

export function parseContactSourceValue(raw: string): "MANUAL" | "OFFICIAL_WEBSITE" | "SOURCE_EXHIBITION" {
  const clean = normalizeUnicodeText(raw).toUpperCase().replace(/[\s-]+/g, "_");
  if (clean === "OFFICIAL_WEBSITE" || clean.includes("WEBSITE") || clean.includes("웹사이트")) {
    return "OFFICIAL_WEBSITE";
  }
  if (clean === "SOURCE_EXHIBITION" || clean.includes("EXHIBITION") || clean.includes("전시회")) {
    return "SOURCE_EXHIBITION";
  }
  return "MANUAL";
}

function parseYesNoValue(raw: string): { value: boolean; invalid?: boolean } {
  const clean = normalizeUnicodeText(raw).toLowerCase();
  if (!clean || clean === "no" || clean === "n" || clean === "false" || clean === "아니요" || clean === "0") {
    return { value: false };
  }
  if (clean === "yes" || clean === "y" || clean === "true" || clean === "예" || clean === "1") {
    return { value: true };
  }
  return { value: false, invalid: true };
}

function isSampleMarker(ref: string, name?: string): boolean {
  const r = normalizeUnicodeText(ref).toUpperCase();
  const n = normalizeUnicodeText(name || "").toUpperCase();
  return r.startsWith("[SAMPLE]") || n.startsWith("[SAMPLE]");
}

interface ParsedSheetRow {
  excelRowNumber: number;
  cells: string[];
  formulaCols: number[];
}

function readSheetRowsWithFormulaCheck(
  sheet: XLSX.WorkSheet,
  expectedCols: number
): ParsedSheetRow[] {
  const ref = sheet["!ref"];
  if (!ref) return [];
  const range = XLSX.utils.decode_range(ref);
  const rows: ParsedSheetRow[] = [];

  // Start at row index 1 (Excel row 2, skipping header row 1)
  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const cells: string[] = [];
    const formulaCols: number[] = [];
    let hasAnyValue = false;

    for (let c = 0; c < expectedCols; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = sheet[addr];
      if (!cell) {
        cells.push("");
        continue;
      }
      if (cell.f) {
        formulaCols.push(c);
        hasAnyValue = true;
        cells.push(`=${cell.f}`);
        continue;
      }
      const text = cell.w !== undefined ? String(cell.w) : cell.v !== undefined ? String(cell.v) : "";
      const cleaned = normalizeUnicodeText(text);
      if (cleaned) hasAnyValue = true;
      if (cleaned.startsWith("=")) {
        formulaCols.push(c);
      }
      cells.push(cleaned);
    }

    if (hasAnyValue) {
      rows.push({
        excelRowNumber: r + 1,
        cells,
        formulaCols,
      });
    }
  }

  return rows;
}

export interface ParsedWorkbookPayload {
  rows: BmStagedCompanyRow[];
  skippedSampleRows: number;
  orphanContacts: BmFieldValidationIssue[];
  orphanBrands: BmFieldValidationIssue[];
  totalAdditionalContacts: number;
  totalBrands: number;
}

/**
 * Parses an uploaded .xlsx buffer into staged company rows with linked Additional_Contacts & Brands.
 * Enforces file structure, row limits (max 1,000 companies), formula cell blocking, and sample skipping.
 */
export function parseBrandMarketingWorkbook(buffer: Buffer): ParsedWorkbookPayload {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: "buffer", cellFormula: true, raw: false });
  } catch {
    throw new Error("유효한 .xlsx 엑셀 파일이 아닙니다. 파일이 손상되었거나 지원하지 않는 형식입니다.");
  }

  const companiesSheetName =
    workbook.SheetNames.find((s) => s.trim().toLowerCase() === BM_BULK_SHEET_NAMES.COMPANIES.toLowerCase()) ||
    null;

  if (!companiesSheetName) {
    throw new Error(
      `필수 시트 "${BM_BULK_SHEET_NAMES.COMPANIES}"를 찾을 수 없습니다. 공식 엑셀 템플릿을 다운로드해 사용해 주세요.`
    );
  }

  const rawCompanyRows = readSheetRowsWithFormulaCheck(
    workbook.Sheets[companiesSheetName],
    BM_COMPANIES_COLUMNS.length
  );

  let skippedSampleRows = 0;
  const nonSampleCompanyRows: ParsedSheetRow[] = [];
  for (const r of rawCompanyRows) {
    if (isSampleMarker(r.cells[0], r.cells[1])) {
      skippedSampleRows++;
      continue;
    }
    nonSampleCompanyRows.push(r);
  }

  if (nonSampleCompanyRows.length === 0) {
    throw new Error("업로드된 파일의 Companies 시트에 등록할 회사 데이터가 없습니다. ([SAMPLE] 예시 행은 자동 제외됩니다.)");
  }

  if (nonSampleCompanyRows.length > BM_BULK_MAX_COMPANIES) {
    throw new Error(
      `1회 최대 업로드 한도(${BM_BULK_MAX_COMPANIES.toLocaleString()}개 회사)를 초과했습니다. 현재 ${nonSampleCompanyRows.length.toLocaleString()}개 회사가 포함되어 있습니다. 파일을 분할해 업로드해 주세요.`
    );
  }

  // Parse Additional_Contacts sheet if present
  const contactsSheetName = workbook.SheetNames.find(
    (s) => s.trim().toLowerCase() === BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS.toLowerCase()
  );
  const rawContactRows = contactsSheetName
    ? readSheetRowsWithFormulaCheck(workbook.Sheets[contactsSheetName], BM_ADDITIONAL_CONTACTS_COLUMNS.length).filter(
        (r) => !isSampleMarker(r.cells[0])
      )
    : [];

  if (rawContactRows.length > BM_BULK_MAX_ADDITIONAL_CONTACTS) {
    throw new Error(
      `Additional_Contacts 시트가 최대 한도(${BM_BULK_MAX_ADDITIONAL_CONTACTS.toLocaleString()}건)를 초과했습니다.`
    );
  }

  // Parse Brands sheet if present
  const brandsSheetName = workbook.SheetNames.find(
    (s) => s.trim().toLowerCase() === BM_BULK_SHEET_NAMES.BRANDS.toLowerCase()
  );
  const rawBrandRows = brandsSheetName
    ? readSheetRowsWithFormulaCheck(workbook.Sheets[brandsSheetName], BM_BRANDS_COLUMNS.length).filter(
        (r) => !isSampleMarker(r.cells[0], r.cells[1])
      )
    : [];

  if (rawBrandRows.length > BM_BULK_MAX_BRANDS) {
    throw new Error(`Brands 시트가 최대 한도(${BM_BULK_MAX_BRANDS.toLocaleString()}건)를 초과했습니다.`);
  }

  // Build initial staged company rows
  const refToRowIndexes = new Map<string, number[]>();
  const rows: BmStagedCompanyRow[] = nonSampleCompanyRows.map((parsed, idx) => {
    const c = parsed.cells;
    const issues: BmFieldValidationIssue[] = [];

    // Reject formula cells cleanly
    for (const fCol of parsed.formulaCols) {
      const colSpec = BM_COMPANIES_COLUMNS[fCol];
      issues.push({
        sheet: BM_BULK_SHEET_NAMES.COMPANIES,
        rowNumber: parsed.excelRowNumber,
        field: colSpec?.key || `col_${fCol + 1}`,
        message: `${colSpec?.headerKr || `컬럼 ${fCol + 1}`}에 수식(Formula) 셀이 포함되어 있습니다. 일반 텍스트 값으로 입력해 주세요.`,
        severity: "ERROR",
      });
    }

    const companyReference = c[0] || "";
    if (companyReference) {
      const refKey = companyReference.toLowerCase();
      const arr = refToRowIndexes.get(refKey) || [];
      arr.push(idx);
      refToRowIndexes.set(refKey, arr);
    }

    const gradeRes = parseGradeValue(c[18]);
    const statusRes = parseWorkflowStatusValue(c[19]);
    const typesRes = parseCompanyTypesValue(c[20]);
    const primaryCatsRes = parsePrimaryProductCategoriesValue(c[17]);
    const companyCategories = parseSemicolonTags(c[16]);

    const brands: BmStagedBrand[] = [];
    if (c[14]) {
      brands.push({
        id: `brand-main-${parsed.excelRowNumber}`,
        excelRowNumber: parsed.excelRowNumber,
        nameKr: c[14],
        nameEn: c[15] || "",
      });
    }

    return {
      rowId: `excel-row-${parsed.excelRowNumber}-${idx}`,
      excelRowNumber: parsed.excelRowNumber,
      companyReference,
      companyName: c[1] || "",
      companyNameEn: c[2] || "",
      officialWebsite: c[3] || "",
      businessRegistrationNo: c[4] || "",
      representative: c[5] || "",
      legalAddress: c[6] || "",
      companyPhone: c[7] || "",
      corporateDescription: c[8] || "",
      contactEmail: normalizeEmail(c[9] || ""),
      contactName: c[10] || "",
      contactPosition: c[11] || "",
      contactPhone: c[12] || "",
      department: c[13] || "",
      brandNameKr: c[14] || "",
      brandNameEn: c[15] || "",
      companyCategories,
      primaryProductCategories: primaryCatsRes.categories,
      grade: gradeRes.grade,
      gradeExplicitlyProvided: gradeRes.explicitlyProvided,
      workflowStatus: statusRes.status,
      workflowStatusExplicitlyProvided: statusRes.explicitlyProvided,
      companyTypes: typesRes.types,
      discoverySource: c[21] || "",
      resolvedProvider: resolveDiscoveryProvider(c[21] || ""),
      sourceUrl: c[22] || "",
      internalNotes: c[23] || "",
      additionalContacts: [],
      brands,
      rawInputs: {
        grade: c[18] || "",
        workflowStatus: c[19] || "",
        companyType: c[20] || "",
        primaryProductCategory: c[17] || "",
        companyCategories: c[16] || "",
      },
      classification: "NEW",
      eligible: false,
      selected: false,
      excluded: false,
      issues,
      suppressedEmails: [],
      inWorkbookDuplicateRows: [],
      existingMatches: [],
      duplicateSummary: "",
      conflictingFields: [],
      resolutionAction: "CREATE_NEW",
      targetExistingCompanyId: null,
      approvedUpdateFields: [],
    };
  });

  // Link Additional_Contacts by Company Reference
  const orphanContacts: BmFieldValidationIssue[] = [];
  for (const cr of rawContactRows) {
    const ref = cr.cells[0] || "";
    const email = normalizeEmail(cr.cells[1] || "");
    if (!ref) {
      orphanContacts.push({
        sheet: BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS,
        rowNumber: cr.excelRowNumber,
        field: "companyReference",
        message: `Additional_Contacts ${cr.excelRowNumber}행: Company Reference(회사 참조 코드)가 비어 있습니다.`,
        severity: "ERROR",
      });
      continue;
    }
    const targetIdxs = refToRowIndexes.get(ref.toLowerCase()) || [];
    if (targetIdxs.length === 0) {
      orphanContacts.push({
        sheet: BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS,
        rowNumber: cr.excelRowNumber,
        field: "companyReference",
        message: `Additional_Contacts ${cr.excelRowNumber}행: 참조 코드 "${ref}"에 해당하는 회사가 Companies 시트에 없습니다.`,
        severity: "ERROR",
      });
      continue;
    }
    if (targetIdxs.length > 1) {
      orphanContacts.push({
        sheet: BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS,
        rowNumber: cr.excelRowNumber,
        field: "companyReference",
        message: `Additional_Contacts ${cr.excelRowNumber}행: 참조 코드 "${ref}"가 Companies 시트에 중복 존재하여 연결할 수 없습니다.`,
        severity: "ERROR",
      });
      continue;
    }

    const parentRow = rows[targetIdxs[0]];
    if (cr.formulaCols.length > 0) {
      parentRow.issues.push({
        sheet: BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS,
        rowNumber: cr.excelRowNumber,
        field: "additionalContacts",
        message: `Additional_Contacts ${cr.excelRowNumber}행에 수식(Formula) 셀이 포함되어 있습니다.`,
        severity: "ERROR",
      });
    }

    const primaryParsed = parseYesNoValue(cr.cells[6] || "");
    if (primaryParsed.invalid) {
      parentRow.issues.push({
        sheet: BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS,
        rowNumber: cr.excelRowNumber,
        field: "additionalContacts",
        message: `Additional_Contacts ${cr.excelRowNumber}행: Primary Contact 값이 올바르지 않습니다("${cr.cells[6]}"). YES 또는 NO를 입력해 주세요.`,
        severity: "ERROR",
      });
    }

    parentRow.additionalContacts.push({
      id: `contact-add-${cr.excelRowNumber}`,
      excelRowNumber: cr.excelRowNumber,
      email,
      name: cr.cells[2] || "",
      position: cr.cells[3] || "",
      phone: cr.cells[4] || "",
      department: cr.cells[5] || "",
      isPrimary: primaryParsed.value,
      source: parseContactSourceValue(cr.cells[7] || ""),
    });
  }

  // Link Brands by Company Reference
  const orphanBrands: BmFieldValidationIssue[] = [];
  for (const br of rawBrandRows) {
    const ref = br.cells[0] || "";
    const brandKr = br.cells[1] || "";
    const brandEn = br.cells[2] || "";
    if (!ref) {
      orphanBrands.push({
        sheet: BM_BULK_SHEET_NAMES.BRANDS,
        rowNumber: br.excelRowNumber,
        field: "companyReference",
        message: `Brands ${br.excelRowNumber}행: Company Reference(회사 참조 코드)가 비어 있습니다.`,
        severity: "ERROR",
      });
      continue;
    }
    const targetIdxs = refToRowIndexes.get(ref.toLowerCase()) || [];
    if (targetIdxs.length === 0) {
      orphanBrands.push({
        sheet: BM_BULK_SHEET_NAMES.BRANDS,
        rowNumber: br.excelRowNumber,
        field: "companyReference",
        message: `Brands ${br.excelRowNumber}행: 참조 코드 "${ref}"에 해당하는 회사가 Companies 시트에 없습니다.`,
        severity: "ERROR",
      });
      continue;
    }
    if (targetIdxs.length > 1) {
      orphanBrands.push({
        sheet: BM_BULK_SHEET_NAMES.BRANDS,
        rowNumber: br.excelRowNumber,
        field: "companyReference",
        message: `Brands ${br.excelRowNumber}행: 참조 코드 "${ref}"가 Companies 시트에 중복 존재하여 연결할 수 없습니다.`,
        severity: "ERROR",
      });
      continue;
    }

    const parentRow = rows[targetIdxs[0]];
    if (br.formulaCols.length > 0) {
      parentRow.issues.push({
        sheet: BM_BULK_SHEET_NAMES.BRANDS,
        rowNumber: br.excelRowNumber,
        field: "brands",
        message: `Brands ${br.excelRowNumber}행에 수식(Formula) 셀이 포함되어 있습니다.`,
        severity: "ERROR",
      });
    }
    if (!brandKr) {
      parentRow.issues.push({
        sheet: BM_BULK_SHEET_NAMES.BRANDS,
        rowNumber: br.excelRowNumber,
        field: "brands",
        message: `Brands ${br.excelRowNumber}행: 한글 브랜드명(Brand Name KR)은 필수입니다.`,
        severity: "ERROR",
      });
      continue;
    }

    parentRow.brands.push({
      id: `brand-add-${br.excelRowNumber}`,
      excelRowNumber: br.excelRowNumber,
      nameKr: brandKr,
      nameEn: brandEn,
    });
  }

  return {
    rows,
    skippedSampleRows,
    orphanContacts,
    orphanBrands,
    totalAdditionalContacts: rawContactRows.length,
    totalBrands: rawBrandRows.length,
  };
}

export interface ExistingDbLookupIndex {
  companies: BmExistingCompanySnapshot[];
  byBrn: Map<string, BmExistingCompanySnapshot[]>;
  byEmail: Map<string, BmExistingCompanySnapshot[]>;
  byDomain: Map<string, BmExistingCompanySnapshot[]>;
  byNormNameKr: Map<string, BmExistingCompanySnapshot[]>;
  byNormNameEn: Map<string, BmExistingCompanySnapshot[]>;
  suppressedEmails: Set<string>;
}

export function buildExistingDbLookupIndex(
  companies: BmExistingCompanySnapshot[],
  suppressedEmails: Set<string> = new Set()
): ExistingDbLookupIndex {
  const byBrn = new Map<string, BmExistingCompanySnapshot[]>();
  const byEmail = new Map<string, BmExistingCompanySnapshot[]>();
  const byDomain = new Map<string, BmExistingCompanySnapshot[]>();
  const byNormNameKr = new Map<string, BmExistingCompanySnapshot[]>();
  const byNormNameEn = new Map<string, BmExistingCompanySnapshot[]>();

  const pushMap = (map: Map<string, BmExistingCompanySnapshot[]>, key: string, item: BmExistingCompanySnapshot) => {
    if (!key) return;
    const arr = map.get(key) || [];
    if (!arr.some((x) => x.id === item.id)) arr.push(item);
    map.set(key, arr);
  };

  for (const c of companies) {
    const brn = normalizeBrnDigits(c.businessRegistrationNumber || "");
    if (brn.length === 10) pushMap(byBrn, brn, c);

    for (const contact of c.contacts) {
      const em = normalizeEmail(contact.email);
      if (em) pushMap(byEmail, em, c);
    }

    for (const w of c.websites) {
      const dom = normalizeWebsiteDomain(w);
      if (dom) pushMap(byDomain, dom, c);
    }
    if (c.officialWebsite) {
      const dom = normalizeWebsiteDomain(c.officialWebsite);
      if (dom) pushMap(byDomain, dom, c);
    }

    const normKr = normalizeKoreanCompanyName(c.companyNameKr);
    if (normKr) pushMap(byNormNameKr, normKr, c);

    if (c.companyNameEn) {
      const normEn = normalizeEnglishCompanyName(c.companyNameEn);
      if (normEn) pushMap(byNormNameEn, normEn, c);
    }
  }

  return { companies, byBrn, byEmail, byDomain, byNormNameKr, byNormNameEn, suppressedEmails };
}

function computeConflictingFields(
  row: BmStagedCompanyRow,
  existing: BmExistingCompanySnapshot
): string[] {
  const conflicts: string[] = [];

  if (row.companyNameEn && existing.companyNameEn && row.companyNameEn.toLowerCase() !== existing.companyNameEn.toLowerCase()) {
    conflicts.push("companyNameEn");
  }
  if (
    row.businessRegistrationNo &&
    existing.businessRegistrationNumber &&
    normalizeBrnDigits(row.businessRegistrationNo) !== normalizeBrnDigits(existing.businessRegistrationNumber)
  ) {
    conflicts.push("businessRegistrationNo");
  }
  if (row.representative && existing.representativeName && row.representative !== existing.representativeName) {
    conflicts.push("representative");
  }
  if (row.legalAddress && existing.legalAddress && row.legalAddress !== existing.legalAddress) {
    conflicts.push("legalAddress");
  }
  if (row.companyPhone && existing.companyPhone && row.companyPhone !== existing.companyPhone) {
    conflicts.push("companyPhone");
  }
  if (row.corporateDescription && existing.corporateDescription && row.corporateDescription !== existing.corporateDescription) {
    conflicts.push("corporateDescription");
  }
  if (
    row.officialWebsite &&
    existing.officialWebsite &&
    normalizeWebsiteDomain(row.officialWebsite) !== normalizeWebsiteDomain(existing.officialWebsite)
  ) {
    conflicts.push("officialWebsite");
  }
  // Grade conflict: incoming explicitly provided grade differs from existing evaluated grade
  if (row.gradeExplicitlyProvided && row.grade !== existing.grade && existing.grade !== "UNRATED") {
    conflicts.push("grade");
  }
  // Workflow status conflict: incoming explicitly provided status differs from existing status
  if (row.workflowStatusExplicitlyProvided && row.workflowStatus !== existing.status) {
    conflicts.push("workflowStatus");
  }
  if (row.companyTypes.length > 0 && existing.businessTypes.length > 0) {
    const a = [...row.companyTypes].sort().join(",");
    const b = [...existing.businessTypes].sort().join(",");
    if (a !== b) conflicts.push("companyTypes");
  }
  if (row.primaryProductCategories.length > 0 && existing.primaryProductCategories.length > 0) {
    const a = [...row.primaryProductCategories].sort().join(",");
    const b = [...existing.primaryProductCategories].sort().join(",");
    if (a !== b) conflicts.push("primaryProductCategories");
  }
  if (row.internalNotes && existing.internalNotes && row.internalNotes !== existing.internalNotes) {
    conflicts.push("internalNotes");
  }

  return conflicts;
}

/**
 * Canonical server-side validator & duplicate matcher.
 * Revalidates EVERY field, deduplicates contacts/brands within each company,
 * checks in-workbook duplicates, matches against live DB index, and computes
 * classification, eligibility, and summary counts.
 */
export function validateAndMatchStagedRows(
  inputRows: BmStagedCompanyRow[],
  dbIndex: ExistingDbLookupIndex,
  options?: {
    preserveSelection?: boolean;
    skippedSampleRows?: number;
    orphanContacts?: BmFieldValidationIssue[];
    orphanBrands?: BmFieldValidationIssue[];
  }
): {
  rows: BmStagedCompanyRow[];
  summary: BmBulkValidationSummary;
} {
  // Pass 1: Normalize & track in-workbook keys across non-excluded rows
  const refCounts = new Map<string, number[]>();
  const brnRows = new Map<string, number[]>();
  const nameKrRows = new Map<string, number[]>();
  const emailRows = new Map<string, number[]>();

  for (const r of inputRows) {
    if (r.excluded) continue;
    const ref = normalizeUnicodeText(r.companyReference).toLowerCase();
    if (ref) {
      const arr = refCounts.get(ref) || [];
      arr.push(r.excelRowNumber);
      refCounts.set(ref, arr);
    }
    const brn = normalizeBrnDigits(r.businessRegistrationNo);
    if (brn.length === 10) {
      const arr = brnRows.get(brn) || [];
      arr.push(r.excelRowNumber);
      brnRows.set(brn, arr);
    }
    const nkr = normalizeKoreanCompanyName(r.companyName);
    if (nkr) {
      const arr = nameKrRows.get(nkr) || [];
      arr.push(r.excelRowNumber);
      nameKrRows.set(nkr, arr);
    }
    const mainEmail = normalizeEmail(r.contactEmail);
    if (mainEmail && isValidEmailSyntax(mainEmail)) {
      const arr = emailRows.get(mainEmail) || [];
      arr.push(r.excelRowNumber);
      emailRows.set(mainEmail, arr);
    }
  }

  // Pass 2: Validate each row & match against live DB
  const validatedRows: BmStagedCompanyRow[] = inputRows.map((orig) => {
    const row: BmStagedCompanyRow = {
      ...orig,
      companyReference: normalizeUnicodeText(orig.companyReference),
      companyName: normalizeUnicodeText(orig.companyName),
      companyNameEn: normalizeUnicodeText(orig.companyNameEn),
      officialWebsite: normalizeUnicodeText(orig.officialWebsite),
      businessRegistrationNo: normalizeUnicodeText(orig.businessRegistrationNo),
      representative: normalizeUnicodeText(orig.representative),
      legalAddress: normalizeUnicodeText(orig.legalAddress),
      companyPhone: normalizeUnicodeText(orig.companyPhone),
      corporateDescription: normalizeUnicodeText(orig.corporateDescription),
      contactEmail: normalizeEmail(orig.contactEmail),
      contactName: normalizeUnicodeText(orig.contactName),
      contactPosition: normalizeUnicodeText(orig.contactPosition),
      contactPhone: normalizeUnicodeText(orig.contactPhone),
      department: normalizeUnicodeText(orig.department),
      brandNameKr: normalizeUnicodeText(orig.brandNameKr),
      brandNameEn: normalizeUnicodeText(orig.brandNameEn),
      discoverySource: normalizeUnicodeText(orig.discoverySource),
      resolvedProvider: resolveDiscoveryProvider(orig.discoverySource),
      sourceUrl: normalizeUnicodeText(orig.sourceUrl),
      internalNotes: normalizeUnicodeText(orig.internalNotes),
      // Keep only parser-level formula issues from original upload
      issues: (orig.issues || []).filter((i) => i.message.includes("수식(Formula)") || i.message.includes("Primary Contact 값이")),
      suppressedEmails: [],
      inWorkbookDuplicateRows: [],
      existingMatches: [],
      duplicateSummary: "",
      conflictingFields: [],
    };

    // 1. Required fields: Company Name & Contact Email
    if (!row.companyName) {
      row.issues.push({
        sheet: BM_BULK_SHEET_NAMES.COMPANIES,
        rowNumber: row.excelRowNumber,
        field: "companyName",
        message: "회사명(Company Name)은 필수 입력 항목입니다.",
        severity: "ERROR",
      });
    }

    if (!row.contactEmail) {
      row.issues.push({
        sheet: BM_BULK_SHEET_NAMES.COMPANIES,
        rowNumber: row.excelRowNumber,
        field: "contactEmail",
        message: "담당자 이메일(Contact Email)은 필수 입력 항목입니다.",
        severity: "ERROR",
      });
    } else if (!isValidEmailSyntax(row.contactEmail)) {
      row.issues.push({
        sheet: BM_BULK_SHEET_NAMES.COMPANIES,
        rowNumber: row.excelRowNumber,
        field: "contactEmail",
        message: `담당자 이메일 형식이 올바르지 않습니다: "${row.contactEmail}"`,
        severity: "ERROR",
      });
    }

    // 2. Raw unparsed enum validation (if rawInputs still hold invalid strings from upload)
    if (row.rawInputs?.grade) {
      const g = parseGradeValue(row.rawInputs.grade);
      if (g.error) {
        row.issues.push({
          sheet: BM_BULK_SHEET_NAMES.COMPANIES,
          rowNumber: row.excelRowNumber,
          field: "grade",
          message: g.error,
          severity: "ERROR",
        });
      }
    }
    if (row.rawInputs?.workflowStatus) {
      const s = parseWorkflowStatusValue(row.rawInputs.workflowStatus);
      if (s.error) {
        row.issues.push({
          sheet: BM_BULK_SHEET_NAMES.COMPANIES,
          rowNumber: row.excelRowNumber,
          field: "workflowStatus",
          message: s.error,
          severity: "ERROR",
        });
      }
    }
    if (row.rawInputs?.companyType) {
      const ct = parseCompanyTypesValue(row.rawInputs.companyType);
      if (ct.unknownTokens.length > 0) {
        row.issues.push({
          sheet: BM_BULK_SHEET_NAMES.COMPANIES,
          rowNumber: row.excelRowNumber,
          field: "companyType",
          message: `허용되지 않는 회사 유형 값: ${ct.unknownTokens.join(", ")}`,
          severity: "ERROR",
        });
      }
    }
    if (row.rawInputs?.primaryProductCategory) {
      const pc = parsePrimaryProductCategoriesValue(row.rawInputs.primaryProductCategory);
      if (pc.unknownTokens.length > 0) {
        row.issues.push({
          sheet: BM_BULK_SHEET_NAMES.COMPANIES,
          rowNumber: row.excelRowNumber,
          field: "primaryProductCategory",
          message: `허용되지 않는 주력 상품 분야 값: ${pc.unknownTokens.join(", ")}`,
          severity: "ERROR",
        });
      }
    }

    // 3. URL validation
    if (row.officialWebsite && !isSafeHttpUrl(row.officialWebsite)) {
      row.issues.push({
        sheet: BM_BULK_SHEET_NAMES.COMPANIES,
        rowNumber: row.excelRowNumber,
        field: "officialWebsite",
        message: `공식 웹사이트 URL 형식이 올바르지 않습니다: "${row.officialWebsite}"`,
        severity: "ERROR",
      });
    }
    if (row.sourceUrl && !isSafeHttpUrl(row.sourceUrl)) {
      row.issues.push({
        sheet: BM_BULK_SHEET_NAMES.COMPANIES,
        rowNumber: row.excelRowNumber,
        field: "sourceUrl",
        message: `원본 정보 URL 형식이 올바르지 않습니다: "${row.sourceUrl}"`,
        severity: "ERROR",
      });
    }

    // 4. Company Reference uniqueness within workbook
    if (row.companyReference) {
      const dupRefs = (refCounts.get(row.companyReference.toLowerCase()) || []).filter(
        (rn) => rn !== row.excelRowNumber
      );
      if (dupRefs.length > 0) {
        row.issues.push({
          sheet: BM_BULK_SHEET_NAMES.COMPANIES,
          rowNumber: row.excelRowNumber,
          field: "companyReference",
          message: `회사 참조 코드 "${row.companyReference}"가 엑셀 ${dupRefs.join(", ")}행과 중복됩니다.`,
          severity: "ERROR",
        });
      }
    }

    // 5. Additional contacts validation, primary check & within-company email deduplication
    const seenCompanyEmails = new Set<string>();
    if (row.contactEmail) seenCompanyEmails.add(row.contactEmail);
    const dedupedAdditionalContacts: BmStagedContact[] = [];
    let additionalPrimaryCount = 0;

    for (const ac of orig.additionalContacts || []) {
      const em = normalizeEmail(ac.email);
      if (!em || !isValidEmailSyntax(em)) {
        row.issues.push({
          sheet: BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS,
          rowNumber: ac.excelRowNumber || row.excelRowNumber,
          field: "additionalContacts",
          message: `추가 담당자 이메일 형식이 올바르지 않습니다: "${ac.email}"`,
          severity: "ERROR",
        });
        continue;
      }
      if (ac.isPrimary) additionalPrimaryCount++;
      if (seenCompanyEmails.has(em)) {
        continue; // Deduplicate normalized email within same company
      }
      seenCompanyEmails.add(em);
      const isSuppressed = dbIndex.suppressedEmails.has(em);
      dedupedAdditionalContacts.push({
        ...ac,
        email: em,
        name: normalizeUnicodeText(ac.name),
        position: normalizeUnicodeText(ac.position),
        phone: normalizeUnicodeText(ac.phone),
        department: normalizeUnicodeText(ac.department),
        isSuppressed,
      });
    }
    row.additionalContacts = dedupedAdditionalContacts;

    if (additionalPrimaryCount > 1) {
      row.issues.push({
        sheet: BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS,
        rowNumber: row.excelRowNumber,
        field: "additionalContacts",
        message: "동일 회사에 주 담당자(Primary Contact = YES)가 2명 이상 지정되어 있습니다. 1명만 지정해 주세요.",
        severity: "ERROR",
      });
    }

    // 6. Brands deduplication (between Companies sheet and Brands sheet; never fabricate empty brands)
    const seenBrandKeys = new Set<string>();
    const dedupedBrands: BmStagedBrand[] = [];
    const candidateBrands: BmStagedBrand[] = [];
    if (row.brandNameKr) {
      candidateBrands.push({
        id: `brand-main-${row.excelRowNumber}`,
        excelRowNumber: row.excelRowNumber,
        nameKr: row.brandNameKr,
        nameEn: row.brandNameEn,
      });
    }
    for (const b of orig.brands || []) {
      if (b.id === `brand-main-${row.excelRowNumber}`) continue;
      if (normalizeUnicodeText(b.nameKr)) {
        candidateBrands.push(b);
      }
    }
    for (const b of candidateBrands) {
      const norm = normalizeBrandName(b.nameKr);
      if (!norm || seenBrandKeys.has(norm)) continue;
      seenBrandKeys.add(norm);
      dedupedBrands.push({
        ...b,
        nameKr: normalizeUnicodeText(b.nameKr),
        nameEn: normalizeUnicodeText(b.nameEn),
      });
    }
    row.brands = dedupedBrands;

    // 7. Global email suppression visibility (read-only flag; never alters suppression records)
    const suppressedSet = new Set<string>();
    if (row.contactEmail && dbIndex.suppressedEmails.has(row.contactEmail)) {
      suppressedSet.add(row.contactEmail);
    }
    for (const ac of row.additionalContacts) {
      if (ac.isSuppressed) suppressedSet.add(ac.email);
    }
    row.suppressedEmails = Array.from(suppressedSet);

    // 8. In-workbook duplicate detection (BRN, normalized company name, email)
    const inWorkbookSet = new Set<number>();
    const brnDigits = normalizeBrnDigits(row.businessRegistrationNo);
    if (brnDigits.length === 10) {
      for (const rn of brnRows.get(brnDigits) || []) {
        if (rn !== row.excelRowNumber) inWorkbookSet.add(rn);
      }
    }
    const normKr = normalizeKoreanCompanyName(row.companyName);
    if (normKr) {
      for (const rn of nameKrRows.get(normKr) || []) {
        if (rn !== row.excelRowNumber) inWorkbookSet.add(rn);
      }
    }
    if (row.contactEmail && isValidEmailSyntax(row.contactEmail)) {
      for (const rn of emailRows.get(row.contactEmail) || []) {
        if (rn !== row.excelRowNumber) inWorkbookSet.add(rn);
      }
    }
    row.inWorkbookDuplicateRows = Array.from(inWorkbookSet).sort((a, b) => a - b);

    // 9. Existing DB duplicate detection (BRN, Email, Website Domain, Name KR/EN, Similar Name)
    const matchMap = new Map<
      string,
      {
        snapshot: BmExistingCompanySnapshot;
        basis: Set<"BRN" | "EMAIL" | "WEBSITE" | "NAME_KR" | "NAME_EN" | "SIMILAR_NAME">;
      }
    >();

    const addMatch = (
      snap: BmExistingCompanySnapshot,
      basis: "BRN" | "EMAIL" | "WEBSITE" | "NAME_KR" | "NAME_EN" | "SIMILAR_NAME"
    ) => {
      const entry = matchMap.get(snap.id) || { snapshot: snap, basis: new Set() };
      entry.basis.add(basis);
      matchMap.set(snap.id, entry);
    };

    if (brnDigits.length === 10) {
      for (const s of dbIndex.byBrn.get(brnDigits) || []) addMatch(s, "BRN");
    }
    for (const em of seenCompanyEmails) {
      for (const s of dbIndex.byEmail.get(em) || []) addMatch(s, "EMAIL");
    }
    if (row.officialWebsite) {
      const dom = normalizeWebsiteDomain(row.officialWebsite);
      if (dom) {
        for (const s of dbIndex.byDomain.get(dom) || []) addMatch(s, "WEBSITE");
      }
    }
    if (normKr) {
      for (const s of dbIndex.byNormNameKr.get(normKr) || []) addMatch(s, "NAME_KR");
    }
    if (row.companyNameEn) {
      const normEn = normalizeEnglishCompanyName(row.companyNameEn);
      if (normEn) {
        for (const s of dbIndex.byNormNameEn.get(normEn) || []) addMatch(s, "NAME_EN");
      }
    }
    // Fuzzy similar name check only if no exact match found yet (bounded & fast)
    if (matchMap.size === 0 && normKr && normKr.length >= 3) {
      for (const existing of dbIndex.companies) {
        const sim = areCompanyNamesSimilar(row.companyName, existing.companyNameKr);
        if (sim.isSimilar) {
          addMatch(existing, "SIMILAR_NAME");
          if (matchMap.size >= 3) break;
        }
      }
    }

    const existingMatches: BmDuplicateMatchSummary[] = Array.from(matchMap.values()).map(({ snapshot, basis }) => {
      const basisArr = Array.from(basis);
      const confidence: "EXACT_ENTITY" | "PROBABLE" | "AMBIGUOUS" = basis.has("BRN")
        ? "EXACT_ENTITY"
        : basis.has("NAME_KR") || basis.has("NAME_EN")
        ? "PROBABLE"
        : "AMBIGUOUS";
      const basisLabels: Record<string, string> = {
        BRN: "사업자등록번호 일치",
        EMAIL: "담당자 이메일 일치",
        WEBSITE: "공식 웹사이트 도메인 일치",
        NAME_KR: "회사명(국문) 일치",
        NAME_EN: "회사명(영문) 일치",
        SIMILAR_NAME: "유사 회사명",
      };
      return {
        existingCompanyId: snapshot.id,
        existingCompanyName: snapshot.companyNameKr,
        matchBasis: basisArr,
        confidence,
        reason: `${snapshot.companyNameKr} (${basisArr.map((b) => basisLabels[b]).join(", ")})`,
        snapshot,
      };
    });
    row.existingMatches = existingMatches;

    // 10. Determine classification, resolution defaults & eligibility
    const hasError = row.issues.some((i) => i.severity === "ERROR");
    const primaryMatch =
      (row.targetExistingCompanyId
        ? existingMatches.find((m) => m.existingCompanyId === row.targetExistingCompanyId)
        : null) ||
      existingMatches.find((m) => m.confidence === "EXACT_ENTITY") ||
      existingMatches[0] ||
      null;

    if (primaryMatch) {
      row.conflictingFields = computeConflictingFields(row, primaryMatch.snapshot);
    }

    const dupReasons: string[] = [];
    if (row.inWorkbookDuplicateRows.length > 0) {
      dupReasons.push(`엑셀 내 중복 (${row.inWorkbookDuplicateRows.join(", ")}행)`);
    }
    if (existingMatches.length > 0) {
      dupReasons.push(existingMatches.map((m) => m.reason).join(" / "));
    }
    row.duplicateSummary = dupReasons.join(" | ");

    let classification: BmBulkRowClassification = "NEW";
    let eligible = false;

    if (row.excluded || row.resolutionAction === "EXCLUDE") {
      classification = "EXCLUDED";
      row.excluded = true;
      row.resolutionAction = "EXCLUDE";
      eligible = false;
    } else if (hasError) {
      classification = "ERROR";
      eligible = false;
    } else if (row.inWorkbookDuplicateRows.length > 0) {
      classification = "DUPLICATE";
      eligible = false;
    } else if (existingMatches.length > 0) {
      // Check if admin already made a valid explicit resolution
      const hasValidTarget =
        row.targetExistingCompanyId &&
        existingMatches.some((m) => m.existingCompanyId === row.targetExistingCompanyId);

      if (row.resolutionAction === "CREATE_SEPARATE" && row.separateCompanyConfirmed) {
        classification = "NEW";
        eligible = true;
      } else if (
        (row.resolutionAction === "ENRICH_EXISTING" || row.resolutionAction === "EXPLICIT_FIELD_UPDATE") &&
        hasValidTarget
      ) {
        classification = "UPDATE";
        eligible = true;
      } else if (existingMatches.length === 1 && existingMatches[0].confidence === "EXACT_ENTITY") {
        // Exact verified BRN match -> UPDATE candidate (default ENRICH_EXISTING);
        // if incoming grade/status conflicts with existing evaluated values, require admin review first
        row.targetExistingCompanyId = existingMatches[0].existingCompanyId;
        if (row.conflictingFields.includes("grade") || row.conflictingFields.includes("workflowStatus")) {
          classification = "REVIEW_REQUIRED";
          row.resolutionAction = "ENRICH_EXISTING";
          eligible = false;
        } else {
          classification = "UPDATE";
          row.resolutionAction = "ENRICH_EXISTING";
          eligible = true;
        }
      } else if (existingMatches.length > 1 || existingMatches[0].confidence === "AMBIGUOUS") {
        classification = "REVIEW_REQUIRED";
        eligible = false;
      } else {
        classification = "DUPLICATE";
        eligible = false;
      }
    } else {
      classification = "NEW";
      row.resolutionAction = "CREATE_NEW";
      row.targetExistingCompanyId = null;
      eligible = true;
    }

    row.classification = classification;
    row.eligible = eligible;
    if (!eligible) {
      row.selected = false;
    } else if (!options?.preserveSelection) {
      // Auto-select clean NEW rows on initial upload; UPDATE/resolved rows follow preserveSelection
      row.selected = classification === "NEW";
    }

    return row;
  });

  // Compute summary counts
  const counts = {
    NEW: 0,
    UPDATE: 0,
    DUPLICATE: 0,
    REVIEW_REQUIRED: 0,
    ERROR: 0,
    EXCLUDED: 0,
  };
  let eligibleCount = 0;
  let selectedCount = 0;
  let totalAdditionalContacts = 0;
  let totalBrands = 0;

  for (const r of validatedRows) {
    counts[r.classification]++;
    if (r.eligible) eligibleCount++;
    if (r.selected && r.eligible) selectedCount++;
    totalAdditionalContacts += r.additionalContacts.length;
    totalBrands += r.brands.length;
  }

  return {
    rows: validatedRows,
    summary: {
      totalUploadedCompanies: validatedRows.length,
      totalAdditionalContacts,
      totalBrands,
      skippedSampleRows: options?.skippedSampleRows ?? 0,
      counts,
      eligibleCount,
      selectedCount,
      orphanContacts: options?.orphanContacts ?? [],
      orphanBrands: options?.orphanBrands ?? [],
    },
  };
}
