"use client";

import * as React from "react";
import { Upload, FileText, X, ExternalLink, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AttachmentPreviewItem {
  id: string;
  file_name: string;
  file_size?: number;
  file_url?: string | null;
  verification_status?: "unverified" | "verified" | "rejected";
}

export interface AttachmentDropzoneProps {
  label?: string;
  helperText?: string;
  accept?: string;
  maxSizeBytes?: number;
  disabled?: boolean;
  uploading?: boolean;
  required?: boolean;
  file?: File | null;
  onFileSelect?: (file: File | null) => void | Promise<void>;
  existingAttachments?: AttachmentPreviewItem[];
  className?: string;
}

const DEFAULT_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp";
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isAllowedClientFile(file: File): boolean {
  const lower = (file.name || "").toLowerCase();
  const allowedExt =
    lower.endsWith(".pdf") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".png") ||
    lower.endsWith(".webp");
  const allowedMime =
    !file.type ||
    ["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(file.type.toLowerCase());
  return allowedExt || allowedMime;
}

export function AttachmentDropzone({
  label = "Attach Document or Image Scan",
  helperText = "Drag & drop or click to select PDF, JPG, or PNG (max 10 MB)",
  accept = DEFAULT_ACCEPT,
  maxSizeBytes = DEFAULT_MAX_BYTES,
  disabled = false,
  uploading = false,
  required = false,
  file = null,
  onFileSelect,
  existingAttachments = [],
  className,
}: AttachmentDropzoneProps) {
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = React.useState(false);
  const [localError, setLocalError] = React.useState<string | null>(null);

  const handleCandidateFile = async (candidate: File | null) => {
    if (!candidate) {
      setLocalError(null);
      await onFileSelect?.(null);
      return;
    }
    if (!isAllowedClientFile(candidate)) {
      setLocalError("Unsupported file type. Only PDF, JPG, PNG, and WEBP files are accepted.");
      return;
    }
    if (candidate.size > maxSizeBytes) {
      setLocalError(`File exceeds ${Math.round(maxSizeBytes / (1024 * 1024))}MB limit.`);
      return;
    }
    setLocalError(null);
    await onFileSelect?.(candidate);
  };

  return (
    <div className={cn("space-y-2", className)}>
      {label && (
        <label className="block text-xs font-semibold text-text-primary">
          {label}
          {required && <span className="text-status-danger ml-0.5">*</span>}
        </label>
      )}

      <div
        role="button"
        tabIndex={disabled || uploading ? -1 : 0}
        onClick={() => {
          if (!disabled && !uploading) inputRef.current?.click();
        }}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !disabled && !uploading) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled && !uploading) setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (disabled || uploading) return;
          const dropped = e.dataTransfer?.files?.[0] || null;
          void handleCandidateFile(dropped);
        }}
        className={cn(
          "rounded-xl border border-dashed p-4 text-center transition-colors cursor-pointer",
          dragActive
            ? "border-brand-purple bg-brand-purple/5"
            : "border-border-light bg-card-subtle hover:border-text-tertiary",
          (disabled || uploading) && "opacity-60 cursor-not-allowed"
        )}
      >
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          disabled={disabled || uploading}
          required={required && !file}
          data-testid="attachment-dropzone-input"
          className="sr-only"
          onChange={(e) => {
            const picked = e.target.files?.[0] || null;
            void handleCandidateFile(picked);
            e.currentTarget.value = "";
          }}
        />
        <div className="flex flex-col items-center gap-1.5">
          {uploading ? (
            <Loader2 className="w-5 h-5 animate-spin text-brand-purple" />
          ) : (
            <Upload className="w-5 h-5 text-text-secondary" />
          )}
          <p className="text-xs font-semibold text-text-primary">
            {uploading ? "Uploading attachment..." : "Choose a file or drag & drop here"}
          </p>
          <p className="text-[11px] text-text-tertiary">{helperText}</p>
        </div>
      </div>

      {localError && (
        <p className="text-[11px] font-medium text-status-danger" role="alert">
          {localError}
        </p>
      )}

      {file && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-card border border-border-light text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-brand-purple shrink-0" />
            <span className="truncate font-medium text-text-primary">{file.name}</span>
            <span className="text-[11px] text-text-tertiary shrink-0">
              {formatBytes(file.size)}
            </span>
          </div>
          <button
            type="button"
            aria-label="Remove selected file"
            disabled={uploading}
            onClick={() => void handleCandidateFile(null)}
            className="p-1 rounded hover:bg-card-subtle text-text-tertiary hover:text-text-primary"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {existingAttachments.length > 0 && (
        <div className="space-y-1.5 pt-1">
          {existingAttachments.map((att) => (
            <div
              key={att.id}
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-card border border-border-light text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-3.5 h-3.5 text-text-secondary shrink-0" />
                <span className="truncate font-mono text-text-primary">{att.file_name}</span>
                {att.file_size ? (
                  <span className="text-[10px] text-text-tertiary shrink-0">
                    {formatBytes(att.file_size)}
                  </span>
                ) : null}
                <span
                  className={cn(
                    "px-2 py-0.5 rounded-full text-[10px] font-semibold capitalize shrink-0",
                    att.verification_status === "verified"
                      ? "bg-status-success/15 text-status-success"
                      : att.verification_status === "rejected"
                      ? "bg-status-danger/15 text-status-danger"
                      : "bg-amber-500/15 text-amber-700"
                  )}
                >
                  {att.verification_status || "unverified"}
                </span>
              </div>
              {att.file_url && (
                <a
                  href={att.file_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-purple hover:underline shrink-0"
                >
                  <span>View</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
