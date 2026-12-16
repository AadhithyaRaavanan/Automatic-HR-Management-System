// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockRequireApprovedUser,
  mockStorageFrom,
  mockListBuckets,
  mockCreateBucket,
  mockDbFrom,
} = vi.hoisted(() => ({
  mockRequireApprovedUser: vi.fn(),
  mockStorageFrom: vi.fn(),
  mockListBuckets: vi.fn(),
  mockCreateBucket: vi.fn(),
  mockDbFrom: vi.fn(),
}));

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: (...args: any[]) => mockRequireApprovedUser(...args),
}));

vi.mock("@/features/auth/admin-guard", () => ({
  verifyAdminRouteCaller: vi.fn(),
}));

vi.mock("@/features/auth/tenant-context", () => ({
  verifyTargetEmployeeInOrg: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: {
    from: (...args: any[]) => mockDbFrom(...args),
    storage: {
      from: (...args: any[]) => mockStorageFrom(...args),
      listBuckets: (...args: any[]) => mockListBuckets(...args),
      createBucket: (...args: any[]) => mockCreateBucket(...args),
    },
  },
}));

import { POST } from "@/app/api/employees/[id]/documents/route";
import { ONBOARDING_DOCS_BUCKET } from "@/features/onboarding/storage";

function setupEmployeeDbMock() {
  const insertedDocs: any[] = [];
  mockDbFrom.mockImplementation((table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      ilike: () => chain,
      update: () => chain,
      insert: async (row: any) => {
        insertedDocs.push({ table, row });
        return { error: null };
      },
      maybeSingle: async () => {
        if (table === "employees") {
          return {
            data: {
              id: "424bd9da-5fd3-4c0b-8491-e942744fc7be",
              full_name: "KPI Tasks Test Employee",
              email: "kpi-tasks-employee@zenxea.com",
              organization_id: "org-1",
            },
            error: null,
          };
        }
        if (table === "onboarding_profiles") {
          return {
            data: { id: "onb-1", storage_folder: "EMP_424BD9DA_KPI", education_details: {} },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    };
    return chain;
  });
  return { insertedDocs };
}

function makePdfRequest(filename = "NOC.pdf", bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])) {
  const fd = new FormData();
  fd.append("file", new File([bytes], filename, { type: "application/pdf" }));
  fd.append("docType", "cert_aws_cp");
  fd.append("docLabel", "AWS Certified Cloud Practitioner");
  return new NextRequest("http://localhost:3000/api/employees/424bd9da-5fd3-4c0b-8491-e942744fc7be/documents", {
    method: "POST",
    body: fd,
  });
}

describe("POST /api/employees/[id]/documents storage bucket handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "admin-1" },
      role: "admin",
      organizationId: "org-1",
    });
  });

  it("uploads PDFs to canonical 'onboarding-docs' bucket (never 'onboarding-documents')", async () => {
    const { insertedDocs } = setupEmployeeDbMock();
    const mockUpload = vi.fn().mockResolvedValue({ error: null });
    mockStorageFrom.mockReturnValue({ upload: mockUpload });

    const res = await POST(makePdfRequest(), {
      params: { id: "424bd9da-5fd3-4c0b-8491-e942744fc7be" },
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(mockStorageFrom).toHaveBeenCalledWith(ONBOARDING_DOCS_BUCKET);
    expect(mockStorageFrom).not.toHaveBeenCalledWith("onboarding-documents");
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(insertedDocs).toHaveLength(1);
  });

  it("auto-provisions 'onboarding-docs' via createBucket and retries when storage initially returns Bucket not found", async () => {
    setupEmployeeDbMock();
    const mockUpload = vi
      .fn()
      .mockResolvedValueOnce({ error: { message: "Bucket not found" } })
      .mockResolvedValueOnce({ error: null });
    mockStorageFrom.mockReturnValue({ upload: mockUpload });
    mockListBuckets.mockResolvedValue({ data: [], error: null });
    mockCreateBucket.mockResolvedValue({ error: null });

    const res = await POST(makePdfRequest(), {
      params: { id: "424bd9da-5fd3-4c0b-8491-e942744fc7be" },
    });

    expect(res.status).toBe(200);
    expect(mockCreateBucket).toHaveBeenCalledWith(
      ONBOARDING_DOCS_BUCKET,
      expect.objectContaining({ public: false })
    );
    expect(mockUpload).toHaveBeenCalledTimes(2);
  });

  it("returns actionable 503 error instead of raw 'Bucket not found' if bucket provisioning fails", async () => {
    setupEmployeeDbMock();
    const mockUpload = vi.fn().mockResolvedValue({ error: { message: "Bucket not found" } });
    mockStorageFrom.mockReturnValue({ upload: mockUpload });
    mockListBuckets.mockResolvedValue({ data: [], error: null });
    mockCreateBucket.mockResolvedValue({ error: { message: "permission denied" } });

    const res = await POST(makePdfRequest(), {
      params: { id: "424bd9da-5fd3-4c0b-8491-e942744fc7be" },
    });
    const json = await res.json();

    expect(res.status).toBe(503);
    expect(json.error).toContain("onboarding-docs");
    expect(json.error).toContain("Supabase Storage");
  });

  it("rejects non-PDF/JPG/PNG files with 400", async () => {
    setupEmployeeDbMock();
    const res = await POST(makePdfRequest("bad.pdf", new Uint8Array([0x50, 0x4b, 0x03, 0x04])), {
      params: { id: "424bd9da-5fd3-4c0b-8491-e942744fc7be" },
    });
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toMatch(/unsupported file format/i);
  });
});
