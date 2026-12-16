# Pulse Release Handoff Status

## Multi-organization production readiness integration · 16 December 2026

Integrated desktop work and remote `main`/`riya` onto isolated branch `integration/production-readiness`, preserved local onboarding certification document/bucket fixes (`src/features/onboarding/storage.ts`, `src/app/api/employees/[id]/documents/route.ts`), reconciled schema/RPC parity, enforced strict multi-organization tenant boundaries, and added opt-in KPI-to-Payroll incentives.

- **Database schema & RPC parity (`20261216000001_repair_schema_and_rpcs.sql`, `20261216000002_payroll_kpi_incentives.sql`)**: Reconciled missing columns and exact RPC signatures (`create_task`, `provision_invited_employee`, `create_project`, `assign_task`, `approve_permission_request`, `service_review_leave_request`, `service_review_regularization_request`, `service_accrue_org_leave_balances`, `hr_adjust_balance`, unified `recalculate_day(uuid, date)`, `admin_delete_department(uuid)`), resolved duplicate migration prefixes (`20261208000003` / `20261208000004`), and added opt-in `payroll_policies.kpi_incentive_config` (default `enabled: false`) and `payroll_runs.kpi_incentive_amount`. Applied and verified transactionally on hosted PostgreSQL (`bycyebxvxhmhelrvglvf`) with existing company rows intact and zero leftover synthetic rows after rollback checks.
- **Multi-org RBAC, module isolation & stability**: Enforced strict `organization_id` and role boundaries across Tasks (`/api/tasks/projects`, `/api/tasks/notify`, `/api/tasks/recurrences`, `PATCH /api/tasks/[id]`), Attendance (`/api/attendance/late-arrivals`, `attendance-status.ts`, `late-arrival-panel.tsx`), Leave & Regularizations (`/api/leave/requests`, `/api/leave/review`, `/api/requests/regularizations`, `/api/requests/review`), KPI (`src/features/kpi/compute.ts`, `src/features/kpi/auth-helper.ts`, `src/features/kpi/adjustments-store.ts`, `/api/kpi/adjustments`, `/api/kpi/team`), and Employees/Tenant Context (`src/features/auth/tenant-context.ts`, `/api/employees/[id]`, `src/lib/features.ts`). Resolved the Tasks Board infinite re-render/OOM loop and restored full group expansion & empty project visibility (`src/features/tasks/components/tasks-workspace.tsx`, `use-tasks.ts`).
- **Opt-in KPI-to-Payroll integration & payroll confidentiality**: Added additive-only KPI incentive calculation (`fixed_bonus`, `percent_of_salary`, `slab_bonus`, category eligibility, incomplete-KPI handling, HR/Admin audit overrides) in `src/features/payroll/engine/`, `payroll-repository.ts`, `payroll-data-loader.ts`, `/api/payroll/settings`, `/api/payroll/runs`, `/api/payroll/my-payslips`, `my-payslips-view.tsx`, `payslip-pdf.ts`, and `payroll-runs-tab.tsx`. Contractual base pay is never reduced by low KPI scores, finalized snapshots remain immutable (`409 SNAPSHOT_IMMUTABLE`), `computePayrollInputFingerprint` stays invariant when `enabled` is `false`, and non-admin employees are restricted to own published payslips with masked payout destinations and redacted PII on `/api/employees/[id]`.
- **Verified checks**: `tsc --noEmit` (0 errors), full unit suite (`vitest run tests/unit`: **114 files / 583 tests passed**, including new `payroll-kpi-incentives.test.ts`, `production-readiness-e2e.test.ts`, `employee-documents-upload.test.ts`, and all 5 repaired baseline suites), `npm run lint` (0 errors), `npm run scan:secrets` (passed), `npm run verify:docs` (passed), `npm run build` (passed), and live hosted PostgreSQL schema/RPC/rollback parity verification. Local Docker `tests/database/` reset suite and Playwright browser E2E (`tests/e2e/`) were not executed in this environment (Docker daemon not running locally).

## Imported holidays in Attendance · 3 December 2026

Attendance counts active workspace holiday dates and links to the first one in the displayed month or the next scheduled date. A read-only comparison across December 2026 and all of 2027 matched all 21 stored holidays. Ten focused tests passed.

## Attendance selector follow-up · 3 December 2026

Admin and HR selectors use a read-only view of the Employees directory independently of live calendar refreshes. Six focused tests and TypeScript passed. A hosted read with a simulated administrator opened every selection in the then-current nine-profile roster. The regression test covers a seven-person directory with a two-admin calendar response.

## Employee attendance monitoring · 3 December 2026

Attendance now carries the selected workspace through calendar requests and scopes punches, profile lookups and day summaries to that workspace. A failed read offers Retry and suppresses totals and live status. The employee timeline supports self, permitted manager, HR and admin views. Five focused tests and TypeScript passed. A read-only run of the route against the hosted database with a simulated caller returned all seven selector entries, checked the December employee session and current timeline while browsing November, and confirmed denial for an ordinary coworker and an unrelated workspace. The signed-in production browser flow was not exercised.

## Intern provisioning · 2 December 2026

The live candidate_type_enum accepts STUDENT_INTERN, GRADUATE_FRESHER and EXPERIENCED. Provisioning now writes STUDENT_INTERN on the first attempt, draft saves preserve intern status, and the employee directory recognizes the canonical value. Four focused invitation tests passed, including the intern payload assertion. The live enum cast succeeded without creating an account.


## Department deletion · 2 December 2026

The department delete route now uses the authenticated database function to unassign members and job titles, detach child departments, delete the selected department, and record the audit event atomically. A rollback-only hosted fixture verified the assigned employee kept their job title, the membership and title lost only their department links, the child survived as a top-level department, and an unrelated caller was denied. Nine focused route and UI tests passed.


## Hosted deletion functions restored · 2 December 2026

Deployed the repository definitions of delete_task(uuid) and the latest delete_project(uuid) to the live database and confirmed both POST operations appear in the Data API. A rollback-only fixture verified that an active administrator could delete an individual task and a project with its remaining linked task, both audit events were recorded, and a non-admin was denied both operations. Anonymous callers lack EXECUTE on both. The two focused route suites passed all six tests. No existing project or task was deleted.

## Post-repair table availability · 2 December 2026

The live service-role Data API returned HTTP 200 to zero-row reads for all 59 expected public tables and the user_roles view. All 53 literal database relation names in src and supabase/functions are covered. The dynamic department helper targets departments, employees and organization_members, all present. The live service-role API schema did not list delete_task or delete_project; these operations were not executed. This read-only audit verifies table availability, not user-role permissions or full workflow behavior.

## Live schema repair applied · 2 December 2026

The targeted repair committed on production project `bycyebxvxhmhelrvglvf`. A rollback trial passed before the commit. All 17 missing tables exist with RLS enabled and all 17 returned HTTP 200 to service-role zero-row reads. Production now has 59 public base tables. Three existing employees with intern titles received distinct ZX-INT numbers and six full-time employees received distinct ZX-EMP numbers. All 51 onboarding documents, the task_overdue notification and all eight existing approvals were retained. Each approved profile's new onboarding_status is COMPLETED.

The transaction checked fingerprints of the original columns of all 42 existing tables, excluding updated_at on employees, onboarding_profiles and onboarding_documents. Authenticated users lack direct SELECT on recovery challenges and EXECUTE on the scheduler. The repair did not run a historical attendance cleanup or fabricate migration history. This was a targeted schema repair; browser workflows and full migration parity remain unverified. Reconcile the live schema before any future bulk database push.

## Live schema repair preflight · 2 December 2026

Read-only catalog inspection of the Pulse production project confirmed 42 public base tables and no Supabase CLI migration-history relation. All 17 previously reported tables are absent. Existing data includes nine employees, nine onboarding profiles, 51 onboarding documents and four tasks. Some later schema changes already exist, including `job_titles.department_id`. The first historical onboarding migration would reject one existing `task_overdue` notification. The employee migration would assign full-time status and employee-series business IDs to all nine employees, including three with intern in their job title. Confirm existing employment categories before backfilling business IDs and preserve the existing notification. No production writes occurred during this preflight.

Last updated: 2026-11-28 (Pulse Product Review Items 1–10 implemented & verified locally from baseline `732bf1c`)

## Summary of Fixes (Baseline `732bf1c` → Current Revision)

1. **Reproducible installs and upgrades**:
   - Renumbered duplicate `20261120000002_kpi_improvements_phase5.sql` → `supabase/migrations/20261120000004_kpi_improvements_phase5.sql`; updated `supabase/seed.sql` to `ON CONFLICT (organization_id, user_id) DO UPDATE`.
   - Added `supabase/migrations/20261128000002_reconcile_migrations_and_upgrades.sql` to reconcile schema versions and apply deterministic `employee_onboarding_audit` attribution and `trg_derive_audit_log_org_id()` updates on both fresh installs and existing databases.
2. **Demo behavior & test origins out of production**:
   - Switched `isDemoModeEnabled()` (`src/lib/config/demo.ts`) and `src/lib/env.ts` to strictly opt-in (`NEXT_PUBLIC_DEMO_MODE === "true"`), gated `/api/demo/state` (`404` when disabled) and `demo-store.ts` writes, and replaced hardcoded production hosts in `playwright.config.ts`, `tests/helpers/auth.ts`, and E2E specs with allowlisted local origins (`127.0.0.1` / `localhost`).
3. **Employment dates in Attendance, Reports, and KPI**:
   - Preserved explicit `"UTC"` employee timezones in `src/lib/date/timezone.ts`, checked `employees.joined_on` in `recalculate_day()` / `cron_nightly_finalize()`, intersected KPI evaluation windows with `joined_on` + empty elapsed-day messaging (`src/features/kpi/compute.ts`, KPI UI), filtered pre-hire absent anomalies from Reports denominators/exports (`src/app/reports/page.tsx`, `src/app/api/attendance/export/route.ts`), and added `attendance_repair_proposals` with `scan_pre_hire_absent_records()` / `review_pre_hire_attendance_repair()` for locked payroll periods (`supabase/migrations/20261128000003_employment_date_attendance_repairs.sql`).
4. **Onboarding organization routing & audit durability**:
   - Scoped `onboarding_profiles` & `onboarding_documents` by `organization_id` (`supabase/migrations/20261128000004_onboarding_org_scoping_and_durability.sql`, composite `(organization_id, user_id)` key), added `getAuthorizedOnboardingEmailRecipients(organizationId)`, removed deployment-wide fallback mailboxes in `sendOnboardingSubmittedEmail`, made `/api/onboarding/complete` audit writes durable/rollback-safe, and updated `schema-meta.test.ts` exemptions strictly for global user-keyed tables (`notification_preferences`, `profiles`).
5. **Admin Task Types**:
   - Enforced `verifyAdminRouteCaller(request, ["admin", "hr"])` on `/api/tasks/types?all=true`, verified `department_id` belongs to caller's organization on create/update, and refactored `src/app/admin/task-types/page.tsx` to use `<AppShell>` / `useAppSession()` cleanly.
6. **Notifications and holidays**:
   - Aligned `notifications_type_check` with all real notification event types (`holiday_scheduled`, review outcomes, security, reminders) and added composite keyset indexes (`supabase/migrations/20261128000005_align_notifications_type_and_indexes.sql`).
   - Replaced dropped-item timestamp cursor with composite `(created_at, id)` keyset pagination, removed GET side-effect `"Example Notification"` deletion and body-text filtering, scoped list/unread-count/mark-read/mark-all and client query keys/Realtime listeners by active `organization_id`, added infinite history loading beyond 50 on `/notifications`, and surfaced accurate delivery counts/errors in `notify.ts` & `/api/holidays/notify`.
7. **Reports and payroll close**:
   - Surfaced chunk/query errors with Retry instead of empty-state success, invalidated previous month checklists on period switch with stale-request sequence guards, gated `Lock Month` on fresh `checklist.ready_to_lock` with explicit pending-item explanations, added deterministic table pagination, clearly labeled CSV (`.csv`) and Excel (`.xlsx`) downloads, and paginated `/api/attendance/export` beyond PostgREST's 1,000-row cap.
8. **Navigation, Tasks board, Hierarchy, and Profile**:
   - Expanded nonempty Tasks board columns on initial visit (`src/features/tasks/board-columns.ts`, `tasks-workspace.tsx`) while persisting user toggles.
   - Replaced hardcoded `"ZEN XEA"` / `"Zenxea Headquarters"` in EMS hierarchy & navigation (`ems/organization`, `ems/departments`, `ems-navigation-header`) with the selected organization name.
   - Rendered missing Profile education/experience as `"Unknown"`, gave exempt admins clear `"Admin Account · Onboarding Exempt"` status and review actions, fixed loaded session role precedence in `CurvedSidebar` / `BottomTabBar`, and explained role/feature-gated destinations (`FeatureOrRoleGate`).
9. **Sign-in, MFA, and recovery**:
   - Allowed `/login`, `/forgot-password`, `/mfa-setup`, `/mfa-challenge`, `/auth/confirm`, `/onboarding`, and `/select-organization` below 1024px in `DesktopOnlyGatekeeper` with responsive narrow padding.
   - Added email-link-specific copy on magic-link sign-in, aligned configured 6-digit recovery codes across UI and `/api/auth/verify-otp`, preserved code-only recovery emails, and standardized loopback origin handling (`getSiteUrl(request)` + `supabase/config.toml` redirect allowlist for `127.0.0.1` and `localhost`).

## Verified Local Checks (Latest Run)

- **TypeScript (`npx tsc --noEmit --incremental false`)**: Passed (`0` errors).
- **Full Unit Suite (`npx vitest run tests/unit`)**: Passed (`52` files, `295` tests).
- **Production Build (`npm run build` with `NEXT_PUBLIC_DEMO_MODE=false` / disabled)**: Clean `.next` build (`54` static/dynamic pages, exit code `0`).
- **Fresh Install & Upgrade Replay (`npx supabase db reset --local`, `verify-item1.mjs`, `verify-item3.mjs`)**: Passed — fresh reset applied all migrations through `20261128000005` + `seed.sql`; legacy upgrade replay preserved historical records and applied all target schema/trigger effects; pre-hire attendance repair scan & review passed.
- **Database Schema Contract (`tests/database/schema-meta.test.ts`)**: Passed (`10/10`). Also passed cleanly on local DB: `cross-tenant-isolation.test.ts` (`32/32`) and `cron-timezone-isolation.test.ts` (`4/4`).
- **Two-Organization & Production E2E (`verify-item10-journeys.mjs` & `verify-two-org-e2e.mjs`)**: Both passed end to end against `next start` with demo routes disabled (`404` on `/api/demo/state` and `/gallery`), narrow-width auth screens (`420x800`), Task Types, dynamic Org Hierarchy, Exempt Profile/`Unknown`, EMS Employee search→detail→Back, expanded Tasks board, Notifications/holiday publish, KPI `?date=` correction link, multi-org switcher, and cross-instance Mailpit MFA recovery.
- **Documentation & Secrets (`npm run verify:docs`, `npm run scan:secrets`)**: Passed cleanly.

## Remaining Local / Legacy Classification

- `tests/database/leave-rpcs.test.ts` ran `26/28`; 2 cases fail against the refreshed late-November seed fixtures because `2026-11-23` is already locked/punched in `seed.sql` (date-coupled legacy fixture expectation, not an approval regression — atomic two-org concurrent leave/correction checks passed in `verify-two-org-e2e.mjs`).
- `tests/database/admin-routes-integration.test.ts` requires `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` in shell env so its localhost safety guard does not match `.env.local`'s staging API URL.
- Legacy policy/grant/RLS snapshot DB tests (`f8-admin`, `f9-retention`, `f11-design`, `grants-snapshot`, `policy-inventory`, `rpc-reconciliation`, etc.) were not re-run in full after the late-November migrations.

## Staging-Only Checks Required Before Cutover

- Apply migrations `20261128000001` through `20261128000005` on staging and inspect/run `scan_pre_hire_absent_records(org_id, true)` for any pre-hire locked payroll absence repair proposals.
- Confirm build/deployment env omits `NEXT_PUBLIC_DEMO_MODE` (or keeps `"false"`), sets staging Supabase URL/keys, `CRON_SECRET`, `MFA_RECOVERY_HMAC_SECRET`, Upstash Redis rate-limit store, and real SMTP/Resend credentials.
- Exercise in staging with a real inbox: fresh, expired, and reused magic links; separate password-reset 6-digit OTP verification and subsequent password login; email delivery/bounce handling; hosted Supabase MFA (TOTP setup, challenge, and lost-device reset); and cron schedules (`/api/cron/notifications`, `/api/cron/leave-accrual`).
