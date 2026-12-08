import { z } from "zod";
import { RegularizationStatus } from "@/types/database.types";

export const REGULARIZATION_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export function validateRegularizationFileSelection(file: {
  name: string;
  type?: string;
  size: number;
}):
  | { valid: true; ext: "png" | "pdf"; mime: "image/png" | "application/pdf" }
  | { valid: false; error: string } {
  const lowerName = String(file?.name || "").trim().toLowerCase();
  const declaredMime = String(file?.type || "").trim().toLowerCase();

  const isPngExt = lowerName.endsWith(".png");
  const isPdfExt = lowerName.endsWith(".pdf");

  if (!isPngExt && !isPdfExt) {
    return {
      valid: false,
      error: "Only .png and .pdf files are supported for attendance correction attachments.",
    };
  }

  if (declaredMime) {
    if (isPngExt && declaredMime !== "image/png") {
      return {
        valid: false,
        error: "Invalid PNG file type. Please choose a valid .png image.",
      };
    }
    if (isPdfExt && declaredMime !== "application/pdf") {
      return {
        valid: false,
        error: "Invalid PDF file type. Please choose a valid .pdf document.",
      };
    }
  }

  if (!file.size || file.size <= 0) {
    return { valid: false, error: "Selected file is empty." };
  }

  if (file.size > REGULARIZATION_MAX_FILE_BYTES) {
    return {
      valid: false,
      error: "File exceeds the 5 MB size limit. Please choose a smaller .png or .pdf file.",
    };
  }

  return {
    valid: true,
    ext: isPngExt ? "png" : "pdf",
    mime: isPngExt ? "image/png" : "application/pdf",
  };
}

export function formatAttachmentBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const regularizationFormSchema = z
  .object({
    workDate: z
      .string()
      .min(10, "Valid date (YYYY-MM-DD) is required")
      .refine(
        (val) => {
          const today = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Kolkata",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date());
          return val <= today;
        },
        { message: "Regularization cannot be requested for a future date" }
      ),
    requestedInTime: z.string().min(4, "Check-in time is required (e.g. 09:00)"),
    requestedOutTime: z.string().min(4, "Check-out time is required (e.g. 17:30)"),
    reason: z
      .string()
      .min(10, "Reason must be at least 10 characters long")
      .max(500, "Reason cannot exceed 500 characters"),
    documentUrl: z.string().optional(),
    documentName: z.string().optional(),
  })
  .refine(
    (data) => {
      return data.requestedInTime < data.requestedOutTime;
    },
    {
      message: "Check-out time must be later than check-in time",
      path: ["requestedOutTime"],
    }
  );

export type RegularizationFormData = z.infer<typeof regularizationFormSchema>;

export interface RegularizationSubmitPayload extends RegularizationFormData {
  attachmentFile?: File | null;
  storageBucket?: string | null;
  storagePath?: string | null;
  fileMime?: string | null;
  fileSize?: number | null;
  dataUrlFallback?: string | null;
}

export interface RegularizationRequestItem {
  id: string;
  employee_id: string;
  employee_name?: string;
  work_date: string;
  requested_in: string;
  requested_out: string;
  reason: string;
  status: RegularizationStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  created_at: string;
  document_name?: string | null;
  document_url?: string | null;
  storage_bucket?: string | null;
  storage_path?: string | null;
  file_mime?: string | null;
  file_size?: number | null;
}
