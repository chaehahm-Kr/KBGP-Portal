import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  archiveMarketingCampaign,
  deactivateCampaignLiveMode,
  listMarketingCampaigns,
  saveMarketingCampaign,
  saveMarketingTemplate,
} from "@/lib/brand-marketing/campaign-data-access";

const ID = "11111111-1111-4111-8111-111111111111";

function archiveClient(result: { data: unknown; error: { message: string } | null }) {
  const updates: any[] = [];
  const chain: any = {
    update: (v: any) => { updates.push(v); return chain; },
    insert: async () => ({ error: null }),
    eq: () => chain,
    select: () => chain,
    maybeSingle: async () => result,
  };
  return { client: { from: () => chain } as any, updates };
}

describe("ADM-EMAIL-ARC-001: archive campaign", () => {
  it("cancels the campaign and clears the schedule without touching other columns", async () => {
    const { client, updates } = archiveClient({ data: { id: ID, status: "CANCELLED" }, error: null });
    await archiveMarketingCampaign(ID, "admin@example.com", client);
    expect(updates[0]).toMatchObject({ status: "CANCELLED", scheduled_at: null });
    expect(Object.keys(updates[0]).sort()).toEqual(["scheduled_at", "status", "updated_at"]);
  });

  it("throws when the DB rejects the update", async () => {
    const { client } = archiveClient({ data: null, error: { message: "denied" } });
    await expect(archiveMarketingCampaign(ID, "admin@example.com", client)).rejects.toThrow("denied");
  });

  it("throws when no row was updated", async () => {
    const { client } = archiveClient({ data: null, error: null });
    await expect(archiveMarketingCampaign(ID, "admin@example.com", client)).rejects.toThrow();
  });
});

describe("ADM-EMAIL-ARC-001: campaign list sent counts", () => {
  it("counts recipients beyond the 1,000-row cap", async () => {
    const recipients = Array.from({ length: 1300 }, (_, i) => ({
      campaign_id: i < 1000 ? "other" : ID,
      status: "DELIVERED",
      provider_message_id: "re_" + i,
    }));
    const client: any = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          order: () =>
            table === "marketing_campaigns"
              ? Promise.resolve({ data: [{ id: ID, name: "c", status: "COMPLETED", stats: {} }], error: null })
              : q,
          range: async (from: number, to: number) => ({
            data: recipients.slice(from, Math.min(to + 1, from + 1000)),
            error: null,
          }),
        };
        return q;
      },
    };
    const [c] = await listMarketingCampaigns(client);
    expect(c.stats?.sentCount).toBe(300);
    expect(c.stats?.deliveredCount).toBe(300);
  });
});

describe("ADM-EMAIL-SAVE-001: rejected writes are reported", () => {
  function rejectingClient(existing: any = null) {
    const q: any = {
      upsert: async () => ({ error: { message: "violates check constraint" } }),
      update: () => ({ eq: async () => ({ error: { message: "violates check constraint" } }) }),
      select: () => q,
      eq: () => q,
      order: async () => ({ data: [], error: null }),
      maybeSingle: async () => ({ data: existing, error: null }),
      then: (resolve: any) => resolve({ data: [], error: null }),
    };
    return { from: () => q } as any;
  }

  it("saveMarketingCampaign throws instead of returning success", async () => {
    await expect(saveMarketingCampaign({ name: "x" }, "u", rejectingClient())).rejects.toThrow("violates check");
  });

  it("saveMarketingTemplate throws instead of returning success", async () => {
    await expect(
      saveMarketingTemplate({ name: "x", htmlContent: "<p/>", subject: "s" }, "u", rejectingClient())
    ).rejects.toThrow("violates check");
  });

  it("deactivateCampaignLiveMode throws when LIVE could not be turned off", async () => {
    const client = rejectingClient({ id: ID, name: "c", status: "APPROVED", approval_status: "APPROVED", stats: {} });
    await expect(deactivateCampaignLiveMode(ID, "admin@example.com", client)).rejects.toThrow("violates check");
  });
});
