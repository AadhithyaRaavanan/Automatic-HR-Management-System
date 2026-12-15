export interface OrgDepartment {
  id: string;
  name: string;
  code?: string | null;
  parent_department_id?: string | null;
  head?: { full_name?: string | null } | null;
}

export interface OrgTeam {
  id: string;
  name: string;
  department_id?: string | null;
  team_lead?: { full_name?: string | null } | null;
}

export interface OrgEmployee {
  id: string;
  full_name?: string | null;
  email?: string | null;
  status?: string | null;
  role?: string | null;
  department_id?: string | null;
  department?: string | null;
  department_name?: string | null;
  department_code?: string | null;
  designation?: string | null;
  job_title?: string | null;
  departments?: {
    id?: string | null;
    name?: string | null;
    code?: string | null;
    parent_department_id?: string | null;
  } | null;
  job_titles?: {
    id?: string | null;
    title_name?: string | null;
  } | null;
}

function normalizeKey(value: string | null | undefined): string {
  return String(value || "").trim().toLowerCase();
}

/**
 * Resolves the department ID an employee belongs to, matching by explicit
 * `department_id` / `departments.id` first and falling back to department
 * code or name links when an ID link is absent.
 */
export function resolveEmployeeDepartmentId(
  employee: OrgEmployee,
  departments: OrgDepartment[]
): string | null {
  const deptIds = new Set(departments.map((d) => d.id));

  if (employee.department_id && deptIds.has(employee.department_id)) {
    return employee.department_id;
  }
  if (employee.departments?.id && deptIds.has(employee.departments.id)) {
    return employee.departments.id;
  }

  const codeCandidates = [
    normalizeKey(employee.departments?.code),
    normalizeKey(employee.department_code),
  ].filter(Boolean);

  for (const code of codeCandidates) {
    const byCode = departments.find((d) => normalizeKey(d.code) === code);
    if (byCode) return byCode.id;
  }

  const nameCandidates = [
    normalizeKey(employee.departments?.name),
    normalizeKey(employee.department_name),
    normalizeKey(employee.department),
  ].filter(Boolean);

  for (const name of nameCandidates) {
    const byName = departments.find(
      (d) => normalizeKey(d.name) === name || normalizeKey(d.code) === name
    );
    if (byName) return byName.id;
  }

  return null;
}

export function getEmployeeDisplayRole(employee: OrgEmployee): string {
  const title =
    employee.job_titles?.title_name?.trim() ||
    employee.designation?.trim() ||
    employee.job_title?.trim();
  const role = employee.role?.trim();

  if (title && role && title.toLowerCase() !== role.toLowerCase()) {
    return `${title} · ${role}`;
  }
  return title || role || "Employee";
}

export interface OrganizationTreeData {
  topLevelDepts: OrgDepartment[];
  childDeptsByParent: Record<string, OrgDepartment[]>;
  teamsByDept: Record<string, OrgTeam[]>;
  employeesByDept: Record<string, OrgEmployee[]>;
  unassignedEmployees: OrgEmployee[];
}

export function buildOrganizationTreeData(
  departments: OrgDepartment[],
  teams: OrgTeam[],
  employees: OrgEmployee[]
): OrganizationTreeData {
  const topLevelDepts = departments.filter((d) => !d.parent_department_id);
  const childDeptsByParent: Record<string, OrgDepartment[]> = {};
  const teamsByDept: Record<string, OrgTeam[]> = {};
  const employeesByDept: Record<string, OrgEmployee[]> = {};
  const unassignedEmployees: OrgEmployee[] = [];

  for (const dept of departments) {
    employeesByDept[dept.id] = [];
    teamsByDept[dept.id] = [];
    if (dept.parent_department_id) {
      if (!childDeptsByParent[dept.parent_department_id]) {
        childDeptsByParent[dept.parent_department_id] = [];
      }
      childDeptsByParent[dept.parent_department_id].push(dept);
    }
  }

  for (const team of teams) {
    if (team.department_id && teamsByDept[team.department_id]) {
      teamsByDept[team.department_id].push(team);
    }
  }

  for (const emp of employees) {
    const matchedDeptId = resolveEmployeeDepartmentId(emp, departments);
    if (matchedDeptId && employeesByDept[matchedDeptId]) {
      employeesByDept[matchedDeptId].push(emp);
    } else {
      unassignedEmployees.push(emp);
    }
  }

  return {
    topLevelDepts,
    childDeptsByParent,
    teamsByDept,
    employeesByDept,
    unassignedEmployees,
  };
}
