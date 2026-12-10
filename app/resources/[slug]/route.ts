import { NextRequest, NextResponse } from "next/server";
import {
  buildInlineOrAttachmentDisposition,
  resolvePublicMarketingResourcePdf,
} from "@/lib/brand-marketing/marketing-resources-service";

export const dynamic = "force-dynamic";

function renderUnavailableHtml(titleKo: string, titleEn: string, status: number): string {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>K SELECT NETWORK — Resource Unavailable</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Apple SD Gothic Neo", sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 24px; }
    .card { max-width: 480px; width: 100%; background: #18181b; border: 1px solid #27272a; border-radius: 16px; padding: 32px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.4); }
    .badge { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #f59e0b; background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.3); padding: 4px 10px; border-radius: 999px; margin-bottom: 16px; }
    h1 { margin: 0 0 10px; font-size: 18px; line-height: 1.4; color: #ffffff; }
    p { margin: 0 0 18px; font-size: 13px; line-height: 1.6; color: #a1a1aa; }
    .brand { margin-top: 20px; padding-top: 16px; border-top: 1px solid #27272a; font-size: 12px; color: #71717a; }
    a { color: #38bdf8; text-decoration: none; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">HTTP ${status} · RESOURCE UNAVAILABLE</div>
    <h1>${titleKo}</h1>
    <p>${titleEn}</p>
    <div class="brand">
      K SELECT NETWORK · <a href="mailto:Contact@letusto.com">Contact@letusto.com</a>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Public unauthenticated PDF viewer/download endpoint:
 *   GET /resources/[slug]              -> Inline PDF view
 *   GET /resources/[slug]?download=1   -> Forced PDF download
 * Strictly serves ONLY `marketing_resources` with status='PUBLISHED' and is_public_approved=true.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const wantDownload = request.nextUrl.searchParams.get("download") === "1";
  const wantsJson = (request.headers.get("accept") || "").includes("application/json");

  const resolved = await resolvePublicMarketingResourcePdf(slug || "");
  if (!resolved.ok) {
    if (wantsJson) {
      return NextResponse.json(
        {
          error: resolved.messageEn,
          error_ko: resolved.messageKo,
          reason: resolved.reason,
        },
        {
          status: resolved.status,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    return new Response(
      renderUnavailableHtml(resolved.messageKo, resolved.messageEn, resolved.status),
      {
        status: resolved.status,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  return new Response(new Uint8Array(resolved.bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(resolved.bytes.byteLength),
      "Content-Disposition": buildInlineOrAttachmentDisposition(
        resolved.fileName,
        wantDownload ? "attachment" : "inline"
      ),
      ETag: `"${resolved.sha256}"`,
      "X-Content-Type-Options": "nosniff",
      "X-Resource-Version": resolved.versionLabel,
      "Cache-Control": "public, max-age=60, must-revalidate",
    },
  });
}
