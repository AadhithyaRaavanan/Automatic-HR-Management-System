import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import {
  extractMissingColumnName,
  getRegularizationCallerContext,
  getRequestErrorText,
  isMissingTableError,
  listRegularizationAttachmentsMap,
  resolvePublicAttachmentHref,
  resolveRequestsAdminClient,
  saveRegularizationAttachmentMetadata,
} from "@/features/requests/regularization-attachments";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const admin = resolveRequestsAdminClient();
    const caller = await getRegularizationCallerContext(request, admin);
    if (!caller) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const isReviewer = ["admin", "hr", "manager"].includes(caller.role);

    const buildQuery = (withJoin: boolean, withOrgFilter: boolean) => {
      let query = admin
        .from("regularization_requests")
        .select(withJoin ? "*, employees:employee_id (full_name)" : "*");

      if (!isReviewer) {
        query = query.eq("employee_id", caller.userId);
      } else if (withOrgFilter && caller.organizationId) {
        query = query.eq("organization_id", caller.organizationId);
      }

      return query.order("created_at", { ascending: false });
    };

    let res = await buildQuery(true, true);
    if (res.error && extractMissingColumnName(res.error) === "organization_id") {
      res = await buildQuery(true, false);
    }
    if (res.error) {
      res = await buildQuery(false, false);
    }

    if (res.error) {
      return NextResponse.json({ error: getRequestErrorText(res.error).message }, { status: 500 });
    }

    const rows = Array.isArray(res.data) ? res.data : [];
    const reqIds = rows.map((r: any) => r.id).filter(Boolean);
    const attachmentMap = await listRegularizationAttachmentsMap(admin, reqIds);

    const missingNameEmpIds = Array.from(
      new Set(
        rows
          .filter((r: any) => !r.employees?.full_name && r.employee_id)
          .map((r: any) => r.employee_id)
      )
    );
    const empNameMap = new Map<string, string>();
    if (missingNameEmpIds.length > 0) {
      try {
        const { data: empRows } = await admin
          .from("employees")
          .select("id, full_name")
          .in("id", missingNameEmpIds);
        for (const e of empRows || []) {
          if (e?.id && e?.full_name) empNameMap.set(e.id, e.full_name);
        }
      } catch {}
    }

    const requests = rows.map((row: any) => {
      const meta = attachmentMap.get(row.id);
      const docName = row.document_name ?? meta?.document_name ?? null;
      const docHref =
        resolvePublicAttachmentHref(row.id, meta) ||
        row.document_url ||
        meta?.document_url ||
        null;

      return {
        id: row.id,
        employee_id: row.employee_id,
        employee_name: row.employees?.full_name || empNameMap.get(row.employee_id) || undefined,
        work_date: row.work_date,
        requested_in: row.requested_in,
        requested_out: row.requested_out,
        reason: row.reason,
        status: row.status,
        reviewed_by: row.reviewed_by,
        reviewed_at: row.reviewed_at,
        review_note: row.review_note,
        created_at: row.created_at,
        document_name: docName,
        document_url: docHref,
        storage_bucket: meta?.storage_bucket ?? null,
        storage_path: meta?.storage_path ?? null,
        file_mime: meta?.file_mime ?? null,
        file_size: meta?.file_size ?? null,
      };
    });

    return NextResponse.json({ requests });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load regularization requests" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = resolveRequestsAdminClient();
    const caller = await getRegularizationCallerContext(request, admin);
    if (!caller) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const {
      workDate,
      requestedInTime,
      requestedOutTime,
      reason,
      documentName,
      documentUrl,
      storageBucket,
      storagePath,
      fileMime,
      fileSize,
      dataUrlFallback,
    } = body || {};

    if (!workDate || !requestedInTime || !requestedOutTime || !reason) {
      return NextResponse.json(
        { error: "workDate, requestedInTime, requestedOutTime, and reason are required." },
        { status: 400 }
      );
    }

    if (String(reason).trim().length < 10) {
      return NextResponse.json(
        { error: "Reason must be at least 10 characters long." },
        { status: 400 }
      );
    }

    if (requestedInTime >= requestedOutTime) {
      return NextResponse.json(
        { error: "Check-out time must be later than check-in time." },
        { status: 400 }
      );
    }

    const { data: existing } = await admin
      .from("regularization_requests")
      .select("id")
      .eq("employee_id", caller.userId)
      .eq("work_date", workDate)
      .in("status", ["pending", "approved"])
      .maybeSingle();

    if (existing) {
      return NextResponse.json(
        { error: "A regularization request already exists for this date." },
        { status: 409 }
      );
    }

    const requestedInIso = `${workDate}T${requestedInTime}:00+05:30`;
    const requestedOutIso = `${workDate}T${requestedOutTime}:00+05:30`;
    const trimmedDocName = documentName ? String(documentName).trim() : null;
    const trimmedDocUrl = documentUrl ? String(documentUrl).trim() : null;

    let insertPayload: Record<string, unknown> = {
      employee_id: caller.userId,
      work_date: workDate,
      requested_in: requestedInIso,
      requested_out: requestedOutIso,
      reason: String(reason).trim(),
      status: "pending",
    };
    if (caller.organizationId) insertPayload.organization_id = caller.organizationId;
    if (trimmedDocName) insertPayload.document_name = trimmedDocName;
    if (trimmedDocUrl) insertPayload.document_url = trimmedDocUrl;

    let createdRow: any = null;
    let lastError: any = null;

    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await admin
        .from("regularization_requests")
        .insert(insertPayload)
        .select()
        .single();

      if (!res.error) {
        createdRow = res.data;
        lastError = null;
        break;
      }

      lastError = res.error;
      const missingCol = extractMissingColumnName(res.error);
      if (
        missingCol &&
        missingCol in insertPayload &&
        ["organization_id", "document_name", "document_url"].includes(missingCol)
      ) {
        const { [missingCol]: _omitted, ...rest } = insertPayload;
        insertPayload = rest;
        continue;
      }

      if (isMissingTableError(res.error)) {
        createdRow = {
          id: randomUUID(),
          employee_id: caller.userId,
          organization_id: caller.organizationId,
          work_date: workDate,
          requested_in: requestedInIso,
          requested_out: requestedOutIso,
          reason: String(reason).trim(),
          status: "pending",
          created_at: new Date().toISOString(),
        };
        lastError = null;
        break;
      }

      break;
    }

    if (lastError || !createdRow) {
      return NextResponse.json(
        { error: getRequestErrorText(lastError).message || "Failed to submit regularization request." },
        { status: 500 }
      );
    }

    await saveRegularizationAttachmentMetadata(admin, {
      requestId: createdRow.id,
      employeeId: caller.userId,
      organizationId: caller.organizationId,
      documentName: trimmedDocName,
      documentUrl: trimmedDocUrl,
      storageBucket: storageBucket || null,
      storagePath: storagePath || null,
      fileMime: fileMime || null,
      fileSize: typeof fileSize === "number" ? fileSize : null,
      dataUrlFallback: dataUrlFallback || null,
    });

    const publicHref = resolvePublicAttachmentHref(createdRow.id, {
      document_name: trimmedDocName,
      document_url: trimmedDocUrl,
      storage_bucket: storageBucket || null,
      storage_path: storagePath || null,
      data_url_fallback: dataUrlFallback || null,
    });

    return NextResponse.json(
      {
        success: true,
        request: {
          ...createdRow,
          document_name: trimmedDocName,
          document_url: publicHref || trimmedDocUrl || null,
          storage_bucket: storageBucket || null,
          storage_path: storagePath || null,
          file_mime: fileMime || null,
          file_size: typeof fileSize === "number" ? fileSize : null,
        },
      },
      { status: 201 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Invalid regularization submission." },
      { status: 400 }
    );
  }
}
