import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  BULK_IMPORT_MAX_ROWS,
  BULK_PRODUCT_COLUMNS_V1,
  type BulkReferenceBrand,
  type BulkReferenceCategory,
  type BulkReferenceManufacturingFacility,
} from "@/lib/product/bulk-import-types";
import { generateBulkProductTemplateBuffer } from "@/lib/product/bulk-import-template";
import { parseAndValidateBulkProductWorkbook } from "@/lib/product/bulk-import-validator";
import {
  buildAdminProductInsertRow,
  isAdminBulkImportAuthorized,
} from "@/lib/product/admin-bulk-import-helpers";

const ADMIN_BRANDS: BulkReferenceBrand[] = [
  {
    id: "brand-alpha",
    name: "AlphaBeauty",
    is_active: true,
    company_id: "company-a",
    company_name: "Alpha Co., Ltd.",
  },
  {
    id: "brand-beta",
    name: "BetaCare",
    is_active: true,
    company_id: "company-b",
    company_name: "Beta Cosmetics Inc.",
  },
  {
    id: "brand-inactive",
    name: "InactiveBrand",
    is_active: false,
    company_id: "company-a",
    company_name: "Alpha Co., Ltd.",
  },
];

const SAMPLE_CATEGORIES: BulkReferenceCategory[] = [
  {
    code: "CAT_SKINCARE",
    name_ko: "스킨케어",
    name_en: "Skincare",
    depth: 1,
    parent_code: null,
    is_final: false,
    is_active: true,
    display_order: 1,
  },
  {
    code: "CAT_MAKEUP",
    name_ko: "메이크업",
    name_en: "Makeup",
    depth: 1,
    parent_code: null,
    is_final: false,
    is_active: true,
    display_order: 2,
  },
  {
    code: "CAT_SKINCARE_CLEANSING",
    name_ko: "클렌징",
    name_en: "Cleansing",
    depth: 2,
    parent_code: "CAT_SKINCARE",
    is_final: false,
    is_active: true,
    display_order: 1,
  },
  {
    code: "CAT_SKINCARE_CLEANSING_FOAM",
    name_ko: "클렌징 폼",
    name_en: "Cleansing Foam",
    depth: 3,
    parent_code: "CAT_SKINCARE_CLEANSING",
    is_final: true,
    is_active: true,
    display_order: 1,
  },
  {
    code: "CAT_MAKEUP_LIP",
    name_ko: "립 메이크업",
    name_en: "Lip Makeup",
    depth: 2,
    parent_code: "CAT_MAKEUP",
    is_final: false,
    is_active: true,
    display_order: 1,
  },
];

const SAMPLE_FACILITIES: BulkReferenceManufacturingFacility[] = [
  {
    id: "fac-a-1",
    company_id: "company-a",
    company_name: "Alpha Co., Ltd.",
    facility_code: "MFG-A01",
    manufacturer_legal_name_en: "Alpha Factory Korea",
    name: "Alpha Paju Plant",
    country: "KR",
    city: "Paju",
    fei_number: "3001234567",
    fei_status: "ACTIVE",
    mocra_facility_status: "REGISTERED",
    otc_facility_status: "NOT_APPLICABLE",
    is_active: true,
  },
  {
    id: "fac-b-1",
    company_id: "company-b",
    company_name: "Beta Cosmetics Inc.",
    facility_code: "MFG-B01",
    manufacturer_legal_name_en: "Beta Lab Inc.",
    name: "Beta Seoul Plant",
    country: "KR",
    city: "Seoul",
    fei_number: null,
    fei_status: "UNKNOWN",
    mocra_facility_status: "UNKNOWN",
    otc_facility_status: "UNKNOWN",
    is_active: true,
  },
];

function buildWorkbookBytes(
  headers: string[],
  dataRows: Array<Record<string, string | number>>
): Uint8Array {
  const aoa = [headers, ...dataRows.map((row) => headers.map((h) => row[h] ?? ""))];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Products");
  const out = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return new Uint8Array(out);
}

describe("KSN-ADM-PROD-BULK-001: Admin Multi-Brand Excel Bulk Registration", () => {
  it("generates an official V1 99-column 8-sheet Admin template including Company names on Brands sheet", async () => {
    const buf = await generateBulkProductTemplateBuffer({
      brands: ADMIN_BRANDS,
      categories: SAMPLE_CATEGORIES,
      manufacturingFacilities: SAMPLE_FACILITIES,
      isComplianceV1: true,
    });

    const wb = XLSX.read(buf, { type: "buffer" });
    expect(wb.SheetNames).toEqual([
      "Products",
      "Instructions",
      "Brands",
      "Categories",
      "Countries",
      "Allowed_Values",
      "Common_Attributes",
      "Manufacturing_Facilities",
    ]);

    const productsRows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets["Products"], {
      header: 1,
      defval: "",
    });
    expect(productsRows[1].length).toBe(BULK_PRODUCT_COLUMNS_V1.length);
    expect(productsRows[1].length).toBe(99);

    const brandsRows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets["Brands"], {
      header: 1,
      defval: "",
    });
    expect(brandsRows[0]).toEqual([
      "브랜드명 (Brand Name)",
      "상태 (Status)",
      "소속 회사 (Company)",
    ]);
    expect(brandsRows[1]).toEqual(["AlphaBeauty", "ACTIVE (활성)", "Alpha Co., Ltd."]);
    expect(brandsRows[2]).toEqual(["BetaCare", "ACTIVE (활성)", "Beta Cosmetics Inc."]);
  });

  it("validates single-brand and multi-brand imports and resolves company_id server-side from brand ownership", () => {
    const buf = buildWorkbookBytes(
      [
        "브랜드 (Brand) *",
        "브랜드 SKU (Brand SKU) *",
        "영문 제품명 (Product Name EN) *",
        "카테고리 (1Depth) *",
        "카테고리 (2Depth)",
        "카테고리 (3Depth)",
        "수출 FOB 단가 USD (Export FOB USD)",
        "카톤 입수량 ea (Carton Pack Qty)",
        "카톤 가로 cm (Carton Width)",
        "카톤 세로 cm (Carton Depth)",
        "카톤 높이 cm (Carton Height)",
        "카톤 중량 kg (Carton Weight)",
      ],
      [
        {
          "브랜드 (Brand) *": "AlphaBeauty",
          "브랜드 SKU (Brand SKU) *": "ALP-001",
          "영문 제품명 (Product Name EN) *": "Alpha Calming Foam 150ml",
          "카테고리 (1Depth) *": "스킨케어 (Skincare)",
          "카테고리 (2Depth)": "클렌징 (Cleansing)",
          "카테고리 (3Depth)": "클렌징 폼 (Cleansing Foam)",
          "수출 FOB 단가 USD (Export FOB USD)": 4.8,
          "카톤 입수량 ea (Carton Pack Qty)": 20,
          "카톤 가로 cm (Carton Width)": 40,
          "카톤 세로 cm (Carton Depth)": 30,
          "카톤 높이 cm (Carton Height)": 20,
          "카톤 중량 kg (Carton Weight)": 12.5,
        },
        {
          "브랜드 (Brand) *": "BetaCare",
          "브랜드 SKU (Brand SKU) *": "BET-001",
          "영문 제품명 (Product Name EN) *": "Beta Velvet Tint",
          "카테고리 (1Depth) *": "메이크업 (Makeup)",
          "카테고리 (2Depth)": "립 메이크업 (Lip Makeup)",
          "카테고리 (3Depth)": "",
          "수출 FOB 단가 USD (Export FOB USD)": 3.2,
          "카톤 입수량 ea (Carton Pack Qty)": 48,
          "카톤 가로 cm (Carton Width)": 30,
          "카톤 세로 cm (Carton Depth)": 25,
          "카톤 높이 cm (Carton Height)": 18,
          "카톤 중량 kg (Carton Weight)": 8.4,
        },
      ]
    );

    const res = parseAndValidateBulkProductWorkbook({
      fileName: "admin-multi-brand.xlsx",
      buffer: buf,
      companyBrands: ADMIN_BRANDS,
      allCategories: SAMPLE_CATEGORIES,
      existingCompanySkus: new Set(),
      existingSkusByCompany: new Map(),
      existingUpcs: new Set(),
      existingEans: new Set(),
      isComplianceV1: true,
      mode: "admin",
    });

    expect(res.success).toBe(true);
    expect(res.summary?.validRows).toBe(2);
    expect(res.summary?.invalidRows).toBe(0);
    expect(res.rows?.[0].payload?.company_id).toBe("company-a");
    expect(res.rows?.[0].payload?.brand_id).toBe("brand-alpha");
    expect(res.rows?.[0].payload?.category_code).toBe("CAT_SKINCARE_CLEANSING_FOAM");
    expect(res.rows?.[0].payload?.price_usd_fob).toBe(4.8);
    expect(res.rows?.[0].payload?.carton_pack_qty).toBe(20);
    expect(res.rows?.[0].payload?.carton_cbm).toBeCloseTo(0.024, 5);
    expect(res.rows?.[1].payload?.company_id).toBe("company-b");
    expect(res.rows?.[1].payload?.brand_id).toBe("brand-beta");
  });

  it("detects per-company existing SKU duplicates and in-file duplicates while allowing same SKU across different companies", () => {
    const buf = buildWorkbookBytes(
      [
        "브랜드 (Brand) *",
        "브랜드 SKU (Brand SKU) *",
        "영문 제품명 (Product Name EN) *",
        "카테고리 (1Depth) *",
      ],
      [
        {
          "브랜드 (Brand) *": "AlphaBeauty",
          "브랜드 SKU (Brand SKU) *": "EXISTING-SKU",
          "영문 제품명 (Product Name EN) *": "Existing Alpha Product",
          "카테고리 (1Depth) *": "스킨케어",
        },
        {
          "브랜드 (Brand) *": "BetaCare",
          "브랜드 SKU (Brand SKU) *": "EXISTING-SKU",
          "영문 제품명 (Product Name EN) *": "Same SKU Different Company",
          "카테고리 (1Depth) *": "스킨케어",
        },
        {
          "브랜드 (Brand) *": "AlphaBeauty",
          "브랜드 SKU (Brand SKU) *": "DUP-IN-FILE",
          "영문 제품명 (Product Name EN) *": "First Occurrence",
          "카테고리 (1Depth) *": "스킨케어",
        },
        {
          "브랜드 (Brand) *": "AlphaBeauty",
          "브랜드 SKU (Brand SKU) *": "DUP-IN-FILE",
          "영문 제품명 (Product Name EN) *": "Duplicate Occurrence",
          "카테고리 (1Depth) *": "스킨케어",
        },
      ]
    );

    const existingSkusByCompany = new Map<string, Set<string>>([
      ["company-a", new Set(["EXISTING-SKU"])],
    ]);

    const res = parseAndValidateBulkProductWorkbook({
      fileName: "dup-check.xlsx",
      buffer: buf,
      companyBrands: ADMIN_BRANDS,
      allCategories: SAMPLE_CATEGORIES,
      existingCompanySkus: new Set(),
      existingSkusByCompany,
      existingUpcs: new Set(),
      existingEans: new Set(),
      isComplianceV1: true,
      mode: "admin",
    });

    expect(res.success).toBe(true);
    expect(res.summary?.duplicateRows).toBe(2);
    expect(res.summary?.importableRows).toBe(2);
    // Row 2 (Alpha EXISTING-SKU) -> duplicate INVALID
    expect(res.rows?.[0].status).toBe("INVALID");
    expect(res.rows?.[0].isDuplicateError).toBe(true);
    // Row 3 (Beta EXISTING-SKU) -> VALID because Beta belongs to company-b
    expect(res.rows?.[1].status).toBe("VALID");
    // Row 4 (Alpha DUP-IN-FILE first) -> WARNING (importable)
    expect(res.rows?.[2].status).toBe("WARNING");
    // Row 5 (Alpha DUP-IN-FILE second) -> duplicate INVALID
    expect(res.rows?.[3].status).toBe("INVALID");
    expect(res.rows?.[3].isDuplicateError).toBe(true);
  });

  it("rejects required field omissions, invalid category hierarchy, inactive/unknown brands, ambiguous brand names, and cross-company facilities", () => {
    const ambiguousBrands: BulkReferenceBrand[] = [
      ...ADMIN_BRANDS,
      {
        id: "brand-dup-1",
        name: "SameName",
        is_active: true,
        company_id: "company-a",
        company_name: "Alpha Co., Ltd.",
      },
      {
        id: "brand-dup-2",
        name: "SameName",
        is_active: true,
        company_id: "company-b",
        company_name: "Beta Cosmetics Inc.",
      },
    ];

    const buf = buildWorkbookBytes(
      [
        "브랜드 (Brand) *",
        "브랜드 SKU (Brand SKU) *",
        "영문 제품명 (Product Name EN) *",
        "카테고리 (1Depth) *",
        "카테고리 (2Depth)",
        "주 제조시설 코드 (Primary Facility Code)",
      ],
      [
        // Missing required fields
        {
          "브랜드 (Brand) *": "",
          "브랜드 SKU (Brand SKU) *": "",
          "영문 제품명 (Product Name EN) *": "",
          "카테고리 (1Depth) *": "",
          "카테고리 (2Depth)": "",
          "주 제조시설 코드 (Primary Facility Code)": "",
        },
        // Mismatched category hierarchy (Skincare -> Lip Makeup)
        {
          "브랜드 (Brand) *": "AlphaBeauty",
          "브랜드 SKU (Brand SKU) *": "CAT-ERR-01",
          "영문 제품명 (Product Name EN) *": "Wrong Hierarchy",
          "카테고리 (1Depth) *": "스킨케어",
          "카테고리 (2Depth)": "립 메이크업",
          "주 제조시설 코드 (Primary Facility Code)": "",
        },
        // Cross-company manufacturing facility (AlphaBeauty using Beta's MFG-B01)
        {
          "브랜드 (Brand) *": "AlphaBeauty",
          "브랜드 SKU (Brand SKU) *": "FAC-ERR-01",
          "영문 제품명 (Product Name EN) *": "Wrong Company Facility",
          "카테고리 (1Depth) *": "스킨케어",
          "카테고리 (2Depth)": "",
          "주 제조시설 코드 (Primary Facility Code)": "MFG-B01",
        },
        // Ambiguous brand name across two companies
        {
          "브랜드 (Brand) *": "SameName",
          "브랜드 SKU (Brand SKU) *": "AMB-01",
          "영문 제품명 (Product Name EN) *": "Ambiguous Brand Product",
          "카테고리 (1Depth) *": "스킨케어",
          "카테고리 (2Depth)": "",
          "주 제조시설 코드 (Primary Facility Code)": "",
        },
        // Inactive brand
        {
          "브랜드 (Brand) *": "InactiveBrand",
          "브랜드 SKU (Brand SKU) *": "INACT-01",
          "영문 제품명 (Product Name EN) *": "Inactive Brand Product",
          "카테고리 (1Depth) *": "스킨케어",
          "카테고리 (2Depth)": "",
          "주 제조시설 코드 (Primary Facility Code)": "",
        },
      ]
    );

    const res = parseAndValidateBulkProductWorkbook({
      fileName: "errors.xlsx",
      buffer: buf,
      companyBrands: ambiguousBrands,
      allCategories: SAMPLE_CATEGORIES,
      manufacturingFacilities: SAMPLE_FACILITIES,
      existingCompanySkus: new Set(),
      existingSkusByCompany: new Map(),
      existingUpcs: new Set(),
      existingEans: new Set(),
      isComplianceV1: true,
      mode: "admin",
    });

    expect(res.success).toBe(true);
    expect(res.summary?.invalidRows).toBe(4); // All-empty row is skipped, 4 error rows remain
    expect(res.rows?.find((r) => r.rawManufactureSku === "CAT-ERR-01")?.hasCategoryError).toBe(true);
    expect(res.rows?.find((r) => r.rawManufactureSku === "FAC-ERR-01")?.hasFacilityError).toBe(true);
    expect(res.rows?.find((r) => r.rawManufactureSku === "AMB-01")?.status).toBe("INVALID");
    expect(res.rows?.find((r) => r.rawManufactureSku === "INACT-01")?.status).toBe("INVALID");
  });

  it("enforces invalid file format, corrupted XLSX, and 500-row maximum boundary", () => {
    const wrongExt = parseAndValidateBulkProductWorkbook({
      fileName: "products.csv",
      buffer: new Uint8Array([1, 2, 3, 4]),
      companyBrands: ADMIN_BRANDS,
      allCategories: SAMPLE_CATEGORIES,
      existingCompanySkus: new Set(),
      existingUpcs: new Set(),
      existingEans: new Set(),
      mode: "admin",
    });
    expect(wrongExt.success).toBe(false);

    const corruptXlsx = parseAndValidateBulkProductWorkbook({
      fileName: "corrupt.xlsx",
      buffer: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
      companyBrands: ADMIN_BRANDS,
      allCategories: SAMPLE_CATEGORIES,
      existingCompanySkus: new Set(),
      existingUpcs: new Set(),
      existingEans: new Set(),
      mode: "admin",
    });
    expect(corruptXlsx.success).toBe(false);

    const headers = [
      "브랜드 (Brand) *",
      "브랜드 SKU (Brand SKU) *",
      "영문 제품명 (Product Name EN) *",
      "카테고리 (1Depth) *",
    ];
    const rows501 = Array.from({ length: BULK_IMPORT_MAX_ROWS + 1 }, (_, i) => ({
      "브랜드 (Brand) *": "AlphaBeauty",
      "브랜드 SKU (Brand SKU) *": `ROW-${String(i + 1).padStart(4, "0")}`,
      "영문 제품명 (Product Name EN) *": `Product ${i + 1}`,
      "카테고리 (1Depth) *": "스킨케어",
    }));
    const overLimitBuf = buildWorkbookBytes(headers, rows501);
    const overLimitRes = parseAndValidateBulkProductWorkbook({
      fileName: "over-limit.xlsx",
      buffer: overLimitBuf,
      companyBrands: ADMIN_BRANDS,
      allCategories: SAMPLE_CATEGORIES,
      existingCompanySkus: new Set(),
      existingSkusByCompany: new Map(),
      existingUpcs: new Set(),
      existingEans: new Set(),
      mode: "admin",
    });
    expect(overLimitRes.success).toBe(false);
    expect(overLimitRes.error).toContain("500");
  });

  it("enforces strict Draft & Hidden defaults on insert payload and blocks read-only executive_viewer authorization", () => {
    expect(
      isAdminBulkImportAuthorized({
        isSuperAdmin: true,
        baseRole: "super_admin",
        roles: ["super_admin"],
      })
    ).toBe(true);
    expect(
      isAdminBulkImportAuthorized({
        isSuperAdmin: false,
        baseRole: "admin",
        roles: ["operations"],
      })
    ).toBe(true);
    expect(
      isAdminBulkImportAuthorized({
        isSuperAdmin: false,
        baseRole: "admin",
        roles: ["executive_viewer"],
      })
    ).toBe(false);
    expect(
      isAdminBulkImportAuthorized({
        isSuperAdmin: false,
        baseRole: "executive_viewer",
        roles: [],
      })
    ).toBe(false);

    const insertRow = buildAdminProductInsertRow("company-a", {
      company_id: "company-a",
      company_name: "Alpha Co., Ltd.",
      brand_id: "brand-alpha",
      brand_name: "AlphaBeauty",
      manufacture_sku: "ALP-DRAFT-01",
      name: "Alpha Draft",
      name_en: "Alpha Draft",
      category: "skincare",
      category_code: "CAT_SKINCARE",
      category_display_path: "스킨케어",
      volume: null,
      origin: null,
      lead_time: null,
      color: null,
      color_map: null,
      description: null,
      bullet_points: [],
      how_to_use: null,
      ingredients_text: null,
      parent_sku: null,
      child_sku: null,
      upc: null,
      ean: null,
      selling_online: false,
      selling_offline: false,
      sales_link_1: null,
      sales_link_2: null,
      price_krw_retail: null,
      price_krw_wholesale: null,
      estimated_retail_price: null,
      price_usd_fob: null,
      item_width: null,
      item_depth: null,
      item_height: null,
      item_weight: null,
      package_width: null,
      package_depth: null,
      package_height: null,
      package_weight: null,
      carton_pack_qty: null,
      carton_width: null,
      carton_depth: null,
      carton_height: null,
      carton_weight: null,
      carton_cbm: null,
      palette_carton_qty: null,
      palette_width: null,
      palette_depth: null,
      palette_height: null,
      palette_weight: null,
      image_urls: [],
      product_video_url: null,
      common_attributes: [],
    });

    expect(insertRow.company_id).toBe("company-a");
    expect(insertRow.brand_id).toBe("brand-alpha");
    expect(insertRow.status).toBe("registered");
    expect(insertRow.selection_status).toBe("UNREVIEWED");
    expect(insertRow.sales_status).toBe("PREPARING");
    expect(insertRow.trading_status).toBe("inactive");
    expect(insertRow.retailer_visibility).toBe("hidden");
  });
});
