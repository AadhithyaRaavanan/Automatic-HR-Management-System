"use client";

import * as React from "react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import {
  useLeavePolicies,
  useZenXeaPolicyConfig,
  useUpdateZenXeaPolicyConfig,
} from "../hooks/use-leave";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { FEATURES } from "@/lib/features";
import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  isAuditAccessOrSchemaError,
  ZenXeaPolicyConfig,
} from "../policy-config";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { Sliders, ShieldCheck } from "lucide-react";

interface LeavePolicyModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function LeavePolicyModal({ open, onOpenChange }: LeavePolicyModalProps) {
  const supabase = createClient();
  const queryClient = useQueryClient();
  const { data: policies = [] } = useLeavePolicies();
  const { data: zenxeaConfig = DEFAULT_ZENXEA_POLICY_CONFIG } = useZenXeaPolicyConfig();
  const updateZenXeaConfig = useUpdateZenXeaPolicyConfig();

  const [tab, setTab] = React.useState<"quotas" | "rules">("rules");
  const [saving, setSaving] = React.useState(false);
  const [editedPolicies, setEditedPolicies] = React.useState<
    Record<string, { yearly_quota: number; monthly_cap: number | null; carry_forward_max: number }>
  >({});
  const [editedKpiFlags, setEditedKpiFlags] = React.useState<Record<string, boolean>>({});
  const [draftConfig, setDraftConfig] = React.useState<ZenXeaPolicyConfig>(
    DEFAULT_ZENXEA_POLICY_CONFIG
  );

  React.useEffect(() => {
    setDraftConfig(zenxeaConfig);
  }, [zenxeaConfig, open]);

  React.useEffect(() => {
    if (policies.length > 0) {
      const initial: Record<string, any> = {};
      const kpiInitial: Record<string, boolean> = {};
      policies.forEach((p) => {
        initial[p.id] = {
          yearly_quota: Number(p.yearly_quota),
          monthly_cap: p.monthly_cap ? Number(p.monthly_cap) : null,
          carry_forward_max: Number(p.carry_forward_max),
        };
        if (p.leave_type_id) {
          kpiInitial[p.leave_type_id] = p.leave_types?.counts_toward_kpi ?? true;
        }
      });
      setEditedPolicies(initial);
      setEditedKpiFlags(kpiInitial);
    }
  }, [policies]);

  const handleChange = (id: string, field: string, val: any) => {
    setEditedPolicies((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        [field]: val,
      },
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateZenXeaConfig.mutateAsync(draftConfig);

      if (!isDemoModeEnabled()) {
        for (const [id, values] of Object.entries(editedPolicies)) {
          if (id.startsWith("pol-")) continue;
          const { error } = await (supabase.from("leave_policies") as any)
            .update({
              yearly_quota: values.yearly_quota,
              monthly_cap: values.monthly_cap || null,
              carry_forward_max: values.carry_forward_max,
              updated_at: new Date().toISOString(),
            })
            .eq("id", id);
          if (error && !isAuditAccessOrSchemaError(error)) {
            throw error;
          }
        }

        for (const p of policies) {
          if (String(p.id || "").startsWith("pol-")) continue;
          const originalFlag = p.leave_types?.counts_toward_kpi ?? true;
          const nextFlag = editedKpiFlags[p.leave_type_id] ?? originalFlag;
          if (nextFlag !== originalFlag) {
            const { error: rpcError } = await (supabase.rpc as any)(
              "hr_update_leave_type_kpi_setting",
              {
                p_leave_type_id: p.leave_type_id,
                p_counts_toward_kpi: nextFlag,
              }
            );
            if (
              rpcError &&
              !isAuditAccessOrSchemaError(rpcError) &&
              !/could not find the function/i.test(String(rpcError.message || ""))
            ) {
              throw rpcError;
            }
          }
        }
      }

      queryClient.invalidateQueries({ queryKey: ["leave-policies"] });
      queryClient.invalidateQueries({ queryKey: ["leave-types"] });
      toast.success("Leave & attendance policies saved");
      onOpenChange(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to update policies");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Zen Xea Leave & Attendance Policies"
      description="Configure quotas and TBD policy controls without hard-coded restrictions."
    >
      <div className="space-y-4 pt-2 max-h-[78vh] flex flex-col">
        <div className="flex items-center gap-2 border-b border-border-light pb-2 shrink-0">
          <button
            type="button"
            onClick={() => setTab("rules")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
              tab === "rules"
                ? "bg-brand-purple text-white"
                : "bg-card-subtle text-text-secondary border border-border-light"
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Zen Xea &amp; TBD Controls</span>
          </button>
          <button
            type="button"
            onClick={() => setTab("quotas")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
              tab === "quotas"
                ? "bg-brand-purple text-white"
                : "bg-card-subtle text-text-secondary border border-border-light"
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>DB Leave Quotas</span>
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-3">
          {tab === "rules" ? (
            <div className="space-y-3 text-xs">
              {/* Separate Accrual & EL Cap */}
              <div className="p-3 bg-card-subtle border border-border-light rounded-xl space-y-2.5">
                <h4 className="font-extrabold text-text-primary">
                  Separate Leave Accrual &amp; EL Cap (EL / CL / SL)
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      EL / Month
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      value={draftConfig.elMonthlyAccrualDays}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          elMonthlyAccrualDays: parseFloat(e.target.value) || 0,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      CL / Month
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      value={draftConfig.clMonthlyAccrualDays}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          clMonthlyAccrualDays: parseFloat(e.target.value) || 0,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      SL / Month
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      value={draftConfig.slMonthlyAccrualDays}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          slMonthlyAccrualDays: parseFloat(e.target.value) || 0,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      EL Max Cap (d)
                    </label>
                    <input
                      type="number"
                      value={draftConfig.elMaxAccumulationDays}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          elMaxAccumulationDays: parseFloat(e.target.value) || 45,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      EL 12m Service Rule
                    </label>
                    <select
                      value={draftConfig.elServiceEligibilityEnforcement}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          elServiceEligibilityEnforcement: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="flag">Flag Exception</option>
                      <option value="block">Strict Block</option>
                      <option value="off">Off</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      EL 14d Notice Rule
                    </label>
                    <select
                      value={draftConfig.elAdvanceNoticeEnforcement}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          elAdvanceNoticeEnforcement: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="flag">Flag Exception</option>
                      <option value="block">Strict Block</option>
                      <option value="off">Off</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      EL 6d / 2 Breaks Rule
                    </label>
                    <select
                      value={draftConfig.elLongBreakEnforcement}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          elLongBreakEnforcement: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="flag">Guidance Flag</option>
                      <option value="block">Strict Block</option>
                      <option value="off">Off</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      EL Year-1 Accrual vs Usability (TBD)
                    </label>
                    <select
                      value={draftConfig.elFirstYearAccrualMode}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          elFirstYearAccrualMode: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="accrue_wait_to_use">Accrue Year 1, Usable After 12m</option>
                      <option value="defer_until_12m">Defer Accrual &amp; Use Until 12m</option>
                      <option value="accrue_and_use_immediately">No 12m Service Wait</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      EL &gt;45d Cap Overflow (TBD)
                    </label>
                    <select
                      value={draftConfig.elCapOverflowTreatment}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          elCapOverflowTreatment: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="forfeit">Forfeit Credits Above Cap</option>
                      <option value="defer">Defer Above Cap</option>
                      <option value="encash_pending_approval">Pending Encashment Approval</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Confirmed Working-Day Deduction Rule (EL / CL / SL) */}
              <div className="p-3 bg-card-subtle border border-border-light rounded-xl space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-extrabold text-text-primary">
                    Working-Day Deduction Rule (Confirmed — EL, CL &amp; SL)
                  </h4>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-700 border border-emerald-500/20">
                    Sundays, Weekly Offs &amp; Holidays Excluded
                  </span>
                </div>
                <p className="text-[11px] text-text-secondary">
                  Only actual working days count toward leave deduction across EL, CL, and SL (e.g. Fri–Mon = 3 deducted days when Sunday is a non-working day).
                </p>
                <div className="flex flex-wrap items-center gap-2.5 pt-0.5 text-[11px] text-text-secondary">
                  <span className="font-bold text-text-primary">Weekly Off Days:</span>
                  {[
                    { day: 0, label: "Sun" },
                    { day: 1, label: "Mon" },
                    { day: 2, label: "Tue" },
                    { day: 3, label: "Wed" },
                    { day: 4, label: "Thu" },
                    { day: 5, label: "Fri" },
                    { day: 6, label: "Sat" },
                  ].map(({ day, label }) => {
                    const checked = (draftConfig.weeklyOffDays || [0]).includes(day);
                    return (
                      <label key={day} className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setDraftConfig((c) => {
                              const current = Array.isArray(c.weeklyOffDays) && c.weeklyOffDays.length > 0 ? c.weeklyOffDays : [0];
                              const next = e.target.checked
                                ? Array.from(new Set([...current, day]))
                                : current.filter((d) => d !== day);
                              return {
                                ...c,
                                weeklyOffDays: next.length > 0 ? next : [0],
                              };
                            })
                          }
                        />
                        <span>{label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Configurable TBD Leave Behaviors */}
              <div className="p-3 bg-card-subtle border border-border-light rounded-xl space-y-2.5">
                <h4 className="font-extrabold text-text-primary">
                  Configurable TBD Leave Settings
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Post-Approval Cancellation
                    </label>
                    <select
                      value={draftConfig.postApprovalCancellationMode}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          postApprovalCancellationMode: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="allow_with_reversal">Allow with Balance Reversal</option>
                      <option value="hr_only">HR Only Reversal</option>
                      <option value="disallow">Disallow After Approval</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Approval Chain / Payroll LWP Mode
                    </label>
                    <select
                      value={draftConfig.payrollUnpaidLwpImpactMode}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          payrollUnpaidLwpImpactMode: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="track_only">LWP Track Only (TBD)</option>
                      <option value="prorate_basic">LWP Prorate Basic</option>
                      <option value="disabled">LWP Disabled</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftConfig.halfDayEnabled}
                      onChange={(e) =>
                        setDraftConfig((c) => ({ ...c, halfDayEnabled: e.target.checked }))
                      }
                    />
                    <span>Allow Half-Day Requests (TBD)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftConfig.reservePendingBalances}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          reservePendingBalances: e.target.checked,
                        }))
                      }
                    />
                    <span>Reserve Pending Requests in Available (TBD)</span>
                  </label>
                </div>
                {draftConfig.halfDayEnabled && (
                  <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-text-secondary">
                    <span className="font-bold text-text-primary">Half-Day Eligible (TBD):</span>
                    {(["CL", "SL", "EL"] as const).map((cat) => {
                      const checked = draftConfig.halfDayEligibleCategories.includes(cat);
                      return (
                        <label key={cat} className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setDraftConfig((c) => {
                                const next = e.target.checked
                                  ? Array.from(new Set([...c.halfDayEligibleCategories, cat]))
                                  : c.halfDayEligibleCategories.filter((x) => x !== cat);
                                return { ...c, halfDayEligibleCategories: next };
                              })
                            }
                          />
                          <span>{cat}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Permission / Short-Time Permission (TBD) */}
              <div className="p-3 bg-card-subtle border border-border-light rounded-xl space-y-2.5">
                <h4 className="font-extrabold text-text-primary">
                  Permission / Short-Time Rules (TBD Until Confirmed)
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Occasions / Mo
                    </label>
                    <input
                      type="number"
                      min="0"
                      placeholder="TBD"
                      value={draftConfig.permissionMonthlyCapCount ?? ""}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          permissionMonthlyCapCount:
                            e.target.value === "" ? null : Math.max(0, parseInt(e.target.value, 10) || 0),
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Max Mins / Use
                    </label>
                    <input
                      type="number"
                      min="0"
                      placeholder="TBD"
                      value={draftConfig.permissionMaxMinutes ?? ""}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          permissionMaxMinutes:
                            e.target.value === "" ? null : Math.max(0, parseInt(e.target.value, 10) || 0),
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Max Hrs / Mo
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      placeholder="TBD"
                      value={draftConfig.permissionMonthlyHoursCap ?? ""}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          permissionMonthlyHoursCap:
                            e.target.value === "" ? null : Math.max(0, parseFloat(e.target.value) || 0),
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Excess Rule
                    </label>
                    <select
                      value={draftConfig.permissionExcessTreatment}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          permissionExcessTreatment: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="flag_only">Flag Only (TBD)</option>
                      <option value="attendance_exception">Attendance Exception</option>
                      <option value="leave_deduction">Leave Deduction</option>
                      <option value="salary_impact">Salary Impact</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Advance vs. Emergency
                    </label>
                    <select
                      value={draftConfig.permissionRequestTimingRule}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          permissionRequestTimingRule: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="tbd">TBD (No Lock)</option>
                      <option value="advance_required_except_emergency">
                        Advance Required (Except Emergency)
                      </option>
                      <option value="advance_only">Advance Notice Only</option>
                      <option value="allow_anytime">Allow Anytime</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Permission Approval Flow
                    </label>
                    <select
                      value={draftConfig.permissionApprovalFlow}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          permissionApprovalFlow: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="tbd">TBD (HR / Manager / TL)</option>
                      <option value="inherit_leave_chain">Inherit Leave Chain</option>
                      <option value="manager_or_team_lead">Manager / Team Lead</option>
                      <option value="hr_or_admin">HR / Admin Only</option>
                      <option value="manager_then_hr">Manager &rarr; HR</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Late vs. Permission Rule
                    </label>
                    <select
                      value={draftConfig.permissionLateClassificationMode}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          permissionLateClassificationMode: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="tbd">TBD (Keep Separate)</option>
                      <option value="separate_workflows">Always Separate Workflows</option>
                      <option value="convertible_after_grace">
                        Convertible After Grace Review
                      </option>
                      <option value="always_permission_if_preapproved">
                        Permission If Pre-Approved
                      </option>
                    </select>
                  </div>
                </div>
                <label className="flex items-center gap-2 pt-1 text-[11px] text-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftConfig.permissionAutoDeductLeave}
                    onChange={(e) =>
                      setDraftConfig((c) => ({
                        ...c,
                        permissionAutoDeductLeave: e.target.checked,
                      }))
                    }
                  />
                  <span>
                    Allow Auto Leave Deduction on Excess Permission (TBD — keep off until policy finalized)
                  </span>
                </label>
              </div>

              {/* Late Arrival & Grace Config */}
              <div className="p-3 bg-card-subtle border border-border-light rounded-xl space-y-2.5">
                <h4 className="font-extrabold text-text-primary">
                  Late-Arrival &amp; Grace Thresholds
                </h4>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Grace Threshold (Minutes)
                    </label>
                    <input
                      type="number"
                      value={draftConfig.lateGraceThresholdMinutes}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          lateGraceThresholdMinutes: parseInt(e.target.value, 10) || 15,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Monthly Grace Occurrences (1..N)
                    </label>
                    <input
                      type="number"
                      value={draftConfig.lateMonthlyGraceAllowance}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          lateMonthlyGraceAllowance: parseInt(e.target.value, 10) || 3,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={draftConfig.lateAutoLeaveDeductionEnabled}
                    onChange={(e) =>
                      setDraftConfig((c) => ({
                        ...c,
                        lateAutoLeaveDeductionEnabled: e.target.checked,
                      }))
                    }
                  />
                  <span>
                    Auto-deduct leave for late arrivals (Default OFF — requires explicit policy opt-in)
                  </span>
                </label>
              </div>

              {/* Section 6: Roles, Team Calendar Sharing & Privacy (TBD) */}
              <div className="p-3 bg-card-subtle border border-border-light rounded-xl space-y-2.5">
                <h4 className="font-extrabold text-text-primary">
                  Team Calendar Sharing &amp; Privacy (TBD Until Confirmed)
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Team Calendar Sharing
                    </label>
                    <select
                      value={draftConfig.teamCalendarSharingMode}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          teamCalendarSharingMode: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="tbd">TBD (Managers &amp; HR Only)</option>
                      <option value="off">Off (Self &amp; HR Only)</option>
                      <option value="managers_and_hr">Managers / Team Leads &amp; HR</option>
                      <option value="same_team_or_department">Same Team / Department</option>
                      <option value="organization">Organization-Wide</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Leave Reason Visibility
                    </label>
                    <select
                      value={draftConfig.leaveReasonVisibilityMode}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          leaveReasonVisibilityMode: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="tbd">TBD (Hide From Peers)</option>
                      <option value="owner_approver_and_hr">Owner, Approver &amp; HR</option>
                      <option value="owner_and_hr_only">Owner &amp; HR Only</option>
                      <option value="hide_from_peers">Hide From Shared Calendars</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-text-secondary mb-1">
                      Document Visibility
                    </label>
                    <select
                      value={draftConfig.leaveDocumentVisibilityMode}
                      onChange={(e) =>
                        setDraftConfig((c) => ({
                          ...c,
                          leaveDocumentVisibilityMode: e.target.value as any,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-card border border-border-light rounded-lg"
                    >
                      <option value="tbd">TBD (Owner, Approver &amp; HR)</option>
                      <option value="owner_approver_and_hr">Owner, Approver &amp; HR</option>
                      <option value="owner_and_hr_only">Owner &amp; HR Only</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            policies.map((p) => {
              const current = editedPolicies[p.id] || {
                yearly_quota: Number(p.yearly_quota),
                monthly_cap: p.monthly_cap ? Number(p.monthly_cap) : null,
                carry_forward_max: Number(p.carry_forward_max),
              };

              return (
                <div
                  key={p.id}
                  className="p-3.5 bg-card-subtle border border-border-light rounded-xl space-y-2.5"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-extrabold text-text-primary">
                      {p.leave_types?.name} ({p.leave_types?.code})
                    </h4>
                    <span className="text-[10px] text-text-tertiary">
                      {p.leave_types?.is_paid ? "Paid Leave" : "Unpaid Leave"}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[10px] font-bold text-text-secondary mb-1">
                        Yearly Quota
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        value={current.yearly_quota}
                        onChange={(e) =>
                          handleChange(p.id, "yearly_quota", parseFloat(e.target.value) || 0)
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-card border border-border-light rounded-lg text-text-primary"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-text-secondary mb-1">
                        Monthly Cap
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        placeholder="None"
                        value={current.monthly_cap ?? ""}
                        onChange={(e) =>
                          handleChange(
                            p.id,
                            "monthly_cap",
                            e.target.value ? parseFloat(e.target.value) : null
                          )
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-card border border-border-light rounded-lg text-text-primary"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-text-secondary mb-1">
                        Carry Forward Max
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        value={current.carry_forward_max}
                        onChange={(e) =>
                          handleChange(
                            p.id,
                            "carry_forward_max",
                            parseFloat(e.target.value) || 0
                          )
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-card border border-border-light rounded-lg text-text-primary"
                      />
                    </div>
                  </div>

                  {FEATURES.KPI && (
                    <label className="flex items-center gap-2 pt-1 text-[11px] font-semibold text-text-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editedKpiFlags[p.leave_type_id] ?? p.leave_types?.counts_toward_kpi ?? true}
                        onChange={(e) =>
                          setEditedKpiFlags((prev) => ({
                            ...prev,
                            [p.leave_type_id]: e.target.checked,
                          }))
                        }
                        className="rounded border-border-light text-brand-purple"
                      />
                      <span>Count toward Leave KPI metric (unchecked excludes sick/statutory leave)</span>
                    </label>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-border-light shrink-0">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button type="button" onClick={handleSave} isLoading={saving}>
            Save Policies
          </Button>
        </div>
      </div>
    </Modal>
  );
}
