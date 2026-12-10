import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/insights/admin-auth";
import { unstageFormData } from "@/lib/files/staged-upload";
import { uploadMarketingResourceDraftVersion } from "@/lib/brand-marketing/marketing-resources-service";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;

  try {
    const rawFd = await req.formData();
    const fd = await unstageFormData(rawFd);
    const file = fd.get("file");
    const versionLabel = fd.get("version_label");
    const changeNotes = fd.get("change_notes");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "업로드할 PDF 파일을 선택해 주세요." },
        { status: 400 }
      );
    }

    const buf = Buffer.from(await file.arrayBuffer());
    const res = await uploadMarketingResourceDraftVersion({
      resourceId: id,
      fileBuffer: buf,
      fileName: file.name,
      mimeType: file.type,
      versionLabel: typeof versionLabel === "string" ? versionLabel : null,
      changeNotes: typeof changeNotes === "string" ? changeNotes : null,
      actorId: auth.userId,
      actorEmail: auth.email,
    });

    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: res.status });
    }

    return NextResponse.json(
      { version: res.version, resource: res.resource },
      { status: 201 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "PDF 버전 업로드 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}
