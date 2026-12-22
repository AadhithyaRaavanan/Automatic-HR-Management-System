import "@testing-library/jest-dom";
import React from "react";
import { NextRequest } from "next/server";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AttachmentDropzone } from "@/components/shared/attachment-dropzone";

const mockAuthState = {
  user: { id: "emp-1", email: "emp1@example.com" },
  organizationId: "org-1",
  role: "employee",
};

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: vi.fn(async () => ({ ...mockAuthState })),
}));

const mockInsertedRows: any[] = [];
const mockUploadCalls: any[] = [];
const mockAdminClient: any = {
  storage: {
    from: () => ({
      upload: async (path: string, buf: Buffer, opts: any) => {
        mockUploadCalls.push({ path, size: buf.length, contentType: opts.contentType });
        return { error: null };
      },
      createSignedUrl: async (path: string) => ({
        data: { signedUrl: `https://storage.local/signed/${encodeURIComponent(path)}` },
      }),
    }),
  },
  from: (table: string) => {
    if (table === "entity_attachments") {
      return {
        insert: (payload: any) => {
          const row = { id: `att-${mockInsertedRows.length + 1}`, created_at: "2026-12-21T00:00:00Z", ...payload };
          mockInsertedRows.push(row);
          return {
            select: () => ({
              maybeSingle: async () => ({ data: row, error: null }),
            }),
          };
        },
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({ data: mockInsertedRows, error: null }),
              }),
            }),
          }),
        }),
      };
    }
    return {};
  },
};

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockAdminClient,
  supabaseAdmin: mockAdminClient,
}));

describe("Reusable Attachments API & Dropzone", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInsertedRows.length = 0;
    mockUploadCalls.length = 0;
    mockAuthState.user = { id: "emp-1", email: "emp1@example.com" };
    mockAuthState.organizationId = "org-1";
    mockAuthState.role = "employee";
  });

  it("blocks uploading onboarding/certificate attachments for another employee when not HR/Admin", async () => {
    const { POST } = await import("@/app/api/attachments/route");
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const file = new File([pdfBytes], "cert.pdf", { type: "application/pdf" });
    const fd = new FormData();
    fd.append("file", file);
    fd.append("entityType", "employee_certificate");
    fd.append("entityId", "emp-other");

    const req = { formData: async () => fd } as any;
    const res = await POST(req);
    expect(res.status).toBe(403);
  });

  it("rejects invalid file magic bytes and stores valid PDF metadata as unverified", async () => {
    const { POST } = await import("@/app/api/attachments/route");

    // 1. Fake PDF (plain text bytes) -> 400
    const badBytes = new TextEncoder().encode("not a pdf");
    const badFile = Object.assign(new File([badBytes], "fake.pdf", { type: "application/pdf" }), {
      arrayBuffer: async () => badBytes.buffer,
    });
    const badRes = await POST({
      formData: async () => ({
        get: (k: string) =>
          k === "file"
            ? badFile
            : k === "entityType"
            ? "employee_certificate"
            : k === "entityId"
            ? "emp-1"
            : null,
      }),
    } as any);
    expect(badRes.status).toBe(400);

    // 2. Valid PDF -> uploads to storage and writes metadata with verification_status = unverified
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
    const pdfFile = Object.assign(new File([pdfBytes], "aws.pdf", { type: "application/pdf" }), {
      arrayBuffer: async () => pdfBytes.buffer,
    });
    const goodRes = await POST({
      formData: async () => ({
        get: (k: string) =>
          k === "file"
            ? pdfFile
            : k === "entityType"
            ? "employee_certificate"
            : k === "entityId"
            ? "emp-1"
            : k === "docType"
            ? "additional_cert"
            : null,
      }),
    } as any);
    const goodJson = await goodRes.json();
    expect(goodRes.status).toBe(200);
    expect(goodJson.success).toBe(true);
    expect(goodJson.verificationStatus).toBe("unverified");
    expect(mockUploadCalls).toHaveLength(1);
    expect(mockInsertedRows[0]).toMatchObject({
      organization_id: "org-1",
      entity_type: "employee_certificate",
      entity_id: "emp-1",
      file_name: "aws.pdf",
      mime_type: "application/pdf",
      storage_provider: "supabase_storage",
      verification_status: "unverified",
    });
  });

  it("AttachmentDropzone validates file types, emits onFileSelect, and displays verification badges", async () => {
    const onFileSelect = vi.fn();
    render(
      <AttachmentDropzone
        label="Upload Scan"
        onFileSelect={onFileSelect}
        existingAttachments={[
          {
            id: "att-1",
            file_name: "degree.pdf",
            file_size: 2048,
            file_url: "https://storage.local/degree.pdf",
            verification_status: "unverified",
          },
        ]}
      />
    );

    expect(screen.getByText("degree.pdf")).toBeInTheDocument();
    expect(screen.getByText("unverified")).toBeInTheDocument();

    const input = screen.getByTestId("attachment-dropzone-input") as HTMLInputElement;
    const invalidFile = new File(["hello"], "notes.txt", { type: "text/plain" });
    fireEvent.change(input, { target: { files: [invalidFile] } });
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/Unsupported file type/i);
    });
    expect(onFileSelect).not.toHaveBeenCalled();

    const validFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "scan.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(input, { target: { files: [validFile] } });
    await waitFor(() => {
      expect(onFileSelect).toHaveBeenCalledWith(validFile);
    });
  });
});
