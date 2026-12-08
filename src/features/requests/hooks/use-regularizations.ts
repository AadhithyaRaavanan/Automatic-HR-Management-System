"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import {
  RegularizationRequestItem,
  RegularizationSubmitPayload,
} from "@/features/requests/types";
import { toast } from "sonner";
import { isDemoModeEnabled } from "@/lib/config/demo";
import {
  getStoredRegularizations,
  addStoredRegularization,
  updateStoredRegularization,
} from "@/lib/storage/demo-store";

async function buildRegularizationAuthHeaders(supabase: ReturnType<typeof createClient>) {
  const headers: Record<string, string> = {};
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session?.access_token) {
      headers.Authorization = `Bearer ${session.access_token}`;
    }
  } catch {}
  return headers;
}

export function useRegularizations() {
  const supabase = createClient();

  return useQuery<RegularizationRequestItem[]>({
    queryKey: ["regularizations"],
    queryFn: async () => {
      const stored = getStoredRegularizations();

      if (isDemoModeEnabled()) {
        return stored.map((row) => ({
          id: row.id,
          employee_id: row.employee_id,
          employee_name: row.employee_name,
          work_date: row.work_date,
          requested_in: row.requested_in,
          requested_out: row.requested_out,
          reason: row.reason,
          status: row.status,
          reviewed_by: row.reviewed_by || null,
          reviewed_at: row.reviewed_at || null,
          review_note: row.review_note || null,
          created_at: row.created_at,
          document_name: row.document_name || null,
          document_url: row.document_url || null,
        }));
      }

      try {
        const headers = await buildRegularizationAuthHeaders(supabase);
        const res = await fetch("/api/requests/regularizations", {
          cache: "no-store",
          headers,
        });
        if (res.ok) {
          const json = await res.json();
          if (Array.isArray(json?.requests)) {
            return json.requests;
          }
        }
      } catch {}

      const { data, error } = await supabase
        .from("regularization_requests")
        .select(`
          *,
          employees:employee_id (full_name)
        `)
        .order("created_at", { ascending: false });

      if (error) {
        throw error;
      }

      return (data || []).map((row: any) => ({
        id: row.id,
        employee_id: row.employee_id,
        employee_name: row.employees?.full_name || undefined,
        work_date: row.work_date,
        requested_in: row.requested_in,
        requested_out: row.requested_out,
        reason: row.reason,
        status: row.status,
        reviewed_by: row.reviewed_by,
        reviewed_at: row.reviewed_at,
        review_note: row.review_note,
        created_at: row.created_at,
        document_name: row.document_name || null,
        document_url: row.document_url || null,
      }));
    },
  });
}

export function useSubmitRegularization() {
  const queryClient = useQueryClient();
  const supabase = createClient();

  return useMutation({
    mutationFn: async (formData: RegularizationSubmitPayload) => {
      const authHeaders = await buildRegularizationAuthHeaders(supabase);
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user ?? (await supabase.auth.getUser()).data.user;

      const requestedInIso = `${formData.workDate}T${formData.requestedInTime}:00+05:30`;
      const requestedOutIso = `${formData.workDate}T${formData.requestedOutTime}:00+05:30`;

      let resolvedDocName = formData.documentName?.trim() || null;
      let resolvedDocUrl = formData.documentUrl?.trim() || null;
      let storageBucket: string | null = formData.storageBucket || null;
      let storagePath: string | null = formData.storagePath || null;
      let fileMime: string | null = formData.fileMime || null;
      let fileSize: number | null = typeof formData.fileSize === "number" ? formData.fileSize : null;
      let dataUrlFallback: string | null = formData.dataUrlFallback || null;

      if (formData.attachmentFile) {
        if (!resolvedDocName) {
          resolvedDocName = formData.attachmentFile.name;
        }

        if (!isDemoModeEnabled()) {
          const uploadForm = new FormData();
          uploadForm.append("file", formData.attachmentFile);

          const uploadRes = await fetch("/api/requests/regularizations/upload", {
            method: "POST",
            headers: authHeaders,
            body: uploadForm,
          });
          const uploadJson = await uploadRes.json().catch(() => ({}));
          if (!uploadRes.ok) {
            throw new Error(uploadJson?.error || "Failed to upload supporting document.");
          }

          resolvedDocName = formData.documentName?.trim() || uploadJson.documentName || resolvedDocName;
          resolvedDocUrl = uploadJson.documentUrl || resolvedDocUrl;
          storageBucket = uploadJson.storageBucket ?? null;
          storagePath = uploadJson.storagePath ?? null;
          fileMime = uploadJson.fileMime ?? formData.attachmentFile.type ?? null;
          fileSize =
            typeof uploadJson.fileSize === "number"
              ? uploadJson.fileSize
              : formData.attachmentFile.size;
          dataUrlFallback = uploadJson.dataUrlFallback ?? null;
        }
      }

      let currentRole = "employee";
      let currentName = "Employee";
      if (typeof window !== "undefined") {
        currentRole = localStorage.getItem("remotehr_cached_role") || "employee";
        currentName =
          localStorage.getItem("remotehr_cached_name") ||
          (currentRole === "employee" ? "James Sullivan" : "Active User");
      }

      if (!user && isDemoModeEnabled()) {
        return addStoredRegularization({
          employee_id: `emp-${currentRole}`,
          employee_name: currentName,
          work_date: formData.workDate,
          requested_in: requestedInIso,
          requested_out: requestedOutIso,
          reason: formData.reason,
          status: "pending",
          document_name: resolvedDocName,
          document_url: resolvedDocUrl,
        });
      }

      if (!isDemoModeEnabled()) {
        const res = await fetch("/api/requests/regularizations", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...authHeaders,
          },
          body: JSON.stringify({
            workDate: formData.workDate,
            requestedInTime: formData.requestedInTime,
            requestedOutTime: formData.requestedOutTime,
            reason: formData.reason,
            documentName: resolvedDocName,
            documentUrl: resolvedDocUrl,
            storageBucket,
            storagePath,
            fileMime,
            fileSize,
            dataUrlFallback,
          }),
        });

        const resJson = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(resJson?.error || "Failed to submit regularization request.");
        }
        return resJson.request;
      }

      return addStoredRegularization({
        employee_id: user?.id || `emp-${currentRole}`,
        employee_name: currentName,
        work_date: formData.workDate,
        requested_in: requestedInIso,
        requested_out: requestedOutIso,
        reason: formData.reason,
        status: "pending",
        document_name: resolvedDocName,
        document_url: resolvedDocUrl,
      });
    },
    onSuccess: (data: any, vars: any) => {
      toast.success("Regularization request submitted!");
      queryClient.invalidateQueries({ queryKey: ["regularizations"] });
      queryClient.invalidateQueries({ queryKey: ["attendance"] });

      fetch("/api/requests/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "submitted",
          requestId: data?.id,
          workDate: vars.workDate,
          reason: vars.reason,
        }),
      }).catch(() => {});
    },
  });
}

export function useApproveRegularization() {
  const queryClient = useQueryClient();
  const supabase = createClient();

  return useMutation({
    mutationFn: async ({
      requestId,
      reviewNote,
    }: {
      requestId: string;
      reviewNote: string;
    }) => {
      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${requestId}-approve-${Date.now()}`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      };
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}

      const res = await fetch("/api/requests/review", {
        method: "POST",
        cache: "no-store",
        headers,
        body: JSON.stringify({
          requestId,
          action: "approve",
          reviewNote,
          idempotencyKey,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to approve regularization request.");
      }

      updateStoredRegularization(requestId, {
        status: "approved",
        review_note: reviewNote,
        reviewed_at: new Date().toISOString(),
      });

      return data;
    },
    onSuccess: () => {
      toast.success("Request approved! Attendance day has been recalculated.");
      queryClient.invalidateQueries({ queryKey: ["regularizations"] });
      queryClient.invalidateQueries({ queryKey: ["attendance"] });
    },
    onError: (err: Error) => {
      toast.error(err.message || "Failed to approve request");
    },
  });
}

export function useRejectRegularization() {
  const queryClient = useQueryClient();
  const supabase = createClient();

  return useMutation({
    mutationFn: async ({
      requestId,
      reviewNote,
    }: {
      requestId: string;
      reviewNote: string;
    }) => {
      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${requestId}-reject-${Date.now()}`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      };
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}

      const res = await fetch("/api/requests/review", {
        method: "POST",
        cache: "no-store",
        headers,
        body: JSON.stringify({
          requestId,
          action: "reject",
          reviewNote,
          idempotencyKey,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to reject regularization request.");
      }

      updateStoredRegularization(requestId, {
        status: "rejected",
        review_note: reviewNote,
        reviewed_at: new Date().toISOString(),
      });

      return data;
    },
    onSuccess: () => {
      toast.info("Request rejected");
      queryClient.invalidateQueries({ queryKey: ["regularizations"] });
    },
    onError: (err: Error) => {
      toast.error(err.message || "Failed to reject request");
    },
  });
}
