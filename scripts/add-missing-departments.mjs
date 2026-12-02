#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

export const STANDARD_DEPARTMENTS = [
  { name: "Human Resources", code: "HR" },
  { name: "Engineering", code: "ENG" },
  { name: "Tech", code: "TECH" },
  { name: "Quality Assurance", code: "QA" },
  { name: "Product & Design", code: "PD" },
  { name: "Marketing", code: "MKT" },
  { name: "Sales", code: "SALES" },
  { name: "Management", code: "MGMT" },
  { name: "Finance", code: "FIN" },
  { name: "Operations", code: "OPS" },
  { name: "Customer Support", code: "CS" },
];

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseEnvContent(content) {
  const result = {};
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) {
      result[key] = val;
    }
  }
  return result;
}

export function loadProjectEnv(projectRoot = process.cwd()) {
  const envFiles = [
    path.join(projectRoot, ".env.local"),
    path.join(projectRoot, ".env"),
  ];
  const mergedFromFiles = {};
  // Load .env first, then let .env.local take precedence over .env
  for (const filePath of [...envFiles].reverse()) {
    if (!fs.existsSync(filePath)) continue;
    const parsed = parseEnvContent(fs.readFileSync(filePath, "utf8"));
    Object.assign(mergedFromFiles, parsed);
  }
  for (const [key, val] of Object.entries(mergedFromFiles)) {
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

export function deriveDepartmentCode(name) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[^a-zA-Z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter(Boolean);
  if (cleaned.length === 0) return "DEPT";
  if (cleaned.length === 1) {
    return cleaned[0].toUpperCase().slice(0, 12);
  }
  return cleaned
    .map((word) => word[0])
    .join("")
    .toUpperCase()
    .slice(0, 12);
}

export function parseDepartmentSpecs(rawInput) {
  if (!rawInput) return [...STANDARD_DEPARTMENTS];
  const trimmed = String(rawInput).trim();
  if (!trimmed) return [...STANDARD_DEPARTMENTS];

  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new Error("--departments JSON must be an array of { name, code? } objects or strings.");
    }
    return parsed
      .map((item) => {
        if (typeof item === "string") {
          const name = item.trim();
          return name ? { name, code: deriveDepartmentCode(name) } : null;
        }
        if (item && typeof item === "object" && typeof item.name === "string" && item.name.trim()) {
          const name = item.name.trim();
          const code =
            typeof item.code === "string" && item.code.trim()
              ? item.code.trim().toUpperCase()
              : deriveDepartmentCode(name);
          return { name, code };
        }
        return null;
      })
      .filter(Boolean);
  }

  return trimmed
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const colonIdx = entry.indexOf(":");
      if (colonIdx === -1) {
        return { name: entry, code: deriveDepartmentCode(entry) };
      }
      const name = entry.slice(0, colonIdx).trim();
      const code = entry.slice(colonIdx + 1).trim().toUpperCase() || deriveDepartmentCode(name);
      return name ? { name, code } : null;
    })
    .filter(Boolean);
}

export function parseCliArgs(argv) {
  let organizationId = "";
  let departmentsRaw = "";
  let dryRun = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--org-id" || arg === "--organization-id") {
      organizationId = argv[++i] || "";
    } else if (arg.startsWith("--org-id=")) {
      organizationId = arg.slice("--org-id=".length);
    } else if (arg.startsWith("--organization-id=")) {
      organizationId = arg.slice("--organization-id=".length);
    } else if (arg === "--departments") {
      departmentsRaw = argv[++i] || "";
    } else if (arg.startsWith("--departments=")) {
      departmentsRaw = arg.slice("--departments=".length);
    } else if (!arg.startsWith("-") && !organizationId) {
      organizationId = arg;
    }
  }

  return {
    organizationId: organizationId.trim(),
    departments: parseDepartmentSpecs(departmentsRaw),
    dryRun,
    help,
  };
}

function getErrorInfo(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  const message = [error?.message, error?.details, error?.hint]
    .filter((p) => typeof p === "string" && p.length > 0)
    .join(" ");
  return { code, message };
}

function extractMissingColumnName(error) {
  const { code, message } = getErrorInfo(error);
  const isMissingCol =
    code === "PGRST204" ||
    code === "42703" ||
    /could not find the ['"]?([a-zA-Z0-9_]+)['"]? column|column ['"]?([a-zA-Z0-9_]+)['"]? (?:of relation .* )?does not exist/i.test(
      message
    );
  if (!isMissingCol) return null;
  const match = message.match(
    /(?:could not find the ['"]?([a-zA-Z0-9_]+)['"]? column|column ['"]?(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)['"]?)/i
  );
  return (match?.[1] || match?.[2] || "").trim() || null;
}

function isDuplicateError(error) {
  const { code, message } = getErrorInfo(error);
  return code === "23505" || /duplicate key|unique constraint|already exists/i.test(message);
}

export function createAdminSupabaseClient(supabaseUrl, serviceKey) {
  if (!supabaseUrl || supabaseUrl.includes("placeholder") || supabaseUrl.includes("dummy")) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is missing or invalid in environment / .env.local.");
  }
  if (
    !serviceKey ||
    serviceKey.includes("placeholder") ||
    serviceKey.includes("dummy") ||
    serviceKey.startsWith("sb_publishable_")
  ) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is missing or invalid in environment / .env.local.");
  }

  return createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (input, init) => {
        const urlStr =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined)
        );
        if (
          serviceKey.startsWith("sb_secret_") &&
          (urlStr.includes("/rest/v1") || urlStr.includes("/storage/v1"))
        ) {
          headers.set("apikey", serviceKey);
          const authVal = headers.get("Authorization");
          if (!authVal || authVal === `Bearer ${serviceKey}`) {
            headers.delete("Authorization");
          }
        }
        return fetch(input, { ...init, headers });
      },
    },
  });
}

async function insertDepartmentGracefully(supabase, payload) {
  let candidate = { ...payload };
  const optionalCols = new Set(["parent_department_id", "department_head_id", "code"]);

  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await supabase
      .from("departments")
      .insert(candidate)
      .select("id, name, code, organization_id")
      .single();

    if (!error) {
      return { department: data, duplicate: false, error: null };
    }
    if (isDuplicateError(error)) {
      return { department: null, duplicate: true, error: null };
    }

    const missingCol = extractMissingColumnName(error);
    if (missingCol && optionalCols.has(missingCol) && missingCol in candidate) {
      delete candidate[missingCol];
      continue;
    }

    // Also try select("id, name") if select("... code ...") itself failed on missing code column
    if (missingCol === "code" && !("code" in candidate)) {
      const retryMinimal = await supabase
        .from("departments")
        .insert(candidate)
        .select("id, name, organization_id")
        .single();
      if (!retryMinimal.error) {
        return { department: retryMinimal.data, duplicate: false, error: null };
      }
      if (isDuplicateError(retryMinimal.error)) {
        return { department: null, duplicate: true, error: null };
      }
      return { department: null, duplicate: false, error: getErrorInfo(retryMinimal.error).message };
    }

    return { department: null, duplicate: false, error: getErrorInfo(error).message };
  }

  return { department: null, duplicate: false, error: "Exhausted schema fallback retries" };
}

/**
 * Idempotently inserts missing departments for an explicit organization_id.
 */
export async function ensureMissingDepartments(
  supabase,
  { organizationId, departments = STANDARD_DEPARTMENTS, dryRun = false }
) {
  if (!organizationId || !UUID_REGEX.test(organizationId)) {
    throw new Error(
      `Invalid or missing organization_id ("${organizationId || ""}"). A valid UUID is required.`
    );
  }

  const { data: orgRow, error: orgErr } = await supabase
    .from("organizations")
    .select("id, name")
    .eq("id", organizationId)
    .maybeSingle();

  if (orgErr) {
    throw new Error(`Failed to verify organization ${organizationId}: ${getErrorInfo(orgErr).message}`);
  }
  if (!orgRow) {
    throw new Error(`Organization not found for id: ${organizationId}`);
  }

  let existingRes = await supabase
    .from("departments")
    .select("id, name, code")
    .eq("organization_id", organizationId);

  if (existingRes.error && extractMissingColumnName(existingRes.error) === "code") {
    existingRes = await supabase
      .from("departments")
      .select("id, name")
      .eq("organization_id", organizationId);
  }

  if (existingRes.error) {
    throw new Error(
      `Failed to fetch existing departments for ${organizationId}: ${getErrorInfo(existingRes.error).message}`
    );
  }

  const existingRows = Array.isArray(existingRes.data) ? existingRes.data : [];
  const existingNames = new Set(
    existingRows.map((d) => String(d?.name || "").trim().toLowerCase()).filter(Boolean)
  );
  const existingCodes = new Set(
    existingRows.map((d) => String(d?.code || "").trim().toUpperCase()).filter(Boolean)
  );

  const inserted = [];
  const skipped = [];

  for (const spec of departments) {
    const name = String(spec?.name || "").trim();
    if (!name) continue;
    const code = String(spec?.code || deriveDepartmentCode(name))
      .trim()
      .toUpperCase();

    if (existingNames.has(name.toLowerCase())) {
      skipped.push({ name, code, reason: "name already exists" });
      continue;
    }
    if (code && existingCodes.has(code)) {
      skipped.push({ name, code, reason: "code already exists" });
      continue;
    }

    if (dryRun) {
      existingNames.add(name.toLowerCase());
      if (code) existingCodes.add(code);
      inserted.push({ name, code, dryRun: true });
      continue;
    }

    const res = await insertDepartmentGracefully(supabase, {
      organization_id: organizationId,
      name,
      code,
      parent_department_id: null,
      department_head_id: null,
    });

    if (res.error) {
      throw new Error(`Failed to insert department "${name}" (${code}): ${res.error}`);
    }
    if (res.duplicate) {
      skipped.push({ name, code, reason: "duplicate constraint" });
      continue;
    }

    existingNames.add(name.toLowerCase());
    if (code) existingCodes.add(code);
    inserted.push(res.department || { name, code, organization_id: organizationId });
  }

  return {
    organizationId,
    organizationName: orgRow.name || null,
    dryRun,
    inserted,
    skipped,
  };
}

function printUsage() {
  console.log(
    [
      "Usage:",
      "  node scripts/add-missing-departments.mjs --org-id <ORGANIZATION_UUID> [--dry-run] [--departments \"Engineering:ENG,Finance:FIN\"]",
      "",
      "Options:",
      "  --org-id, --organization-id   Explicit organization UUID (required)",
      "  --departments                 Optional comma-separated 'Name:CODE' list or JSON array (defaults to standard departments)",
      "  --dry-run                     Preview inserts without writing to Supabase",
    ].join("\n")
  );
}

async function main() {
  loadProjectEnv(process.cwd());
  const parsed = parseCliArgs(process.argv.slice(2));

  if (parsed.help) {
    printUsage();
    process.exit(0);
  }

  if (!parsed.organizationId || !UUID_REGEX.test(parsed.organizationId)) {
    console.error("Error: An explicit valid --org-id <UUID> is required.");
    printUsage();
    process.exit(1);
  }

  const supabase = createAdminSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(),
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );

  const summary = await ensureMissingDepartments(supabase, parsed);
  console.log(JSON.stringify(summary, null, 2));
}

const isMain =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  main().catch((err) => {
    console.error("Error:", err?.message || err);
    process.exit(1);
  });
}
