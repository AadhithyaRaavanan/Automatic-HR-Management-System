import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const { mockToastError, mockToastSuccess } = vi.hoisted(() => ({
  mockToastError: vi.fn(),
  mockToastSuccess: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: any[]) => mockToastError(...args),
    success: (...args: any[]) => mockToastSuccess(...args),
  },
}));

vi.mock("@/features/kpi/components/kpi-badge", () => ({
  KpiBadge: () => <span data-testid="kpi-badge" />,
}));

import { RequestModal } from "@/features/requests/components/request-modal";
import { RequestCard } from "@/features/requests/components/request-card";
import { validateRegularizationFileSelection } from "@/features/requests/types";

describe("Attendance correction .png / .pdf UI & validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("validates allowed .png and .pdf file types and size limits", () => {
    expect(
      validateRegularizationFileSelection({ name: "slip.pdf", type: "application/pdf", size: 1024 })
    ).toEqual({ valid: true, ext: "pdf", mime: "application/pdf" });

    expect(
      validateRegularizationFileSelection({ name: "proof.PNG", type: "image/png", size: 2048 })
    ).toEqual({ valid: true, ext: "png", mime: "image/png" });

    expect(
      validateRegularizationFileSelection({ name: "notes.txt", type: "text/plain", size: 100 }).valid
    ).toBe(false);

    expect(
      validateRegularizationFileSelection({
        name: "huge.pdf",
        type: "application/pdf",
        size: 6 * 1024 * 1024,
      }).valid
    ).toBe(false);
  });

  it("lets users pick and clear .png/.pdf files in RequestModal and renders reviewer links in RequestCard", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <RequestModal
        open={true}
        onOpenChange={vi.fn()}
        onSubmitRequest={onSubmit}
        initialDate="2026-12-01"
      />
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("max-h-[90vh]");
    expect(dialog.className).toContain("flex-col");

    const footer = screen.getByRole("button", { name: /Submit for Approval/i }).parentElement!;
    expect(footer.className).toContain("shrink-0");

    const fileInput = screen.getByLabelText("Attach supporting .png or .pdf document") as HTMLInputElement;
    expect(fileInput.getAttribute("accept")).toBe(".png,.pdf,image/png,application/pdf");

    const scrollBody = fileInput.closest("div.overflow-y-auto")!;
    expect(scrollBody).toBeTruthy();
    expect(scrollBody.className).toContain("flex-1");
    expect(scrollBody.className).toContain("min-h-0");

    // Reject unsupported extension
    const badFile = new File(["hello"], "notes.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    expect(mockToastError).toHaveBeenCalled();

    // Select valid PDF
    const pdfFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], "medical_slip.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });
    expect(screen.getByText("medical_slip.pdf")).toBeInTheDocument();

    // Clear removes chip & allows re-attaching PNG
    fireEvent.click(screen.getByLabelText("Remove attached file"));
    expect(screen.queryByText("medical_slip.pdf")).not.toBeInTheDocument();

    const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])], "client_email.png", {
      type: "image/png",
    });
    fireEvent.change(fileInput, { target: { files: [pngFile] } });

    const reasonInput = screen.getByPlaceholderText(/Wi-Fi disconnection/i);
    fireEvent.change(reasonInput, { target: { value: "Doctor appointment in morning before login" } });

    fireEvent.click(screen.getByRole("button", { name: /Submit for Approval/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].attachmentFile).toBe(pngFile);
    expect(onSubmit.mock.calls[0][0].documentName).toBe("client_email.png");

    // Verify reviewer card displays attached document link
    render(
      <RequestCard
        canReview={true}
        request={{
          id: "reg-1",
          employee_id: "emp-1",
          employee_name: "Riya Kumari",
          work_date: "2026-12-01",
          requested_in: "2026-12-01T09:00:00Z",
          requested_out: "2026-12-01T17:30:00Z",
          reason: "Doctor appointment in morning before login",
          status: "pending",
          reviewed_by: null,
          reviewed_at: null,
          review_note: null,
          created_at: "2026-12-02T05:00:00Z",
          document_name: "client_email.png",
          document_url: "/api/requests/regularizations/attachment?requestId=reg-1",
        }}
      />
    );
    const link = screen.getByRole("link", { name: /client_email\.png/i });
    expect(link).toHaveAttribute("href", "/api/requests/regularizations/attachment?requestId=reg-1");
  });
});
