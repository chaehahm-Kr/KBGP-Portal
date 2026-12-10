import crypto from "crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { maskEmailAddress } from "@/lib/notifications/email";
import { getCanonicalMarketingBaseUrl } from "./marketing-url";

// Fallback in-memory suppression registry for fast lookup and local testing
export function addEmailToMemorySuppression(email: string): void {
  const normalized = email.toLowerCase().trim();
  if (normalized) {
    memorySuppressionList.add(normalized);
  }
}

export function clearMemorySuppression(): void {
  memorySuppressionList.clear();
}

const memorySuppressionList = new Set<string>();

/**
 * Removes an email address from the in-memory suppression cache upon safe release.
 */
export function removeEmailFromMemorySuppression(email: string): void {
  const normalized = email.toLowerCase().trim();
  if (normalized) {
    memorySuppressionList.delete(normalized);
  }
}

/**
 * Maximum lifetime for an unsubscribe token: 180 days (in milliseconds).
 */
export const MAX_UNSUBSCRIBE_TOKEN_AGE_MS = 180 * 24 * 60 * 60 * 1000;

/**
 * Masks an unsubscribe token for safe logging without exposing the complete signature.
 */
export function maskTokenForLogging(token: string): string {
  if (!token || typeof token !== "string") return "[empty-token]";
  if (token.length <= 12) return "tok_***";
  return `${token.slice(0, 8)}...${token.slice(-4)}`;
}

/**
 * Secret key used to sign opaque unsubscribe tokens.
 * Falls back to server environment variables or durable fallback.
 */
function getUnsubscribeSecret(): string {
  return (
    process.env.MARKETING_UNSUBSCRIBE_SECRET ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.AUTH_SECRET ||
    "ksn-marketing-unsub-secret-key-2026"
  );
}

export interface UnsubscribeTokenPayload {
  email: string;
  campaignId?: string | null;
  ts: number;
}

/**
 * Generates a tamper-proof, opaque unsubscribe token for an email recipient.
 */
export function generateUnsubscribeToken(email: string, campaignId?: string | null): string {
  const normalizedEmail = email.toLowerCase().trim();
  const payload: UnsubscribeTokenPayload = {
    email: normalizedEmail,
    campaignId: campaignId || null,
    ts: Date.now(),
  };

  const payloadString = JSON.stringify(payload);
  const encodedPayload = Buffer.from(payloadString, "utf8").toString("base64url");
  const hmac = crypto.createHmac("sha256", getUnsubscribeSecret());
  hmac.update(encodedPayload);
  const signature = hmac.digest("base64url");

  return `${encodedPayload}.${signature}`;
}

/**
 * Verifies an unsubscribe token and extracts its payload.
 */
export function verifyUnsubscribeToken(token: string): {
  valid: boolean;
  email?: string;
  campaignId?: string | null;
  expired?: boolean;
  error?: string;
} {
  if (!token || typeof token !== "string" || !token.includes(".")) {
    return { valid: false, error: "유효하지 않은 수신 거부 토큰 형식입니다. (Invalid token format)" };
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return { valid: false, error: "손상된 수신 거부 토큰입니다. (Malformed token segments)" };
  }

  const [encodedPayload, signature] = parts;

  // Verify HMAC signature with timing-safe comparison
  const hmac = crypto.createHmac("sha256", getUnsubscribeSecret());
  hmac.update(encodedPayload);
  const expectedSignature = hmac.digest("base64url");

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSignature);

  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, error: "수신 거부 토큰 서명 인증에 실패했습니다. (Signature verification failed)" };
  }

  try {
    const jsonStr = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const payload: UnsubscribeTokenPayload = JSON.parse(jsonStr);

    if (!payload.email || !payload.email.includes("@")) {
      return { valid: false, error: "토큰에 유효한 이메일 정보가 누락되었습니다. (Missing email)" };
    }

    // Check expiration (if timestamp is present and exceeds 180 days)
    if (typeof payload.ts === "number" && payload.ts > 0) {
      const ageMs = Date.now() - payload.ts;
      if (ageMs > MAX_UNSUBSCRIBE_TOKEN_AGE_MS) {
        return {
          valid: false,
          expired: true,
          error: "만료된 수신 거부 링크입니다. (Expired unsubscribe token)",
        };
      }
    }

    return {
      valid: true,
      email: payload.email.toLowerCase().trim(),
      campaignId: payload.campaignId || null,
    };
  } catch (err: any) {
    return { valid: false, error: "토큰 디코딩에 실패했습니다. (Failed to decode payload)" };
  }
}

/**
 * Resolves the absolute HTTPS unsubscribe URL for a recipient.
 * Strictly uses the centralized canonical marketing URL (never exposes internal Vercel domains).
 */
export function buildUnsubscribeUrl(email: string, campaignId?: string | null): string {
  const token = generateUnsubscribeToken(email, campaignId);
  const baseUrl = getCanonicalMarketingBaseUrl();
  return `${baseUrl}/unsubscribe?token=${encodeURIComponent(token)}`;
}

/**
 * Resolves the RFC 8058 One-Click Unsubscribe endpoint URL.
 */
export function buildOneClickUnsubscribeEndpoint(email: string, campaignId?: string | null): string {
  const token = generateUnsubscribeToken(email, campaignId);
  const baseUrl = getCanonicalMarketingBaseUrl();
  return `${baseUrl}/api/marketing/unsubscribe?token=${encodeURIComponent(token)}`;
}

/**
 * Records an email address into the authoritative marketing suppression list.
 * Safely handles new unsubscribes, duplicate attempts, and reactivations of previously released records.
 */
export async function recordEmailOptOut(
  email: string,
  reason: "UNSUBSCRIBED" | "BOUNCED" | "COMPLAINT" | "MANUAL_ADMIN" = "UNSUBSCRIBED",
  notes?: string,
  campaignId?: string | null,
  customClient?: any
): Promise<{ success: boolean; alreadySuppressed?: boolean; error?: string }> {
  const normalized = email.toLowerCase().trim();
  if (!normalized || !normalized.includes("@")) {
    return { success: false, error: "유효하지 않은 이메일 주소 형식입니다." };
  }

  // Update in-memory fallback registry immediately (Fail-Closed)
  memorySuppressionList.add(normalized);

  try {
    const admin = customClient || createAdminClient();
    const finalNotes = notes || (campaignId ? `Opt-out via unsubscribe link (Campaign: ${campaignId})` : "Direct recipient opt-out");
    const nowIso = new Date().toISOString();

    // Check if record already exists (could be in RELEASED or ACTIVE status)
    let existingRecord: any = null;
    try {
      const queryObj = admin.from("marketing_suppression_list");
      if (queryObj && typeof queryObj.select === "function") {
        const { data: existingData } = await queryObj
          .select("id, status, reason")
          .eq("email", normalized)
          .limit(1);
        if (existingData && existingData.length > 0) {
          existingRecord = existingData[0];
        }
      }
    } catch {
      // Continue to insert if select query fails or table lacks select
    }

    if (existingRecord) {
      // Reactivate record to ACTIVE, clearing previous release metadata
      const updateData: any = {
        reason,
        notes: finalNotes,
        suppressed_at: nowIso,
        status: "ACTIVE",
        released_at: null,
        released_by: null,
        release_reason: null,
        release_evidence: null,
        policy_validation_notes: null,
      };

      let updateRes = await admin
        .from("marketing_suppression_list")
        .update(updateData)
        .eq("id", existingRecord.id);

      if (updateRes && updateRes.error) {
        // Fallback without new columns if schema migration is pending
        if (updateRes.error.code === "42703" || updateRes.error.message?.includes("status")) {
          updateRes = await admin
            .from("marketing_suppression_list")
            .update({ reason, notes: finalNotes, suppressed_at: nowIso })
            .eq("id", existingRecord.id);
        }
      }

      if (updateRes && updateRes.error) {
        console.warn("[marketing:unsubscribe] DB update warning:", updateRes.error.message);
        return { success: false, error: updateRes.error.message };
      }

      // Record audit log entry (non-blocking if audit table doesn't exist yet)
      try {
        await admin.from("marketing_suppression_audit_log").insert({
          suppression_id: existingRecord.id,
          email: normalized,
          action: "REACTIVATE",
          previous_status: existingRecord.status || "UNKNOWN",
          new_status: "ACTIVE",
          suppression_reason: reason,
          release_reason: null,
          release_evidence: null,
          performed_by: "system:unsubscribe_flow",
          performed_at: nowIso,
        });
      } catch {
        // Non-blocking for pending migration
      }

      return { success: true, alreadySuppressed: existingRecord.status === "ACTIVE" };
    }

    // Insert new suppression record
    let insertRes = await admin.from("marketing_suppression_list").insert({
      email: normalized,
      reason,
      notes: finalNotes,
      suppressed_at: nowIso,
      created_by: "system:unsubscribe_flow",
      status: "ACTIVE",
    });

    if (insertRes && insertRes.error) {
      // If status column missing, fallback without status column
      if (insertRes.error.code === "42703" || insertRes.error.message?.includes("status")) {
        insertRes = await admin.from("marketing_suppression_list").insert({
          email: normalized,
          reason,
          notes: finalNotes,
          suppressed_at: nowIso,
          created_by: "system:unsubscribe_flow",
        });
      }
    }

    if (insertRes && insertRes.error) {
      // 23505 is PostgreSQL unique constraint violation
      if (insertRes.error.code === "23505" || insertRes.error.message.includes("unique") || insertRes.error.message.includes("already exists")) {
        return { success: true, alreadySuppressed: true };
      }
      console.warn("[marketing:unsubscribe] DB insert warning:", insertRes.error.message);
      return { success: false, error: insertRes.error.message };
    }

    // Try audit log insert
    try {
      await admin.from("marketing_suppression_audit_log").insert({
        email: normalized,
        action: "SUPPRESS",
        previous_status: null,
        new_status: "ACTIVE",
        suppression_reason: reason,
        performed_by: "system:unsubscribe_flow",
        performed_at: nowIso,
      });
    } catch {
      // Ignore if table not created yet
    }

    return { success: true, alreadySuppressed: false };
  } catch (err: any) {
    console.warn("[marketing:unsubscribe] Exception during DB insert:", err.message);
    return { success: false, error: err.message || "Database insert exception" };
  }
}

export interface SuppressionCheckResult {
  isSuppressed: boolean;
  status?: "ACTIVE" | "RELEASED" | string;
  reason?: "UNSUBSCRIBED" | "BOUNCED" | "COMPLAINT" | "MANUAL_ADMIN" | string;
  suppressedAt?: string;
  releasedAt?: string | null;
  isFailClosedError?: boolean;
  errorDetail?: string;
}

/**
 * Formats a raw suppression reason code into clear Korean text for user display.
 */
export function formatSuppressionReasonKorean(reason?: string): string {
  switch (reason?.toUpperCase()) {
    case "UNSUBSCRIBED":
      return "수신거부";
    case "BOUNCED":
      return "영구 반송";
    case "COMPLAINT":
      return "스팸 신고";
    case "MANUAL_ADMIN":
    case "MANUAL":
      return "관리자 수동 제외";
    case "SYSTEM_LOOKUP_FAILURE":
      return "수신 거부 조회 오류(Fail-Closed)";
    default:
      return "수신 제외 등록";
  }
}

/**
 * Universally checks suppression status with full metadata and strict Fail-Closed enforcement.
 * - ACTIVE: Suppressed (isSuppressed: true)
 * - RELEASED: Unsuppressed (isSuppressed: false)
 * - Error/Timeout/Exception: Treated as Suppressed (isSuppressed: true, isFailClosedError: true)
 */
export async function checkEmailSuppression(
  email: string,
  customClient?: any
): Promise<SuppressionCheckResult> {
  const normalized = email.toLowerCase().trim();
  if (!normalized) {
    return { isSuppressed: false };
  }

  // Fast check: in-memory suppression registry
  if (memorySuppressionList.has(normalized)) {
    return {
      isSuppressed: true,
      status: "ACTIVE",
      reason: "UNSUBSCRIBED",
    };
  }

  try {
    const admin = customClient || createAdminClient();
    let data: any[] | null = null;
    let queryError: any = null;

    const res = await admin
      .from("marketing_suppression_list")
      .select("id, status, reason, suppressed_at, released_at")
      .eq("email", normalized)
      .limit(1);

    if (res.error) {
      if (res.error.code === "42703" || res.error.message?.includes("status")) {
        const fallback = await admin
          .from("marketing_suppression_list")
          .select("id, reason, suppressed_at")
          .eq("email", normalized)
          .limit(1);
        data = fallback.data;
        queryError = fallback.error;
      } else {
        queryError = res.error;
      }
    } else {
      data = res.data;
    }

    if (queryError) {
      console.error("[marketing:suppression] DB query error, enforcing FAIL-CLOSED:", queryError.message);
      return {
        isSuppressed: true,
        status: "ACTIVE",
        reason: "SYSTEM_LOOKUP_FAILURE",
        isFailClosedError: true,
        errorDetail: queryError.message,
      };
    }

    if (data && data.length > 0) {
      const record = data[0];
      if (record.status === "RELEASED") {
        memorySuppressionList.delete(normalized);
        return {
          isSuppressed: false,
          status: "RELEASED",
          reason: record.reason,
          releasedAt: record.released_at,
        };
      }
      memorySuppressionList.add(normalized);
      return {
        isSuppressed: true,
        status: record.status || "ACTIVE",
        reason: record.reason || "UNSUBSCRIBED",
        suppressedAt: record.suppressed_at,
      };
    } else {
      memorySuppressionList.delete(normalized);
      return {
        isSuppressed: false,
      };
    }
  } catch (err: any) {
    console.error("[marketing:suppression] Exception querying DB, enforcing FAIL-CLOSED:", err.message);
    return {
      isSuppressed: true,
      status: "ACTIVE",
      reason: "SYSTEM_LOOKUP_FAILURE",
      isFailClosedError: true,
      errorDetail: err?.message || String(err),
    };
  }
}

/**
 * High-performance batch suppression lookup for large campaigns (e.g. 700+ recipients).
 * Reduces N individual database round-trips to a single .in() query while strictly
 * preserving FAIL-CLOSED security guarantees.
 */
export async function checkEmailsSuppressionBatch(
  emails: string[],
  customClient?: any
): Promise<Map<string, SuppressionCheckResult>> {
  const resultMap = new Map<string, SuppressionCheckResult>();
  const normalizedList = Array.from(new Set(emails.map((e) => e.toLowerCase().trim()).filter(Boolean)));

  if (normalizedList.length === 0) {
    return resultMap;
  }

  // 1. Check in-memory fast registry
  const remainingToCheck = [];
  for (const norm of normalizedList) {
    if (memorySuppressionList.has(norm)) {
      resultMap.set(norm, {
        isSuppressed: true,
        status: "ACTIVE",
        reason: "UNSUBSCRIBED",
      });
    } else {
      remainingToCheck.push(norm);
    }
  }

  if (remainingToCheck.length === 0) {
    return resultMap;
  }

  // 2. Query Supabase in safe URL-bounded chunks of 150 (prevents 414 URI Too Long on 750+ emails)
  const CHUNK_SIZE = 150;
  try {
    const admin = customClient || createAdminClient();

    for (let i = 0; i < remainingToCheck.length; i += CHUNK_SIZE) {
      const chunk = remainingToCheck.slice(i, i + CHUNK_SIZE);
      let data = null;
      let queryError = null;

      const queryBuilder = admin
        .from("marketing_suppression_list")
        .select("email, id, status, reason, suppressed_at, released_at");

      if (typeof queryBuilder?.in !== "function") {
        for (const email of chunk) {
          const single = await checkEmailSuppression(email, customClient);
          resultMap.set(email, single);
        }
        continue;
      }

      const res = await queryBuilder.in("email", chunk);

      if (res.error) {
        if (res.error.code === "42703" || res.error.message?.includes("status")) {
          const fallback = await admin
            .from("marketing_suppression_list")
            .select("email, id, reason, suppressed_at")
            .in("email", chunk);
          data = fallback.data;
          queryError = fallback.error;
        } else {
          queryError = res.error;
        }
      } else {
        data = res.data;
      }

      if (queryError) {
        console.error("[marketing:suppression] Batch DB query error, enforcing FAIL-CLOSED:", queryError.message);
        for (const email of chunk) {
          resultMap.set(email, {
            isSuppressed: true,
            status: "ACTIVE",
            reason: "SYSTEM_LOOKUP_FAILURE",
            isFailClosedError: true,
            errorDetail: queryError.message,
          });
        }
        continue;
      }

      const foundByEmail = new Map();
      (data || []).forEach((row: any) => {
        if (row.email) {
          foundByEmail.set(row.email.toLowerCase().trim(), row);
        }
      });

      for (const email of chunk) {
        const record = foundByEmail.get(email);
        if (record) {
          if (record.status === "RELEASED") {
            memorySuppressionList.delete(email);
            resultMap.set(email, {
              isSuppressed: false,
              status: "RELEASED",
              reason: record.reason,
              releasedAt: record.released_at,
            });
          } else {
            memorySuppressionList.add(email);
            resultMap.set(email, {
              isSuppressed: true,
              status: record.status || "ACTIVE",
              reason: record.reason || "UNSUBSCRIBED",
              suppressedAt: record.suppressed_at,
            });
          }
        } else {
          memorySuppressionList.delete(email);
          resultMap.set(email, {
            isSuppressed: false,
          });
        }
      }
    }
  } catch (err: any) {
    console.error("[marketing:suppression] Exception in batch DB query, enforcing FAIL-CLOSED:", err?.message || err);
    for (const email of remainingToCheck) {
      if (!resultMap.has(email)) {
        resultMap.set(email, {
          isSuppressed: true,
          status: "ACTIVE",
          reason: "SYSTEM_LOOKUP_FAILURE",
          isFailClosedError: true,
          errorDetail: err.message,
        });
      }
    }
  }

  return resultMap;
}

/**
 * Checks whether an email address is currently actively suppressed.
 * Respects safe release status: returns false if record status is RELEASED.
 * Universal Fail-Closed enforcement: returns true if database is unreachable or lookup fails.
 */
export async function isEmailSuppressed(email: string, customClient?: any): Promise<boolean> {
  const result = await checkEmailSuppression(email, customClient);
  return result.isSuppressed;
}

/**
 * Helper to mask an email for safe public presentation on the unsubscribe page.
 */
export { maskEmailAddress };
