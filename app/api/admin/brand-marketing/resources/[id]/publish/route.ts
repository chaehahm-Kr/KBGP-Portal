import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/insights/admin-auth";
import {
  publishMarketingResourceVersion,
  unpublishMarketingResource,
} from "@/lib/brand-marketing/marketing-resources-service";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const body = await req.json();
    const action = body?.action;

    if (action === "unpublish") {
      const res = await unpublishMarketingResource({
        resourceId: id,
        actorId: auth.userId,
        actorEmail: auth.email,
      });
      if (!res.ok) {
        return NextResponse.json({ error: res.error }, { status: res.status });
      }
      return NextResponse.json(res.data);
    }

    if (action === "publish" || action === "restore") {
      const versionId = typeof body?.version_id === "string" ? body.version_id.trim() : "";
      if (!versionId) {
        return NextResponse.json(
          { error: "게시할 PDF 버전을 선택해 주세요." },
          { status: 400 }
        );
      }
      const res = await publishMarketingResourceVersion({
        resourceId: id,
        versionId,
        isRestore: action === "restore",
        actorId: auth.userId,
        actorEmail: auth.email,
      });
      if (!res.ok) {
        return NextResponse.json({ error: res.error }, { status: res.status });
      }
      return NextResponse.json(res.data);
    }

    return NextResponse.json(
      { error: "유효하지 않은 action입니다. (publish | restore | unpublish)" },
      { status: 400 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "요청 처리 중 오류가 발생했습니다." },
      { status: 400 }
    );
  }
}
