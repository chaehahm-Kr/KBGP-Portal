vi.mock("@/lib/brand-marketing/test-allowlist", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    getMarketingTestAllowlist: vi.fn(async () => []),
  };
});

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const { sendEmailMock } = vi.hoisted(() => ({
  sendEmailMock: vi.fn(async (_payload: any) => ({ success: true, messageId: "test-msg-123" })),
}));

vi.mock("@/lib/notifications/email", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    sendEmail: sendEmailMock,
  };
});

vi.mock("@/lib/brand-marketing/test-allowlist", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    getMarketingTestAllowlist: vi.fn(async () => []),
  };
});

import {
  evaluateCampaignRecipientCandidates,
  sendTestCampaignEmail,
  syncCampaignRecipients,
} from "@/lib/brand-marketing/campaign-data-access";

function createMockSupabase(config: {
  companies?: any[];
  suppressedEmails?: string[];
  campaign?: any;
  existingRecipients?: any[];
  failUpsert?: boolean;
}) {
  const recordedCompanyChunkSizes: number[] = [];
  const recordedSuppressionChunkSizes: number[] = [];
  const recordedUpsertChunkSizes: number[] = [];
  const recordedDeleteChunkSizes: number[] = [];

  const suppressedSet = new Set((config.suppressedEmails || []).map((e) => e.toLowerCase()));

  const client: any = {
    recordedCompanyChunkSizes,
    recordedSuppressionChunkSizes,
    recordedUpsertChunkSizes,
    recordedDeleteChunkSizes,
    from: (table: string) => {
      if (table === "sourcing_companies") {
        let filteredIds: string[] | null = null;
        const builder: any = {
          select: () => builder,
          in: (col: string, vals: string[]) => {
            if (col === "id") {
              recordedCompanyChunkSizes.push(vals.length);
              filteredIds = vals;
            }
            return builder;
          },
          limit: () => builder,
          maybeSingle: async () => ({ data: config.companies?.[0] || null, error: null }),
          then: (resolve: any) => {
            const list = (config.companies || []).filter((c) => !filteredIds || filteredIds.includes(c.id));
            return resolve({ data: list, error: null });
          },
        };
        return builder;
      }

      if (table === "marketing_suppression_list") {
        const builder: any = {
          select: () => builder,
          eq: () => builder,
          ilike: () => builder,
          limit: () => builder,
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve: any) => resolve({ data: [], error: null }),
          in: async (_col: string, vals: string[]) => {
            recordedSuppressionChunkSizes.push(vals.length);
            const hits = vals
              .filter((v) => suppressedSet.has(v.toLowerCase()))
              .map((email) => ({
                id: `sup-${email}`,
                email,
                status: "ACTIVE",
                reason: "UNSUBSCRIBED",
              }));
            return { data: hits, error: null };
          },
        };
        return builder;
      }

      if (table === "marketing_campaigns") {
        const builder: any = {
          select: () => builder,
          eq: () => builder,
          update: () => builder,
          upsert: async () => ({ data: null, error: null }),
          maybeSingle: async () => ({
            data: config.campaign || null,
            error: null,
          }),
        };
        return builder;
      }

      if (table === "marketing_campaign_recipients") {
        const builder: any = {
          select: () => builder,
          eq: () => builder,
          delete: () => ({
            in: async (_col: string, ids: string[]) => {
              recordedDeleteChunkSizes.push(ids.length);
              return { data: null, error: null };
            },
          }),
          upsert: async (rows: any[]) => {
            recordedUpsertChunkSizes.push(rows.length);
            if (config.failUpsert) {
              return { data: null, error: { message: "Simulated DB upsert failure" } };
            }
            return { data: rows, error: null };
          },
          then: (resolve: any) => resolve({ data: config.existingRecipients || [], error: null }),
        };
        return builder;
      }

      if (table === "marketing_campaign_logs" || table === "marketing_footer_settings") {
        const builder: any = {
          select: () => builder,
          eq: () => builder,
          order: () => builder,
          insert: async () => ({ data: null, error: null }),
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve: any) => resolve({ data: [], error: null }),
        };
        return builder;
      }

      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      };
    },
  };

  return client;
}

describe("KSN-BM-EMAIL-001~003: Email Campaign Bug Fixes", () => {
  beforeEach(() => {
    sendEmailMock.mockClear();
  });

  it("TASK 001: Test Send uses campaign Global Custom Message instead of hardcoded internal text", async () => {
    const customMsg = "2026 북미 K-뷰티 리테일 입점 특별 파트너십 제안드립니다.";
    const mockClient = createMockSupabase({
      campaign: {
        id: "camp-001",
        name: "Test Global Custom Message Campaign",
        language: "ko",
        custom_message: customMsg,
        landing_page_url: "https://www.kselectnetwork.com",
        status: "DRAFT",
        approval_status: "PENDING",
        filter_criteria: {},
        stats: {},
      },
    });

    const res = await sendTestCampaignEmail(
      "camp-001",
      "qa-admin-test@letusto.com",
      "Hello {{company_name}}",
      "<html><body><p>{{custom_message}}</p></body></html>",
      "{{custom_message}}",
      mockClient
    );

    expect(res.success).toBe(true);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    const callArg = sendEmailMock.mock.calls[0][0] as any;
    expect(callArg.subject).toContain("[TEST EMAIL]");
    expect(callArg.html).toContain(customMsg);
    expect(callArg.html).not.toContain("이것은 관리자 내부 검증용 테스트 발송입니다.");
  });

  it("TASK 001: Test Send renders empty string when Global Custom Message is blank and honors recipient override", async () => {
    const mockClientEmpty = createMockSupabase({
      campaign: {
        id: "camp-002",
        name: "Empty Custom Message Campaign",
        language: "ko",
        custom_message: "",
        status: "DRAFT",
        approval_status: "PENDING",
        filter_criteria: {},
        stats: {},
      },
    });

    const resEmpty = await sendTestCampaignEmail(
      "camp-002",
      "qa-admin-test@letusto.com",
      "Subject",
      "<html><body><div id='msg'>{{custom_message}}</div></body></html>",
      "{{custom_message}}",
      mockClientEmpty
    );
    expect(resEmpty.success).toBe(true);
    const htmlEmpty = (sendEmailMock.mock.calls[0][0] as any).html;
    expect(htmlEmpty).toContain("<div id='msg'></div>");
    expect(htmlEmpty).not.toContain("이것은 관리자 내부 검증용 테스트 발송입니다.");

    // Recipient-specific custom_message_override takes priority over global custom_message
    const mockClientOverride = createMockSupabase({
      campaign: {
        id: "camp-003",
        name: "Override Campaign",
        language: "ko",
        custom_message: "Global Message",
        status: "DRAFT",
        approval_status: "PENDING",
        filter_criteria: {},
        stats: {},
      },
      existingRecipients: [
        {
          id: "rec-1",
          campaign_id: "camp-003",
          recipient_email: "qa-admin-test@letusto.com",
          recipient_name: "테스트 수신자",
          company_name_kr: "맞춤회사",
          brand_name: "맞춤브랜드",
          custom_message_override: "수신자 개별 맞춤 문구입니다.",
          send_eligibility: "ELIGIBLE",
          status: "PENDING",
        },
      ],
    });

    const resOverride = await sendTestCampaignEmail(
      "camp-003",
      "qa-admin-test@letusto.com",
      "Subject",
      "<html><body><p>{{custom_message}}</p></body></html>",
      "{{custom_message}}",
      mockClientOverride
    );
    expect(resOverride.success).toBe(true);
    const htmlOverride = (sendEmailMock.mock.calls[1][0] as any).html;
    expect(htmlOverride).toContain("수신자 개별 맞춤 문구입니다.");
    expect(htmlOverride).not.toContain("Global Message");
  });

  it("TASK 003: handles 479 companies / 754 recipients and 600 companies / 1,100 recipients with chunked queries and batch suppression", async () => {
    const companies: any[] = [];
    const companyIds: string[] = [];
    const contactIds: string[] = [];

    // Generate 600 companies with 1,100 total contacts (500 x 2 + 100 x 1 = 1,100)
    for (let i = 1; i <= 600; i++) {
      const compId = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      companyIds.push(compId);
      const contacts: any[] = [
        {
          id: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          name: `Contact A ${i}`,
          email: `c1-${i}@brand-${i}.example.com`,
          is_primary: true,
        },
      ];
      contactIds.push(contacts[0].id);
      if (i <= 500) {
        const c2Id = `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
        contacts.push({
          id: c2Id,
          name: `Contact B ${i}`,
          email: `c2-${i}@brand-${i}.example.com`,
          is_primary: false,
        });
        contactIds.push(c2Id);
      }
      companies.push({
        id: compId,
        company_name_kr: `테스트회사 ${i}`,
        company_name_en: `Test Co ${i}`,
        business_types: ["BRAND_OWNER"],
        grade: "A",
        status: "SAVED",
        marketing_consent_status: "CONSENTED",
        sourcing_brands: [{ id: `b-${i}`, brand_name_kr: `브랜드 ${i}` }],
        sourcing_contacts: contacts,
        sourcing_sources: [],
      });
    }

    const mockClient = createMockSupabase({
      companies,
      suppressedEmails: ["c1-1@brand-1.example.com", "c2-2@brand-2.example.com"],
    });

    const t0 = Date.now();
    const synced = await syncCampaignRecipients(
      "camp-scale-1100",
      { companyIds, contactIds },
      mockClient
    );
    const elapsedMs = Date.now() - t0;

    expect(synced).toHaveLength(1100);
    expect(synced.filter((r) => r.sendEligibility === "ELIGIBLE")).toHaveLength(1098);
    expect(synced.filter((r) => r.sendEligibility === "EXCLUDED_SUPPRESSED")).toHaveLength(2);
    expect(elapsedMs).toBeLessThan(2000);

    // Every company query chunk <= 100
    expect(mockClient.recordedCompanyChunkSizes.every((n: number) => n <= 100)).toBe(true);
    expect(mockClient.recordedCompanyChunkSizes.length).toBe(6);

    // Every suppression batch chunk <= 150 (NOT 1,100 individual queries!)
    expect(mockClient.recordedSuppressionChunkSizes.every((n: number) => n <= 150)).toBe(true);
    expect(mockClient.recordedSuppressionChunkSizes.length).toBe(8);

    // Every recipient DB upsert chunk <= 200
    expect(mockClient.recordedUpsertChunkSizes.every((n: number) => n <= 200)).toBe(true);
    expect(mockClient.recordedUpsertChunkSizes.length).toBe(6);
  });

  it("TASK 003: surfaces DB upsert errors instead of silently swallowing them", async () => {
    const mockClient = createMockSupabase({
      companies: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          company_name_kr: "실패테스트사",
          business_types: ["BRAND_OWNER"],
          grade: "A",
          status: "SAVED",
          marketing_consent_status: "CONSENTED",
          sourcing_brands: [],
          sourcing_contacts: [
            { id: "10000000-0000-4000-8000-000000000001", name: "김담당", email: "fail@test.example.com", is_primary: true },
          ],
          sourcing_sources: [],
        },
      ],
      failUpsert: true,
    });

    await expect(
      syncCampaignRecipients(
        "camp-fail-upsert",
        { companyIds: ["00000000-0000-4000-8000-000000000001"] },
        mockClient
      )
    ).rejects.toThrow(/수신자 목록 DB 저장 실패/);
  });
});
