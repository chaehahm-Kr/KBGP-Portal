/**
 * Brand Marketing Excel Bulk Import — Pure OOXML (.xlsx) Template, Report & Error Workbook Generator
 * Task ID: KSN-BM-BULK-001
 *
 * Uses JSZip to emit clean, macro-free OOXML (.xlsx) with:
 * - Exact 5 sheets: Companies, Additional_Contacts, Brands, Allowed_Values, Instructions
 * - Highlighted REQUIRED headers (Company Name, Contact Email)
 * - '@' Text cell format on Reference, BRN, Company Phone, Contact Phone
 * - Native Excel dropdown validations on single-value columns only (Grade, Workflow Status, Primary Contact)
 * - Semicolon multi-value input prompts on Company Type & Primary Product Category (never rejecting valid multi-values)
 * - Formula-injection sanitization on all exported reports and error workbooks
 */

import JSZip from "jszip";
import {
  BM_ADDITIONAL_CONTACTS_COLUMNS,
  BM_BRANDS_COLUMNS,
  BM_BULK_MAX_COMPANIES,
  BM_BULK_SHEET_NAMES,
  BM_COMPANIES_COLUMNS,
  BM_CONTACT_SOURCE_OPTIONS,
  BM_GRADE_OPTIONS,
  BM_WORKFLOW_STATUS_OPTIONS,
  type BmBulkRegistrationResult,
  type BmBulkRowExecutionOutcome,
  type BmStagedCompanyRow,
} from "./bulk-import-types";
import {
  COMPANY_TYPE_OPTIONS,
  PRIMARY_PRODUCT_CATEGORY_OPTIONS,
} from "./types";

const FORMULA_INJECTION_PREFIXES = new Set(["=", "+", "-", "@", "\t", "\r"]);

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel DDE & formula execution)
 * when exporting user-entered values into Import Reports or Error Workbooks.
 */
export function sanitizeExcelOutputCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (str.length === 0) return "";
  if (FORMULA_INJECTION_PREFIXES.has(str[0])) {
    return `'${str}`;
  }
  return str;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colIndexToLetter(zeroBasedIndex: number): string {
  let n = zeroBasedIndex + 1;
  let result = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

// Style indices matching buildStylesXml() cellXfs order
const ST = {
  DEFAULT: 0,
  TEXT_AT: 1,
  HDR_REQUIRED: 2,
  HDR_CONDITIONAL: 3,
  HDR_OPTIONAL: 4,
  SAMPLE_TEXT: 5,
  SAMPLE_TEXT_AT: 6,
  SECTION_TITLE: 7,
  REF_HEADER: 8,
  ERROR_HEADER: 9,
  ERROR_CELL: 10,
} as const;

interface CellSpec {
  value: string | number | null | undefined;
  style?: number;
}

interface DataValidationSpec {
  sqref: string;
  type: "list" | "none";
  formula1?: string;
  promptTitle?: string;
  prompt?: string;
  showErrorMessage?: boolean;
}

interface SheetSpec {
  name: string;
  cols: Array<{ width: number; style?: number }>;
  rows: Array<{ height?: number; cells: CellSpec[] }>;
  freezeRows?: number;
  dataValidations?: DataValidationSpec[];
}

function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="@"/>
  </numFmts>
  <fonts count="5">
    <font><sz val="10"/><name val="Malgun Gothic"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Malgun Gothic"/></font>
    <font><b/><sz val="10"/><color rgb="FF1E293B"/><name val="Malgun Gothic"/></font>
    <font><i/><sz val="10"/><color rgb="FF475569"/><name val="Malgun Gothic"/></font>
    <font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Malgun Gothic"/></font>
  </fonts>
  <fills count="8">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFB91C1C"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFD97706"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="11">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="4" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="3" fillId="5" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="3" fillId="5" borderId="1" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="4" fillId="6" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="6" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="7" borderId="1" applyFill="1" applyBorder="1"><alignment vertical="center" wrapText="1"/></xf>
  </cellXfs>
</styleSheet>`;
}

function buildWorksheetXml(sheet: SheetSpec): string {
  const colsXml = sheet.cols
    .map((c, idx) => {
      const styleAttr = c.style !== undefined ? ` style="${c.style}"` : "";
      return `<col min="${idx + 1}" max="${idx + 1}" width="${c.width}" customWidth="1"${styleAttr}/>`;
    })
    .join("");

  const rowsXml = sheet.rows
    .map((r, rIdx) => {
      const rowNum = rIdx + 1;
      const htAttr = r.height ? ` ht="${r.height}" customHeight="1"` : "";
      const cellsXml = r.cells
        .map((cell, cIdx) => {
          const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
          const styleAttr = cell.style !== undefined ? ` s="${cell.style}"` : "";
          const raw = cell.value;
          if (raw === null || raw === undefined || raw === "") {
            return `<c r="${ref}"${styleAttr}/>`;
          }
          if (typeof raw === "number" && Number.isFinite(raw) && cell.style !== ST.TEXT_AT && cell.style !== ST.SAMPLE_TEXT_AT) {
            return `<c r="${ref}"${styleAttr}><v>${raw}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(String(raw))}</t></is></c>`;
        })
        .join("");
      return `<row r="${rowNum}"${htAttr}>${cellsXml}</row>`;
    })
    .join("");

  const sheetViewsXml = sheet.freezeRows
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sheet.freezeRows}" topLeftCell="A${sheet.freezeRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

  let dvXml = "";
  if (sheet.dataValidations && sheet.dataValidations.length > 0) {
    const items = sheet.dataValidations
      .map((dv) => {
        const promptTitleAttr = dv.promptTitle ? ` promptTitle="${escapeXml(dv.promptTitle)}"` : "";
        const promptAttr = dv.prompt ? ` prompt="${escapeXml(dv.prompt)}"` : "";
        const errAttr = dv.showErrorMessage === false ? ` showErrorMessage="0"` : ` showErrorMessage="1"`;
        if (dv.type === "list" && dv.formula1) {
          return `<dataValidation type="list" allowBlank="1" showInputMessage="1"${errAttr}${promptTitleAttr}${promptAttr} sqref="${dv.sqref}"><formula1>${escapeXml(dv.formula1)}</formula1></dataValidation>`;
        }
        return `<dataValidation type="none" allowBlank="1" showInputMessage="1" showErrorMessage="0"${promptTitleAttr}${promptAttr} sqref="${dv.sqref}"/>`;
      })
      .join("");
    dvXml = `<dataValidations count="${sheet.dataValidations.length}">${items}</dataValidations>`;
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${sheetViewsXml}
  <sheetFormatPr defaultRowHeight="20"/>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml}</sheetData>
  ${dvXml}
</worksheet>`;
}

async function packWorkbook(sheets: SheetSpec[]): Promise<Buffer> {
  const zip = new JSZip();

  const contentTypesOverrides = sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("");

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${contentTypesOverrides}
</Types>`
  );

  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  );

  const wbSheetsXml = sheets
    .map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");

  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${wbSheetsXml}</sheets>
</workbook>`
  );

  const wbRelsXml = sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join("");

  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRelsXml}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );

  zip.file("xl/styles.xml", buildStylesXml());

  sheets.forEach((sheet, idx) => {
    zip.file(`xl/worksheets/sheet${idx + 1}.xml`, buildWorksheetXml(sheet));
  });

  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return buf;
}

/**
 * Generates the official Brand Marketing Bulk Import .xlsx template workbook.
 * Contains exact 5 sheets: Companies, Additional_Contacts, Brands, Allowed_Values, Instructions.
 */
export async function generateBrandMarketingTemplateBuffer(): Promise<Buffer> {
  // 1. Companies Sheet (24 columns)
  const companiesHeaderCells: CellSpec[] = BM_COMPANIES_COLUMNS.map((col) => {
    const reqSuffix = col.required ? " * (필수)" : col.conditionalRequired ? " (조건부 필수)" : "";
    const style = col.required ? ST.HDR_REQUIRED : col.conditionalRequired ? ST.HDR_CONDITIONAL : ST.HDR_OPTIONAL;
    return {
      value: `${col.headerEn}\n${col.headerKr}${reqSuffix}`,
      style,
    };
  });

  const sampleMinimalRow: CellSpec[] = [
    { value: "[SAMPLE]-MIN-001", style: ST.SAMPLE_TEXT_AT },
    { value: "[SAMPLE] 최소등록 뷰티컴퍼니", style: ST.SAMPLE_TEXT },
    { value: "", style: ST.SAMPLE_TEXT },
    { value: "", style: ST.SAMPLE_TEXT },
    { value: "", style: ST.SAMPLE_TEXT_AT },
    { value: "", style: ST.SAMPLE_TEXT },
    { value: "", style: ST.SAMPLE_TEXT },
    { value: "", style: ST.SAMPLE_TEXT_AT },
    { value: "", style: ST.SAMPLE_TEXT },
    { value: "sample-min@example.com", style: ST.SAMPLE_TEXT },
    ...Array.from({ length: 14 }, (_, idx) => ({
      value: "",
      style: idx === 2 ? ST.SAMPLE_TEXT_AT : ST.SAMPLE_TEXT,
    })),
  ];

  const sampleFullRow: CellSpec[] = [
    { value: "[SAMPLE]-FULL-001", style: ST.SAMPLE_TEXT_AT },
    { value: "[SAMPLE] 주식회사 샘플코스메틱", style: ST.SAMPLE_TEXT },
    { value: "Sample Cosmetic Co., Ltd.", style: ST.SAMPLE_TEXT },
    { value: "https://www.sample-cosmetic.example.com", style: ST.SAMPLE_TEXT },
    { value: "123-45-67890", style: ST.SAMPLE_TEXT_AT },
    { value: "홍길동", style: ST.SAMPLE_TEXT },
    { value: "서울특별시 강남구 테헤란로 123", style: ST.SAMPLE_TEXT },
    { value: "02-1234-5678", style: ST.SAMPLE_TEXT_AT },
    { value: "클린 뷰티 스킨케어 및 헤어케어 전문 제조·브랜드사", style: ST.SAMPLE_TEXT },
    { value: "sample-full@example.com", style: ST.SAMPLE_TEXT },
    { value: "김담당", style: ST.SAMPLE_TEXT },
    { value: "해외영업 팀장", style: ST.SAMPLE_TEXT },
    { value: "010-1234-5678", style: ST.SAMPLE_TEXT_AT },
    { value: "글로벌영업팀 / 북미 수출", style: ST.SAMPLE_TEXT },
    { value: "샘플글로우", style: ST.SAMPLE_TEXT },
    { value: "SampleGlow", style: ST.SAMPLE_TEXT },
    { value: "클린뷰티;비건;더마", style: ST.SAMPLE_TEXT },
    { value: "SKINCARE;HAIRCARE", style: ST.SAMPLE_TEXT },
    { value: "Grade A", style: ST.SAMPLE_TEXT },
    { value: "DRAFT", style: ST.SAMPLE_TEXT },
    { value: "BRAND_OWNER;MANUFACTURER", style: ST.SAMPLE_TEXT },
    { value: "INTERCHARM", style: ST.SAMPLE_TEXT },
    { value: "https://www.intercharmkorea.com/sample", style: ST.SAMPLE_TEXT },
    { value: "샘플 예시 행입니다. 실제 업로드 시 [SAMPLE] 행은 자동 건너뛰기됩니다.", style: ST.SAMPLE_TEXT },
  ];

  const companiesSheet: SheetSpec = {
    name: BM_BULK_SHEET_NAMES.COMPANIES,
    freezeRows: 1,
    cols: BM_COMPANIES_COLUMNS.map((c) => ({
      width: c.width,
      style: c.textFormat ? ST.TEXT_AT : ST.DEFAULT,
    })),
    rows: [
      { height: 36, cells: companiesHeaderCells },
      { height: 22, cells: sampleMinimalRow },
      { height: 22, cells: sampleFullRow },
    ],
    dataValidations: [
      {
        sqref: "S2:S1005",
        type: "list",
        formula1: '"Grade A,Grade B,Grade C,Unrated"',
        promptTitle: "평가 등급 (Grade)",
        prompt: "Grade A, Grade B, Grade C, Unrated 중 하나를 선택하세요. 비워두면 Unrated가 기본 적용됩니다.",
        showErrorMessage: true,
      },
      {
        sqref: "T2:T1005",
        type: "list",
        formula1: '"DRAFT,REVIEWED,SAVED,ARCHIVED"',
        promptTitle: "검토 상태 (Workflow Status)",
        prompt: "DRAFT(신규/미검토), REVIEWED, SAVED, ARCHIVED 중 선택하세요. 비워두면 DRAFT가 기본 적용됩니다.",
        showErrorMessage: true,
      },
      {
        sqref: "R2:R1005",
        type: "none",
        promptTitle: "주력 상품 분야 (복수 입력)",
        prompt: "세미콜론(;)으로 구분하여 복수 입력 가능합니다. 예: SKINCARE;HAIRCARE;MAKEUP (Allowed_Values 시트 참조)",
        showErrorMessage: false,
      },
      {
        sqref: "U2:U1005",
        type: "none",
        promptTitle: "회사 유형 (복수 입력)",
        prompt: "세미콜론(;)으로 구분하여 복수 입력 가능합니다. 예: BRAND_OWNER;MANUFACTURER;OEM_ODM (Allowed_Values 시트 참조)",
        showErrorMessage: false,
      },
      {
        sqref: "Q2:Q1005",
        type: "none",
        promptTitle: "회사 카테고리 (복수 입력)",
        prompt: "주력 상품 분야와 별도 항목입니다. 세미콜론(;)으로 구분해 자유롭게 입력 가능합니다.",
        showErrorMessage: false,
      },
    ],
  };

  // 2. Additional_Contacts Sheet (8 columns)
  const contactsHeaderCells: CellSpec[] = BM_ADDITIONAL_CONTACTS_COLUMNS.map((col) => ({
    value: `${col.headerEn}\n${col.headerKr}${col.required ? " * (필수)" : ""}`,
    style: col.required ? ST.HDR_REQUIRED : ST.HDR_OPTIONAL,
  }));

  const sampleContactRow: CellSpec[] = [
    { value: "[SAMPLE]-FULL-001", style: ST.SAMPLE_TEXT_AT },
    { value: "sample-second@example.com", style: ST.SAMPLE_TEXT },
    { value: "이부담당", style: ST.SAMPLE_TEXT },
    { value: "마케팅 매니저", style: ST.SAMPLE_TEXT },
    { value: "010-9876-5432", style: ST.SAMPLE_TEXT_AT },
    { value: "브랜드마케팅팀", style: ST.SAMPLE_TEXT },
    { value: "NO", style: ST.SAMPLE_TEXT },
    { value: "MANUAL", style: ST.SAMPLE_TEXT },
  ];

  const contactsSheet: SheetSpec = {
    name: BM_BULK_SHEET_NAMES.ADDITIONAL_CONTACTS,
    freezeRows: 1,
    cols: BM_ADDITIONAL_CONTACTS_COLUMNS.map((c) => ({
      width: c.width,
      style: c.textFormat ? ST.TEXT_AT : ST.DEFAULT,
    })),
    rows: [
      { height: 34, cells: contactsHeaderCells },
      { height: 22, cells: sampleContactRow },
    ],
    dataValidations: [
      {
        sqref: "G2:G5005",
        type: "list",
        formula1: '"YES,NO"',
        promptTitle: "주 담당자 여부 (Primary Contact)",
        prompt: "YES 또는 NO를 선택하세요. 신규 회사의 기본 주 담당자는 Companies 시트 담당자입니다.",
        showErrorMessage: true,
      },
    ],
  };

  // 3. Brands Sheet (3 columns)
  const brandsHeaderCells: CellSpec[] = BM_BRANDS_COLUMNS.map((col) => ({
    value: `${col.headerEn}\n${col.headerKr}${col.required ? " * (필수)" : ""}`,
    style: col.required ? ST.HDR_REQUIRED : ST.HDR_OPTIONAL,
  }));

  const sampleBrandRow: CellSpec[] = [
    { value: "[SAMPLE]-FULL-001", style: ST.SAMPLE_TEXT_AT },
    { value: "샘플네이처", style: ST.SAMPLE_TEXT },
    { value: "SampleNature", style: ST.SAMPLE_TEXT },
  ];

  const brandsSheet: SheetSpec = {
    name: BM_BULK_SHEET_NAMES.BRANDS,
    freezeRows: 1,
    cols: BM_BRANDS_COLUMNS.map((c) => ({
      width: c.width,
      style: c.textFormat ? ST.TEXT_AT : ST.DEFAULT,
    })),
    rows: [
      { height: 34, cells: brandsHeaderCells },
      { height: 22, cells: sampleBrandRow },
    ],
  };

  // 4. Allowed_Values Sheet
  const allowedRows: Array<{ height?: number; cells: CellSpec[] }> = [
    {
      height: 28,
      cells: [
        { value: "Field / 항목", style: ST.REF_HEADER },
        { value: "Accepted Excel Input Value (권장 입력값)", style: ST.REF_HEADER },
        { value: "Korean Label (한글)", style: ST.REF_HEADER },
        { value: "English Label (영문)", style: ST.REF_HEADER },
        { value: "Notes / 비고", style: ST.REF_HEADER },
      ],
    },
  ];

  for (const g of BM_GRADE_OPTIONS) {
    allowedRows.push({
      cells: [
        { value: "Grade (평가 등급)" },
        { value: g.labelEn },
        { value: g.labelKr },
        { value: g.labelEn },
        { value: `허용 별칭: ${g.value}, ${g.labelEn}, ${g.labelKr} (기본값: Unrated, Grade D 미지원)` },
      ],
    });
  }
  for (const s of BM_WORKFLOW_STATUS_OPTIONS) {
    allowedRows.push({
      cells: [
        { value: "Workflow Status (검토 상태)" },
        { value: s.value },
        { value: s.labelKr },
        { value: s.labelEn },
        { value: "신규 등록 기본값: DRAFT (기존 회사는 승인 없이 상태 변경 안 함)" },
      ],
    });
  }
  for (const ct of COMPANY_TYPE_OPTIONS) {
    allowedRows.push({
      cells: [
        { value: "Company Type (회사 유형)" },
        { value: ct.value },
        { value: ct.labelKr },
        { value: ct.labelEn },
        { value: "복수 입력 시 세미콜론(;) 구분. 예: BRAND_OWNER;MANUFACTURER;OEM_ODM" },
      ],
    });
  }
  for (const pc of PRIMARY_PRODUCT_CATEGORY_OPTIONS) {
    allowedRows.push({
      cells: [
        { value: "Primary Product Category (주력 상품 분야)" },
        { value: pc.value },
        { value: pc.labelKr },
        { value: pc.labelEn },
        { value: "복수 입력 시 세미콜론(;) 구분. 예: SKINCARE;HAIRCARE;MAKEUP" },
      ],
    });
  }
  allowedRows.push({
    cells: [
      { value: "Company Categories (회사 카테고리)" },
      { value: "자유 텍스트 (세미콜론 ; 구분)" },
      { value: "회사 카테고리 태그" },
      { value: "Company Category Tags" },
      { value: "주력 상품 분야와 별도 관리. 예: 클린뷰티;비건;더마" },
    ],
  });
  for (const yn of [
    { v: "YES", kr: "예 (주 담당자 지정)", en: "Yes (Primary Contact)" },
    { v: "NO", kr: "아니요 (추가 담당자)", en: "No (Secondary Contact)" },
  ]) {
    allowedRows.push({
      cells: [
        { value: "Primary Contact (주 담당자 여부)" },
        { value: yn.v },
        { value: yn.kr },
        { value: yn.en },
        { value: "Additional_Contacts 시트 전용. 회사당 주 담당자는 1명만 지정 가능" },
      ],
    });
  }
  for (const src of BM_CONTACT_SOURCE_OPTIONS) {
    allowedRows.push({
      cells: [
        { value: "Contact Source (연락처 출처)" },
        { value: src.value },
        { value: src.labelKr },
        { value: src.labelEn },
        { value: "Additional_Contacts 시트 전용 (기본값: MANUAL)" },
      ],
    });
  }

  const allowedSheet: SheetSpec = {
    name: BM_BULK_SHEET_NAMES.ALLOWED_VALUES,
    freezeRows: 1,
    cols: [{ width: 32 }, { width: 28 }, { width: 24 }, { width: 26 }, { width: 52 }],
    rows: allowedRows,
  };

  // 5. Instructions Sheet
  const instructionItems: Array<[string, string]> = [
    ["1. 필수 / 선택 항목", "Companies 시트에서 무조건 필수는 '회사명(Company Name)'과 '담당자 이메일(Contact Email)' 2개뿐입니다. 두 항목만 입력해도 최소 회사 등록이 가능합니다."],
    ["2. 최대 업로드 한도", `1회 업로드당 최대 ${BM_BULK_MAX_COMPANIES.toLocaleString()}개 회사까지 지원합니다. (추가 담당자 최대 5,000건, 브랜드 최대 5,000건)`],
    ["3. 단일 선택 드롭다운", "Grade(평가 등급: Grade A/B/C/Unrated)와 Workflow Status(검토 상태: DRAFT/REVIEWED/SAVED/ARCHIVED)는 드롭다운으로 선택할 수 있습니다. 미입력 시 Grade=Unrated, Status=DRAFT가 기본 적용됩니다."],
    ["4. 복수 값 입력 (세미콜론 ;)", "Company Type(회사 유형), Primary Product Category(주력 상품 분야), Company Categories(회사 카테고리)는 세미콜론(;)으로 구분하여 복수 입력합니다. 예: BRAND_OWNER;MANUFACTURER / SKINCARE;HAIRCARE"],
    ["5. Company Reference 연결", "Additional_Contacts 또는 Brands 시트에 추가 행을 연결할 때만 Companies 시트의 'Company Reference(회사 참조 코드)'를 고유하게 입력하고 동일 코드로 참조하세요."],
    ["6. 다중 담당자 및 브랜드", "한 회사에 여러 담당자와 여러 브랜드를 등록할 수 있습니다. 동일 회사 내 중복 이메일과 중복 브랜드명은 자동 중복 제거됩니다."],
    ["7. 최소 등록 예시", "Companies 시트 2행([SAMPLE]-MIN-001) 참고: 회사명 + 담당자 이메일만 입력하면 Grade=Unrated, Status=DRAFT, 브랜드/회사유형 미지정 상태로 안전하게 등록됩니다."],
    ["8. 전체 등록 예시", "Companies 시트 3행([SAMPLE]-FULL-001) + Additional_Contacts 2행 + Brands 2행 참고."],
    ["9. 샘플 행 안전 보호", "'[SAMPLE]' 접두사가 붙은 예시 행은 업로드 시 자동으로 건너뛰며 실제 브랜드 목록에 실수로 등록되지 않습니다."],
    ["10. 중복 감지 및 해결", "사업자등록번호, 담당자 이메일, 공식 웹사이트 도메인, 국문/영문 회사명으로 기존 DB 및 엑셀 내 중복을 자동 감지합니다. 중복 건은 비교 화면에서 '기존 회사 정보 보완', '선택 필드 업데이트', '별도 회사 등록', '제외' 중 직접 선택합니다."],
    ["11. 화면 내 직접 수정 및 재검증", "오류나 중복이 있어도 엑셀을 다시 올릴 필요 없이 Review & Edit 화면에서 직접 수정하고 즉시 재검증할 수 있습니다."],
    ["12. 행 제외 및 복원", "제외(Exclude)는 현재 업로드 대상에서만 빼는 기능이며, 기존 DB의 회사·담당자·브랜드·이메일 이력·수신거부 기록은 절대 삭제하지 않습니다."],
    ["13. 최종 등록 및 이메일 이력 보호", "최종 등록 확정 전까지 실제 Brand List는 변경되지 않습니다. 등록 시 자동 이메일 발송은 절대 발생하지 않으며, 기존 캠페인 발송 이력 및 수신거부(Suppression) 상태는 100% 보존됩니다."],
  ];

  const instructionsSheet: SheetSpec = {
    name: BM_BULK_SHEET_NAMES.INSTRUCTIONS,
    freezeRows: 1,
    cols: [{ width: 32 }, { width: 92 }],
    rows: [
      {
        height: 28,
        cells: [
          { value: "안내 항목 (Section)", style: ST.SECTION_TITLE },
          { value: "작성 및 업로드 가이드 (Brand Marketing Excel Bulk Import Guide)", style: ST.SECTION_TITLE },
        ],
      },
      ...instructionItems.map(([title, desc]) => ({
        height: 30,
        cells: [
          { value: title, style: ST.REF_HEADER },
          { value: desc, style: ST.DEFAULT },
        ],
      })),
    ],
  };

  return packWorkbook([
    companiesSheet,
    contactsSheet,
    brandsSheet,
    allowedSheet,
    instructionsSheet,
  ]);
}

/**
 * Generates a downloadable Import Report .xlsx workbook with formula-injection protection.
 */
export async function generateImportReportWorkbookBuffer(
  result: BmBulkRegistrationResult
): Promise<Buffer> {
  const summarySheet: SheetSpec = {
    name: "Import_Summary",
    freezeRows: 1,
    cols: [{ width: 34 }, { width: 42 }],
    rows: [
      {
        height: 26,
        cells: [
          { value: "Metric / 항목", style: ST.REF_HEADER },
          { value: "Value / 결과", style: ST.REF_HEADER },
        ],
      },
      { cells: [{ value: "Import ID" }, { value: sanitizeExcelOutputCell(result.importId) }] },
      { cells: [{ value: "File Name" }, { value: sanitizeExcelOutputCell(result.fileName) }] },
      { cells: [{ value: "Imported By" }, { value: sanitizeExcelOutputCell(result.importedBy) }] },
      { cells: [{ value: "Imported At" }, { value: sanitizeExcelOutputCell(result.importedAt) }] },
      { cells: [{ value: "Original Uploaded Companies" }, { value: result.counts.uploadedCompanies }] },
      { cells: [{ value: "New Companies Created" }, { value: result.counts.newCompaniesCreated }] },
      { cells: [{ value: "Existing Companies Updated" }, { value: result.counts.existingCompaniesUpdated }] },
      { cells: [{ value: "New Contacts Added" }, { value: result.counts.newContactsAdded }] },
      { cells: [{ value: "New Brands Added" }, { value: result.counts.newBrandsAdded }] },
      { cells: [{ value: "Duplicate Rows Skipped" }, { value: result.counts.duplicatesSkipped }] },
      { cells: [{ value: "Excluded Rows" }, { value: result.counts.excludedRows }] },
      { cells: [{ value: "Validation Errors" }, { value: result.counts.validationErrors }] },
      { cells: [{ value: "Persistence Failures" }, { value: result.counts.persistenceFailures }] },
      { cells: [{ value: "Final Successful Companies" }, { value: result.counts.finalSuccessfulCompanies }] },
    ],
  };

  const detailSheet: SheetSpec = {
    name: "Row_Outcomes",
    freezeRows: 1,
    cols: [
      { width: 14 },
      { width: 28 },
      { width: 28 },
      { width: 22 },
      { width: 16 },
      { width: 38 },
      { width: 14 },
      { width: 14 },
      { width: 44 },
    ],
    rows: [
      {
        height: 26,
        cells: [
          { value: "Excel Row", style: ST.REF_HEADER },
          { value: "Company Name", style: ST.REF_HEADER },
          { value: "Contact Email", style: ST.REF_HEADER },
          { value: "Action", style: ST.REF_HEADER },
          { value: "Status", style: ST.REF_HEADER },
          { value: "Company ID", style: ST.REF_HEADER },
          { value: "Contacts Added", style: ST.REF_HEADER },
          { value: "Brands Added", style: ST.REF_HEADER },
          { value: "Notes / Reason", style: ST.REF_HEADER },
        ],
      },
      ...result.outcomes.map((o) => ({
        cells: [
          { value: o.excelRowNumber },
          { value: sanitizeExcelOutputCell(o.companyName) },
          { value: sanitizeExcelOutputCell(o.contactEmail) },
          { value: sanitizeExcelOutputCell(o.action) },
          { value: sanitizeExcelOutputCell(o.status) },
          { value: sanitizeExcelOutputCell(o.companyId || "") },
          { value: o.contactsAdded },
          { value: o.brandsAdded },
          { value: sanitizeExcelOutputCell(o.reason || "") },
        ],
      })),
    ],
  };

  return packWorkbook([summarySheet, detailSheet]);
}

/**
 * Generates a downloadable Error / Unregistered Rows .xlsx workbook containing
 * original input fields, Excel row reference, and clear failure/skip reasons.
 */
export async function generateErrorRowsWorkbookBuffer(
  rows: Array<{
    excelRowNumber: number;
    status: string;
    reason: string;
    row?: Partial<BmStagedCompanyRow>;
    outcome?: BmBulkRowExecutionOutcome;
  }>
): Promise<Buffer> {
  const headers: CellSpec[] = [
    { value: "Original Excel Row\n원본 행 번호", style: ST.ERROR_HEADER },
    { value: "Result Status\n처리 상태", style: ST.ERROR_HEADER },
    { value: "Failure / Skip Reason\n사유", style: ST.ERROR_HEADER },
    ...BM_COMPANIES_COLUMNS.map((c) => ({
      value: `${c.headerEn}\n${c.headerKr}`,
      style: c.required ? ST.HDR_REQUIRED : ST.HDR_OPTIONAL,
    })),
  ];

  const dataRows = rows.map((item) => {
    const r = item.row || item.outcome?.originalRow;
    return {
      cells: [
        { value: item.excelRowNumber, style: ST.ERROR_CELL },
        { value: sanitizeExcelOutputCell(item.status), style: ST.ERROR_CELL },
        { value: sanitizeExcelOutputCell(item.reason), style: ST.ERROR_CELL },
        { value: sanitizeExcelOutputCell(r?.companyReference || ""), style: ST.TEXT_AT },
        { value: sanitizeExcelOutputCell(r?.companyName || item.outcome?.companyName || "") },
        { value: sanitizeExcelOutputCell(r?.companyNameEn || "") },
        { value: sanitizeExcelOutputCell(r?.officialWebsite || "") },
        { value: sanitizeExcelOutputCell(r?.businessRegistrationNo || ""), style: ST.TEXT_AT },
        { value: sanitizeExcelOutputCell(r?.representative || "") },
        { value: sanitizeExcelOutputCell(r?.legalAddress || "") },
        { value: sanitizeExcelOutputCell(r?.companyPhone || ""), style: ST.TEXT_AT },
        { value: sanitizeExcelOutputCell(r?.corporateDescription || "") },
        { value: sanitizeExcelOutputCell(r?.contactEmail || item.outcome?.contactEmail || "") },
        { value: sanitizeExcelOutputCell(r?.contactName || "") },
        { value: sanitizeExcelOutputCell(r?.contactPosition || "") },
        { value: sanitizeExcelOutputCell(r?.contactPhone || ""), style: ST.TEXT_AT },
        { value: sanitizeExcelOutputCell(r?.department || "") },
        { value: sanitizeExcelOutputCell(r?.brandNameKr || "") },
        { value: sanitizeExcelOutputCell(r?.brandNameEn || "") },
        { value: sanitizeExcelOutputCell(r?.rawInputs?.companyCategories ?? (r?.companyCategories || []).join(";")) },
        { value: sanitizeExcelOutputCell(r?.rawInputs?.primaryProductCategory ?? (r?.primaryProductCategories || []).join(";")) },
        { value: sanitizeExcelOutputCell(r?.rawInputs?.grade ?? r?.grade ?? "") },
        { value: sanitizeExcelOutputCell(r?.rawInputs?.workflowStatus ?? r?.workflowStatus ?? "") },
        { value: sanitizeExcelOutputCell(r?.rawInputs?.companyType ?? (r?.companyTypes || []).join(";")) },
        { value: sanitizeExcelOutputCell(r?.discoverySource || "") },
        { value: sanitizeExcelOutputCell(r?.sourceUrl || "") },
        { value: sanitizeExcelOutputCell(r?.internalNotes || "") },
      ],
    };
  });

  const errSheet: SheetSpec = {
    name: "Error_Unregistered_Rows",
    freezeRows: 1,
    cols: [
      { width: 16 },
      { width: 18 },
      { width: 46 },
      ...BM_COMPANIES_COLUMNS.map((c) => ({ width: c.width, style: c.textFormat ? ST.TEXT_AT : ST.DEFAULT })),
    ],
    rows: [{ height: 34, cells: headers }, ...dataRows],
  };

  return packWorkbook([errSheet]);
}
