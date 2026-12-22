import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockAuthState = {
  user: { id: "emp-1", email: "emp1@example.com" },
  organizationId: "org-1",
  role: "employee",
};

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: vi.fn(async () => ({ ...mockAuthState })),
}));

let mockTaskRow: any = null;
let mockMigrationPending = false;
const mockUploadedPaths: string[] = [];
const mockInsertedRows: any[] = [];

const mockAdminClient: any = {
  storage: {
    from: () => ({
      upload: async (path: string) => {
        mockUploadedPaths.push(path);
        return { error: null };
      },
      createSignedUrl: async (path: string) => ({
        data: { signedUrl: `https://storage.local/${encodeURIComponent(path)}` },
      }),
    }),
  },
  from: (table: string) => {
    if (table === "tasks") {
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: mockTaskRow, error: null }),
            }),
          }),
        }),
      };
    }
    if (table === "entity_attachments") {
      return {
        insert: (payload: any) => {
          if (mockMigrationPending) {
            return {
              select: () => ({
                maybeSingle: async () => ({
                  data: null,
                  error: { code: "42P01", message: 'relation "entity_attachments" does not exist' },
                }),
              }),
            };
          }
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
                order: async () =>
                  mockMigrationPending
                    ? { data: null, error: { code: "42P01", message: 'relation "entity_attachments" does not exist' } }
                    : { data: mockInsertedRows, error: null },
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

describe("Task Attachments API (task_attachment)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUploadedPaths.length = 0;
    mockInsertedRows.length = 0;
    mockMigrationPending = false;
    mockAuthState.user = { id: "emp-1", email: "emp1@example.com" };
    mockAuthState.organizationId = "org-1";
    mockAuthState.role = "employee";
    mockTaskRow = {
      id: "task-1",
      organization_id: "org-1",
      assignee_id: "emp-1",
      creator_id: "mgr-1",
    };
  });

  it("returns 404 when task is missing or belongs to another organization", async () => {
    mockTaskRow = null;
    const { GET } = await import("@/app/api/attachments/route");
    const res = await GET(
      new NextRequest("http://localhost:3000/api/attachments?entityType=task_attachment&entityId=task-other")
    );
    expect(res.status).toBe(404);
  });

  it("returns 403 when an unrelated employee accesses task_attachment", async () => {
    mockAuthState.user = { id: "emp-unrelated", email: "other@example.com" };
    const { GET } = await import("@/app/api/attachments/route");
    const res = await GET(
      new NextRequest("http://localhost:3000/api/attachments?entityType=task_attachment&entityId=task-1")
    );
    expect(res.status).toBe(403);
  });

  it("uploads task_attachment to <org>/tasks/<taskId>/... and records unverified metadata", async () => {
    const { POST, GET } = await import("@/app/api/attachments/route");
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const pdfFile = Object.assign(new File([pdfBytes], "spec.pdf", { type: "application/pdf" }), {
      arrayBuffer: async () => pdfBytes.buffer,
    });

    const postRes = await POST({
      formData: async () => ({
        get: (k: string) =>
          k === "file"
            ? pdfFile
            : k === "entityType"
            ? "task_attachment"
            : k === "entityId"
            ? "task-1"
            : null,
      }),
    } as any);
    const postJson = await postRes.json();
    expect(postRes.status).toBe(200);
    expect(postJson.success).toBe(true);
    expect(postJson.verificationStatus).toBe("unverified");
    expect(mockUploadedPaths[0]).toMatch(/^org-1\/tasks\/task-1\/\d+_spec\.pdf$/);
    expect(mockInsertedRows[0]).toMatchObject({
      organization_id: "org-1",
      entity_type: "task_attachment",
      entity_id: "task-1",
      verification_status: "unverified",
    });

    const getRes = await GET(
      new NextRequest("http://localhost:3000/api/attachments?entityType=task_attachment&entityId=task-1")
    );
    const getJson = await getRes.json();
    expect(getRes.status).toBe(200);
    expect(getJson.attachments).toHaveLength(1);
    expect(getJson.migrationPending).toBe(false);
  });

  it("handles missing entity_attachments table gracefully with migrationPending: true", async () => {
    mockMigrationPending = true;
    const { POST } = await import("@/app/api/attachments/route");
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const pdfFile = Object.assign(new File([pdfBytes], "notes.pdf", { type: "application/pdf" }), {
      arrayBuffer: async () => pdfBytes.buffer,
    });

    const postRes = await POST({
      formData: async () => ({
        get: (k: string) =>
          k === "file"
            ? pdfFile
            : k === "entityType"
            ? "task_attachment"
            : k === "entityId"
            ? "task-1"
            : null,
      }),
    } as any);
    const postJson = await postRes.json();
    expect(postRes.status).toBe(200);
    expect(postJson.migrationPending).toBe(true);
    expect(mockUploadedPaths).toHaveLength(1);
  });
});
