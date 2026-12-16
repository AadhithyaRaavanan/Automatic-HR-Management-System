import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_KPI_INCENTIVE_CONFIG, DEFAULT_PAYROLL_POLICY } from "@/features/payroll/engine/calendar";
import type {
  KpiIncentiveConfig,
  PayrollDivisorMode,
  PayrollPolicyConfig,
  PayrollSaturdayRule,
  PayrollWeeklyOffWorkRule,
} from "@/features/payroll/engine/types";
import { isLocalDevDemoPayrollAllowed } from "@/features/payroll/server/dev-demo-store";
import {
  isMissingPayrollTableError,
  normalizeKpiIncentiveConfig,
} from "@/features/payroll/server/payroll-data-loader";

export const dynamic = "force-dynamic";

interface StoredHoliday {
  id: string;
  date: string;
  name: string;
  is_active: boolean;
  is_paid: boolean;
}

const devSettingsByOrg = new Map<
  string,
  {
    policy: PayrollPolicyConfig;
    holidays: StoredHoliday[];
  }
>();

function getOrInitDevSettings(orgId: string, year: number) {
  let entry = devSettingsByOrg.get(orgId);
  if (!entry) {
    entry = {
      policy: {
        ...DEFAULT_PAYROLL_POLICY,
        saturdayRule: "working",
        weeklyOffWorkRule: "exclude_from_payable",
        customDivisorDays: null,
        effectiveFrom: `${year}-01-01`,
      },
      holidays: [
        { id: `hol-${year}-11-07`, date: `${year}-11-07`, name: "Festival Holiday (7 Nov)", is_active: true, is_paid: true },
        { id: `hol-${year}-11-08`, date: `${year}-11-08`, name: "Festival Holiday (8 Nov)", is_active: true, is_paid: true },
        { id: `hol-${year}-11-09`, date: `${year}-11-09`, name: "Festival Holiday (9 Nov)", is_active: true, is_paid: true },
      ],
    };
    devSettingsByOrg.set(orgId, entry);
  }
  return entry;
}

export async function GET(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  const { searchParams } = new URL(request.url);
  const yearParam = Number(searchParams.get("year") || new Date().getFullYear());
  const year = Number.isFinite(yearParam) && yearParam >= 2020 && yearParam <= 2100
    ? yearParam
    : new Date().getFullYear();

  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;

  try {
    const db = getAdminClient() as any;

    let policyRes = await db
      .from("payroll_policies")
      .select("*")
      .eq("organization_id", auth.context.organizationId)
      .eq("is_active", true)
      .order("effective_from", { ascending: false })
      .limit(1)
      .maybeSingle();

    const holRes = await db
      .from("holidays")
      .select("id, date, name, is_active")
      .eq("organization_id", auth.context.organizationId)
      .eq("is_active", true)
      .gte("date", yearStart)
      .lte("date", yearEnd)
      .order("date", { ascending: true });

    if (
      isLocalDevDemoPayrollAllowed() &&
      ((policyRes?.error && isMissingPayrollTableError(policyRes.error)) ||
        (holRes?.error && isMissingPayrollTableError(holRes.error)))
    ) {
      const dev = getOrInitDevSettings(auth.context.organizationId, year);
      return NextResponse.json({
        year,
        policy: dev.policy,
        holidays: dev.holidays.filter((h) => h.date >= yearStart && h.date <= yearEnd),
      });
    }

    const p = policyRes?.data;
    const policy: PayrollPolicyConfig = {
      policyVersion: p?.policy_version || DEFAULT_PAYROLL_POLICY.policyVersion,
      timezone: p?.timezone || DEFAULT_PAYROLL_POLICY.timezone,
      weeklyOffDays: Array.isArray(p?.weekly_off_days)
        ? p.weekly_off_days
        : DEFAULT_PAYROLL_POLICY.weeklyOffDays,
      saturdayRule: (p?.saturday_rule as PayrollSaturdayRule) || "working",
      divisorMode: (p?.divisor_mode as PayrollDivisorMode) || DEFAULT_PAYROLL_POLICY.divisorMode,
      customDivisorDays:
        typeof p?.custom_divisor_days === "number" && p.custom_divisor_days > 0
          ? p.custom_divisor_days
          : null,
      effectiveFrom: p?.effective_from || null,
      weeklyOffWorkRule:
        (p?.weekly_off_work_rule as PayrollWeeklyOffWorkRule) || "exclude_from_payable",
      roundingMode: p?.rounding_mode || DEFAULT_PAYROLL_POLICY.roundingMode,
      payoutDayOfMonth:
        typeof p?.payout_day_of_month === "number"
          ? p.payout_day_of_month
          : DEFAULT_PAYROLL_POLICY.payoutDayOfMonth,
      payoutNonWorkingAdjustment:
        p?.payout_non_working_adjustment || DEFAULT_PAYROLL_POLICY.payoutNonWorkingAdjustment,
      kpiIncentiveConfig: normalizeKpiIncentiveConfig(p?.kpi_incentive_config),
    };

    const holidays: StoredHoliday[] = Array.isArray(holRes?.data)
      ? holRes.data.map((h: any) => ({
          id: h.id,
          date: String(h.date).slice(0, 10),
          name: h.name,
          is_active: h.is_active !== false,
          is_paid: true,
        }))
      : [];

    return NextResponse.json({ year, policy, holidays });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load payroll settings." },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const body = await request.json();
    const divisorMode: PayrollDivisorMode = ["24_days", "30_days", "scheduled_working_days", "calendar_days"].includes(
      String(body?.divisorMode || "")
    )
      ? (String(body.divisorMode) as PayrollDivisorMode)
      : "scheduled_working_days";

    const customDivisorRaw = Number(body?.customDivisorDays);
    const customDivisorDays =
      Number.isFinite(customDivisorRaw) && customDivisorRaw > 0 && customDivisorRaw <= 31
        ? Math.round(customDivisorRaw)
        : null;

    const weeklyOffDays: number[] = Array.isArray(body?.weeklyOffDays)
      ? body.weeklyOffDays
          .map((d: any) => Number(d))
          .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
      : [0];

    const saturdayRule: PayrollSaturdayRule = ["working", "all_off", "second_and_fourth_off"].includes(
      String(body?.saturdayRule || "")
    )
      ? (String(body.saturdayRule) as PayrollSaturdayRule)
      : "working";

    const weeklyOffWorkRule: PayrollWeeklyOffWorkRule = [
      "exclude_from_payable",
      "count_as_extra_day",
      "overtime_1_5x",
    ].includes(String(body?.weeklyOffWorkRule || ""))
      ? (String(body.weeklyOffWorkRule) as PayrollWeeklyOffWorkRule)
      : "exclude_from_payable";

    const effectiveFrom =
      typeof body?.effectiveFrom === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.effectiveFrom.trim())
        ? body.effectiveFrom.trim()
        : new Date().toISOString().slice(0, 10);

    const policyVersion = String(body?.policyVersion || DEFAULT_PAYROLL_POLICY.policyVersion).trim();
    const db = getAdminClient() as any;

    const { data: existing } = await db
      .from("payroll_policies")
      .select("id")
      .eq("organization_id", auth.context.organizationId)
      .eq("is_active", true)
      .order("effective_from", { ascending: false })
      .limit(1)
      .maybeSingle();

    const kpiIncentiveConfig: KpiIncentiveConfig =
      body?.kpiIncentiveConfig !== undefined
        ? normalizeKpiIncentiveConfig(body.kpiIncentiveConfig)
        : normalizeKpiIncentiveConfig(
            existing?.id
              ? (
                  await db
                    .from("payroll_policies")
                    .select("kpi_incentive_config")
                    .eq("id", existing.id)
                    .maybeSingle()
                )?.data?.kpi_incentive_config
              : DEFAULT_KPI_INCENTIVE_CONFIG
          );

    const baseRow = {
      organization_id: auth.context.organizationId,
      policy_version: policyVersion,
      divisor_mode: divisorMode,
      weekly_off_days: weeklyOffDays,
      effective_from: effectiveFrom,
      timezone: String(body?.timezone || DEFAULT_PAYROLL_POLICY.timezone),
      rounding_mode: DEFAULT_PAYROLL_POLICY.roundingMode,
      is_active: true,
    };

    const extendedRow = {
      ...baseRow,
      custom_divisor_days: customDivisorDays,
      saturday_rule: saturdayRule,
      weekly_off_work_rule: weeklyOffWorkRule,
      kpi_incentive_config: kpiIncentiveConfig,
    };

    let res = existing?.id
      ? await db
          .from("payroll_policies")
          .update(extendedRow)
          .eq("id", existing.id)
          .eq("organization_id", auth.context.organizationId)
          .select("*")
          .single()
      : await db.from("payroll_policies").insert(extendedRow).select("*").single();

    if (
      res?.error &&
      /column .* (does not exist|schema cache)/i.test(String(res.error.message || ""))
    ) {
      res = existing?.id
        ? await db
            .from("payroll_policies")
            .update(baseRow)
            .eq("id", existing.id)
            .eq("organization_id", auth.context.organizationId)
            .select("*")
            .single()
        : await db.from("payroll_policies").insert(baseRow).select("*").single();
    }

    if (res?.error) {
      if (isLocalDevDemoPayrollAllowed()) {
        const dev = getOrInitDevSettings(auth.context.organizationId, new Date().getFullYear());
        dev.policy = {
          ...dev.policy,
          policyVersion,
          divisorMode,
          customDivisorDays,
          effectiveFrom,
          weeklyOffDays,
          saturdayRule,
          weeklyOffWorkRule,
          kpiIncentiveConfig,
        };
        return NextResponse.json({ policy: dev.policy });
      }
      return NextResponse.json(
        { error: res.error.message || "Failed to save payroll policy." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      policy: {
        policyVersion,
        timezone: baseRow.timezone,
        weeklyOffDays,
        saturdayRule,
        divisorMode,
        customDivisorDays,
        effectiveFrom,
        weeklyOffWorkRule,
        roundingMode: baseRow.rounding_mode,
        kpiIncentiveConfig,
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to update payroll settings." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const body = await request.json();
    const action = String(body?.action || "").trim().toLowerCase();
    const db = getAdminClient() as any;

    if (action === "add_holiday") {
      const date = String(body?.date || "").trim().slice(0, 10);
      const name = String(body?.name || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) {
        return NextResponse.json(
          { error: "Valid holiday date (YYYY-MM-DD) and name are required." },
          { status: 400 }
        );
      }

      const { data, error } = await db
        .from("holidays")
        .insert({
          organization_id: auth.context.organizationId,
          date,
          name,
          is_active: true,
        })
        .select("id, date, name, is_active")
        .single();

      if (error) {
        if (isLocalDevDemoPayrollAllowed()) {
          const year = Number(date.slice(0, 4)) || new Date().getFullYear();
          const dev = getOrInitDevSettings(auth.context.organizationId, year);
          const created: StoredHoliday = {
            id: `hol-${date}-${Date.now()}`,
            date,
            name,
            is_active: true,
            is_paid: true,
          };
          dev.holidays = [...dev.holidays.filter((h) => h.date !== date), created].sort((a, b) =>
            a.date.localeCompare(b.date)
          );
          return NextResponse.json({ holiday: created });
        }
        return NextResponse.json(
          { error: error.message || "Failed to add holiday." },
          { status: 500 }
        );
      }

      return NextResponse.json({
        holiday: {
          id: data.id,
          date: String(data.date).slice(0, 10),
          name: data.name,
          is_active: true,
          is_paid: true,
        },
      });
    }

    if (action === "remove_holiday") {
      const id = String(body?.id || "").trim();
      if (!id) {
        return NextResponse.json({ error: "Holiday id is required." }, { status: 400 });
      }

      const { error } = await db
        .from("holidays")
        .delete()
        .eq("id", id)
        .eq("organization_id", auth.context.organizationId);

      if (error) {
        if (isLocalDevDemoPayrollAllowed()) {
          const dev = getOrInitDevSettings(auth.context.organizationId, new Date().getFullYear());
          dev.holidays = dev.holidays.filter((h) => h.id !== id);
          return NextResponse.json({ removed: id });
        }
        return NextResponse.json(
          { error: error.message || "Failed to remove holiday." },
          { status: 500 }
        );
      }

      return NextResponse.json({ removed: id });
    }

    return NextResponse.json({ error: "Unsupported settings action." }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to update holiday calendar." },
      { status: 500 }
    );
  }
}
