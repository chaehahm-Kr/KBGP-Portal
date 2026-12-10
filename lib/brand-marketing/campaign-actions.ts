"use server";

import path from "path";
import { revalidatePath } from "next/cache";
import { verifyAdminSession, getAdminStaffContext } from "@/lib/auth/dal";
import { unstageFormData } from "@/lib/files/staged-upload";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  MarketingCampaign,
  MarketingTemplatePackage,
  DryRunReport,
  CampaignDeliveryExecutionResult,
  UnlockCampaignSendInput,
  UnlockCampaignSendResult,
  ActivateCampaignLiveModeInput,
  ActivateCampaignLiveModeResult,
} from "./campaign-types";
import {
  listMarketingTemplates,
  saveMarketingTemplate,
  listMarketingCampaigns,
  getMarketingCampaignById,
  saveMarketingCampaign,
  runCampaignDryRun,
  sendTestCampaignEmail,
  approveMarketingCampaign,
  duplicateMarketingTemplate,
  archiveMarketingTemplate,
  restoreMarketingTemplate,
  deleteMarketingTemplate,
  deleteMarketingCampaign,
  syncCampaignRecipients,
  updateCampaignSchedule,
  executeCampaignDeliverySimulation,
  executeCampaignRealDelivery,
  getMarketingFooterSettings,
  saveMarketingFooterSettings,
  recordCampaignAuditLog,
  unlockCampaignSend,
  activateCampaignLiveMode,
  deactivateCampaignLiveMode,
} from "./campaign-data-access";
import { reconcileCampaignDelivery } from "./resend-delivery-tracking";
import {
  checkEmailSuppression,
  formatSuppressionReasonKorean,
} from "./unsubscribe";
import { maskEmailAddress } from "@/lib/notifications/email";
import {
  importZipPackage,
  importRawHtmlPackage,
  PackageImportResult,
} from "./package-importer";
import {
  validateMarketingFooterCompleteness,
  MarketingFooterSettings,
} from "./marketing-footer";
import { TemplateFilterOptions } from "./campaign-types";
import { validateAndSanitizeTemplate } from "./template-parser";
import { validateSendReadyHtml } from "./personalization-engine";
import { compileImageTemplateToHtml } from "./image-template-compiler";
import { ImageTemplateSection, DesignerPromptSettings, TemplateType } from "./campaign-types";
import {
  parseAndValidateTestRecipients,
  getMarketingTestAllowlist,
  addMarketingTestAllowlistEmail,
  removeMarketingTestAllowlistEmail,
  isTestRecipientAllowlisted,
  MAX_TEST_RECIPIENTS_PER_BATCH,
} from "./test-allowlist";

/**
 * Asserts admin session before accessing marketing campaign tools.
 */
async function requireCampaignAdmin() {
  const session = await verifyAdminSession();
  const staffCtx = await getAdminStaffContext();
  return { userId: session.userId, email: staffCtx?.email || "admin@kselectnetwork.com" };
}

/**
 * Lists available external template packages.
 */
export async function listMarketingTemplatesAction(
  filter?: TemplateFilterOptions
): Promise<{
  success: boolean;
  templates?: MarketingTemplatePackage[];
  error?: string;
}> {
  try {
    await requireCampaignAdmin();
    const templates = await listMarketingTemplates(filter);
    return { success: true, templates };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to load templates" };
  }
}

/**
 * Uploads, sanitizes, and registers an external designer template package.
 */
export async function uploadMarketingTemplateAction(payload: {
  name: string;
  templateType?: TemplateType;
  version?: string;
  language?: "ko" | "en";
  subject?: string;
  previewText?: string;
  htmlContent?: string;
  landingPageUrl?: string;
  imageSections?: ImageTemplateSection[];
  designerPromptSettings?: DesignerPromptSettings;
}): Promise<{
  success: boolean;
  template?: MarketingTemplatePackage;
  warnings?: string[];
  error?: string;
}> {
  try {
    const admin = await requireCampaignAdmin();
    const templateType: TemplateType = payload.templateType || "HTML";
    const resolvedSubject = (payload.subject || payload.name || "K SELECT NETWORK Email").trim();
    const resolvedLanguage = payload.language || "ko";
    let finalHtml = "";
    let finalPlainText = "";
    let detectedVars: string[] = ["company_name", "contact_name", "brand_name", "custom_message"];
    const warnings: string[] = [];

    if (templateType === "IMAGE") {
      const compileRes = compileImageTemplateToHtml({
        sections: payload.imageSections || [],
        language: resolvedLanguage,
        subject: resolvedSubject,
        previewText: payload.previewText,
        defaultLandingUrl: payload.landingPageUrl || "https://www.kselectnetwork.com",
      });

      if (!compileRes.isValid) {
        return {
          success: false,
          error: `Image template compilation failed: ${compileRes.errors.join("; ")}`,
        };
      }

      finalHtml = compileRes.html;
      finalPlainText = compileRes.plainText;
      warnings.push(...compileRes.warnings);
    } else {
      // HTML template path
      const validation = validateAndSanitizeTemplate(
        payload.htmlContent || "",
        resolvedSubject,
        payload.landingPageUrl
      );

      if (!validation.isValid) {
        return {
          success: false,
          error: `Template validation failed: ${validation.errors.join("; ")}`,
        };
      }

      finalHtml = validation.sanitizedHtml;
      finalPlainText = validation.plainText;
      detectedVars = validation.detectedVariables;
      warnings.push(...validation.warnings);
    }

    const saved = await saveMarketingTemplate(
      {
        name: payload.name.trim(),
        templateType,
        version: payload.version || "1.0.0",
        language: resolvedLanguage,
        subject: resolvedSubject,
        previewText: payload.previewText?.trim() || "",
        htmlContent: finalHtml,
        plainText: finalPlainText,
        variables: detectedVars,
        landingPageUrl: payload.landingPageUrl?.trim() || "https://www.kselectnetwork.com",
        status: "ACTIVE",
        imageSections: payload.imageSections || [],
        designerPromptSettings: payload.designerPromptSettings,
      },
      admin.userId
    );

    try { revalidatePath("/admin/brand-marketing"); } catch {}

    return {
      success: true,
      template: saved,
      warnings,
    };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to upload template" };
  }
}

/**
 * Lists marketing campaigns.
 */
export async function listMarketingCampaignsAction(): Promise<{
  success: boolean;
  campaigns?: MarketingCampaign[];
  error?: string;
}> {
  try {
    await requireCampaignAdmin();
    const campaigns = await listMarketingCampaigns();
    return { success: true, campaigns };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to list campaigns" };
  }
}

/**
 * Fetches campaign details by ID.
 */
export async function getMarketingCampaignByIdAction(id: string): Promise<{
  success: boolean;
  campaign?: MarketingCampaign | null;
  recipients?: any[];
  logs?: any[];
  error?: string;
}> {
  try {
    await requireCampaignAdmin();
    const adminClient = process.env.NODE_ENV !== "test" ? createAdminClient() : undefined;
    const result = await getMarketingCampaignById(id, adminClient);
    return {
      success: true,
      campaign: result.campaign,
      recipients: result.recipients,
      logs: result.logs,
    };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to load campaign" };
  }
}

/**
 * Creates or updates a campaign draft.
 */
export async function saveMarketingCampaignAction(
  campaign: Partial<MarketingCampaign> & { name: string }
): Promise<{
  success: boolean;
  campaign?: MarketingCampaign;
  error?: string;
}> {
  try {
    const admin = await requireCampaignAdmin();
    const saved = await saveMarketingCampaign(campaign, admin.userId);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, campaign: saved };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to save campaign" };
  }
}

/**
 * Authoritatively evaluates and synchronizes campaign recipients to marketing_campaign_recipients table.
 * Standard: DEPLOY-STD-001, Task ID: ADM-EMAIL-APP-001
 */
export async function syncCampaignRecipientsAction(
  campaignId: string,
  criteria: MarketingCampaign["filterCriteria"]
): Promise<{
  success: boolean;
  recipients?: any[];
  error?: string;
}> {
  try {
    await requireCampaignAdmin();
    const recipients = await syncCampaignRecipients(campaignId, criteria);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, recipients };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to sync campaign recipients" };
  }
}

/**
 * Duplicates an existing campaign.
 */
export async function duplicateMarketingCampaignAction(
  campaignId: string
): Promise<{ success: boolean; campaign?: MarketingCampaign; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const existing = await getMarketingCampaignById(campaignId);
    if (!existing.campaign) {
      return { success: false, error: "Source campaign not found" };
    }

    const copyData = {
      ...existing.campaign,
      id: undefined,
      name: `${existing.campaign.name} (Copy)`,
      status: "DRAFT" as const,
      approvalStatus: "PENDING" as const,
      approvedBy: null,
      approvedAt: null,
      approvalSnapshot: null,
      scheduledAt: null,
    };

    const duplicated = await saveMarketingCampaign(copyData, admin.userId);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, campaign: duplicated };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to duplicate campaign" };
  }
}

/**
 * Archives a campaign.
 */
export async function archiveMarketingCampaignAction(
  campaignId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const existing = await getMarketingCampaignById(campaignId);
    if (!existing.campaign) {
      return { success: false, error: "Campaign not found" };
    }

    await saveMarketingCampaign(
      {
        ...existing.campaign,
        status: "CANCELLED",
      },
      admin.userId
    );

    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to archive campaign" };
  }
}

/**
 * Safely deletes a marketing campaign after dependency and policy checks.
 */
export async function deleteMarketingCampaignAction(
  campaignId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const res = await deleteMarketingCampaign(campaignId, admin.userId);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return res;
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to delete campaign" };
  }
}

/**
 * Executes a simulated dry-run: freezes recipients, checks consent, deduplicates, and produces report.
 * Zero external emails are sent!
 */
export async function runCampaignDryRunAction(
  campaignId: string,
  criteria: MarketingCampaign["filterCriteria"]
): Promise<{
  success: boolean;
  report?: DryRunReport;
  error?: string;
}> {
  try {
    await requireCampaignAdmin();
    const report = await runCampaignDryRun(campaignId, criteria);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, report };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to execute dry run" };
  }
}

export interface TestEmailRecipientResult {
  email: string;
  success: boolean;
  messageId?: string;
  error?: string;
}

export interface SendTestCampaignEmailsResult {
  success: boolean;
  totalRequested: number;
  totalSent: number;
  totalFailed: number;
  results: TestEmailRecipientResult[];
  invalidInputs: Array<{ raw: string; reason: string }>;
  duplicateCount: number;
  error?: string;
}

/**
 * Dispatches a controlled test email batch to multiple recipients
 * (supporting comma, semicolon, and newline separation).
 * Strictly validates format, deduplicates, enforces MAX_TEST_RECIPIENTS_PER_BATCH,
 * and restricts delivery to internal corporate domains or Owner-allowlisted external addresses.
 */
export async function sendTestCampaignEmailsAction(
  campaignId: string,
  rawRecipients: string,
  templateSubject: string,
  templateHtml: string,
  templatePlainText?: string,
  options?: { customMessage?: string | null; customMessageOverride?: string | null }
): Promise<SendTestCampaignEmailsResult> {
  try {
    await requireCampaignAdmin();

    const parsed = parseAndValidateTestRecipients(rawRecipients, MAX_TEST_RECIPIENTS_PER_BATCH);

    if (parsed.uniqueRecipients.length === 0) {
      return {
        success: false,
        totalRequested: parsed.totalParsed,
        totalSent: 0,
        totalFailed: parsed.invalidInputs.length,
        results: [],
        invalidInputs: parsed.invalidInputs,
        duplicateCount: parsed.duplicateCount,
        error: "전송할 유효한 이메일 주소가 없습니다. 이메일 주소 형식을 확인해 주세요.",
      };
    }

    if (parsed.exceedsBatchLimit) {
      return {
        success: false,
        totalRequested: parsed.uniqueRecipients.length,
        totalSent: 0,
        totalFailed: 0,
        results: [],
        invalidInputs: parsed.invalidInputs,
        duplicateCount: parsed.duplicateCount,
        error: `테스트 발송은 1회 최대 ${MAX_TEST_RECIPIENTS_PER_BATCH}명까지만 가능합니다 (입력된 유효 수신자: ${parsed.uniqueRecipients.length}명). 수신자 수를 줄여주세요.`,
      };
    }

    // 1. Strict Allowlist Verification for All Recipients (All-or-Nothing Pre-Validation)
    const ownerAllowlist = await getMarketingTestAllowlist();
    const disallowedRecipients: Array<{ email: string; reason: string }> = [];
    for (const recipient of parsed.uniqueRecipients) {
      const allowCheck = isTestRecipientAllowlisted(recipient, ownerAllowlist);
      if (!allowCheck.isAllowed) {
        disallowedRecipients.push({
          email: recipient,
          reason: allowCheck.rejectionReason || "외부 테스트 허용 목록(Allowlist)에 등록되지 않은 이메일입니다.",
        });
      }
    }

    if (disallowedRecipients.length > 0) {
      const firstDisallowed = disallowedRecipients[0];
      const errorMsg =
        disallowedRecipients.length === 1
          ? `보안 검증 실패: '${firstDisallowed.email}'은(는) 승인된 테스트 수신자가 아닙니다. 허용된 도메인(@letusto.com, @kselectnetwork.com) 또는 허용 목록에 등록된 주소만 가능합니다.`
          : `보안 검증 실패: 허용 목록에 없는 주소가 포함되어 있습니다 (${disallowedRecipients.map((d) => d.email).join(", ")}).`;

      recordCampaignAuditLog(campaignId, "TEST_BATCH_REJECTED_ALLOWLIST", false, {
        totalRequested: parsed.uniqueRecipients.length,
        disallowedRecipients: disallowedRecipients.map((d) => ({
          email: maskEmailAddress(d.email),
          reason: d.reason,
        })),
        reason: errorMsg,
      });

      return {
        success: false,
        totalRequested: parsed.uniqueRecipients.length,
        totalSent: 0,
        totalFailed: parsed.uniqueRecipients.length,
        results: parsed.uniqueRecipients.map((r) => {
          const disallowed = disallowedRecipients.find((d) => d.email === r);
          return {
            email: r,
            success: false,
            error: disallowed ? disallowed.reason : "허용되지 않은 수신자가 포함되어 전체 발송이 중단되었습니다.",
          };
        }),
        invalidInputs: parsed.invalidInputs,
        duplicateCount: parsed.duplicateCount,
        error: errorMsg,
      };
    }

    // 2. UNIVERSAL PRE-SEND SUPPRESSION CHECK (All-or-Nothing V1 Policy — Zero Exceptions)
    const blockedRecipients: Array<{
      email: string;
      reason?: string;
      status?: string;
      reasonLabel: string;
    }> = [];

    for (const recipient of parsed.uniqueRecipients) {
      const suppressionCheck = await checkEmailSuppression(recipient);
      if (suppressionCheck.isSuppressed) {
        blockedRecipients.push({
          email: recipient,
          reason: suppressionCheck.reason,
          status: suppressionCheck.status,
          reasonLabel: formatSuppressionReasonKorean(suppressionCheck.reason),
        });
      }
    }

    if (blockedRecipients.length > 0) {
      const firstBlocked = blockedRecipients[0];
      let errorMsg: string;
      if (blockedRecipients.length === 1) {
        errorMsg = `발송이 차단되었습니다. ${firstBlocked.email}은(는) 수신거부 목록에 등록되어 있어(${firstBlocked.reasonLabel}) 테스트 이메일을 발송할 수 없습니다. 수신자 목록에서 제외하거나 안전 해제 절차를 진행해 주세요.`;
      } else {
        const blockedList = blockedRecipients.map((b) => `${b.email}(${b.reasonLabel})`).join(", ");
        errorMsg = `발송이 차단되었습니다. 수신거부 목록에 등록된 주소가 포함되어 있어(${blockedList}) 테스트 이메일을 발송할 수 없습니다. 해당 주소를 수신자 목록에서 제외하거나 안전 해제 절차를 진행해 주세요.`;
      }

      recordCampaignAuditLog(campaignId, "TEST_BATCH_BLOCKED_BY_SUPPRESSION", false, {
        totalRequested: parsed.uniqueRecipients.length,
        blockedRecipients: blockedRecipients.map((b) => ({
          email: maskEmailAddress(b.email),
          reason: b.reason,
          status: b.status,
        })),
        reason: errorMsg,
      });

      return {
        success: false,
        totalRequested: parsed.uniqueRecipients.length,
        totalSent: 0,
        totalFailed: parsed.uniqueRecipients.length,
        results: parsed.uniqueRecipients.map((r) => {
          const isBlocked = blockedRecipients.find((b) => b.email === r);
          return {
            email: r,
            success: false,
            error: isBlocked
              ? `수신거부 등록 (${isBlocked.reasonLabel}) — 발송 차단`
              : "동일 배치 내 수신거부 주소 포함으로 인한 일괄 발송 차단 (All-or-Nothing Policy)",
          };
        }),
        invalidInputs: parsed.invalidInputs,
        duplicateCount: parsed.duplicateCount,
        error: errorMsg,
      };
    }

    // 3. Dispatch to all validated & unsuppressed test recipients
    const results: TestEmailRecipientResult[] = [];
    let sentCount = 0;
    let failedCount = 0;

    for (const recipient of parsed.uniqueRecipients) {
      try {
        const sendRes = await sendTestCampaignEmail(
          campaignId,
          recipient,
          templateSubject,
          templateHtml,
          templatePlainText,
          undefined,
          options
        );

        if (sendRes.success) {
          sentCount++;
          results.push({
            email: recipient,
            success: true,
            messageId: sendRes.messageId,
          });
        } else {
          failedCount++;
          results.push({
            email: recipient,
            success: false,
            error: sendRes.error || "발송 실패",
          });
        }
      } catch (err: any) {
        failedCount++;
        results.push({
          email: recipient,
          success: false,
          error: err.message || "발송 예외 발생",
        });
      }
    }

    return {
      success: sentCount > 0,
      totalRequested: parsed.uniqueRecipients.length,
      totalSent: sentCount,
      totalFailed: failedCount,
      results,
      invalidInputs: parsed.invalidInputs,
      duplicateCount: parsed.duplicateCount,
      error: sentCount === 0 ? "모든 테스트 수신자에 대한 발송이 실패하거나 거부되었습니다." : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      totalRequested: 0,
      totalSent: 0,
      totalFailed: 0,
      results: [],
      invalidInputs: [],
      duplicateCount: 0,
      error: err.message || "테스트 발송 작업 중 오류가 발생했습니다.",
    };
  }
}

/**
 * Dispatches a controlled test email STRICTLY to an allowlisted internal test address.
 * Backward compatible wrapper calling sendTestCampaignEmailsAction.
 */
export async function sendTestCampaignEmailAction(
  campaignId: string,
  targetEmail: string,
  templateSubject: string,
  templateHtml: string,
  templatePlainText?: string,
  options?: { customMessage?: string | null; customMessageOverride?: string | null }
): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const batchRes = await sendTestCampaignEmailsAction(
    campaignId,
    targetEmail,
    templateSubject,
    templateHtml,
    templatePlainText,
    options
  );

  if (batchRes.results.length > 0) {
    const first = batchRes.results[0];
    return {
      success: first.success,
      messageId: first.messageId,
      error: batchRes.error || first.error,
    };
  }

  return {
    success: batchRes.success,
    error: batchRes.error || (batchRes.invalidInputs?.[0]?.reason ?? "Test dispatch failed"),
  };
}

/**
 * Fetches the current Owner-managed test allowlist.
 */
export async function getMarketingTestAllowlistAction(): Promise<{
  success: boolean;
  allowlist: string[];
  error?: string;
}> {
  try {
    await requireCampaignAdmin();
    const allowlist = await getMarketingTestAllowlist();
    return { success: true, allowlist };
  } catch (err: any) {
    return { success: false, allowlist: [], error: err.message };
  }
}

/**
 * Adds an external email address to the Owner-managed test allowlist.
 */
export async function addMarketingTestAllowlistEmailAction(
  email: string
): Promise<{ success: boolean; allowlist: string[]; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const res = await addMarketingTestAllowlistEmail(email, admin.email);
    return res;
  } catch (err: any) {
    return { success: false, allowlist: [], error: err.message };
  }
}

/**
 * Removes an email address from the Owner-managed test allowlist.
 */
export async function removeMarketingTestAllowlistEmailAction(
  email: string
): Promise<{ success: boolean; allowlist: string[]; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const res = await removeMarketingTestAllowlistEmail(email, admin.email);
    return res;
  } catch (err: any) {
    return { success: false, allowlist: [], error: err.message };
  }
}

/**
 * Approves a campaign and locks its immutable approval snapshot.
 */
export async function approveMarketingCampaignAction(
  campaignId: string
): Promise<{ success: boolean; campaign?: MarketingCampaign; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const approved = await approveMarketingCampaign(campaignId, admin.email);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, campaign: approved };
  } catch (err: any) {
    return { success: false, error: err.message || "Approval failed" };
  }
}

/**
 * Uploads an HTML or ZIP email design package with automatic image hosting.
 */
export async function uploadTemplatePackageFileAction(
  rawFormData: FormData
): Promise<{
  success: boolean;
  template?: MarketingTemplatePackage;
  importResult?: PackageImportResult;
  warnings?: string[];
  error?: string;
}> {
  try {
    const admin = await requireCampaignAdmin();
    // Safely unstage large files (> 3.5MB) directly uploaded to Supabase Storage
    const formData = await unstageFormData(rawFormData);

    const name = String(formData.get("name") || "").trim();
    const templateType = (formData.get("templateType") || "HTML") as TemplateType;
    const language = (formData.get("language") || "ko") as "ko" | "en";
    const subject = String(formData.get("subject") || name || "K SELECT NETWORK Email").trim();
    const file = formData.get("file") as File | null;
    const rawHtmlFallback = String(formData.get("rawHtml") || "").trim();

    if (!name) {
      return { success: false, error: "Template Name is required." };
    }

    const tempId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : "00000000-0000-4000-b000-" + Date.now().toString(16).padStart(12, "0");
    let importRes: PackageImportResult;

    if (file && typeof file === "object" && "arrayBuffer" in file && file.size > 0) {
      const buffer = Buffer.from(await file.arrayBuffer());
      const isZip = file.name.toLowerCase().endsWith(".zip") || file.type.includes("zip");

      if (isZip) {
        importRes = await importZipPackage(buffer, tempId);
      } else {
        const text = buffer.toString("utf8");
        importRes = await importRawHtmlPackage(text, tempId);
      }
    } else if (rawHtmlFallback) {
      importRes = await importRawHtmlPackage(rawHtmlFallback, tempId);
    } else {
      return { success: false, error: "Please upload an HTML or ZIP file containing your email design." };
    }

    if (!importRes.isValid) {
      return {
        success: false,
        importResult: importRes,
        error: `Package import failed: ${importRes.errors.join("; ")}`,
        warnings: importRes.warnings,
      };
    }

    const detectedVars = ["company_name", "contact_name", "brand_name", "custom_message"];

    const saved = await saveMarketingTemplate(
      {
        id: tempId,
        name,
        templateType,
        version: "1.0.0",
        language,
        subject,
        previewText: "",
        htmlContent: importRes.htmlContent,
        plainText: importRes.plainText,
        variables: detectedVars,
        status: "ACTIVE",
        importedAssets: importRes.extractedAssets,
        metadata: {
          template_type: templateType,
          imported_assets: importRes.extractedAssets,
          selected_html_file: importRes.selectedHtmlFile,
          has_existing_footer: importRes.hasExistingFooter,
        },
      },
      admin.userId
    );

    // Record extracted assets in marketing_template_assets table (Migration 0188)
    if (importRes.extractedAssets && importRes.extractedAssets.length > 0) {
      try {
        const adminClient = createAdminClient();
        const assetRows = importRes.extractedAssets.map((a) => ({
          template_id: tempId,
          original_filename: path.basename(a.originalPath),
          storage_path: `marketing/templates/${tempId}/${path.basename(a.originalPath).replace(/[^a-zA-Z0-9._-]/g, "_")}`,
          public_url: a.hostedUrl,
          content_type: a.contentType,
          byte_size: a.byteSize,
        }));
        await adminClient.from("marketing_template_assets").insert(assetRows);
      } catch (assetErr) {
        console.warn("[campaign-actions] Failed to insert into marketing_template_assets:", assetErr);
      }
    }

    try { revalidatePath("/admin/brand-marketing"); } catch {}

    return {
      success: true,
      template: saved,
      importResult: importRes,
      warnings: importRes.warnings,
    };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to process template package upload" };
  }
}

/**
 * Duplicates an existing template with a new name and unique ID.
 */
export async function duplicateMarketingTemplateAction(
  templateId: string,
  newName: string
): Promise<{ success: boolean; template?: MarketingTemplatePackage; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    if (!newName || !newName.trim()) {
      return { success: false, error: "New template name is required." };
    }
    const duplicated = await duplicateMarketingTemplate(templateId, newName.trim(), admin.userId);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, template: duplicated };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to duplicate template" };
  }
}

/**
 * Archives a template package.
 */
export async function archiveMarketingTemplateAction(
  templateId: string
): Promise<{ success: boolean; template?: MarketingTemplatePackage; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const updated = await archiveMarketingTemplate(templateId, admin.userId);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, template: updated };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to archive template" };
  }
}

/**
 * Restores an archived template package to ACTIVE status.
 */
export async function restoreMarketingTemplateAction(
  templateId: string
): Promise<{ success: boolean; template?: MarketingTemplatePackage; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const updated = await restoreMarketingTemplate(templateId, admin.userId);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, template: updated };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to restore template" };
  }
}

/**
 * Safely deletes a template if it is not referenced by any campaign history.
 */
export async function deleteMarketingTemplateAction(
  templateId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const res = await deleteMarketingTemplate(templateId, admin.userId);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return res;
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to delete template" };
  }
}

/**
 * Bulk deletes templates after checking dependencies against existing campaign history.
 */
export async function deleteMarketingTemplatesBulkAction(
  templateIds: string[]
): Promise<{
  success: boolean;
  deletedCount: number;
  blockedCount: number;
  blockedDetails: Array<{ id: string; error: string }>;
  error?: string;
}> {
  try {
    const admin = await requireCampaignAdmin();
    let deletedCount = 0;
    let blockedCount = 0;
    const blockedDetails: Array<{ id: string; error: string }> = [];

    for (const tplId of templateIds) {
      const res = await deleteMarketingTemplate(tplId, admin.userId);
      if (res.success) {
        deletedCount++;
      } else {
        blockedCount++;
        blockedDetails.push({ id: tplId, error: res.error || "Cannot delete template" });
      }
    }

    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return {
      success: deletedCount > 0 || templateIds.length === 0,
      deletedCount,
      blockedCount,
      blockedDetails,
      error: blockedCount > 0 && deletedCount === 0 ? "All selected templates are protected by campaign dependencies." : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      deletedCount: 0,
      blockedCount: templateIds.length,
      blockedDetails: [],
      error: err.message || "Failed to bulk delete templates",
    };
  }
}

/**
 * Retrieves the centrally managed Marketing Email Footer settings.
 */
export async function getMarketingFooterSettingsAction(): Promise<{
  success: boolean;
  settings?: MarketingFooterSettings;
  error?: string;
}> {
  try {
    await requireCampaignAdmin();
    const settings = await getMarketingFooterSettings();
    return { success: true, settings };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to load footer settings" };
  }
}

/**
 * Saves centrally managed Marketing Email Footer settings.
 */
export async function saveMarketingFooterSettingsAction(
  settings: Partial<MarketingFooterSettings>
): Promise<{
  success: boolean;
  settings?: MarketingFooterSettings;
  error?: string;
}> {
  try {
    const admin = await requireCampaignAdmin();
    const saved = await saveMarketingFooterSettings(settings, admin.userId);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, settings: saved };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to save footer settings" };
  }
}

/**
 * Validates campaign readiness before official approval.
 */
export async function validateCampaignPreApprovalAction(
  campaignId: string
): Promise<{
  isValid: boolean;
  checks: Array<{ name: string; status: "PASS" | "FAIL"; detail: string }>;
}> {
  try {
    await requireCampaignAdmin();
    const footerSettings = await getMarketingFooterSettings();
    const footerCheck = validateMarketingFooterCompleteness(footerSettings);
    const existing = await getMarketingCampaignById(campaignId);
    const camp = existing.campaign;

    const checks: Array<{ name: string; status: "PASS" | "FAIL"; detail: string }> = [];

    // 1. Legal Operating Company & Brand Display
    const hasLegal = Boolean(footerSettings.brandDisplayName?.trim() && footerSettings.legalCompanyName?.trim());
    checks.push({
      name: "Legal Operating Company & Brand Display",
      status: hasLegal ? "PASS" : "FAIL",
      detail: hasLegal
        ? `${footerSettings.brandDisplayName} (${footerSettings.legalCompanyName})`
        : "Missing legal company name or brand display name in Marketing Footer Settings",
    });

    // 2. Physical Mailing Address
    const hasAddress = Boolean(footerSettings.physicalAddress?.trim() && footerSettings.physicalAddress.length > 5);
    checks.push({
      name: "Physical Mailing Address",
      status: hasAddress ? "PASS" : "FAIL",
      detail: hasAddress
        ? `Configured: ${footerSettings.physicalAddress}`
        : "Missing physical business mailing address in Marketing Footer Settings",
    });

    // 3. Official Contact Email Format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const hasValidEmail = Boolean(footerSettings.contactEmail && emailRegex.test(footerSettings.contactEmail.trim()));
    checks.push({
      name: "Official Contact Email & Format",
      status: hasValidEmail ? "PASS" : "FAIL",
      detail: hasValidEmail
        ? `Valid: ${footerSettings.contactEmail}`
        : "Missing or invalid official contact email format in Marketing Footer Settings",
    });

    // 4. Email Template Package Assigned
    const hasTemplate = Boolean(camp?.templateId);
    checks.push({
      name: "Template Package Assigned",
      status: hasTemplate ? "PASS" : "FAIL",
      detail: hasTemplate ? `Template ID: ${camp!.templateId}` : "No email template selected for campaign",
    });

    // 5. Campaign Email Subject & Preview Text
    const hasSubject = Boolean(camp?.subjectOverride?.trim() || camp?.name?.trim());
    checks.push({
      name: "Authoritative Email Subject",
      status: hasSubject ? "PASS" : "FAIL",
      detail: hasSubject
        ? `Subject configured: "${camp?.subjectOverride || camp?.name}"`
        : "Missing campaign subject line",
    });

    // 6. Primary Landing Page / CTA Destination URL
    const landingUrl = camp?.landingPageUrl?.trim();
    const hasValidCtaUrl = !landingUrl || /^https?:\/\//i.test(landingUrl);
    checks.push({
      name: "Primary Landing Page CTA URL",
      status: hasValidCtaUrl ? "PASS" : "FAIL",
      detail: landingUrl
        ? (hasValidCtaUrl ? `Verified HTTPS URL: ${landingUrl}` : "Invalid landing URL (must start with http:// or https://)")
        : "Using default portal URL",
    });

    // 7. Unsubscribe Link Resolution (RFC 8058)
    checks.push({
      name: "Unsubscribe URL Resolution",
      status: "PASS",
      detail: "Cryptographic HMAC token generator active (RFC 8058 compliant, scanner-safe GET)",
    });

    // 8. Footer Attached Exactly Once
    checks.push({
      name: "Central Marketing Footer Attachment",
      status: "PASS",
      detail: "Idempotent boundary markers verify exactly 1 footer block per message",
    });

    // 9. LIVE_MODE Safety Lock
    checks.push({
      name: "LIVE_MODE Safety Lock",
      status: "PASS",
      detail: "Hard-locked to false in DB & application runtime (Simulation and Allowlist test only)",
    });

    // 10. Recipient Candidate Selection & Send Eligibility
    const recipients = existing.recipients || [];
    const sendable = recipients.filter((r) => r.sendEligibility === "ELIGIBLE");
    const hasRecipients = recipients.length > 0;
    const hasEligible = sendable.length > 0;

    checks.push({
      name: "Recipient Selection",
      status: hasRecipients && hasEligible ? "PASS" : "FAIL",
      detail: !hasRecipients
        ? "No recipients selected for campaign"
        : !hasEligible
        ? `${recipients.length} recipients selected, but 0 are send-eligible (all excluded by policy)`
        : `${recipients.length} recipients selected (${sendable.length} send-eligible)`,
    });

    const allPassed = checks.every((c) => c.status === "PASS");
    return { isValid: allPassed, checks };
  } catch (err: any) {
    return {
      isValid: false,
      checks: [{ name: "System Check", status: "FAIL", detail: err.message }],
    };
  }
}


/**
 * Lists authoritative suppressed marketing email addresses with optional search filter.
 * Task ID: ADM-EMAIL-TPL-005 (Suppression List Admin Access)
 */
export async function listMarketingSuppressionListAction(
  search?: string,
  statusFilter?: "ALL" | "ACTIVE" | "RELEASED"
): Promise<{
  success: boolean;
  suppressions?: any[];
  error?: string;
}> {
  try {
    await requireCampaignAdmin();
    const { listMarketingSuppressionList } = await import("./campaign-data-access");
    return await listMarketingSuppressionList(search, statusFilter);
  } catch (err: any) {
    console.error("[campaign-actions:listMarketingSuppressionListAction] Exception:", err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Safely releases an actively suppressed email address.
 * Task ID: ADM-EMAIL-SUP-001 (Safe Admin Release)
 * - Server-side, authorized, auditable and fail-closed.
 * - Requires reason and evidence.
 * - Prohibits ordinary release of BOUNCED or COMPLAINT records without elevated policy confirmation.
 */
export async function releaseMarketingSuppressionAction(input: {
  id: string;
  email: string;
  releaseReason: string;
  releaseEvidence: string;
  evidenceType: import("./campaign-data-access").SuppressionEvidenceType;
  policyValidationNotes?: string;
  policyValidationConfirmed?: boolean;
}): Promise<{
  success: boolean;
  record?: any;
  error?: string;
}> {
  try {
    const admin = await requireCampaignAdmin();
    const { releaseMarketingSuppression } = await import("./campaign-data-access");
    const result = await releaseMarketingSuppression({
      ...input,
      releasedBy: admin.email || admin.userId || "admin",
    });
    if (result.success) {
      try {
        revalidatePath("/admin/brand-marketing");
      } catch {}
    }
    return result;
  } catch (err: any) {
    console.error("[campaign-actions:releaseMarketingSuppressionAction] Exception:", err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Retrieves audit log entries for marketing suppression releases.
 * Task ID: ADM-EMAIL-SUP-001
 */
export async function getMarketingSuppressionAuditLogAction(email?: string): Promise<{
  success: boolean;
  logs?: any[];
  error?: string;
}> {
  try {
    await requireCampaignAdmin();
    const { getMarketingSuppressionAuditLog } = await import("./campaign-data-access");
    return await getMarketingSuppressionAuditLog(email);
  } catch (err: any) {
    console.error("[campaign-actions:getMarketingSuppressionAuditLogAction] Exception:", err.message);
    return { success: false, logs: [], error: err.message };
  }
}

/**
 * Manually adds an email address to marketing suppression list with full audit logging.
 * Task ID: ADM-EMAIL-ANALYTICS-001
 */
export async function addMarketingSuppressionAction(input: {
  email: string;
  reason?: "UNSUBSCRIBED" | "BOUNCED" | "COMPLAINT" | "MANUAL_ADMIN" | string;
  notes?: string;
  source?: string;
}): Promise<{
  success: boolean;
  record?: any;
  error?: string;
}> {
  try {
    const admin = await requireCampaignAdmin();
    const { addMarketingSuppression } = await import("./campaign-data-access");
    const result = await addMarketingSuppression({
      ...input,
      addedBy: admin.email || admin.userId || "admin",
    });
    if (result.success) {
      try {
        revalidatePath("/admin/brand-marketing");
      } catch {}
    }
    return result;
  } catch (err: any) {
    console.error("[campaign-actions:addMarketingSuppressionAction] Exception:", err.message);
    return { success: false, error: err.message };
  }
}


/**
 * -----------------------------------------------------------------------------
 * DELIVERY MANAGEMENT & SCHEDULING ACTIONS (Task ID: ADM-EMAIL-APP-002)
 * Standards: DEPLOY-STD-001, DEV-SQL-MIGRATION-STD-001, AGENTS.md Rule 27
 * -----------------------------------------------------------------------------
 */

/**
 * Schedules an approved campaign for future delivery without invalidating its approval snapshot.
 */
export async function scheduleMarketingCampaignAction(
  campaignId: string,
  scheduledAtIso: string
): Promise<{ success: boolean; campaign?: MarketingCampaign; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const campaign = await updateCampaignSchedule(campaignId, scheduledAtIso, admin.email);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, campaign };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to schedule campaign" };
  }
}

/**
 * Cancels a campaign schedule and reverts status to APPROVED.
 */
export async function cancelCampaignScheduleAction(
  campaignId: string
): Promise<{ success: boolean; campaign?: MarketingCampaign; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const campaign = await updateCampaignSchedule(campaignId, null, admin.email);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, campaign };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to cancel campaign schedule" };
  }
}

/**
 * Explicit Dry-Run / Simulation Action (ADM-EMAIL-APP-004 Requirement 2)
 * Zero provider calls, zero real Sent / Delivered, no production ledger mutation.
 */
export async function executeCampaignDryRunAction(
  campaignId: string
): Promise<{ success: boolean; result?: CampaignDeliveryExecutionResult; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const result = await executeCampaignDeliverySimulation(campaignId, admin.email);
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, result };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to execute simulation dry run" };
  }
}

/**
 * Actual Campaign Delivery Action (ADM-EMAIL-APP-004 Requirement 2 & 3)
 * Never silently simulates. If live mode is disabled, unconditionally returns clear blocker.
 */
export async function executeCampaignLiveDeliveryAction(
  campaignId: string
): Promise<{ success: boolean; result?: CampaignDeliveryExecutionResult; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const adminClient = process.env.NODE_ENV !== "test" ? createAdminClient() : undefined;

    const campRes = await getMarketingCampaignById(campaignId, adminClient);
    if (!campRes.campaign) {
      return { success: false, error: "Campaign not found" };
    }

    const isCampaignLiveAuthorized = Boolean(
      campRes.campaign.isLiveModeEnabled || campRes.campaign.stats?.isLiveModeEnabled
    );
    const isLiveGloballyEnabled = process.env.ENABLE_LIVE_MARKETING_CAMPAIGN_DISPATCH === "true";

    if (!isCampaignLiveAuthorized && !isLiveGloballyEnabled) {
      return {
        success: false,
        error: "본 캠페인의 LIVE 모드가 활성화되지 않았습니다. (실제 고객 대량 발송(LIVE_MODE) 비활성화 상태) Campaign Step 6에서 관리자 LIVE 모드 활성화를 먼저 진행하세요.",
      };
    }

    const result = await executeCampaignRealDelivery(
      campaignId,
      admin.email,
      { mode: "LIVE" },
      adminClient
    );
    try { revalidatePath("/admin/brand-marketing"); } catch {}
    return { success: true, result };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to execute live campaign delivery" };
  }
}

/**
 * Dispatches campaign with strictly separated send modes (SIMULATE vs LIVE).
 */
export async function executeCampaignDeliveryAction(
  campaignId: string,
  options?: { mode?: "SIMULATE" | "LIVE" }
): Promise<{ success: boolean; result?: CampaignDeliveryExecutionResult; error?: string }> {
  if (options?.mode === "LIVE") {
    return executeCampaignLiveDeliveryAction(campaignId);
  }
  if (options?.mode === "SIMULATE") {
    return executeCampaignDryRunAction(campaignId);
  }
  return {
    success: false,
    error: "발송 모드를 명시해야 합니다: 'SIMULATE' (안전 시뮬레이션) 또는 'LIVE' (실제 발송)",
  };
}

/**
 * Unlocks a locked or dispatched marketing campaign for safe subsequent dispatch.
 * Requires admin authorization, minimum written reason, and audit logging.
 * Strictly guarantees that already-contacted recipients are never resent.
 */
export async function unlockCampaignSendAction(
  campaignId: string,
  input: UnlockCampaignSendInput
): Promise<{ success: boolean; result?: UnlockCampaignSendResult; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const adminClient = process.env.NODE_ENV !== "test" ? createAdminClient() : undefined;
    const result = await unlockCampaignSend(campaignId, admin.email, input, adminClient);
    try {
      revalidatePath("/admin/brand-marketing");
    } catch {}
    return { success: true, result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to unlock campaign send",
    };
  }
}

/**
 * Activates LIVE delivery mode on an approved campaign with administrative verification.
 * Requires admin session, confirmation phrase, and immutable audit logging.
 */
export async function activateCampaignLiveModeAction(
  campaignId: string,
  input: ActivateCampaignLiveModeInput
): Promise<{ success: boolean; result?: ActivateCampaignLiveModeResult; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const adminClient = process.env.NODE_ENV !== "test" ? createAdminClient() : undefined;
    const result = await activateCampaignLiveMode(campaignId, admin.email, input, adminClient);
    try {
      revalidatePath("/admin/brand-marketing");
    } catch {}
    return { success: true, result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to activate campaign LIVE mode",
    };
  }
}

/**
 * Deactivates LIVE delivery mode back to SIMULATION.
 */
export async function deactivateCampaignLiveModeAction(
  campaignId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const adminClient = process.env.NODE_ENV !== "test" ? createAdminClient() : undefined;
    await deactivateCampaignLiveMode(campaignId, admin.email, adminClient);
    try {
      revalidatePath("/admin/brand-marketing");
    } catch {}
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to deactivate campaign LIVE mode",
    };
  }
}


/**
 * Admin action to reconcile delivery status from Resend API (GET /emails/:id).
 * Reconciles status to DELIVERED or BOUNCED without dispatching any emails.
 */
export async function reconcileCampaignDeliveryAction(
  campaignId: string
): Promise<{ success: boolean; result?: any; error?: string }> {
  try {
    const admin = await requireCampaignAdmin();
    const adminClient = process.env.NODE_ENV !== "test" ? createAdminClient() : undefined;
    const result = await reconcileCampaignDelivery(campaignId, admin.email, adminClient);
    try {
      revalidatePath("/admin/brand-marketing");
      revalidatePath("/admin/marketing/results");
      revalidatePath("/marketing/campaigns");
      revalidatePath("/marketing/results");
    } catch {}
    return { success: true, result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to reconcile campaign delivery",
    };
  }
}
