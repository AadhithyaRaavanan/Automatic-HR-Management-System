import { NextRequest, NextResponse } from "next/server";
import {
  getRegularizationCallerContext,
  inspectRegularizationFileBuffer,
  resolveRequestsAdminClient,
  uploadRegularizationAttachmentToStorage,
} from "@/features/requests/regularization-attachments";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const admin = resolveRequestsAdminClient();
    const caller = await getRegularizationCallerContext(request, admin);
    if (!caller) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return NextResponse.json({ error: "No file was provided." }, { status: 400 });
    }

    const arrayBuffer =
      typeof (file as any).arrayBuffer === "function"
        ? await file.arrayBuffer()
        : await new Response(file as any).arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const check = inspectRegularizationFileBuffer(buffer, file.name, file.type);
    if (!check.valid) {
      return NextResponse.json({ error: check.error }, { status: 400 });
    }

    const uploaded = await uploadRegularizationAttachmentToStorage(admin, {
      userId: caller.userId,
      organizationId: caller.organizationId,
      fileName: check.safeFileName,
      buffer,
      mime: check.mime,
    });

    return NextResponse.json({
      success: true,
      documentName: file.name,
      documentUrl: uploaded.signedUrl,
      storageBucket: uploaded.storageBucket,
      storagePath: uploaded.storagePath,
      fileMime: check.mime,
      fileSize: buffer.length,
      dataUrlFallback: uploaded.dataUrlFallback,
      storageFallback: uploaded.storageFallback,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to process supporting document upload." },
      { status: 500 }
    );
  }
}
