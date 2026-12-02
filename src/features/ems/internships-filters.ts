export interface DepartmentOptionInput {
  id?: string;
  name?: string | null;
  code?: string | null;
}

export function getInternshipDepartmentName(intern: any): string {
  const depts = intern?.employee?.departments;
  if (!depts) return "General";
  if (Array.isArray(depts)) {
    return depts[0]?.name || "General";
  }
  return depts.name || "General";
}

export function getInternshipJobTitle(intern: any): string {
  return intern?.employee?.job_title || intern?.job_title || "Intern";
}

/**
 * Merges all active organization departments with any department names attached to intern records
 * so every organization department is selectable in the /ems/internships filter dropdown.
 */
export function buildInternshipDepartmentOptions(
  orgDepartments: DepartmentOptionInput[],
  internships: any[]
): string[] {
  const byLowerName = new Map<string, string>();

  for (const dept of orgDepartments || []) {
    const rawName = String(dept?.name || "").trim();
    const rawCode = String(dept?.code || "").trim().toUpperCase();
    if (!rawName) continue;
    if (rawName.toLowerCase() === "zen xea root" || rawCode === "ROOT") continue;
    const key = rawName.toLowerCase();
    if (!byLowerName.has(key)) {
      byLowerName.set(key, rawName);
    }
  }

  for (const intern of internships || []) {
    const name = String(getInternshipDepartmentName(intern) || "").trim();
    if (!name || name.toLowerCase() === "general") continue;
    const key = name.toLowerCase();
    if (!byLowerName.has(key)) {
      byLowerName.set(key, name);
    }
  }

  return Array.from(byLowerName.values()).sort((a, b) => a.localeCompare(b));
}

export function filterInternshipRecords(
  internships: any[],
  {
    search,
    selectedDept,
    mentorFilter,
  }: {
    search: string;
    selectedDept: string;
    mentorFilter: string;
  }
): any[] {
  const q = String(search || "").trim().toLowerCase();
  const normalizedSelectedDept = String(selectedDept || "all").trim().toLowerCase();

  return (internships || []).filter((intern) => {
    const name = intern?.employee?.full_name?.toLowerCase() || "";
    const email = intern?.employee?.email?.toLowerCase() || "";
    const empNum = intern?.employee?.employee_number?.toLowerCase() || "";
    const deptName = getInternshipDepartmentName(intern);
    const dept = deptName.toLowerCase();
    const title = getInternshipJobTitle(intern).toLowerCase();
    const mentor = intern?.mentor?.full_name?.toLowerCase() || "";

    const matchesSearch =
      !q ||
      name.includes(q) ||
      email.includes(q) ||
      empNum.includes(q) ||
      dept.includes(q) ||
      title.includes(q) ||
      mentor.includes(q);

    const matchesDept =
      normalizedSelectedDept === "all" || dept === normalizedSelectedDept;

    const matchesMentor =
      mentorFilter === "all" ||
      (mentorFilter === "assigned" && Boolean(intern?.mentor)) ||
      (mentorFilter === "unassigned" && !intern?.mentor);

    return matchesSearch && matchesDept && matchesMentor;
  });
}
