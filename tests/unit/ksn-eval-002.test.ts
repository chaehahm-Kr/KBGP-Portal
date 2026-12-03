import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EVALUATION_CATEGORIES,
  EVALUATION_CRITERIA,
  EVALUATION_CRITERION_BY_ID,
  getAdvisoryRecommendationForScore,
} from "@/lib/evaluation/rubric";
import {
  buildEmptyProductEvaluation,
  buildEvaluationDeepLink,
  calculateCriterionScore,
  computeEvaluationScores,
  formatEvaluationScore,
  getRubricTotals,
  toProductListingEvaluationSummary,
  validateEvaluationSaveInput,
} from "@/lib/evaluation/scoring";
import {
  EVALUATION_GRADE_MULTIPLIERS,
  EVALUATION_GRADES,
  type EvaluationCriterionId,
  type EvaluationGrade,
  type EvaluationItemInput,
} from "@/lib/evaluation/types";

// ---------------------------------------------------------------------------
// Mocks for Server Actions (`lib/evaluation/actions.ts`)
// ---------------------------------------------------------------------------
const mockRevalidatePath = vi.fn();
vi.mock("next/cache", () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
}));

const mockGetCallerAppRole = vi.fn<() => Promise<"admin" | "portal" | "retailer" | null>>();
const mockGetAdminStaffContext = vi.fn<() => Promise<{ staffId: string; role: string }>>();
vi.mock("@/lib/auth/dal", () => ({
  getCallerAppRole: () => mockGetCallerAppRole(),
  getAdminStaffContext: () => mockGetAdminStaffContext(),
}));

interface MockDbState {
  staffMembers: Map<string, { id: string; name: string; email: string; status: string }>;
  products: Set<string>;
  evaluations: Map<string, Record<string, any>>;
  complianceRows: Map<string, Record<string, any>>;
  primaryFacilityCounts: Map<string, number>;
  mutatedTables: string[];
}

let dbState: MockDbState;

function resetDbState() {
  dbState = {
    staffMembers: new Map([
      [
        "staff-admin-1",
        {
          id: "staff-admin-1",
          name: "Alice Admin",
          email: "alice@kselectnetwork.com",
          status: "active",
        },
      ],
      [
        "staff-admin-2",
        {
          id: "staff-admin-2",
          name: "Bob Reviewer",
          email: "bob@kselectnetwork.com",
          status: "active",
        },
      ],
      [
        "staff-inactive",
        {
          id: "staff-inactive",
          name: "Inactive Admin",
          email: "inactive@kselectnetwork.com",
          status: "inactive",
        },
      ],
    ]),
    products: new Set(["prod-1", "prod-2", "prod-3"]),
    evaluations: new Map(),
    complianceRows: new Map([
      [
        "prod-1",
        {
          product_id: "prod-1",
          us_classification: "COSMETIC",
          otc_applicability: "NOT_APPLICABLE",
          mocra_listing_status: "SUBMITTED",
          otc_listing_status: "NOT_APPLICABLE",
          drug_facts_status: "NOT_APPLICABLE",
          verification_status: "VERIFIED",
          import_readiness_status: "READY",
          updated_at: "2026-12-01T00:00:00.000Z",
        },
      ],
    ]),
    primaryFacilityCounts: new Map([["prod-1", 1]]),
    mutatedTables: [],
  };
}

function createMockAdminClient() {
  return {
    from(table: string) {
      const filters: Record<string, any> = {};
      let inFilter: { col: string; values: any[] } | null = null;
      let isHeadCount = false;

      const builder: any = {
        select(_cols?: string, opts?: { count?: string; head?: boolean }) {
          if (opts?.head) isHeadCount = true;
          return builder;
        },
        eq(col: string, val: any) {
          filters[col] = val;
          return builder;
        },
        in(col: string, vals: any[]) {
          inFilter = { col, values: vals };
          return builder;
        },
        async maybeSingle() {
          if (table === "staff_members") {
            return { data: dbState.staffMembers.get(filters.id) ?? null, error: null };
          }
          if (table === "products") {
            return {
              data: dbState.products.has(filters.id) ? { id: filters.id } : null,
              error: null,
            };
          }
          if (table === "product_evaluations") {
            return { data: dbState.evaluations.get(filters.product_id) ?? null, error: null };
          }
          if (table === "product_regulatory_compliance") {
            return { data: dbState.complianceRows.get(filters.product_id) ?? null, error: null };
          }
          return { data: null, error: null };
        },
        insert(payload: Record<string, any>) {
          dbState.mutatedTables.push(table);
          return {
            select() {
              return {
                async single() {
                  if (table === "product_evaluations") {
                    if (dbState.evaluations.has(payload.product_id)) {
                      return { data: null, error: { code: "23505", message: "duplicate key" } };
                    }
                    const row = structuredClone(payload);
                    dbState.evaluations.set(payload.product_id, row);
                    return { data: structuredClone(row), error: null };
                  }
                  return { data: payload, error: null };
                },
              };
            },
          };
        },
        update(patch: Record<string, any>) {
          dbState.mutatedTables.push(table);
          const updFilters: Record<string, any> = {};
          const updBuilder: any = {
            eq(col: string, val: any) {
              updFilters[col] = val;
              return updBuilder;
            },
            select() {
              return {
                async maybeSingle() {
                  if (table === "product_evaluations") {
                    const existing = dbState.evaluations.get(updFilters.product_id);
                    if (!existing) return { data: null, error: null };
                    if (
                      updFilters.version !== undefined &&
                      Number(existing.version) !== Number(updFilters.version)
                    ) {
                      return { data: null, error: null };
                    }
                    const next = { ...existing, ...structuredClone(patch) };
                    dbState.evaluations.set(updFilters.product_id, next);
                    return { data: structuredClone(next), error: null };
                  }
                  return { data: null, error: null };
                },
              };
            },
          };
          return updBuilder;
        },
        then(resolve: (val: any) => void) {
          if (table === "product_manufacturing_facilities" && isHeadCount) {
            resolve({
              count: dbState.primaryFacilityCounts.get(filters.product_id) ?? 0,
              error: null,
            });
            return;
          }
          if (table === "product_evaluations" && inFilter) {
            const rows = inFilter.values
              .map((id) => dbState.evaluations.get(String(id)))
              .filter(Boolean)
              .map((r) => structuredClone(r));
            resolve({ data: rows, error: null });
            return;
          }
          resolve({ data: [], error: null });
        },
      };

      return builder;
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => createMockAdminClient(),
}));

import {
  adminGetBatchProductEvaluations,
  adminGetProductEvaluation,
  adminSaveProductEvaluation,
  adminUpdateEvaluationRegulatoryStatus,
} from "@/lib/evaluation/actions";

function buildAllCriteriaItems(
  grade: EvaluationGrade = "A",
  memo?: string
): Partial<Record<EvaluationCriterionId, EvaluationItemInput>> {
  const map: Partial<Record<EvaluationCriterionId, EvaluationItemInput>> = {};
  for (const c of EVALUATION_CRITERIA) {
    map[c.id] = memo !== undefined ? { grade, memo } : { grade };
  }
  return map;
}

describe("KSN-EVAL-002 — Evaluation Rubric, Scoring Engine & Server Actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDbState();
    mockGetCallerAppRole.mockResolvedValue("admin");
    mockGetAdminStaffContext.mockResolvedValue({ staffId: "staff-admin-1", role: "admin" });
  });

  // -------------------------------------------------------------------------
  // 1. Rubric Integrity (6 Categories, 15 Criteria, 100 Points)
  // -------------------------------------------------------------------------
  it("1. defines exactly 6 categories, 15 criteria, and 100 total points with full A-F guidance", () => {
    const totals = getRubricTotals();
    expect(totals.categoryCount).toBe(6);
    expect(totals.criteriaCount).toBe(15);
    expect(totals.categorySum).toBe(100);
    expect(totals.criteriaSum).toBe(100);
    expect(EVALUATION_CATEGORIES).toHaveLength(6);
    expect(EVALUATION_CRITERIA).toHaveLength(15);

    const categorySum = EVALUATION_CATEGORIES.reduce((acc, c) => acc + c.maxScore, 0);
    expect(categorySum).toBe(100);

    for (const cat of EVALUATION_CATEGORIES) {
      const catCriteria = EVALUATION_CRITERIA.filter((c) => c.categoryId === cat.id);
      const sum = catCriteria.reduce((acc, c) => acc + c.maxScore, 0);
      expect(sum).toBe(cat.maxScore);
    }

    for (const c of EVALUATION_CRITERIA) {
      expect(EVALUATION_CRITERION_BY_ID[c.id]).toBeDefined();
      expect(c.labelKo.trim().length).toBeGreaterThan(0);
      expect(c.purposeKo.trim().length).toBeGreaterThan(0);
      expect(c.suggestedEvidence.length).toBeGreaterThanOrEqual(2);
      for (const g of EVALUATION_GRADES) {
        expect(c.gradeGuidance[g].trim().length).toBeGreaterThan(5);
      }
    }

    expect(EVALUATION_GRADE_MULTIPLIERS).toEqual({
      A: 1,
      B: 0.8,
      C: 0.6,
      D: 0.4,
      F: 0,
    });
  });

  // -------------------------------------------------------------------------
  // 2 & 3. All A -> 100, All F -> 0, and Formatting Rules
  // -------------------------------------------------------------------------
  it("2 & 3. computes All A = 100, All F = 0, and formats decimals cleanly", () => {
    const allA = computeEvaluationScores(buildAllCriteriaItems("A"));
    expect(allA.completedItemCount).toBe(15);
    expect(allA.totalScore).toBe(100);
    expect(formatEvaluationScore(allA.totalScore)).toBe("100");
    expect(allA.missingCriteriaIds).toHaveLength(0);

    const allF = computeEvaluationScores(buildAllCriteriaItems("F"));
    expect(allF.completedItemCount).toBe(15);
    expect(allF.totalScore).toBe(0);
    expect(formatEvaluationScore(allF.totalScore)).toBe("0");

    // Mixed decimal check (2pt * 0.8 = 1.6, 5pt * 0.8 = 4, 15pt * 0.6 = 9)
    expect(calculateCriterionScore("SS-02", "B")).toBe(1.6);
    expect(formatEvaluationScore(88)).toBe("88");
    expect(formatEvaluationScore(88.0)).toBe("88");
    expect(formatEvaluationScore(87.5)).toBe("87.5");
    expect(formatEvaluationScore(87.46)).toBe("87.5");
    expect(formatEvaluationScore(null)).toBe("—");

    // Non-binding advisory recommendation guide
    expect(getAdvisoryRecommendationForScore(85).suggested).toBe("PRIORITY");
    expect(getAdvisoryRecommendationForScore(70).suggested).toBe("CONDITIONAL");
    expect(getAdvisoryRecommendationForScore(55).suggested).toBe("HOLD");
    expect(getAdvisoryRecommendationForScore(null).suggested).toBeNull();
  });

  // -------------------------------------------------------------------------
  // 4. Partial Items Draft Save -> IN_PROGRESS + Listing Hides Score
  // -------------------------------------------------------------------------
  it("4. saves partial items as IN_PROGRESS and hides incomplete score in listing summary", async () => {
    const res = await adminSaveProductEvaluation({
      productId: "prod-1",
      mode: "DRAFT",
      items: {
        "CF-01": { grade: "A" },
        "PC-02": { grade: "B", memo: "도매가 조건 양호" },
      },
      expectedVersion: 0,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.status).toBe("IN_PROGRESS");
    expect(res.data.completedItemCount).toBe(2);
    expect(res.data.totalScore).toBe(27); // 15 + 12
    expect(res.data.version).toBe(1);
    expect(res.data.completedAt).toBeNull();

    const batchRes = await adminGetBatchProductEvaluations(["prod-1", "prod-2"]);
    expect(batchRes.ok).toBe(true);
    if (!batchRes.ok) return;

    const prod1Summary = batchRes.data["prod-1"];
    expect(prod1Summary.status).toBe("IN_PROGRESS");
    expect(prod1Summary.completedScore).toBeNull();
    expect(prod1Summary.displayScore).toBeNull();
    expect(prod1Summary.completedItemCount).toBe(2);
    expect(prod1Summary.deepLinkHref).toBe("/admin/products/prod-1?tab=evaluation");

    const prod2Summary = batchRes.data["prod-2"];
    expect(prod2Summary.status).toBe("NOT_EVALUATED");
    expect(prod2Summary.completedScore).toBeNull();
    expect(prod2Summary.displayScore).toBeNull();
  });

  // -------------------------------------------------------------------------
  // 5 & 6. D/F Grades Without Memo Pass in Both Draft and Complete Modes
  // -------------------------------------------------------------------------
  it("5 & 6. allows D and F grades without any memo in both DRAFT and COMPLETE modes", async () => {
    const draftRes = await adminSaveProductEvaluation({
      productId: "prod-1",
      mode: "DRAFT",
      items: {
        "CF-01": { grade: "D" },
        "PC-01": { grade: "F" },
      },
      expectedVersion: 0,
    });
    expect(draftRes.ok).toBe(true);
    if (!draftRes.ok) return;
    expect(draftRes.data.status).toBe("IN_PROGRESS");

    const completeItems = buildAllCriteriaItems("D"); // all D, no memos
    completeItems["UC-03"] = { grade: "F" }; // F with no memo

    const completeRes = await adminSaveProductEvaluation({
      productId: "prod-1",
      mode: "COMPLETE",
      items: completeItems,
      overallComment: "현재 조건으로는 보류 권고",
      recommendation: "HOLD",
      expectedVersion: draftRes.data.version,
    });
    expect(completeRes.ok).toBe(true);
    if (!completeRes.ok) return;
    expect(completeRes.data.status).toBe("COMPLETED");
    expect(completeRes.data.completedItemCount).toBe(15);
    expect(completeRes.data.recommendation).toBe("HOLD");
    expect(completeRes.data.version).toBe(2);
  });

  // -------------------------------------------------------------------------
  // 7, 8, 9. Complete Save Validation Failures
  // -------------------------------------------------------------------------
  it("7. blocks COMPLETE save when any of the 15 criteria is missing", () => {
    const items = buildAllCriteriaItems("B");
    delete items["UC-02"];

    const validation = validateEvaluationSaveInput({
      productId: "prod-1",
      mode: "COMPLETE",
      items,
      overallComment: "테스트 종합 의견",
      recommendation: "CONDITIONAL",
      expectedVersion: 0,
    });

    expect(validation.ok).toBe(false);
    if (validation.ok) return;
    expect(validation.errorCode).toBe("INCOMPLETE_CRITERIA");
    expect(validation.missingCriteriaIds).toEqual(["UC-02"]);
  });

  it("8. allows COMPLETE save when overallComment is missing or whitespace (KSN-EVAL-006 optional)", () => {
    const validation = validateEvaluationSaveInput({
      productId: "prod-1",
      mode: "COMPLETE",
      items: buildAllCriteriaItems("A"),
      overallComment: "   ",
      recommendation: "PRIORITY",
      expectedVersion: 0,
    });

    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(validation.status).toBe("COMPLETED");
    expect(validation.overallComment).toBeNull();
    expect(validation.recommendation).toBe("PRIORITY");
  });

  it("9. blocks COMPLETE save when recommendation is missing", () => {
    const validation = validateEvaluationSaveInput({
      productId: "prod-1",
      mode: "COMPLETE",
      items: buildAllCriteriaItems("A"),
      overallComment: "우수한 상품입니다.",
      recommendation: null,
      expectedVersion: 0,
    });

    expect(validation.ok).toBe(false);
    if (validation.ok) return;
    expect(validation.errorCode).toBe("MISSING_RECOMMENDATION");
  });

  // -------------------------------------------------------------------------
  // 10. Completed Evaluation Overwrite -> Version Increments, No History Rows
  // -------------------------------------------------------------------------
  it("10. overwrites completed evaluation cleanly, increments version, and updates lastModifiedBy", async () => {
    const first = await adminSaveProductEvaluation({
      productId: "prod-1",
      mode: "COMPLETE",
      items: buildAllCriteriaItems("B"),
      overallComment: "1차 평가 완료",
      recommendation: "CONDITIONAL",
      expectedVersion: 0,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.totalScore).toBe(80);
    expect(first.data.version).toBe(1);
    expect(first.data.lastModifiedByName).toBe("Alice Admin");

    // Second admin overwrites
    mockGetAdminStaffContext.mockResolvedValue({ staffId: "staff-admin-2", role: "admin" });
    const second = await adminSaveProductEvaluation({
      productId: "prod-1",
      mode: "COMPLETE",
      items: buildAllCriteriaItems("A"),
      overallComment: "재평가 후 최우선 추천으로 상향",
      recommendation: "PRIORITY",
      expectedVersion: 1,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.totalScore).toBe(100);
    expect(second.data.version).toBe(2);
    expect(second.data.lastModifiedBy).toBe("staff-admin-2");
    expect(second.data.lastModifiedByName).toBe("Bob Reviewer");
    expect(dbState.evaluations.size).toBe(1); // single current row only
  });

  // -------------------------------------------------------------------------
  // 11. Concurrent Version Conflict Detection
  // -------------------------------------------------------------------------
  it("11. rejects stale expectedVersion with CONFLICT and latest metadata", async () => {
    const first = await adminSaveProductEvaluation({
      productId: "prod-1",
      mode: "DRAFT",
      items: { "CF-01": { grade: "A" } },
      expectedVersion: 0,
    });
    expect(first.ok).toBe(true);

    // Admin 2 updates to version 2
    mockGetAdminStaffContext.mockResolvedValue({ staffId: "staff-admin-2", role: "admin" });
    const second = await adminSaveProductEvaluation({
      productId: "prod-1",
      mode: "DRAFT",
      items: { "CF-01": { grade: "B" } },
      expectedVersion: 1,
    });
    expect(second.ok).toBe(true);

    // Admin 1 tries saving with stale version 1
    mockGetAdminStaffContext.mockResolvedValue({ staffId: "staff-admin-1", role: "admin" });
    const stale = await adminSaveProductEvaluation({
      productId: "prod-1",
      mode: "DRAFT",
      items: { "CF-01": { grade: "C" } },
      expectedVersion: 1,
    });
    expect(stale.ok).toBe(false);
    if (stale.ok) return;
    expect(stale.errorCode).toBe("CONFLICT");
    expect(stale.conflict?.currentVersion).toBe(2);
    expect(stale.conflict?.lastModifiedByName).toBe("Bob Reviewer");
  });

  // -------------------------------------------------------------------------
  // 12 & 13. Independent Regulatory Status Update + Zero Side Effects
  // -------------------------------------------------------------------------
  it("12 & 13. updates regulatoryStatus independently with zero side effects on other tables", async () => {
    const regRes = await adminUpdateEvaluationRegulatoryStatus({
      productId: "prod-1",
      regulatoryStatus: "PASS",
      expectedVersion: 0,
    });
    expect(regRes.ok).toBe(true);
    if (!regRes.ok) return;
    expect(regRes.data.regulatoryStatus).toBe("PASS");
    expect(regRes.data.regulatoryUpdatedBy).toBe("staff-admin-1");
    expect(regRes.data.lastModifiedBy).toBe("staff-admin-1");
    expect(regRes.data.version).toBe(1);

    // Switch to FAIL with matching version
    const regFail = await adminUpdateEvaluationRegulatoryStatus({
      productId: "prod-1",
      regulatoryStatus: "FAIL",
      expectedVersion: 1,
    });
    expect(regFail.ok).toBe(true);
    if (!regFail.ok) return;
    expect(regFail.data.regulatoryStatus).toBe("FAIL");
    expect(regFail.data.version).toBe(2);

    // Verify ONLY product_evaluations was ever mutated
    expect(Array.from(new Set(dbState.mutatedTables))).toEqual(["product_evaluations"]);

    // Verify adminGetProductEvaluation returns read-only complianceReference
    const getRes = await adminGetProductEvaluation("prod-1");
    expect(getRes.ok).toBe(true);
    if (!getRes.ok) return;
    expect(getRes.data.evaluation.regulatoryStatus).toBe("FAIL");
    expect(getRes.data.complianceReference.exists).toBe(true);
    expect(getRes.data.complianceReference.usClassification).toBe("COSMETIC");
    expect(getRes.data.complianceReference.primaryFacilityCount).toBe(1);
  });

  // -------------------------------------------------------------------------
  // 14. Admin-Only Auth / ACL Enforcement
  // -------------------------------------------------------------------------
  it("14. blocks unauthenticated, Brand Portal, Retailer, and inactive Admin callers across all 4 actions", async () => {
    // Unauthenticated -> UNAUTHORIZED
    mockGetCallerAppRole.mockResolvedValue(null);
    expect((await adminGetProductEvaluation("prod-1")).ok).toBe(false);
    expect(
      (
        await adminGetProductEvaluation("prod-1")
      ).ok === false && (await adminGetProductEvaluation("prod-1"))
    ).toMatchObject({ ok: false, errorCode: "UNAUTHORIZED" });

    expect(
      await adminSaveProductEvaluation({
        productId: "prod-1",
        mode: "DRAFT",
        items: { "CF-01": { grade: "A" } },
        expectedVersion: 0,
      })
    ).toMatchObject({ ok: false, errorCode: "UNAUTHORIZED" });

    expect(
      await adminUpdateEvaluationRegulatoryStatus({
        productId: "prod-1",
        regulatoryStatus: "PASS",
        expectedVersion: 0,
      })
    ).toMatchObject({ ok: false, errorCode: "UNAUTHORIZED" });

    expect(await adminGetBatchProductEvaluations(["prod-1"])).toMatchObject({
      ok: false,
      errorCode: "UNAUTHORIZED",
    });

    // Brand Portal -> FORBIDDEN
    mockGetCallerAppRole.mockResolvedValue("portal");
    expect(await adminGetProductEvaluation("prod-1")).toMatchObject({
      ok: false,
      errorCode: "FORBIDDEN",
    });
    expect(
      await adminSaveProductEvaluation({
        productId: "prod-1",
        mode: "DRAFT",
        items: { "CF-01": { grade: "A" } },
        expectedVersion: 0,
      })
    ).toMatchObject({ ok: false, errorCode: "FORBIDDEN" });
    expect(
      await adminUpdateEvaluationRegulatoryStatus({
        productId: "prod-1",
        regulatoryStatus: "PASS",
        expectedVersion: 0,
      })
    ).toMatchObject({ ok: false, errorCode: "FORBIDDEN" });
    expect(await adminGetBatchProductEvaluations(["prod-1"])).toMatchObject({
      ok: false,
      errorCode: "FORBIDDEN",
    });

    // Retailer -> FORBIDDEN
    mockGetCallerAppRole.mockResolvedValue("retailer");
    expect(await adminGetProductEvaluation("prod-1")).toMatchObject({
      ok: false,
      errorCode: "FORBIDDEN",
    });

    // Inactive Admin -> FORBIDDEN
    mockGetCallerAppRole.mockResolvedValue("admin");
    mockGetAdminStaffContext.mockResolvedValue({ staffId: "staff-inactive", role: "admin" });
    expect(await adminGetProductEvaluation("prod-1")).toMatchObject({
      ok: false,
      errorCode: "FORBIDDEN",
    });
  });

  // -------------------------------------------------------------------------
  // Helper utility verification
  // -------------------------------------------------------------------------
  it("builds empty evaluation records, deep links, and completed listing summaries properly", () => {
    const empty = buildEmptyProductEvaluation("prod-99");
    expect(empty.exists).toBe(false);
    expect(empty.status).toBe("NOT_EVALUATED");
    expect(empty.version).toBe(0);
    expect(empty.totalCriteriaCount).toBe(15);

    expect(buildEvaluationDeepLink("prod-99")).toBe("/admin/products/prod-99?tab=evaluation");

    const completedSummary = toProductListingEvaluationSummary("prod-99", {
      status: "COMPLETED",
      total_score: 87.5,
      completed_item_count: 15,
      regulatory_status: "PASS",
      recommendation: "PRIORITY",
      last_saved_at: "2026-12-02T10:00:00.000Z",
      last_modified_by_name: "Alice Admin",
    });
    expect(completedSummary.completedScore).toBe(87.5);
    expect(completedSummary.displayScore).toBe("87.5");
    expect(completedSummary.regulatoryStatus).toBe("PASS");
    expect(completedSummary.recommendation).toBe("PRIORITY");
  });
});
