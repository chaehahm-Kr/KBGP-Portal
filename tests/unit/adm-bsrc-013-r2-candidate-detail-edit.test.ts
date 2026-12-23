import { describe, it, expect, vi } from "vitest";
import {
  normalizeAndValidateWebsiteUrl,
  planPrimaryContactUpdate,
  planWebsiteDiff,
  validateBusinessRegistrationNumber,
  validateContactEmail,
} from "@/lib/brand-sourcing/candidate-overview-edit";
import { updateSourcingCompanyOverview } from "@/lib/brand-sourcing/data-access";

const { mockVerifyAdminSession, mockGetAdminStaffContext } = vi.hoisted(() => ({
  mockVerifyAdminSession: vi.fn(),
  mockGetAdminStaffContext: vi.fn(),
}));

vi.mock("@/lib/auth/dal", () => ({
  verifyAdminSession: mockVerifyAdminSession,
  getAdminStaffContext: mockGetAdminStaffContext,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { updateSourcingCompanyOverviewAction } from "@/lib/brand-sourcing/actions";

function createMockSupabase(initialState: {
  company: Record<string, any>;
  websites: Array<Record<string, any>>;
  contacts: Array<Record<string, any>>;
  brands?: Array<Record<string, any>>;
  failOnTable?: string;
}) {
  const state = {
    company: { ...initialState.company },
    websites: initialState.websites.map((w) => ({ ...w })),
    contacts: initialState.contacts.map((c) => ({ ...c })),
    brands: (initialState.brands || []).map((b) => ({ ...b })),
    websiteUpdates: [] as any[],
    websiteInserts: [] as any[],
    websiteDeletes: [] as string[],
    contactUpdates: [] as any[],
    contactInserts: [] as any[],
    brandTouched: false,
  };

  const client: any = {
    from(table: string) {
      let op: "select" | "update" | "insert" | "delete" = "select";
      let payload: any = null;
      const eqFilters: Record<string, any> = {};
      let inFilter: { col: string; vals: any[] } | null = null;

      const exec = async () => {
        if (initialState.failOnTable === table && op !== "select") {
          return { data: null, error: { message: `Simulated ${table} write failure` } };
        }

        if (table === "sourcing_companies") {
          if (op === "select") {
            if (eqFilters.id && eqFilters.id !== state.company.id) {
              return { data: null, error: null };
            }
            return {
              data: {
                ...state.company,
                sourcing_brands: state.brands,
                sourcing_contacts: state.contacts,
                sourcing_websites: state.websites,
                sourcing_sources: [],
              },
              error: null,
            };
          }
          if (op === "update") {
            if (eqFilters.id !== state.company.id) {
              return { data: [], error: null };
            }
            if (eqFilters.updated_at && eqFilters.updated_at !== state.company.updated_at) {
              return { data: [], error: null };
            }
            state.company = { ...state.company, ...payload };
            return {
              data: [{ id: state.company.id, updated_at: state.company.updated_at }],
              error: null,
            };
          }
        }

        if (table === "sourcing_websites") {
          if (op === "select") {
            return {
              data: state.websites.filter((w) => !eqFilters.company_id || w.company_id === eqFilters.company_id),
              error: null,
            };
          }
          if (op === "update") {
            state.websiteUpdates.push({ id: eqFilters.id, payload });
            state.websites = state.websites.map((w) =>
              w.id === eqFilters.id && w.company_id === eqFilters.company_id
                ? { ...w, ...payload }
                : w
            );
            return { data: null, error: null };
          }
          if (op === "insert") {
            const rows = (Array.isArray(payload) ? payload : [payload]).map((r, i) => ({
              id: `ws-new-${Date.now()}-${i}`,
              created_at: new Date().toISOString(),
              ...r,
            }));
            state.websiteInserts.push(...rows);
            state.websites.push(...rows);
            return { data: rows, error: null };
          }
          if (op === "delete") {
            const toDel = inFilter?.vals || [];
            state.websiteDeletes.push(...toDel);
            state.websites = state.websites.filter((w) => !toDel.includes(w.id));
            return { data: null, error: null };
          }
        }

        if (table === "sourcing_contacts") {
          if (op === "select") {
            return {
              data: state.contacts.filter((c) => !eqFilters.company_id || c.company_id === eqFilters.company_id),
              error: null,
            };
          }
          if (op === "update") {
            state.contactUpdates.push({ id: eqFilters.id, inFilter, payload });
            state.contacts = state.contacts.map((c) => {
              const matchId = eqFilters.id ? c.id === eqFilters.id : true;
              const matchIn = inFilter ? inFilter.vals.includes(c[inFilter.col]) : true;
              const matchComp = eqFilters.company_id ? c.company_id === eqFilters.company_id : true;
              return matchId && matchIn && matchComp ? { ...c, ...payload } : c;
            });
            return { data: null, error: null };
          }
          if (op === "insert") {
            const rows = (Array.isArray(payload) ? payload : [payload]).map((r, i) => ({
              id: `ct-new-${Date.now()}-${i}`,
              ...r,
            }));
            state.contactInserts.push(...rows);
            state.contacts.push(...rows);
            return { data: rows, error: null };
          }
        }

        if (table === "sourcing_brands") {
          if (op !== "select") state.brandTouched = true;
          return { data: state.brands, error: null };
        }

        return { data: [], error: null };
      };

      const builder: any = {
        select() {
          return builder;
        },
        update(p: any) {
          op = "update";
          payload = p;
          return builder;
        },
        insert(p: any) {
          op = "insert";
          payload = p;
          return builder;
        },
        delete() {
          op = "delete";
          return builder;
        },
        eq(col: string, val: any) {
          eqFilters[col] = val;
          return builder;
        },
        in(col: string, vals: any[]) {
          inFilter = { col, vals };
          return builder;
        },
        order() {
          return builder;
        },
        maybeSingle() {
          return exec();
        },
        single() {
          return exec();
        },
        then(resolve: any, reject: any) {
          return exec().then(resolve, reject);
        },
      };
      return builder;
    },
  };

  return { client, state };
}

describe("ADM-BSRC-013-R2 Complete Candidate Detail Editing", () => {
  it("validates HTTP/HTTPS website URLs and rejects unsafe schemes and private hosts", () => {
    expect(normalizeAndValidateWebsiteUrl("https://kselectnetwork.com")).toEqual({
      valid: true,
      normalizedUrl: "https://kselectnetwork.com",
    });
    expect(normalizeAndValidateWebsiteUrl("brand-example.co.kr/shop")).toEqual({
      valid: true,
      normalizedUrl: "https://brand-example.co.kr/shop",
    });

    expect(normalizeAndValidateWebsiteUrl("javascript:alert(1)").valid).toBe(false);
    expect(normalizeAndValidateWebsiteUrl("data:text/html,<h1>x</h1>").valid).toBe(false);
    expect(normalizeAndValidateWebsiteUrl("file:///etc/passwd").valid).toBe(false);
    expect(normalizeAndValidateWebsiteUrl("http://127.0.0.1/admin").valid).toBe(false);
    expect(normalizeAndValidateWebsiteUrl("http://localhost:3000").valid).toBe(false);
    expect(normalizeAndValidateWebsiteUrl("not-a-domain").valid).toBe(false);
  });

  it("validates business registration numbers preserving leading zeros and allows intentional clearing", () => {
    expect(validateBusinessRegistrationNumber("012-34-56789")).toEqual({
      valid: true,
      normalized: "012-34-56789",
    });
    expect(validateBusinessRegistrationNumber("  ")).toEqual({
      valid: true,
      normalized: null,
    });
    expect(validateBusinessRegistrationNumber(null)).toEqual({
      valid: true,
      normalized: null,
    });
    expect(validateBusinessRegistrationNumber("<script>alert(1)</script>").valid).toBe(false);
  });

  it("validates contact emails", () => {
    expect(validateContactEmail("buyer@brand.co.kr")).toEqual({
      valid: true,
      normalized: "buyer@brand.co.kr",
    });
    expect(validateContactEmail("invalid-email").valid).toBe(false);
    expect(validateContactEmail("").valid).toBe(false);
  });

  it("computes targeted website diff preserving unchanged IDs and rejecting foreign IDs", () => {
    const existing = [
      { id: "ws-1", url: "https://official.example.com", label: "OFFICIAL" as const, is_primary: true },
      { id: "ws-2", url: "https://shop.example.com", label: "SHOP" as const, is_primary: false },
    ];

    // Keep ws-1 unchanged, update ws-2 URL, add ws-3
    const res = planWebsiteDiff(existing, [
      { id: "ws-1", url: "https://official.example.com", label: "OFFICIAL", isPrimary: true },
      { id: "ws-2", url: "https://store.example.com", label: "SHOP", isPrimary: false },
      { url: "https://brand.example.com", label: "BRAND", isPrimary: false },
    ]);
    expect(res.valid).toBe(true);
    if (res.valid) {
      expect(res.plan.unchangedIds).toEqual(["ws-1"]);
      expect(res.plan.toUpdate).toEqual([
        { id: "ws-2", url: "https://store.example.com", label: "SHOP", is_primary: false },
      ]);
      expect(res.plan.toInsert).toHaveLength(1);
      expect(res.plan.toDeleteIds).toEqual([]);
    }

    // Foreign ID ownership rejection
    const foreignRes = planWebsiteDiff(existing, [
      { id: "ws-other-company", url: "https://evil.example.com", label: "OFFICIAL", isPrimary: true },
    ]);
    expect(foreignRes.valid).toBe(false);
  });

  it("updates company overview, official website, and primary contact while preserving brands, secondary contacts, and unchanged websites", async () => {
    const { client, state } = createMockSupabase({
      company: {
        id: "comp-1",
        company_name_kr: "기존회사",
        company_name_en: "Old Co",
        representative_name: null,
        business_registration_number: null,
        address_line1: "서울시 강남구",
        address_formatted_kr: "서울시 강남구",
        company_phone: "02-111-2222",
        description_kr: "기존 소개",
        description_en: null,
        grade: "A",
        status: "SAVED",
        marketing_consent_status: "CONSENTED",
        updated_at: "2026-12-23T10:00:00.000Z",
      },
      websites: [
        { id: "ws-1", company_id: "comp-1", url: "https://unchanged.example.com", label: "BRAND", is_primary: false },
      ],
      contacts: [
        { id: "ct-1", company_id: "comp-1", name: "김대표", email: "old@brand.com", phone: "010-0000-1111", is_primary: true },
        { id: "ct-2", company_id: "comp-1", name: "이대리", email: "secondary@brand.com", phone: "010-2222-3333", is_primary: false },
      ],
      brands: [
        { id: "br-1", company_id: "comp-1", brand_name_kr: "기존브랜드" },
      ],
    });

    const result = await updateSourcingCompanyOverview(
      "comp-1",
      {
        companyNameKr: "신규회사",
        companyNameEn: "", // explicit intentional clear -> null
        representativeName: "홍길동",
        businessRegistrationNumber: "012-34-56789",
        legalAddress: "서울시 서초구 테헤란로 99",
        companyPhone: "02-999-8888",
        descriptionKr: "업데이트된 소개",
        descriptionEn: "Updated English Description",
        websites: [
          { url: "https://official.brand.com", label: "OFFICIAL", isPrimary: true },
          { id: "ws-1", url: "https://unchanged.example.com", label: "BRAND", isPrimary: false },
        ],
        primaryContact: {
          id: "ct-1",
          name: "김팀장",
          jobTitle: "해외영업 팀장",
          department: "글로벌팀",
          email: "new.primary@brand.com",
          phone: "010-7777-8888",
        },
        expectedUpdatedAt: "2026-12-23T10:00:00.000Z",
      },
      { updatedBy: "staff-user-1", customClient: client }
    );

    expect(result.success).toBe(true);
    expect(state.company.company_name_kr).toBe("신규회사");
    expect(state.company.company_name_en).toBeNull();
    expect(state.company.representative_name).toBe("홍길동");
    expect(state.company.business_registration_number).toBe("012-34-56789");
    expect(state.company.address_formatted_kr).toBe("서울시 서초구 테헤란로 99");
    expect(state.company.company_phone).toBe("02-999-8888");
    expect(state.company.updated_by).toBe("staff-user-1");

    // Unrelated fields preserved
    expect(state.company.grade).toBe("A");
    expect(state.company.status).toBe("SAVED");
    expect(state.company.marketing_consent_status).toBe("CONSENTED");
    expect(state.brandTouched).toBe(false);
    expect(state.brands).toHaveLength(1);

    // Website differential preservation: ws-1 untouched, official inserted
    expect(state.websiteDeletes).toEqual([]);
    expect(state.websiteUpdates).toEqual([]);
    expect(state.websiteInserts).toHaveLength(1);
    expect(state.websites.find((w) => w.id === "ws-1")?.url).toBe("https://unchanged.example.com");

    // Primary contact updated in place (same ID), secondary contact preserved
    expect(state.contacts).toHaveLength(2);
    expect(state.contacts.find((c) => c.id === "ct-1")?.email).toBe("new.primary@brand.com");
    expect(state.contacts.find((c) => c.id === "ct-2")?.email).toBe("secondary@brand.com");
  });

  it("rejects stale concurrent edits before mutating any record", async () => {
    const { client, state } = createMockSupabase({
      company: {
        id: "comp-1",
        company_name_kr: "최신회사",
        updated_at: "2026-12-23T12:00:00.000Z",
      },
      websites: [],
      contacts: [],
    });

    await expect(
      updateSourcingCompanyOverview(
        "comp-1",
        {
          companyNameKr: "오래된수정",
          expectedUpdatedAt: "2026-12-23T10:00:00.000Z",
        },
        { customClient: client }
      )
    ).rejects.toThrow(/먼저 수정/);

    expect(state.company.company_name_kr).toBe("최신회사");
  });

  it("throws explicitly on failed DB writes (no silent partial success)", async () => {
    const { client } = createMockSupabase({
      company: {
        id: "comp-1",
        company_name_kr: "테스트회사",
        updated_at: "2026-12-23T10:00:00.000Z",
      },
      websites: [],
      contacts: [],
      failOnTable: "sourcing_websites",
    });

    await expect(
      updateSourcingCompanyOverview(
        "comp-1",
        {
          companyNameKr: "테스트회사",
          websites: [{ url: "https://fail-test.example.com", label: "OFFICIAL", isPrimary: true }],
        },
        { customClient: client }
      )
    ).rejects.toThrow(/웹사이트 추가 실패/);
  });

  it("enforces primary contact ownership and preserves single primary invariant", () => {
    const existing = [
      { id: "ct-1", email: "one@brand.com", is_primary: true },
      { id: "ct-2", email: "two@brand.com", is_primary: false },
    ];

    const foreign = planPrimaryContactUpdate(existing, {
      id: "ct-foreign",
      email: "x@brand.com",
    });
    expect(foreign.valid).toBe(false);

    const createNew = planPrimaryContactUpdate(existing, {
      name: "새대표",
      email: "new@brand.com",
    });
    expect(createNew.valid).toBe(true);
    if (createNew.valid) {
      expect(createNew.plan.action).toBe("insert");
      expect(createNew.plan.demoteIds).toEqual(["ct-1"]);
    }
  });

  it("blocks unauthorized read-only users from mutating candidate overview via server action", async () => {
    mockVerifyAdminSession.mockResolvedValue({ userId: "readonly-staff-1" });
    mockGetAdminStaffContext.mockResolvedValue({
      userId: "readonly-staff-1",
      isSuperAdmin: false,
      hasPermission: (_module: string, action: string) => action === "view",
    });

    const res = await updateSourcingCompanyOverviewAction("comp-1", {
      companyNameKr: "Unauthorized Change",
    });

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Unauthorized/i);
  });
});
