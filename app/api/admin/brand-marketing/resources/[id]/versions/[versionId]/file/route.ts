import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdminApiSession } from "@/lib/insights/admin-auth";
import { BRAND_COMMS_STORAGE_BUCKET } from "@/lib/brand-comms/file-validation";
import { isValidMarketingResourceStoragePath } from "@/lib/brand-marketing/marketing-resources-types";
import { buildInlineOrAttachmentDisposition } from "@/lib/brand-marketing/marketing-resources-service";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string; versionId: string }> }
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  const { id, versionId } = await context.params;
  const dispositionParam = req.nextUrl.searchParams.get("disposition");
  const mode: "inline" | "attachment" =
    dispositionParam === "attachment" ? "attachment" : "inline";

  const db = createAdminClient();
  const { data: version, error } = await db
    .from("marketing_resource_versions")
    .select("*")
    .eq("id", versionId)
    .eq("resource_id", id)
    .maybeSingle();

  if (error || !version || !isValidMarketingResourceStoragePath(version.storage_path)) {
    return NextResponse.json(
      { error: "요청한 PDF 버전을 찾을 수 없습니다." },
      { status: 404 }
    );
  }

  const { data: blob, error: dlErr } = await db.storage
    .from(BRAND_COMMS_STORAGE_BUCKET)
    .download(version.storage_path);

  if (dlErr || !blob) {
    return NextResponse.json(
      { error: "스토리지에서 PDF 파일을 읽을 수 없습니다." },
      { status: 404 }
    );
  }

  const buf = Buffer.from(await blob.arrayBuffer());
  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(buf.byteLength),
      "Content-Disposition": buildInlineOrAttachmentDisposition(
        version.file_name || "document.pdf",
        mode
      ),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
