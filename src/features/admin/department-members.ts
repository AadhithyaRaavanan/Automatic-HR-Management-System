import "server-only";

export interface ResilientFilter {
  column: string;
  value: unknown;
}

export function isMissingRelationError(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || "");
  return (
    err.code === "PGRST205" ||
    err.code === "42P01" ||
    /could not find the table|relation .* does not exist/i.test(msg)
  );
}

export function isMissingColumnError(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || "");
  return (
    err.code === "PGRST204" ||
    err.code === "42703" ||
    /column .* does not exist|could not find the .* column|schema cache/i.test(msg)
  );
}

export function extractMissingColumnName(err: any): string | null {
  const msg = String(err?.message || "");
  const pgrstMatch = msg.match(/Could not find the '([^']+)' column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];

  const pgMatch = msg.match(/column (?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"? (?:of relation "[^"]+" )?does not exist/i);
  if (pgMatch?.[1]) return pgMatch[1];

  return null;
}

/**
 * Runs an update via the Supabase Admin client and strips missing optional columns
 * (such as `updated_at` or `shift_start_time`) when PostgREST reports schema-cache errors,
 * without ever silently swallowing real database or constraint failures.
 */
export async function resilientUpdate(params: {
  adminClient: any;
  table: string;
  updates: Record<string, any>;
  filters: ResilientFilter[];
  allowMissingTable?: boolean;
}): Promise<{ error: any; missingTable?: boolean; strippedColumns: string[] }> {
  const { adminClient, table, updates, filters, allowMissingTable = false } = params;
  const payload: Record<string, any> = { ...updates };
  const activeFilters = [...filters];
  const strippedColumns: string[] = [];

  for (let attempt = 0; attempt <= Object.keys(updates).length + activeFilters.length + 1; attempt++) {
    if (Object.keys(payload).length === 0) {
      return { error: null, strippedColumns };
    }

    let query = adminClient.from(table).update(payload);
    for (const f of activeFilters) {
      query = query.eq(f.column, f.value);
    }

    const res = await query;
    const error = res?.error || null;
    if (!error) {
      return { error: null, strippedColumns };
    }

    if (isMissingRelationError(error)) {
      if (allowMissingTable) {
        return { error: null, missingTable: true, strippedColumns };
      }
      return { error, missingTable: true, strippedColumns };
    }

    if (isMissingColumnError(error)) {
      const colName = extractMissingColumnName(error);
      if (colName && colName in payload && colName !== "department_id") {
        delete payload[colName];
        strippedColumns.push(colName);
        continue;
      }
      if (colName === "organization_id") {
        const idx = activeFilters.findIndex((f) => f.column === "organization_id");
        if (idx !== -1) {
          activeFilters.splice(idx, 1);
          strippedColumns.push("filter:organization_id");
          continue;
        }
      }
      if (!colName && "updated_at" in payload) {
        delete payload.updated_at;
        strippedColumns.push("updated_at");
        continue;
      }
      if (allowMissingTable && colName === "department_id") {
        delete payload.department_id;
        strippedColumns.push("department_id");
        continue;
      }
    }

    return { error, strippedColumns };
  }

  return { error: null, strippedColumns };
}

/**
 * Clears `departments.department_head_id` on any department in the organization
 * where the given employee was previously assigned as Department Head and is
 * no longer assigned to that department.
 */
export async function clearStaleDepartmentHeadReferences(params: {
  adminClient: any;
  organizationId: string;
  employeeId: string;
  keepDepartmentId?: string | null;
  onlyDepartmentId?: string | null;
}): Promise<void> {
  const { adminClient, organizationId, employeeId, keepDepartmentId, onlyDepartmentId } = params;
  try {
    let query = adminClient
      .from("departments")
      .select("id, department_head_id")
      .eq("department_head_id", employeeId);

    if (organizationId) {
      query = query.eq("organization_id", organizationId);
    }
    if (onlyDepartmentId) {
      query = query.eq("id", onlyDepartmentId);
    }

    const { data: headedDepts, error } = await query;
    if (error || !Array.isArray(headedDepts)) return;

    for (const dept of headedDepts) {
      if (!dept?.id) continue;
      if (keepDepartmentId && dept.id === keepDepartmentId) continue;

      await resilientUpdate({
        adminClient,
        table: "departments",
        updates: {
          department_head_id: null,
          updated_at: new Date().toISOString(),
        },
        filters: [
          { column: "id", value: dept.id },
          ...(organizationId ? [{ column: "organization_id", value: organizationId }] : []),
        ],
      });
    }
  } catch {
    // Best-effort cleanup for legacy schemas
  }
}

/**
 * Authoritatively clears an employee's department assignment across `employees`,
 * `organization_members`, and `departments.department_head_id`.
 */
export async function updateMemberDepartmentAssignment(params: {
  adminClient: any;
  organizationId: string;
  employeeId: string;
  departmentId: string | null;
  onlyIfCurrentDepartmentId?: string | null;
}): Promise<{ ok: boolean; status: number; error?: string }> {
  const { adminClient, organizationId, employeeId, departmentId, onlyIfCurrentDepartmentId } = params;
  const nowIso = new Date().toISOString();
  const normalizedDeptId = departmentId || null;

  const empFilters: ResilientFilter[] = [{ column: "id", value: employeeId }];
  if (organizationId) {
    empFilters.push({ column: "organization_id", value: organizationId });
  }
  if (onlyIfCurrentDepartmentId && normalizedDeptId === null) {
    empFilters.push({ column: "department_id", value: onlyIfCurrentDepartmentId });
  }

  const empRes = await resilientUpdate({
    adminClient,
    table: "employees",
    updates: {
      department_id: normalizedDeptId,
      updated_at: nowIso,
    },
    filters: empFilters,
  });

  if (empRes.error) {
    return {
      ok: false,
      status: 500,
      error: `Failed to update employee department assignment: ${empRes.error.message}`,
    };
  }

  const memberFilters: ResilientFilter[] = [{ column: "user_id", value: employeeId }];
  if (organizationId) {
    memberFilters.push({ column: "organization_id", value: organizationId });
  }
  if (onlyIfCurrentDepartmentId && normalizedDeptId === null) {
    memberFilters.push({ column: "department_id", value: onlyIfCurrentDepartmentId });
  }

  const memRes = await resilientUpdate({
    adminClient,
    table: "organization_members",
    updates: {
      department_id: normalizedDeptId,
      updated_at: nowIso,
    },
    filters: memberFilters,
    allowMissingTable: true,
  });

  if (memRes.error) {
    return {
      ok: false,
      status: 500,
      error: `Failed to sync organization membership department: ${memRes.error.message}`,
    };
  }

  await clearStaleDepartmentHeadReferences({
    adminClient,
    organizationId,
    employeeId,
    keepDepartmentId: normalizedDeptId,
    onlyDepartmentId: normalizedDeptId === null ? onlyIfCurrentDepartmentId : undefined,
  });

  return { ok: true, status: 200 };
}
