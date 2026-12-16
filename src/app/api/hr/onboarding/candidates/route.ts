import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRouteCaller } from "@/features/auth/admin-guard";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { getSignedUrl } from "@/features/onboarding/storage";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

function maskSensitiveValue(value: unknown): string | null {
  if (!value) return null;
  const str = String(value).trim();
  if (!str) return null;
  if (str.length <= 4) return "*".repeat(str.length);
  return `${"*".repeat(str.length - 4)}${str.slice(-4)}`;
}

export async function GET(request: NextRequest) {
  const authResult = await verifyAdminRouteCaller(request, ["admin", "hr"]);
  if ("response" in authResult) {
    return authResult.response;
  }

  const orgId = authResult.context.organizationId;

  try {
    const [{ data: empList }, { data: orgMembers }] = await Promise.all([
      (supabaseAdmin.from("employees") as any)
        .select(`
          id,
          full_name,
          email,
          phone,
          emergency_contact,
          status,
          onboarding_completed,
          departments:department_id(name),
          job_titles:job_title_id(title_name)
        `)
        .eq("organization_id", orgId),
      (supabaseAdmin.from("organization_members") as any)
        .select("user_id, role")
        .eq("organization_id", orgId),
    ]);

    const roleMap = new Map<string, string>();
    for (const m of orgMembers || []) {
      if (m.user_id && m.role) {
        roleMap.set(m.user_id, (m.role || "").toLowerCase());
      }
    }

    const empMap = new Map<string, any>();
    for (const emp of empList || []) {
      empMap.set(emp.id, emp);
    }

    const orgUserIds = Array.from(
      new Set<string>([
        ...(empList || []).map((e: any) => e.id).filter(Boolean),
        ...(orgMembers || []).map((m: any) => m.user_id).filter(Boolean),
      ])
    );

    if (orgUserIds.length === 0) {
      return NextResponse.json({
        candidates: [],
        summary: { total: 0, pending: 0, under_review: 0, changes_requested: 0, approved: 0 },
      });
    }

    const isMissingColumnError = (err: any) =>
      Boolean(
        err &&
          (err.code === "PGRST204" ||
            err.code === "42703" ||
            /column .* does not exist|schema cache/i.test(String(err.message || "")))
      );

    let [profilesRes, docsRes] = await Promise.all([
      (supabaseAdmin as any)
        .from("onboarding_profiles")
        .select("*")
        .eq("organization_id", orgId)
        .in("user_id", orgUserIds)
        .order("created_at", { ascending: false }),
      (supabaseAdmin as any)
        .from("onboarding_documents")
        .select("*")
        .eq("organization_id", orgId)
        .in("user_id", orgUserIds)
        .order("uploaded_at", { ascending: true }),
    ]);

    if (isMissingColumnError(profilesRes.error)) {
      profilesRes = await (supabaseAdmin as any)
        .from("onboarding_profiles")
        .select("*")
        .in("user_id", orgUserIds)
        .order("created_at", { ascending: false });
    }

    if (isMissingColumnError(docsRes.error)) {
      docsRes = await (supabaseAdmin as any)
        .from("onboarding_documents")
        .select("*")
        .in("user_id", orgUserIds)
        .order("uploaded_at", { ascending: true });
    }

    const candidates = (Array.isArray(profilesRes.data) ? profilesRes.data : []).filter(
      (p: any) => !p?.organization_id || p.organization_id === orgId
    );
    const fetchErr = profilesRes.error;
    const allDocs = (Array.isArray(docsRes.data) ? docsRes.data : []).filter(
      (d: any) => !d?.organization_id || d.organization_id === orgId
    );

    if (fetchErr) {
      return NextResponse.json({ error: fetchErr.message }, { status: 500 });
    }

    const docsByUserId = new Map<string, any[]>();
    for (const doc of allDocs || []) {
      if (!docsByUserId.has(doc.user_id)) {
        docsByUserId.set(doc.user_id, []);
      }
      docsByUserId.get(doc.user_id)!.push(doc);
    }

    const existingCandidateUserIds = new Set((candidates || []).map((c: any) => c.user_id));
    for (const emp of empList || []) {
      const role = (roleMap.get(emp.id) || "").toLowerCase();
      if (role === "admin") {
        continue;
      }

      if (!existingCandidateUserIds.has(emp.id) && !emp.onboarding_completed) {
        (candidates as any[]).push({
          id: `profile-${emp.id}`,
          user_id: emp.id,
          full_name: emp.full_name,
          personal_email: emp.email,
          phone: emp.phone,
          status: "pending",
          onboarding_status: "PENDING",
          highest_qualification: "12th Standard",
          has_experience: false,
          created_at: new Date().toISOString(),
          submitted_at: null,
          education_details: {},
        });
      }
    }

    // Enhance each candidate record with documents, signed URLs, and progress metrics
    const enhancedCandidates = await Promise.all(
      (candidates || []).map(async (c: any) => {
        const emp = empMap.get(c.user_id);
        const rawDocs = docsByUserId.get(c.user_id) || [];
        const verifiedDocsMap = (c.education_details?.verified_docs) || {};

        // Filter qualification docs so ONLY the document matching the candidate's chosen highest qualification displays
        const candidateHighestQual = (c.highest_qualification || c.education_details?.highest_qualification || "12th Standard") as string;
        const qualMap: Record<string, string> = {
          "10th Standard": "cert_10th",
          "12th Standard": "cert_12th",
          "Diploma": "cert_diploma",
          "Undergraduate Degree": "cert_undergraduate",
          "Postgraduate Degree": "cert_postgraduate",
          "Doctorate / PhD": "cert_doctorate",
          "Other Certification": "cert_other",
        };
        const expectedQualDocType = qualMap[candidateHighestQual] || "cert_12th";
        const allQualDocTypes = new Set([
          "cert_10th",
          "cert_12th",
          "cert_diploma",
          "cert_undergraduate",
          "cert_postgraduate",
          "cert_doctorate",
          "cert_other",
        ]);

        const filteredRawDocs = rawDocs.filter((doc: any) => {
          if (allQualDocTypes.has(doc.doc_type)) {
            return doc.doc_type === expectedQualDocType;
          }
          return true;
        });

        // Resolve signed URLs for each doc
        const docsWithUrls = await Promise.all(
          filteredRawDocs.map(async (doc: any) => {
            let signedUrl = "";
            try {
              signedUrl = await getSignedUrl(doc.storage_path, 3600);
            } catch { }
            const docStatus = doc.document_status || verifiedDocsMap[doc.id]?.status || "pending";
            const docRejectionReason = doc.rejection_reason || verifiedDocsMap[doc.id]?.rejection_reason || null;
            return {
              id: doc.id,
              doc_type: doc.doc_type,
              document_name: doc.document_name || doc.doc_type.replace(/_/g, " "),
              file_name: doc.file_name,
              storage_path: doc.storage_path,
              file_size: Number(doc.file_size || 0),
              document_status: docStatus,
              rejection_reason: docRejectionReason,
              salary_month: doc.salary_month || null,
              salary_year: doc.salary_year || null,
              uploaded_at: doc.uploaded_at,
              signedUrl,
            };
          })
        );

        // Calculate progress percentage
        // Required docs: Photo + Resume + Highest Qual Cert + PAN + Aadhaar + Bank Proof (+ Experience Cert if experienced)
        let totalRequired = 6;
        if (c.has_experience) totalRequired += 1;
        const approvedCount = docsWithUrls.filter((d) => d.document_status === "approved").length;
        const uploadedCount = docsWithUrls.length;
        const completionPercentage = Math.min(100, Math.round((uploadedCount / totalRequired) * 100));

        const normalizedStatus = (c.status || "").toLowerCase();
        let rawStatus = (c.onboarding_status || c.status || "NOT_STARTED").toUpperCase();
        if (
          normalizedStatus === "approved" ||
          c.approved_at ||
          c.education_details?.approval_meta?.approved_at
        ) {
          rawStatus = "COMPLETED";
        } else if (normalizedStatus === "changes_requested" || normalizedStatus === "rejected") {
          rawStatus = "CORRECTION_REQUIRED";
        } else if (rawStatus === "DRAFT" || rawStatus === "NOT_STARTED") {
          rawStatus = "PENDING";
        }

        const edu = c.education_details || {};
        const empEmergency = emp?.emergency_contact || "";

        // Extract candidate emergency contact information with multiple fallbacks
        let parsedEmpName = "";
        let parsedEmpRel = "";
        let parsedEmpPhone = "";
        if (empEmergency) {
          const matchWithRel = empEmergency.match(/^(.*?)\s*\((.*?)\)\s*[•\-]\s*(.*?)$/);
          const matchWithDash = empEmergency.match(/^(.*?)\s*[•\-]\s*(.*?)$/);
          if (matchWithRel) {
            parsedEmpName = matchWithRel[1]?.trim() || "";
            parsedEmpRel = matchWithRel[2]?.trim() || "";
            parsedEmpPhone = matchWithRel[3]?.trim() || "";
          } else if (matchWithDash) {
            parsedEmpName = matchWithDash[1]?.trim() || "";
            parsedEmpPhone = matchWithDash[2]?.trim() || "";
          } else {
            parsedEmpName = empEmergency;
          }
        }

        const emergencyName =
          c.emergency_contact_name ||
          edu.emergency_contact_name ||
          edu.emergencyName ||
          parsedEmpName ||
          null;
        const emergencyRel =
          c.emergency_contact_relationship ||
          edu.emergency_contact_relationship ||
          edu.emergencyRelationship ||
          parsedEmpRel ||
          null;
        const emergencyPhone =
          c.emergency_contact_phone ||
          edu.emergency_contact_phone ||
          edu.emergencyPhone ||
          parsedEmpPhone ||
          null;

        return {
          id: c.id,
          user_id: c.user_id,
          full_name: c.full_name || emp?.full_name || "New Candidate",
          email: c.personal_email || emp?.email || "",
          employee_id: emp?.id ? `EMP-${emp.id.slice(0, 6).toUpperCase()}` : `EMP-${c.user_id.slice(0, 6).toUpperCase()}`,
          department: emp?.departments?.name || "General",
          designation: emp?.job_titles?.title_name || "Employee",
          candidate_role: (roleMap.get(c.user_id) || "employee").toLowerCase(),
          status: (c.status || "draft").toLowerCase(),
          onboarding_status: rawStatus,
          approval_email_sent_at: c.approval_email_sent_at || null,
          approved_at: c.approved_at || null,
          highest_qualification: c.highest_qualification || c.education_details?.highest_qualification || "12th Standard",
          has_experience: Boolean(c.has_experience),
          submission_date: c.submitted_at || c.created_at,
          completion_percentage: completionPercentage,
          documents: docsWithUrls,
          approved_docs_count: approvedCount,
          total_docs_count: uploadedCount,
          drive_folder_url:
            process.env.ONBOARDING_DRIVE_FOLDER_URL ||
            "https://drive.google.com/drive/folders/1lDOzwBbZa4FG1M3pRzQDj7cNt8RJ-mdZ?usp=sharing",
          storage_folder: c.storage_folder || null,
          personal_details: {
            dob: c.dob,
            gender: c.gender,
            phone: c.phone || emp?.phone,
            current_address: c.current_address,
            permanent_address: c.permanent_address,
            emergency_contact_name: emergencyName,
            emergency_contact_relationship: emergencyRel,
            emergency_contact_phone: emergencyPhone,
            blood_group: c.blood_group,
          },
          employment_details: {
            has_experience: c.has_experience,
            previous_company_name: c.previous_company_name,
            previous_designation: c.previous_designation,
            previous_start_date: c.previous_start_date,
            previous_end_date: c.previous_end_date,
            previous_hr_email: c.previous_hr_email,
            previous_hr_phone: c.previous_hr_phone,
            experience_explanation: c.experience_explanation,
          },
          bank_details: {
            bank_account_holder: c.bank_account_holder,
            bank_account_number: maskSensitiveValue(c.bank_account_number),
            bank_ifsc: maskSensitiveValue(c.bank_ifsc),
            bank_name: c.bank_name,
            bank_branch: c.bank_branch,
            uan_number: maskSensitiveValue(c.uan_number),
            pan_number: maskSensitiveValue(c.pan_number),
            aadhaar_number: maskSensitiveValue(c.aadhaar_number),
            has_bank_account: Boolean(c.bank_account_number),
            has_pan: Boolean(c.pan_number),
            has_aadhaar: Boolean(c.aadhaar_number),
          },
        };
      })
    );

    // Filter candidate list:
    // - All non-admin onboarding profiles in the caller's organization
    const candidateList = enhancedCandidates.filter((c) => {
      const memberRole = (roleMap.get(c.user_id) || c.candidate_role || "").toLowerCase();
      if (memberRole === "admin") {
        return false;
      }
      return true;
    });

    // Summary Metrics:
    const summary = {
      total: candidateList.length,
      pending: candidateList.filter(
        (c) =>
          ["draft", "pending", "submitted"].includes(c.status) ||
          ["DRAFT", "PENDING", "NOT_STARTED", "SUBMITTED"].includes(c.onboarding_status)
      ).length,
      under_review: candidateList.filter(
        (c) =>
          c.status !== "approved" &&
          !["VERIFIED", "COMPLETED"].includes(c.onboarding_status) &&
          (c.status === "submitted" ||
            c.onboarding_status === "UNDER_REVIEW" ||
            c.onboarding_status === "SUBMITTED" ||
            (c.documents && c.documents.some((d: any) => d.document_status === "pending")))
      ).length,
      correction_required: candidateList.filter(
        (c) =>
          c.status === "changes_requested" ||
          c.onboarding_status === "CORRECTION_REQUIRED" ||
          (c.documents && c.documents.some((d: any) => d.document_status === "rejected"))
      ).length,
      approved: candidateList.filter(
        (c) => c.status === "approved" || ["VERIFIED", "COMPLETED"].includes(c.onboarding_status)
      ).length,
      completed: candidateList.filter(
        (c) => c.status === "approved" || ["VERIFIED", "COMPLETED"].includes(c.onboarding_status)
      ).length,
    };

    return NextResponse.json(
      {
        candidates: candidateList,
        summary,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
          Pragma: "no-cache",
          Expires: "0",
        },
      }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to retrieve onboarding candidates." },
      { status: 500 }
    );
  }
}
