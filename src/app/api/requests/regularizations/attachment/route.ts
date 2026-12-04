import { NextRequest, NextResponse } from "next/server";
import {
  getRegularizationAttachmentByRequestId,
  getRegularizationCallerContext,
  resolveRequestsAdminClient,
} from "@/features/requests/regularization-attachments";
import { loadZenXeaPolicyConfig } from "@/features/leave/policy-config";
import { canViewLeaveDocument } from "@/features/leave/role-permissions";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const admin = resolveRequestsAdminClient();
    const caller = await getRegularizationCallerContext(request, admin);
    if (!caller) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const requestId = searchParams.get("requestId")?.trim();
    if (!requestId) {
      return NextResponse.json({ error: "requestId query parameter is required" }, { status: 400 });
    }

    const { data: regRow } = await admin
      .from("regularization_requests")
      .select("id, employee_id, organization_id")
      .eq("id", requestId)
      .maybeSingle();

    const isReviewer = ["admin", "hr", "manager", "team_lead"].includes(caller.role);
    if (regRow) {
      const sameOrg =
        !regRow.organization_id || regRow.organization_id === caller.organizationId;
      let isDirectApprover = false;
      if (sameOrg && (caller.role === "manager" || caller.role === "team_lead")) {
        try {
          const { data: targetEmp } = await admin
            .from("employees")
            .select("manager_id, department_id")
            .eq("id", regRow.employee_id)
            .maybeSingle();
          if (targetEmp?.manager_id === caller.userId) {
            isDirectApprover = true;
          } else if (caller.role === "manager" && targetEmp?.department_id) {
            const { data: deptRow } = await admin
              .from("departments")
              .select("department_head_id")
              .eq("id", targetEmp.department_id)
              .maybeSingle();
            isDirectApprover = deptRow?.department_head_id === caller.userId;
          } else if (
            caller.role === "manager" &&
            !targetEmp?.manager_id &&
            !targetEmp?.department_id
          ) {
            isDirectApprover = true;
          } else if (caller.role === "team_lead") {
            const { data: teams } = await admin
              .from("teams")
              .select("id")
              .eq("team_lead_id", caller.userId);
            const ledIds = (teams || []).map((t: any) => t.id).filter(Boolean);
            if (ledIds.length > 0) {
              const { data: tm } = await admin
                .from("team_members")
                .select("employee_id")
                .in("team_id", ledIds)
                .eq("employee_id", regRow.employee_id)
                .maybeSingle();
              isDirectApprover = Boolean(tm?.employee_id);
            }
          }
        } catch {}
      }

      const policyConfig = await loadZenXeaPolicyConfig(
        admin,
        regRow.organization_id || caller.organizationId
      );
      const allowedByPolicy =
        sameOrg &&
        canViewLeaveDocument({
          viewerRole: caller.role,
          viewerId: caller.userId,
          targetEmployeeId: regRow.employee_id,
          isDirectApprover,
          config: policyConfig,
        });

      if (!allowedByPolicy) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    } else if (!isReviewer) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }

    const meta = await getRegularizationAttachmentByRequestId(admin, requestId);
    if (!meta) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }

    const safeFileName = (meta.document_name || "supporting-document").replace(/["\r\n]/g, "_");
    const contentType =
      meta.file_mime ||
      (safeFileName.toLowerCase().endsWith(".png") ? "image/png" : "application/pdf");

    if (meta.storage_bucket && meta.storage_path && admin.storage?.from) {
      try {
        const downloadRes = await admin.storage
          .from(meta.storage_bucket)
          .download(meta.storage_path);

        if (!downloadRes?.error && downloadRes?.data) {
          const arrayBuffer = await downloadRes.data.arrayBuffer();
          return new NextResponse(Buffer.from(arrayBuffer), {
            status: 200,
            headers: {
              "Content-Type": contentType,
              "Content-Disposition": `inline; filename="${safeFileName}"`,
              "Cache-Control": "private, max-age=300",
            },
          });
        }
      } catch {}

      try {
        const signedRes = await admin.storage
          .from(meta.storage_bucket)
          .createSignedUrl(meta.storage_path, 300);
        if (signedRes?.data?.signedUrl) {
          return NextResponse.redirect(signedRes.data.signedUrl);
        }
      } catch {}
    }

    if (meta.data_url_fallback && meta.data_url_fallback.startsWith("data:")) {
      const commaIdx = meta.data_url_fallback.indexOf(",");
      if (commaIdx > 0) {
        const headerPart = meta.data_url_fallback.slice(5, commaIdx);
        const mime = headerPart.split(";")[0] || contentType;
        const base64Body = meta.data_url_fallback.slice(commaIdx + 1);
        const bytes = Buffer.from(base64Body, "base64");
        return new NextResponse(bytes, {
          status: 200,
          headers: {
            "Content-Type": mime,
            "Content-Disposition": `inline; filename="${safeFileName}"`,
            "Cache-Control": "private, max-age=300",
          },
        });
      }
    }

    if (meta.document_url && /^https?:\/\//i.test(meta.document_url)) {
      return NextResponse.redirect(meta.document_url);
    }

    return NextResponse.json({ error: "Attachment binary is unavailable" }, { status: 404 });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load supporting document" },
      { status: 500 }
    );
  }
}
