import { describe, it, expect, vi } from "vitest";
import {
  normalizeAndValidateWebsiteUrl,
  planPrimaryContactUpdate,
  planWebsiteDiff,
  validateAndNormalizeWebsiteOps,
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

function createRpcMockSupabase(opts: {
  company: Record<string, any>;
  rpcError?: { message: string; code?: string } | null;
}) {
  const rpcCalls: Array<{ fn: string; args: Record<string, any> }> = [];

  const client: any = {
    async rpc(fn: string, args: Record<string, any>) {
      rpcCalls.push({ fn, args });
      if (opts.rpcError) {
        return { data: null, error: opts.rpcError };
      }
      return {
        data: { success: true, company_id: args.p_company_id, updated_at: new Date().toISOString() },
        error: null,
      };
    },
    from(table: string) {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        single: async () => ({
          data:
            table === "sourcing_companies"
              ? {
                  ...opts.company,
                  sourcing_brands: [],
                  sourcing_contacts: [],
                  sourcing_websites: [],
                  sourcing_sources: [],
                }
              : null,
          error: null,
        }),
        maybeSingle: async () => ({ data: opts.company, error: null }),
      };
      return builder;
    },
  };

  return { client, rpcCalls };
}

describe("ADM-BSRC-013-R2 & R3 Complete Candidate Detail Editing (Atomic & Concurrency Safe)", () => {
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

  it("validates explicit website delta ops without touching omitted legacy websites", () => {
    const res = validateAndNormalizeWebsiteOps({
      expectedWebsiteIds: ["ws-legacy", "ws-old"],
      deleteIds: ["ws-old"],
      updateRows: [],
      insertRows: [{ url: "official.brand.com", label: "OFFICIAL", isPrimary: true }],
      primaryWebsiteId: null,
      primaryInsertIndex: 0,
    });
    expect(res.valid).toBe(true);
    if (res.valid) {
      expect(res.normalized.expected_website_ids).toEqual(["ws-legacy", "ws-old"]);
      expect(res.normalized.delete_ids).toEqual(["ws-old"]);
      expect(res.normalized.insert_rows[0].url).toBe("https://official.brand.com");
      expect(res.normalized.primary_insert_index).toBe(0);
    }

    // Reject conflicting delete + update on same ID
    const badConflict = validateAndNormalizeWebsiteOps({
      deleteIds: ["ws-1"],
      updateRows: [{ id: "ws-1", url: "https://example.com" }],
    });
    expect(badConflict.valid).toBe(false);

    // Reject setting a deleted website as primary
    const badPrimary = validateAndNormalizeWebsiteOps({
      deleteIds: ["ws-1"],
      primaryWebsiteId: "ws-1",
    });
    expect(badPrimary.valid).toBe(false);
  });

  it("computes targeted website diff preserving unchanged IDs and rejecting foreign IDs", () => {
    const existing = [
      { id: "ws-1", url: "https://official.example.com", label: "OFFICIAL" as const, is_primary: true },
      { id: "ws-2", url: "https://shop.example.com", label: "SHOP" as const, is_primary: false },
    ];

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

    const foreignRes = planWebsiteDiff(existing, [
      { id: "ws-other-company", url: "https://evil.example.com", label: "OFFICIAL", isPrimary: true },
    ]);
    expect(foreignRes.valid).toBe(false);
  });

  it("invokes single atomic RPC with explicit websiteOps=null during unrelated edits", async () => {
    const { client, rpcCalls } = createRpcMockSupabase({
      company: {
        id: "comp-1",
        company_name_kr: "신규회사",
        representative_name: "홍길동",
        business_registration_number: "012-34-56789",
        company_phone: "02-999-8888",
        updated_at: "2026-12-23T12:00:00.000Z",
      },
    });

    const result = await updateSourcingCompanyOverview(
      "comp-1",
      {
        companyNameKr: "신규회사",
        companyNameEn: "",
        representativeName: "홍길동",
        businessRegistrationNumber: "012-34-56789",
        legalAddress: "서울시 서초구",
        companyPhone: "02-999-8888",
        expectedUpdatedAt: "2026-12-23T10:00:00.000Z",
      },
      { updatedBy: "staff-user-1", customClient: client }
    );

    expect(result.success).toBe(true);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe("update_sourcing_company_overview_atomic");
    expect(rpcCalls[0].args.p_company_fields).toEqual({
      company_name_kr: "신규회사",
      company_name_en: null,
      representative_name: "홍길동",
      business_registration_number: "012-34-56789",
      address_line1: "서울시 서초구",
      address_formatted_kr: "서울시 서초구",
      company_phone: "02-999-8888",
    });
    expect(rpcCalls[0].args.p_website_ops).toBeNull();
    expect(rpcCalls[0].args.p_primary_contact).toBeNull();
    expect(rpcCalls[0].args.p_updated_by).toBe("staff-user-1");
  });

  it("never silently drops company_phone when DB write fails", async () => {
    const { client, rpcCalls } = createRpcMockSupabase({
      company: { id: "comp-1", company_name_kr: "테스트회사" },
      rpcError: { message: 'column "company_phone" of relation "sourcing_companies" does not exist' },
    });

    await expect(
      updateSourcingCompanyOverview(
        "comp-1",
        { companyNameKr: "테스트회사", companyPhone: "02-1234-5678" },
        { customClient: client }
      )
    ).rejects.toThrow(/company_phone/);

    // Must NOT retry without company_phone!
    expect(rpcCalls).toHaveLength(1);
  });

  it("maps concurrent company, website, and contact conflicts cleanly", async () => {
    for (const conflictPrefix of [
      "CONCURRENT_EDIT_CONFLICT",
      "CONCURRENT_WEBSITE_CONFLICT",
      "CONCURRENT_CONTACT_CONFLICT",
    ]) {
      const { client } = createRpcMockSupabase({
        company: { id: "comp-1", company_name_kr: "테스트회사" },
        rpcError: {
          message: `${conflictPrefix}: 다른 관리자가 먼저 변경했습니다.`,
          code: "40001",
        },
      });

      let caught: any = null;
      try {
        await updateSourcingCompanyOverview(
          "comp-1",
          { companyNameKr: "오래된수정", expectedUpdatedAt: "2026-12-23T10:00:00.000Z" },
          { customClient: client }
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).not.toBeNull();
      expect(caught.code).toBe("CONCURRENT_EDIT_CONFLICT");
      expect(caught.message).toMatch(/다른 관리자가 먼저 변경/);
    }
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
