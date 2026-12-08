import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import {
  generateBrandMarketingTemplateBuffer,
  generateErrorRowsWorkbookBuffer,
  generateImportReportWorkbookBuffer,
  sanitizeExcelOutputCell,
} from "@/lib/brand-sourcing/bulk-import-template";
import {
  buildExistingDbLookupIndex,
  parseBrandMarketingWorkbook,
  parseCompanyTypesValue,
  parseGradeValue,
  parsePrimaryProductCategoriesValue,
  parseWorkflowStatusValue,
  validateAndMatchStagedRows,
} from "@/lib/brand-sourcing/bulk-import-validator";
import {
  BM_ADDITIONAL_CONTACTS_COLUMNS,
  BM_BRANDS_COLUMNS,
  BM_BULK_SHEET_NAMES,
  BM_COMPANIES_COLUMNS,
  type BmExistingCompanySnapshot,
} from "@/lib/brand-sourcing/bulk-import-types";

function buildTestWorkbookBuffer(sheets: {
  Companies: any[][];
  Additional_Contacts?: any[][];
  Brands?: any[][];
}): Buffer {
  const wb = XLSX.utils.book_new();
  const wsComp = XLSX.utils.aoa_to_sheet(sheets.Companies);
  XLSX.utils.book_append_sheet(wb, wsComp, BM_BULK_SHEET_NAMES.COMPANIES);
  if (sheets.Additional_Contacts) {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet(sheets.Additional_Contacts),
      BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS
    );
  }
  if (sheets.Brands) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheets.Brands), BM_BULK_SHEET_NAMES.BRANDS);
  }
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
}

const COMP_HEADER = BM_COMPANIES_COLUMNS.map((c) => c.headerEn);
const CONT_HEADER = BM_ADDITIONAL_CONTACTS_COLUMNS.map((c) => c.headerEn);
const BRAND_HEADER = BM_BRANDS_COLUMNS.map((c) => c.headerEn);

describe("KSN-BM-BULK-001: Brand Marketing Excel Bulk Import", () => {
  it("A. generates exact 5-sheet .xlsx template with exact column counts and skips [SAMPLE] rows", async () => {
    const buf = await generateBrandMarketingTemplateBuffer();
    expect(buf.length).toBeGreaterThan(2000);

    const wb = XLSX.read(buf, { type: "buffer" });
    expect(wb.SheetNames).toEqual([
      "Companies",
      "Additional_Contacts",
      "Brands",
      "Allowed_Values",
      "Instructions",
    ]);

    const compAoa = XLSX.utils.sheet_to_json(wb.Sheets["Companies"], { header: 1 }) as any[][];
    const contAoa = XLSX.utils.sheet_to_json(wb.Sheets["Additional_Contacts"], { header: 1 }) as any[][];
    const brandAoa = XLSX.utils.sheet_to_json(wb.Sheets["Brands"], { header: 1 }) as any[][];

    expect(compAoa[0].length).toBe(24);
    expect(contAoa[0].length).toBe(8);
    expect(brandAoa[0].length).toBe(3);

    // Uploading unmodified template skips [SAMPLE] rows safely and throws empty-data error
    expect(() => parseBrandMarketingWorkbook(buf)).toThrow(/등록할 회사 데이터가 없습니다/);
  });

  it("B. supports minimal registration (company name + email only) with safe defaults and no fabricated data", () => {
    const row = Array(24).fill("");
    row[1] = "미니멀 뷰티 주식회사";
    row[9] = "Minimal@Beauty.co.kr";

    const buf = buildTestWorkbookBuffer({ Companies: [COMP_HEADER, row] });
    const parsed = parseBrandMarketingWorkbook(buf);
    const dbIndex = buildExistingDbLookupIndex([]);
    const { rows, summary } = validateAndMatchStagedRows(parsed.rows, dbIndex);

    expect(rows).toHaveLength(1);
    expect(rows[0].classification).toBe("NEW");
    expect(rows[0].eligible).toBe(true);
    expect(rows[0].selected).toBe(true);
    expect(rows[0].contactEmail).toBe("minimal@beauty.co.kr");
    expect(rows[0].grade).toBe("UNRATED");
    expect(rows[0].workflowStatus).toBe("DRAFT");
    expect(rows[0].companyTypes).toEqual([]); // Never infer BRAND_OWNER
    expect(rows[0].primaryProductCategories).toEqual([]);
    expect(rows[0].brands).toEqual([]); // Never fabricate brand from company name
    expect(summary.counts.NEW).toBe(1);
  });

  it("C. parses detailed multi-value KR/EN aliases, multiple contacts, multiple brands, and keeps categories separate", () => {
    const row = Array(24).fill("");
    row[0] = "REF-001";
    row[1] = "상세코스메틱(주)";
    row[2] = "Detail Cosmetic Co., Ltd.";
    row[3] = "www.detailcosmetic.co.kr";
    row[4] = "123-45-67890";
    row[5] = "김대표";
    row[6] = "서울시 강남구";
    row[7] = "02-555-1234";
    row[8] = "스킨케어 전문";
    row[9] = "main@detailcosmetic.co.kr";
    row[10] = "이담당";
    row[14] = "디테일스킨";
    row[15] = "DetailSkin";
    row[16] = "클린뷰티; 비건; 클린뷰티"; // Company Categories (separate!)
    row[17] = "스킨케어; HAIRCARE; 메이크업; Skincare"; // Primary Product Category aliases + dedup
    row[18] = "Grade A";
    row[19] = "DRAFT";
    row[20] = "브랜드 보유사; MANUFACTURER; OEM / ODM; 브랜드 보유사";
    row[21] = "INTERCHARM";
    row[23] = "우선 검토 대상";

    const buf = buildTestWorkbookBuffer({
      Companies: [COMP_HEADER, row],
      Additional_Contacts: [
        CONT_HEADER,
        ["REF-001", "second@detailcosmetic.co.kr", "박과장", "과장", "010-1111-2222", "영업팀", "NO", "MANUAL"],
        ["REF-001", "MAIN@detailcosmetic.co.kr", "중복이메일", "", "", "", "NO", "MANUAL"], // deduped
      ],
      Brands: [
        BRAND_HEADER,
        ["REF-001", "디테일스킨", "DetailSkin"], // deduped with main brand
        ["REF-001", "디테일헤어", "DetailHair"],
      ],
    });

    const parsed = parseBrandMarketingWorkbook(buf);
    const dbIndex = buildExistingDbLookupIndex([]);
    const { rows } = validateAndMatchStagedRows(parsed.rows, dbIndex);

    expect(rows[0].classification).toBe("NEW");
    expect(rows[0].grade).toBe("A");
    expect(rows[0].companyTypes).toEqual(["BRAND_OWNER", "MANUFACTURER", "OEM_ODM"]);
    expect(rows[0].primaryProductCategories).toEqual(["SKINCARE", "HAIRCARE", "MAKEUP"]);
    expect(rows[0].companyCategories).toEqual(["클린뷰티", "비건"]);
    expect(rows[0].additionalContacts).toHaveLength(1);
    expect(rows[0].additionalContacts[0].email).toBe("second@detailcosmetic.co.kr");
    expect(rows[0].brands).toHaveLength(2);
    expect(rows[0].companyPhone).toBe("02-555-1234");
  });

  it("D. rejects Grade D, unknown types/categories, invalid email, formula cells, and detects DB/in-workbook duplicates", () => {
    expect(parseGradeValue("Grade D").error).toBeDefined();
    expect(parseGradeValue("A").grade).toBe("A");
    expect(parseWorkflowStatusValue("INVALID_STAT").error).toBeDefined();
    expect(parseCompanyTypesValue("UNKNOWN_TYPE").unknownTokens).toEqual(["UNKNOWN_TYPE"]);
    expect(parsePrimaryProductCategoriesValue("FOOD").unknownTokens).toEqual(["FOOD"]);

    const badRow = Array(24).fill("");
    badRow[1] = "오류회사";
    badRow[9] = "not-an-email";
    badRow[18] = "Grade D";
    badRow[23] = "=HYPERLINK(\"http://evil.example\")";

    const dupBrnRow = Array(24).fill("");
    dupBrnRow[1] = "기존매칭회사";
    dupBrnRow[4] = "999-88-77777";
    dupBrnRow[9] = "newcontact@existing.co.kr";

    const dupEmailRow = Array(24).fill("");
    dupEmailRow[1] = "완전다른회사명";
    dupEmailRow[9] = "shared@existing.co.kr";

    const existingSnap: BmExistingCompanySnapshot = {
      id: "comp-existing-1",
      companyNameKr: "기존매칭회사",
      companyNameEn: "Existing Co",
      businessRegistrationNumber: "999-88-77777",
      representativeName: "홍대표",
      legalAddress: "서울시",
      companyPhone: "02-111-2222",
      corporateDescription: "기존 설명",
      officialWebsite: "https://existing.co.kr",
      websites: ["https://existing.co.kr"],
      grade: "A",
      status: "REVIEWED",
      businessTypes: ["BRAND_OWNER"],
      primaryProductCategories: ["SKINCARE"],
      companyCategories: ["더마"],
      internalNotes: "기존 메모",
      contacts: [
        {
          id: "cnt-1",
          email: "shared@existing.co.kr",
          name: "기존담당",
          jobTitle: null,
          phone: null,
          department: null,
          isPrimary: true,
        },
      ],
      brands: [{ id: "br-1", nameKr: "기존브랜드", nameEn: null }],
      updatedAt: "2026-12-01T00:00:00Z",
    };

    const buf = buildTestWorkbookBuffer({ Companies: [COMP_HEADER, badRow, dupBrnRow, dupEmailRow] });
    const parsed = parseBrandMarketingWorkbook(buf);
    const dbIndex = buildExistingDbLookupIndex([existingSnap], new Set(["shared@existing.co.kr"]));
    const { rows } = validateAndMatchStagedRows(parsed.rows, dbIndex);

    // Row 1: ERROR (invalid email, Grade D, formula cell)
    expect(rows[0].classification).toBe("ERROR");
    expect(rows[0].eligible).toBe(false);
    expect(rows[0].issues.length).toBeGreaterThanOrEqual(3);

    // Row 2: Exact BRN match -> UPDATE (ENRICH_EXISTING)
    expect(rows[1].classification).toBe("UPDATE");
    expect(rows[1].eligible).toBe(true);
    expect(rows[1].targetExistingCompanyId).toBe("comp-existing-1");

    // Row 3: Shared email alone -> REVIEW_REQUIRED (ambiguous, not auto-merged!), suppressed email flagged
    expect(rows[2].classification).toBe("REVIEW_REQUIRED");
    expect(rows[2].eligible).toBe(false);
    expect(rows[2].suppressedEmails).toEqual(["shared@existing.co.kr"]);

    // Inline edit on Row 1 fixes errors -> revalidation turns it into NEW (eligible)
    const edited = rows.map((r, i) =>
      i === 0
        ? {
            ...r,
            contactEmail: "fixed@company.co.kr",
            grade: "B" as const,
            internalNotes: "정상 메모",
            rawInputs: undefined,
            issues: [],
          }
        : r
    );
    const reval = validateAndMatchStagedRows(edited, dbIndex, { preserveSelection: true });
    expect(reval.rows[0].classification).toBe("NEW");
    expect(reval.rows[0].eligible).toBe(true);
  });

  it("F. handles 1,000-company scale cleanly and rejects >1,000 companies", () => {
    const dbIndex = buildExistingDbLookupIndex([]);

    // 1,000 companies -> PASS
    const thousandRows: any[][] = [COMP_HEADER];
    for (let i = 1; i <= 1000; i++) {
      const r = Array(24).fill("");
      r[0] = `REF-${String(i).padStart(4, "0")}`;
      r[1] = `대량테스트회사 ${i}`;
      r[9] = `bulk${i}@test-company-${i}.example.com`;
      thousandRows.push(r);
    }
    const buf1000 = buildTestWorkbookBuffer({ Companies: thousandRows });
    const t0 = Date.now();
    const parsed1000 = parseBrandMarketingWorkbook(buf1000);
    const validated1000 = validateAndMatchStagedRows(parsed1000.rows, dbIndex);
    const elapsedMs = Date.now() - t0;

    expect(validated1000.rows).toHaveLength(1000);
    expect(validated1000.summary.counts.NEW).toBe(1000);
    expect(elapsedMs).toBeLessThan(5000);

    // 1,001 companies -> REJECTED
    const r1001 = Array(24).fill("");
    r1001[1] = "초과회사 1001";
    r1001[9] = "over1001@example.com";
    const buf1001 = buildTestWorkbookBuffer({ Companies: [...thousandRows, r1001] });
    expect(() => parseBrandMarketingWorkbook(buf1001)).toThrow(/최대 업로드 한도/);
  });

  it("sanitizes formula injection in exported Import Reports and Error Workbooks", async () => {
    expect(sanitizeExcelOutputCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(sanitizeExcelOutputCell("+1234")).toBe("'+1234");
    expect(sanitizeExcelOutputCell("-cmd")).toBe("'-cmd");
    expect(sanitizeExcelOutputCell("@risk")).toBe("'@risk");
    expect(sanitizeExcelOutputCell("정상텍스트")).toBe("정상텍스트");

    const repBuf = await generateImportReportWorkbookBuffer({
      success: true,
      importId: "BM-IMP-TEST",
      idempotencyKey: "key-1",
      fileName: "=evil.xlsx",
      importedAt: "2026-12-08T00:00:00Z",
      importedBy: "admin@letusto.com",
      counts: {
        uploadedCompanies: 1,
        newCompaniesCreated: 1,
        existingCompaniesUpdated: 0,
        newContactsAdded: 1,
        newBrandsAdded: 0,
        duplicatesSkipped: 0,
        excludedRows: 0,
        validationErrors: 0,
        persistenceFailures: 0,
        finalSuccessfulCompanies: 1,
      },
      outcomes: [
        {
          rowId: "r1",
          excelRowNumber: 2,
          companyName: "=HYPERLINK(\"http://x\")",
          contactEmail: "a@b.com",
          action: "CREATE_NEW",
          status: "CREATED",
          companyId: "id-1",
          contactsAdded: 1,
          brandsAdded: 0,
        },
      ],
    });
    expect(repBuf.length).toBeGreaterThan(1000);

    const errBuf = await generateErrorRowsWorkbookBuffer([
      { excelRowNumber: 2, status: "ERROR", reason: "=formula_err" },
    ]);
    expect(errBuf.length).toBeGreaterThan(1000);
  });
});
