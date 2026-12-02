// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockAdminClient, mockSupabaseGetUser } = vi.hoisted(() => ({
  mockAdminClient: {
    auth: { getUser: vi.fn() },
    from: vi.fn(),
    storage: {
      from: vi.fn(),
      createBucket: vi.fn(),
    },
  },
  mockSupabaseGetUser: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: (...args: any[]) => mockSupabaseGetUser(...args),
    },
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockAdminClient,
  supabaseAdmin: mockAdminClient,
}));

vi.mock("@/features/ems/teams-store", () => ({
  resolveUserOrganizationId: vi.fn().mockResolvedValue("org-1"),
}));

import { POST as UPLOAD_POST } from "@/app/api/requests/regularizations/upload/route";
import { GET as REG_GET, POST as REG_POST } from "@/app/api/requests/regularizations/route";
import { GET as ATTACHMENT_GET } from "@/app/api/requests/regularizations/attachment/route";

function setupMockRegularizationDb(options: {
  missingDocumentColumns?: boolean;
  storageUnavailable?: boolean;
  bucketInitiallyMissing?: boolean;
} = {}) {
  const requests: any[] = [];
  const auditLogs: any[] = [];
  const storageObjects = new Map<string, Buffer>();
  let seq = 1;
  let bucketCreated = !options.bucketInitiallyMissing;

  mockAdminClient.storage.createBucket.mockImplementation(async () => {
    if (options.storageUnavailable) {
      return { data: null, error: { message: "Storage service disabled" } };
    }
    bucketCreated = true;
    return { data: { name: "regularization-docs" }, error: null };
  });

  mockAdminClient.storage.from.mockImplementation((bucket: string) => ({
    upload: async (objectPath: string, buffer: Buffer) => {
      if (options.storageUnavailable) {
        return { data: null, error: { message: "Storage service unavailable" } };
      }
      if (bucket === "regularization-docs" && !bucketCreated) {
        return { data: null, error: { message: "Bucket not found" } };
      }
      storageObjects.set(`${bucket}/${objectPath}`, buffer);
      return { data: { path: objectPath }, error: null };
    },
    createSignedUrl: async (objectPath: string) => ({
      data: { signedUrl: `https://storage.local/${bucket}/${objectPath}` },
      error: null,
    }),
    download: async (objectPath: string) => {
      const buf = storageObjects.get(`${bucket}/${objectPath}`);
      if (!buf) return { data: null, error: { message: "Not found" } };
      return {
        data: { arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) },
        error: null,
      };
    },
  }));

  mockAdminClient.from.mockImplementation((table: string) => {
    const state: any = {
      filters: {},
      inFilters: {},
      action: "select",
      payload: null,
    };

    const matchRow = (row: any) => {
      for (const [k, v] of Object.entries(state.filters)) {
        if (row[k] !== v) return false;
      }
      for (const [k, vals] of Object.entries(state.inFilters)) {
        if (!Array.isArray(vals) || !vals.includes(row[k])) return false;
      }
      return true;
    };

    const run = async (mode: "single" | "maybeSingle" | "list") => {
      if (table === "organization_members") {
        const isReviewer = state.filters.user_id === "mgr-1";
        return {
          data: { role: isReviewer ? "manager" : "employee", organization_id: "org-1" },
          error: null,
        };
      }

      if (table === "employees") {
        const matched = [
          { id: "emp-1", full_name: "Riya Kumari" },
          { id: "mgr-1", full_name: "Manager User" },
        ].filter(matchRow);
        return mode === "list"
          ? { data: matched, error: null }
          : { data: matched[0] ?? null, error: null };
      }

      if (table === "regularization_requests") {
        if (state.action === "insert") {
          if (
            options.missingDocumentColumns &&
            ("document_name" in state.payload || "document_url" in state.payload)
          ) {
            const missingCol = "document_name" in state.payload ? "document_name" : "document_url";
            return {
              data: null,
              error: {
                code: "PGRST204",
                message: `Could not find the '${missingCol}' column of 'regularization_requests' in the schema cache`,
              },
            };
          }
          const created = {
            id: `reg-${seq++}`,
            created_at: new Date().toISOString(),
            reviewed_by: null,
            reviewed_at: null,
            review_note: null,
            ...state.payload,
          };
          requests.push(created);
          return { data: created, error: null };
        }

        const matched = requests.filter(matchRow);
        return mode === "list"
          ? { data: matched, error: null }
          : { data: matched[0] ?? null, error: null };
      }

      if (table === "audit_logs") {
        if (state.action === "insert") {
          const created = {
            id: `audit-${seq++}`,
            created_at: new Date().toISOString(),
            ...state.payload,
          };
          auditLogs.push(created);
          return { data: created, error: null };
        }

        const matched = auditLogs.filter(matchRow);
        return mode === "list"
          ? { data: matched, error: null }
          : { data: matched[0] ?? null, error: null };
      }

      return { data: null, error: null };
    };

    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        state.filters[col] = val;
        return chain;
      },
      in: (col: string, vals: any[]) => {
        state.inFilters[col] = vals;
        return chain;
      },
      order: () => chain,
      insert: (payload: any) => {
        state.action = "insert";
        state.payload = payload;
        return chain;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("list").then(resolve, reject),
    };
    return chain;
  });

  return { requests, auditLogs, storageObjects };
}

describe("Attendance correction attachment server API routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSupabaseGetUser.mockResolvedValue({
      data: {
        user: {
          id: "emp-1",
          app_metadata: { user_role: "employee" },
          user_metadata: { full_name: "Riya Kumari" },
        },
      },
    });
    mockAdminClient.auth.getUser.mockResolvedValue({
      data: {
        user: {
          id: "emp-1",
          app_metadata: { user_role: "employee" },
          user_metadata: { full_name: "Riya Kumari" },
        },
      },
    });
  });

  it("uploads PDF/PNG via server route, handles missing bucket + missing DB columns cleanly, and serves attachments to reviewers", async () => {
    const db = setupMockRegularizationDb({
      missingDocumentColumns: true,
      bucketInitiallyMissing: true,
      storageUnavailable: false,
    });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const file = new File([pngBytes], "proof.png", { type: "image/png" });
    const formData = new FormData();
    formData.append("file", file);

    const uploadReq = new NextRequest("http://localhost:3000/api/requests/regularizations/upload", {
      method: "POST",
      body: formData,
    });
    const uploadRes = await UPLOAD_POST(uploadReq);
    const uploadJson = await uploadRes.json();

    expect(uploadRes.status).toBe(200);
    expect(uploadJson.success).toBe(true);
    expect(uploadJson.storageBucket).toBe("regularization-docs");
    expect(uploadJson.storagePath).toContain("proof.png");

    // Submit regularization even when regularization_requests lacks document_name/document_url columns
    const regPostRes = await REG_POST(
      new NextRequest("http://localhost:3000/api/requests/regularizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workDate: "2026-12-02",
          requestedInTime: "09:00",
          requestedOutTime: "17:30",
          reason: "Doctor appointment in the morning with clinic slip",
          documentName: uploadJson.documentName,
          documentUrl: uploadJson.documentUrl,
          storageBucket: uploadJson.storageBucket,
          storagePath: uploadJson.storagePath,
          fileMime: uploadJson.fileMime,
          fileSize: uploadJson.fileSize,
        }),
      })
    );
    const regPostJson = await regPostRes.json();
    expect(regPostRes.status).toBe(201);
    expect(regPostJson.request.document_name).toBe("proof.png");
    expect(regPostJson.request.document_url).toBe(
      `/api/requests/regularizations/attachment?requestId=${regPostJson.request.id}`
    );
    expect(db.auditLogs).toHaveLength(1);

    // Switch caller to manager reviewer
    mockSupabaseGetUser.mockResolvedValue({
      data: {
        user: {
          id: "mgr-1",
          app_metadata: { user_role: "manager" },
        },
      },
    });

    const listRes = await REG_GET(
      new NextRequest("http://localhost:3000/api/requests/regularizations")
    );
    const listJson = await listRes.json();
    expect(listRes.status).toBe(200);
    expect(listJson.requests[0].document_name).toBe("proof.png");
    expect(listJson.requests[0].document_url).toBe(
      `/api/requests/regularizations/attachment?requestId=${regPostJson.request.id}`
    );

    const fileRes = await ATTACHMENT_GET(
      new NextRequest(
        `http://localhost:3000/api/requests/regularizations/attachment?requestId=${regPostJson.request.id}`
      )
    );
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get("Content-Type")).toBe("image/png");
  });

  it("falls back gracefully to inline data URL when Supabase Storage buckets are unavailable and rejects spoofed files", async () => {
    setupMockRegularizationDb({
      missingDocumentColumns: true,
      storageUnavailable: true,
    });

    // Reject spoofed file (txt masquerading as pdf)
    const spoofForm = new FormData();
    spoofForm.append("file", new File(["plain text"], "fake.pdf", { type: "application/pdf" }));
    const spoofRes = await UPLOAD_POST(
      new NextRequest("http://localhost:3000/api/requests/regularizations/upload", {
        method: "POST",
        body: spoofForm,
      })
    );
    expect(spoofRes.status).toBe(400);

    // Valid PDF when storage is down still succeeds via dataUrlFallback
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
    const validForm = new FormData();
    validForm.append("file", new File([pdfBytes], "medical_slip.pdf", { type: "application/pdf" }));
    const uploadRes = await UPLOAD_POST(
      new NextRequest("http://localhost:3000/api/requests/regularizations/upload", {
        method: "POST",
        body: validForm,
      })
    );
    const uploadJson = await uploadRes.json();
    expect(uploadRes.status).toBe(200);
    expect(uploadJson.storageFallback).toBe(true);
    expect(uploadJson.dataUrlFallback).toContain("data:application/pdf;base64,");
  });
});
