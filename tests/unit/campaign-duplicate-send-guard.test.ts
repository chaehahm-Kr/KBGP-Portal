import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const sendEmailBatch = vi.fn();
vi.mock("@/lib/notifications/email", () => ({
  sendEmail: vi.fn(),
  sendEmailBatch: (...args: any[]) => sendEmailBatch(...args),
  maskEmailAddress: (e: string) => e,
  isRecipientAllowlisted: () => true,
}));

import {
  executeCampaignRealDelivery,
  syncCampaignRecipients,
  unlockCampaignSend,
} from "@/lib/brand-marketing/campaign-data-access";
import { processResendWebhookEvent } from "@/lib/brand-marketing/resend-delivery-tracking";

const CAMP = "c1111111-1111-4111-8111-111111111111";
const TPL = "b1111111-1111-4111-8111-111111111111";
const COMPANY = "d1111111-1111-4111-8111-111111111111";
const rid = (n: number) => `a1111111-1111-4111-8111-${String(n).padStart(12, "0")}`;

type Row = Record<string, any>;

/** Small in-memory PostgREST stand-in that honours filters, so conditional updates really are conditional. */
function createDb(tables: Record<string, Row[]>, fail?: (table: string, op: string, values?: Row) => string | null) {
  tables.marketing_templates ||= [{ id: TPL, subject: "제목", html_content: "<p>본문</p>", plain_text: "본문" }];
  const from = (table: string) => {
    const rows = (tables[table] ||= []);
    const filters: Array<(r: Row) => boolean> = [];
    let op = "select";
    let values: Row = {};
    let range: [number, number] | null = null;
    const run = () => {
      const message = fail?.(table, op, values);
      if (message) return { data: null, error: { message } };
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") hit.forEach((r) => Object.assign(r, values));
      if (op === "delete") hit.forEach((r) => rows.splice(rows.indexOf(r), 1));
      const data = hit.map((r) => ({ ...r }));
      return { data: range ? data.slice(range[0], range[1] + 1) : data, error: null, count: data.length };
    };
    const q: any = {
      select: () => q,
      update: (v: Row) => ((op = "update"), (values = v), q),
      delete: () => ((op = "delete"), q),
      insert: async (v: Row) => (rows.push(v), { data: null, error: null }),
      upsert: async (v: Row | Row[]) => {
        for (const item of Array.isArray(v) ? v : [v]) {
          const found = rows.find((r) => r.id === item.id);
          if (found) Object.assign(found, item);
          else rows.push({ ...item });
        }
        return { data: null, error: null };
      },
      eq: (c: string, v: any) => (filters.push((r) => r[c] === v), q),
      in: (c: string, v: any[]) => (filters.push((r) => v.includes(r[c])), q),
      order: () => q,
      limit: () => q,
      range: (a: number, b: number) => ((range = [a, b]), q),
      single: async () => ({ ...run(), data: run().data?.[0] ?? null }),
      maybeSingle: async () => ({ ...run(), data: run().data?.[0] ?? null }),
      then: (ok: any, bad: any) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { client: { from } as any, tables };
}

const campaign = (extra: Row = {}): Row => ({
  id: CAMP,
  name: "Campaign",
  language: "ko",
  status: "APPROVED",
  approval_status: "APPROVED",
  is_live_mode_enabled: true,
  stats: { isLiveModeEnabled: true },
  filter_criteria: {},
  template_id: TPL,
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});
const recipient = (n: number, extra: Row = {}): Row => ({
  id: rid(n),
  campaign_id: CAMP,
  company_id: COMPANY,
  recipient_email: `user${n}@example.com`,
  company_name_kr: "회사",
  send_eligibility: "ELIGIBLE",
  status: "PENDING",
  provider_message_id: null,
  ...extra,
});
const accept = async (payloads: any[]) => payloads.map((p) => ({ success: true, messageId: `re_${p.to}` }));

beforeEach(() => {
  sendEmailBatch.mockReset();
  sendEmailBatch.mockImplementation(accept);
});

describe("ADM-EMAIL-DUP-001: a campaign is sent once", () => {
  it("refuses to send when another server instance changed the status first", async () => {
    let reads = 0;
    const db = createDb({ marketing_campaigns: [campaign()], marketing_campaign_recipients: [recipient(1)] }, (t, op) => {
      // the other instance claims the campaign right after this one has read it
      if (t === "marketing_campaigns" && op === "update" && reads++ === 0) {
        db.tables.marketing_campaigns[0].status = "SENDING";
      }
      return null;
    });
    await expect(executeCampaignRealDelivery(CAMP, "a", { mode: "LIVE" }, db.client)).rejects.toThrow("다른 발송");
    expect(sendEmailBatch).not.toHaveBeenCalled();
    expect(db.tables.marketing_campaigns[0].status).toBe("SENDING");
  });

  it("sends nothing when recipients cannot be marked before sending", async () => {
    const db = createDb({ marketing_campaigns: [campaign()], marketing_campaign_recipients: [recipient(1)] }, (t, op, v) =>
      t === "marketing_campaign_recipients" && op === "update" && v?.status === "QUEUED" ? "db down" : null
    );
    await expect(executeCampaignRealDelivery(CAMP, "a", { mode: "LIVE" }, db.client)).rejects.toThrow("db down");
    expect(sendEmailBatch).not.toHaveBeenCalled();
  });

  it("marks recipients QUEUED before the provider call and passes tags and an idempotency key", async () => {
    const db = createDb({ marketing_campaigns: [campaign()], marketing_campaign_recipients: [recipient(1)] });
    sendEmailBatch.mockImplementation(async (payloads: any[], options: any) => {
      expect(db.tables.marketing_campaign_recipients[0].status).toBe("QUEUED");
      expect(payloads[0].tags).toEqual([
        { name: "campaign_id", value: CAMP },
        { name: "recipient_id", value: rid(1) },
      ]);
      expect(options.idempotencyKey.length).toBeLessThan(250);
      return accept(payloads);
    });
    await executeCampaignRealDelivery(CAMP, "a", { mode: "LIVE" }, db.client);
    expect(db.tables.marketing_campaign_recipients[0]).toMatchObject({
      status: "SENT",
      provider_message_id: "re_user1@example.com",
    });
  });

  it("keeps an unconfirmed outcome out of later sends", async () => {
    const db = createDb({ marketing_campaigns: [campaign()], marketing_campaign_recipients: [recipient(1), recipient(2)] });
    sendEmailBatch.mockImplementation(async () => [
      { success: false, error: "timeout", outcomeUnknown: true },
      { success: false, error: "rejected" },
    ]);
    await executeCampaignRealDelivery(CAMP, "a", { mode: "LIVE" }, db.client);
    expect(db.tables.marketing_campaign_recipients.map((r) => r.status)).toEqual(["QUEUED", "FAILED"]);

    await unlockCampaignSend(CAMP, "a", { reason: "retry failed" } as any, db.client);
    sendEmailBatch.mockReset();
    sendEmailBatch.mockImplementation(accept);
    await executeCampaignRealDelivery(CAMP, "a", { mode: "LIVE" }, db.client);
    expect(sendEmailBatch.mock.calls.flatMap((c) => c[0].map((p: any) => p.to))).toEqual(["user2@example.com"]);
  });

  it("does not overwrite DELIVERED when the webhook arrives before the result is stored", async () => {
    const db = createDb({ marketing_campaigns: [campaign()], marketing_campaign_recipients: [recipient(1)] });
    sendEmailBatch.mockImplementation(async (payloads: any[]) => {
      Object.assign(db.tables.marketing_campaign_recipients[0], { status: "DELIVERED", provider_message_id: "re_x" });
      return accept(payloads);
    });
    await executeCampaignRealDelivery(CAMP, "a", { mode: "LIVE" }, db.client);
    expect(db.tables.marketing_campaign_recipients[0].status).toBe("DELIVERED");
  });

  it("re-saving recipients keeps send history", async () => {
    const db = createDb({
      marketing_campaigns: [campaign({ approval_status: "INVALIDATED" })],
      marketing_campaign_recipients: [
        recipient(1, { status: "DELIVERED", provider_message_id: "re_1" }),
        recipient(2, { status: "QUEUED" }),
        recipient(3),
      ],
    });
    await syncCampaignRecipients(CAMP, { manualEmails: ["user1@example.com"] } as any, db.client);
    const byId = new Map(db.tables.marketing_campaign_recipients.map((r) => [r.id, r.status]));
    expect(byId.get(rid(1))).toBe("DELIVERED");
    expect(byId.get(rid(2))).toBe("QUEUED");
    expect(byId.has(rid(3))).toBe(false);
  });
});

describe("ADM-EMAIL-DUP-001: webhook results belong to campaign emails only", () => {
  const delivered = (tags?: any) => ({
    type: "email.delivered",
    data: { email_id: "re_new", to: ["user1@example.com"], created_at: "2026-01-02T00:00:00Z", tags },
  });

  it("ignores an unrelated email sent to a campaign recipient's address", async () => {
    const db = createDb({ marketing_campaigns: [campaign({ status: "DRAFT" })], marketing_campaign_recipients: [recipient(1)] });
    const res = await processResendWebhookEvent(delivered(), { customClient: db.client });
    expect(res.status).toBe("ignored");
    expect(db.tables.marketing_campaign_recipients[0]).toMatchObject({ status: "PENDING", provider_message_id: null });
  });

  it("links a queued recipient through campaign tags", async () => {
    const db = createDb({ marketing_campaigns: [campaign()], marketing_campaign_recipients: [recipient(1, { status: "QUEUED" })] });
    const res = await processResendWebhookEvent(delivered({ campaign_id: CAMP, recipient_id: rid(1) }), {
      customClient: db.client,
    });
    expect(res.status).toBe("processed");
    expect(db.tables.marketing_campaign_recipients[0]).toMatchObject({ status: "DELIVERED", provider_message_id: "re_new" });
  });
});

describe("ADM-EMAIL-TPL-001: a missing template stops the send", () => {
  const recipients = () => [recipient(1)];
  const expectNothingSent = async (db: ReturnType<typeof createDb>, message: string) => {
    await expect(executeCampaignRealDelivery(CAMP, "a", { mode: "LIVE" }, db.client)).rejects.toThrow(message);
    expect(sendEmailBatch).not.toHaveBeenCalled();
    expect(db.tables.marketing_campaigns[0].status).toBe("APPROVED");
    expect(db.tables.marketing_campaign_recipients[0].status).toBe("PENDING");
  };

  it("when no template is selected", async () => {
    await expectNothingSent(
      createDb({ marketing_campaigns: [campaign({ template_id: null })], marketing_campaign_recipients: recipients() }),
      "지정되지 않아"
    );
  });

  it("when the template no longer exists", async () => {
    await expectNothingSent(
      createDb({
        marketing_campaigns: [campaign()],
        marketing_campaign_recipients: recipients(),
        marketing_templates: [{ id: "other", subject: "s", html_content: "<p/>" }],
      }),
      "찾을 수 없어"
    );
  });

  it("when templates cannot be read", async () => {
    await expectNothingSent(
      createDb({ marketing_campaigns: [campaign()], marketing_campaign_recipients: recipients() }, (t) =>
        t === "marketing_templates" ? "db down" : null
      ),
      "불러오지 못해"
    );
  });

  it("when the template is empty", async () => {
    await expectNothingSent(
      createDb({
        marketing_campaigns: [campaign()],
        marketing_campaign_recipients: recipients(),
        marketing_templates: [{ id: TPL, subject: "s", html_content: " " }],
      }),
      "비어 있어"
    );
  });
});
