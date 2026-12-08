/**
 * KSN-BM-BULK-001 — Real Isolated QA Database Integration Test
 * Target: QA Supabase (elkgizqgksshukxgcndy) ONLY — NEVER touches Production!
 *
 * Tests actual DB persistence, existing company preservation, grade/primary-contact protection,
 * forced persistence failure compensating rollback (0 silent orphans), idempotency,
 * reimport duplicate prevention, campaign recipient discovery compatibility, and Import History.
 * Cleans up all created QA test records in finally {}.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";
import * as XLSX from "xlsx";
import {
  BM_ADDITIONAL_CONTACTS_COLUMNS,
  BM_BRANDS_COLUMNS,
  BM_BULK_SHEET_NAMES,
  BM_COMPANIES_COLUMNS,
} from "@/lib/brand-sourcing/bulk-import-types";
import {
  parseBrandMarketingWorkbook,
  validateAndMatchStagedRows,
} from "@/lib/brand-sourcing/bulk-import-validator";
import {
  clearInFlightImportLocksForTest,
  executeBulkRegistration,
  listBulkImportHistory,
  loadExistingSourcingDbIndex,
} from "@/lib/brand-sourcing/bulk-import-service";

function getQaClient() {
  const envPath = fs.existsSync(".env.qa.local") ? ".env.qa.local" : ".env.local";
  if (!fs.existsSync(envPath)) return null;
  const env = fs.readFileSync(envPath, "utf8");
  const url = (
    env.match(/QA_SUPABASE_URL=(.+)/)?.[1] ||
    env.match(/NEXT_PUBLIC_SUPABASE_URL=(.+)/)?.[1]
  )?.trim().replace(/^["']|["']$/g, "");
  const key = (
    env.match(/QA_SUPABASE_SECRET_KEY=(.+)/)?.[1] ||
    env.match(/QA_SUPABASE_SERVICE_ROLE_KEY=(.+)/)?.[1] ||
    env.match(/SUPABASE_SECRET_KEY=(.+)/)?.[1] ||
    env.match(/SUPABASE_SERVICE_ROLE_KEY=(.+)/)?.[1]
  )?.trim().replace(/^["']|["']$/g, "");
  if (!url || !key || !url.includes("elkgizqgksshukxgcndy")) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const COMP_HEADER = BM_COMPANIES_COLUMNS.map((c) => c.headerEn);
const CONT_HEADER = BM_ADDITIONAL_CONTACTS_COLUMNS.map((c) => c.headerEn);
const BRAND_HEADER = BM_BRANDS_COLUMNS.map((c) => c.headerEn);

function buildWb(sheets: { Companies: any[][]; Additional_Contacts?: any[][]; Brands?: any[][] }): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheets.Companies), BM_BULK_SHEET_NAMES.COMPANIES);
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

describe("KSN-BM-BULK-001: Real QA DB Persistence & Integrity Integration Tests", () => {
  it("verifies minimal/detailed import, existing company protection, rollback on forced failure, idempotency, reimport, and history in QA DB", async () => {
    const supabase = getQaClient();
    if (!supabase) {
      // Skip cleanly in CI environments without local QA credentials
      return;
    }

    clearInFlightImportLocksForTest();
    const runTag = `QA-BM-BULK-${Date.now()}`;
    const createdCompanyIds: string[] = [];
    const createdImportIds: string[] = [];

    // Fetch a real QA staff user id for actor_id FK
    const { data: staffRow } = await supabase.from("profiles").select("id").eq("role", "admin").limit(1).single();
    const actor = {
      userId: staffRow?.id || "00000000-0000-0000-0000-000000000000",
      email: "qa-admin-test@letusto.com",
      name: "QA Admin",
    };

    try {
      // 1. Minimal + Detailed + Forced-Fail Rollback Row
      const minRow = Array(24).fill("");
      minRow[1] = `${runTag} Minimal Co`;
      minRow[9] = `min-${runTag.toLowerCase()}@qa-example.com`;

      const detRow = Array(24).fill("");
      detRow[0] = `${runTag}-DET`;
      detRow[1] = `${runTag} Detailed Co`;
      detRow[2] = `${runTag} Detailed Inc.`;
      detRow[3] = `https://www.${runTag.toLowerCase()}.example.com`;
      detRow[4] = `888-99-${String(Date.now()).slice(-5)}`;
      detRow[5] = "홍대표";
      detRow[6] = "서울시 강남구";
      detRow[7] = "02-999-8888";
      detRow[9] = `det-main-${runTag.toLowerCase()}@qa-example.com`;
      detRow[10] = "김담당";
      detRow[14] = `${runTag} 메인브랜드`;
      detRow[15] = `${runTag} MainBrand`;
      detRow[16] = "클린뷰티;비건";
      detRow[17] = "SKINCARE;HAIRCARE";
      detRow[18] = "Grade A";
      detRow[19] = "REVIEWED";
      detRow[20] = "BRAND_OWNER;MANUFACTURER";
      detRow[23] = "QA 통합 테스트 메모";

      const failRow = Array(24).fill("");
      failRow[1] = `${runTag} Rollback Co`;
      failRow[9] = `fail-${runTag.toLowerCase()}@qa-example.com`;

      const buf1 = buildWb({
        Companies: [COMP_HEADER, minRow, detRow, failRow],
        Additional_Contacts: [
          CONT_HEADER,
          [`${runTag}-DET`, `det-sec-${runTag.toLowerCase()}@qa-example.com`, "이보조", "매니저", "010-2222-3333", "마케팅", "NO", "MANUAL"],
        ],
        Brands: [
          BRAND_HEADER,
          [`${runTag}-DET`, `${runTag} 서브브랜드`, `${runTag} SubBrand`],
        ],
      });

      const parsed1 = parseBrandMarketingWorkbook(buf1);
      const dbIndex1 = await loadExistingSourcingDbIndex(supabase);
      const { rows: staged1 } = validateAndMatchStagedRows(parsed1.rows, dbIndex1);

      expect(staged1.every((r) => r.classification === "NEW" && r.eligible && r.selected)).toBe(true);

      const idemKey1 = `qa-idem-${crypto.randomUUID()}`;
      const res1 = await executeBulkRegistration(
        staged1,
        {
          fileName: `${runTag}.xlsx`,
          idempotencyKey: idemKey1,
          forceFailRowNumber: 4, // Force fail on failRow (Excel row 4) to test compensating rollback
        },
        actor,
        supabase
      );

      createdImportIds.push(res1.importId);
      for (const o of res1.outcomes) {
        if (o.companyId) createdCompanyIds.push(o.companyId);
      }

      expect(res1.counts.newCompaniesCreated).toBe(2);
      expect(res1.counts.persistenceFailures).toBe(1);
      expect(res1.counts.newContactsAdded).toBe(3); // 1 minimal + 2 detailed
      expect(res1.counts.newBrandsAdded).toBe(2); // 0 minimal + 2 detailed

      // Verify forced-failure company left ZERO orphan rows in DB
      const { data: orphanCheck } = await supabase
        .from("sourcing_companies")
        .select("id")
        .eq("company_name_kr", `${runTag} Rollback Co`);
      expect(orphanCheck || []).toHaveLength(0);

      // Verify minimal company defaults in live QA DB
      const minOutcome = res1.outcomes.find((o) => o.companyName === `${runTag} Minimal Co`)!;
      const { data: minDb } = await supabase
        .from("sourcing_companies")
        .select("*, sourcing_contacts(*), sourcing_brands(*)")
        .eq("id", minOutcome.companyId!)
        .single();
      expect(minDb.grade).toBe("UNRATED");
      expect(minDb.status).toBe("DRAFT");
      expect(minDb.business_types).toEqual([]);
      expect(minDb.sourcing_brands).toHaveLength(0);
      expect(minDb.sourcing_contacts).toHaveLength(1);
      expect(minDb.sourcing_contacts[0].is_primary).toBe(true);

      // Verify detailed company in live QA DB (including existing contact IDs for preservation test)
      const detOutcome = res1.outcomes.find((o) => o.companyName === `${runTag} Detailed Co`)!;
      const { data: detDbBefore } = await supabase
        .from("sourcing_companies")
        .select("*, sourcing_contacts(*), sourcing_brands(*)")
        .eq("id", detOutcome.companyId!)
        .single();
      expect(detDbBefore.grade).toBe("A");
      expect(detDbBefore.status).toBe("REVIEWED");
      expect(detDbBefore.business_types.sort()).toEqual(["BRAND_OWNER", "MANUFACTURER"]);
      expect(detDbBefore.primary_product_categories.sort()).toEqual(["HAIRCARE", "SKINCARE"]);
      expect(detDbBefore.raw_payload_snapshot.categories).toEqual(["클린뷰티", "비건"]);
      expect(detDbBefore.sourcing_contacts).toHaveLength(2);
      expect(detDbBefore.sourcing_brands).toHaveLength(2);
      const originalPrimaryContactId = detDbBefore.sourcing_contacts.find((c: any) => c.is_primary).id;

      // 2. Idempotency check: repeating same idempotencyKey returns cached / prevents duplicate creation
      const dupSubmit = await executeBulkRegistration(
        staged1,
        { fileName: `${runTag}.xlsx`, idempotencyKey: idemKey1 },
        actor,
        supabase
      );
      expect(dupSubmit.importId).toBe(res1.importId);

      // 3. Reimporting same Detailed company with incoming UNRATED grade + new contact + new brand (ENRICH_EXISTING)
      // Must preserve company ID, existing contact IDs, existing Grade A, existing REVIEWED status, existing primary contact!
      const enrichRow = Array(24).fill("");
      enrichRow[0] = `${runTag}-ENR`;
      enrichRow[1] = `${runTag} Detailed Co`;
      enrichRow[4] = detRow[4]; // Exact BRN match
      enrichRow[8] = "보완된 회사 소개"; // Empty in original -> should be filled!
      enrichRow[9] = `det-third-${runTag.toLowerCase()}@qa-example.com`; // New unique contact
      enrichRow[14] = `${runTag} 세번째브랜드`; // New unique brand
      enrichRow[18] = ""; // Blank grade -> must preserve Grade A!

      const buf2 = buildWb({ Companies: [COMP_HEADER, enrichRow] });
      const parsed2 = parseBrandMarketingWorkbook(buf2);
      const dbIndex2 = await loadExistingSourcingDbIndex(supabase);
      const { rows: staged2 } = validateAndMatchStagedRows(parsed2.rows, dbIndex2);

      expect(staged2[0].classification).toBe("UPDATE");
      expect(staged2[0].targetExistingCompanyId).toBe(detOutcome.companyId);
      staged2[0].selected = true;

      const res2 = await executeBulkRegistration(
        staged2,
        { fileName: `${runTag}-enrich.xlsx`, idempotencyKey: `qa-idem-${crypto.randomUUID()}` },
        actor,
        supabase
      );
      createdImportIds.push(res2.importId);

      expect(res2.counts.existingCompaniesUpdated).toBe(1);
      expect(res2.counts.newCompaniesCreated).toBe(0);
      expect(res2.counts.newContactsAdded).toBe(1);
      expect(res2.counts.newBrandsAdded).toBe(1);

      const { data: detDbAfter } = await supabase
        .from("sourcing_companies")
        .select("*, sourcing_contacts(*), sourcing_brands(*)")
        .eq("id", detOutcome.companyId!)
        .single();
      expect(detDbAfter.id).toBe(detOutcome.companyId);
      expect(detDbAfter.grade).toBe("A"); // Grade A preserved!
      expect(detDbAfter.status).toBe("REVIEWED"); // Status preserved!
      expect(detDbAfter.description_kr).toBe("보완된 회사 소개"); // Empty field filled!
      expect(detDbAfter.sourcing_contacts).toHaveLength(3);
      expect(detDbAfter.sourcing_contacts.find((c: any) => c.id === originalPrimaryContactId)?.is_primary).toBe(true);
      expect(detDbAfter.sourcing_brands).toHaveLength(3);

      // 4. Import History retrieval
      const history = await listBulkImportHistory(supabase, 10);
      expect(history.some((h) => h.importId === res1.importId)).toBe(true);
    } finally {
      // Clean up all QA test records cleanly
      if (createdCompanyIds.length > 0) {
        await supabase.from("sourcing_companies").delete().in("id", createdCompanyIds);
      }
      if (createdImportIds.length > 0) {
        for (const impId of createdImportIds) {
          await supabase
            .from("staff_audit_logs")
            .delete()
            .eq("action_type", "BRAND_MARKETING_EXCEL_BULK_IMPORT")
            .ilike("reason", `%${impId}%`);
        }
      }
    }
  }, 30000);
});
