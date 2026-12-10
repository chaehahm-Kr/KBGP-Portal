import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { PDFDocument } from "pdf-lib";
import * as fs from "fs";
import * as path from "path";

import {
  MARKETING_RESOURCE_CATEGORIES,
  buildMarketingResourcePublicUrl,
  isValidMarketingResourceStoragePath,
  isValidResourceSlug,
  normalizeResourceSlug,
} from "@/lib/brand-marketing/marketing-resources-types";
import {
  buildInlineOrAttachmentDisposition,
  buildMarketingResourceStoragePath,
  validateMarketingPdfUpload,
} from "@/lib/brand-marketing/marketing-resources-service";
import {
  CAMPAIGN_BRIEF_PRESETS,
  DEFAULT_CAMPAIGN_BRIEF,
  generateUniversalMasterPrompt,
  validateCampaignBrief,
} from "@/lib/brand-marketing/master-prompt-generator";

async function makeValidPdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

describe("KSN-BM-EMAIL-004: Marketing Resources, PDF Versioning & Email CTA Integration", () => {
  describe("1. Categories, Slug Normalization & Public URL Generation", () => {
    it("supports all 7 required Marketing Resource categories", () => {
      expect(MARKETING_RESOURCE_CATEGORIES).toEqual([
        "PARTNERSHIP_INTRODUCTION",
        "COMPANY_PROFILE",
        "PROGRAM_GUIDE",
        "RETAIL_NETWORK",
        "CASE_STUDY",
        "PRODUCT_BRAND_INFO",
        "OTHER",
      ]);
    });

    it("normalizes and validates public URL slugs cleanly", () => {
      expect(normalizeResourceSlug("  Partnership KR 2026! ")).toBe("partnership-kr-2026");
      expect(normalizeResourceSlug("company_profile__en")).toBe("company-profile-en");
      expect(isValidResourceSlug("partnership-kr")).toBe(true);
      expect(isValidResourceSlug("a")).toBe(false);
      expect(isValidResourceSlug("Invalid_Slug")).toBe(false);
      expect(isValidResourceSlug("../etc/passwd")).toBe(false);
    });

    it("builds fixed HTTPS public download URLs on the live deployment domain", () => {
      const url = buildMarketingResourcePublicUrl("partnership-kr");
      expect(url).toBe("https://portal.kselectnetwork.com/resources/partnership-kr");
    });
  });

  describe("2. Strict PDF-Only Validation & Safe Storage Paths", () => {
    it("accepts a valid PDF buffer and computes SHA-256 and pageCount", async () => {
      const pdfBuf = await makeValidPdfBuffer();
      const res = await validateMarketingPdfUpload(pdfBuf, "partnership-kr.pdf", "application/pdf");
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.meta.fileType).toBe("PDF");
        expect(res.meta.pageCount).toBe(1);
        expect(res.meta.sha256).toHaveLength(64);
      }
    });

    it("rejects non-PDF files (e.g. XLSX) and corrupted PDFs", async () => {
      const fakeZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
      const xlsxRes = await validateMarketingPdfUpload(fakeZip, "sheet.xlsx");
      expect(xlsxRes.ok).toBe(false);

      const badPdf = Buffer.from("%PDF-1.7 corrupted garbage", "ascii");
      const badPdfRes = await validateMarketingPdfUpload(badPdf, "broken.pdf", "application/pdf");
      expect(badPdfRes.ok).toBe(false);
    });

    it("enforces safe marketing-resources storage paths and Content-Disposition headers", () => {
      const generated = buildMarketingResourceStoragePath("res-123", "abcdef1234567890");
      expect(isValidMarketingResourceStoragePath(generated)).toBe(true);
      expect(isValidMarketingResourceStoragePath("brand-comms/resources/private.pdf")).toBe(false);
      expect(isValidMarketingResourceStoragePath("brand-comms/marketing-resources/../escape.pdf")).toBe(false);
      expect(isValidMarketingResourceStoragePath("brand-comms/marketing-resources/res-1/doc.xlsx")).toBe(false);

      const inlineHeader = buildInlineOrAttachmentDisposition("파트너십 소개서.pdf", "inline");
      expect(inlineHeader.startsWith("inline;")).toBe(true);
      expect(inlineHeader).toContain("filename*=UTF-8''");
    });
  });

  describe("3. Designer Guide & Master AI Prompt Secondary CTA Integration", () => {
    it("removes dead placeholder download URLs from default brief and presets", () => {
      expect(DEFAULT_CAMPAIGN_BRIEF.secondaryCtaEnabled).toBe(false);
      expect(DEFAULT_CAMPAIGN_BRIEF.secondaryCtaUrl).toBe("");
      for (const preset of CAMPAIGN_BRIEF_PRESETS) {
        expect(preset.brief.secondaryCtaEnabled).toBe(false);
        expect(preset.brief.secondaryCtaUrl || "").toBe("");
      }
    });

    it("excludes Secondary CTA button and link from Master AI Prompt when OFF", () => {
      const prompt = generateUniversalMasterPrompt({
        ...DEFAULT_CAMPAIGN_BRIEF,
        secondaryCtaEnabled: false,
        secondaryCtaText: "Should Not Appear",
        secondaryCtaUrl: "https://portal.kselectnetwork.com/resources/partnership-kr",
      });

      expect(prompt).toContain("Secondary Call to Action (CTA): Disabled");
      expect(prompt).not.toContain("Should Not Appear");
      expect(prompt).not.toContain('"secondary_cta"');
    });

    it("blocks validation when Secondary CTA is ON with marketing-resource but no resource selected", () => {
      const validation = validateCampaignBrief({
        ...DEFAULT_CAMPAIGN_BRIEF,
        secondaryCtaEnabled: true,
        secondaryCtaType: "marketing-resource",
        secondaryCtaText: "소개서 다운로드",
        secondaryCtaUrl: "",
      });
      expect(validation.isValid).toBe(false);
      expect(validation.errors.secondaryCtaUrl).toBeDefined();

      // Prompt still never emits a broken placeholder link
      const prompt = generateUniversalMasterPrompt({
        ...DEFAULT_CAMPAIGN_BRIEF,
        secondaryCtaEnabled: true,
        secondaryCtaType: "marketing-resource",
        secondaryCtaText: "소개서 다운로드",
        secondaryCtaUrl: "",
      });
      expect(prompt).toContain("Secondary Call to Action (CTA): Disabled");
      expect(prompt).not.toContain('"secondary_cta"');
    });

    it("injects published Marketing Resource public download URL into Master AI Prompt and links.json when ON", () => {
      const publicUrl = buildMarketingResourcePublicUrl("partnership-kr");
      const brief = {
        ...DEFAULT_CAMPAIGN_BRIEF,
        secondaryCtaEnabled: true,
        secondaryCtaType: "marketing-resource" as const,
        secondaryCtaResourceId: "res-uuid-1",
        secondaryCtaResourceSlug: "partnership-kr",
        secondaryCtaResourceName: "K SELECT Partnership Deck (v2.0)",
        secondaryCtaText: "파트너십 소개서 다운로드 (PDF)",
        secondaryCtaUrl: publicUrl,
      };

      const validation = validateCampaignBrief(brief);
      expect(validation.isValid).toBe(true);

      const prompt = generateUniversalMasterPrompt(brief);
      expect(prompt).toContain('Button Label: "파트너십 소개서 다운로드 (PDF)"');
      expect(prompt).toContain(`Target URL: ${publicUrl}`);
      expect(prompt).toContain("Linked Published Marketing Resource: K SELECT Partnership Deck (v2.0)");
      expect(prompt).toContain(`"secondary_cta": "${publicUrl}"`);
    });

    it("supports Custom URL mode when Secondary CTA is ON", () => {
      const brief = {
        ...DEFAULT_CAMPAIGN_BRIEF,
        secondaryCtaEnabled: true,
        secondaryCtaType: "custom-url" as const,
        secondaryCtaText: "공식 웹사이트 보기",
        secondaryCtaUrl: "https://www.kselectnetwork.com/about",
      };
      expect(validateCampaignBrief(brief).isValid).toBe(true);
      const prompt = generateUniversalMasterPrompt(brief);
      expect(prompt).toContain('Button Label: "공식 웹사이트 보기"');
      expect(prompt).toContain("Target URL: https://www.kselectnetwork.com/about");
      expect(prompt).toContain('"secondary_cta": "https://www.kselectnetwork.com/about"');
    });
  });

  describe("4. Security Isolation & Public Routing Verification", () => {
    it("bypasses auth middleware for /resources/ public download path only", () => {
      const proxySource = fs.readFileSync(
        path.resolve(__dirname, "../../lib/supabase/proxy.ts"),
        "utf-8"
      );
      expect(proxySource).toContain('pathname.startsWith("/resources/")');
    });

    it("public download service strictly checks PUBLISHED + is_public_approved and never queries brand_resources", () => {
      const serviceSource = fs.readFileSync(
        path.resolve(__dirname, "../../lib/brand-marketing/marketing-resources-service.ts"),
        "utf-8"
      );
      expect(serviceSource).toContain('resource.status !== "PUBLISHED"');
      expect(serviceSource).toContain("!resource.is_public_approved");
      expect(serviceSource).not.toContain('from("brand_resources")');
    });
  });
});
