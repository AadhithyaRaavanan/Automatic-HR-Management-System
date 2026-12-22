# Project Audit Report: Automatic HR Management System

Audit date: 18 December 2026. Branch `riya`, commit `45fa0ab`. No existing source, configuration or migration file was changed.

This report describes security weaknesses that have not been fixed. Share it only with people who need it, and think twice before committing it to a shared repository.

## 1. Executive Summary

The audit found **113 issues: 2 Critical, 27 High, 64 Medium and 20 Low.** The typecheck, lint and production build pass, but five unit tests fail.

The project should not be used to approve or pay real salaries until the Critical findings and the payroll High findings are fixed. The main risks are:

- **Access control.** HR users can make themselves admin (C1), and an employee may be able to download other people's private files (C2).
- **Payment control.** One person can process their own pay (H4), and future months can be approved at full pay (H5).
- **Pay accuracy.** Retention credits use the wrong amount (H13), revisions can pay twice or too little (H8), and leavers' final pay is not handled (H9).
- **Hidden failures.** Database errors are often ignored, so the app can show success when nothing was saved (H26).

### Findings by component

| Component | Critical | High | Medium | Low | Total |
|---|---:|---:|---:|---:|---:|
| Authentication, sessions and MFA | 1 | 3 | 8 | 1 | 13 |
| Payroll: runs, payouts and persistence | 0 | 8 | 9 | 2 | 19 |
| Payroll engine, LOP and KPI bonus | 0 | 1 | 6 | 1 | 8 |
| Retention credits | 0 | 5 | 3 | 1 | 9 |
| Leave management | 0 | 2 | 7 | 0 | 9 |
| Attendance and regularizations | 1 | 1 | 9 | 1 | 12 |
| Admin, employees and user management | 0 | 2 | 4 | 1 | 7 |
| Onboarding | 0 | 2 | 2 | 2 | 6 |
| KPI module | 0 | 0 | 4 | 0 | 4 |
| Tasks and notifications | 0 | 1 | 3 | 1 | 5 |
| Database, RLS and shared server code | 0 | 1 | 3 | 2 | 6 |
| Frontend pages, hooks and state | 0 | 0 | 2 | 6 | 8 |
| Dependencies, configuration, CI and tests | 0 | 1 | 4 | 2 | 7 |
| **Total** | 2 | 27 | 64 | 20 | 113 |

### Command results

| Check | Command | Result |
|---|---|---|
| TypeScript | `npx tsc --noEmit --incremental false` | **Pass**, 0 errors. Tests and Supabase functions are excluded by `tsconfig.json`. |
| Lint | `npx next lint --no-cache` | **Pass**, 0 errors and 19 warnings |
| Unit tests | `npx vitest run tests/unit` | **Fail**, 5 of 615 tests failed, in 4 of 119 files |
| Production build | `next build`, in a temporary copy with placeholder environment values | **Pass**, 55 static pages. The build skips linting. |
| Secret scan | `node scripts/scan-secrets.mjs` | **Pass**, 714 files |
| Documentation check | `node scripts/verify-docs.mjs` | **Pass** |
| Dependency audit | `npm audit --omit=dev` | **Fail**, 12 vulnerable packages: 1 critical, 4 high, 6 moderate, 1 low |

Most lint warnings are covered by L13, L14 and M42. The other two are minor: a ref used in effect cleanup (`src/app/attendance/page.tsx:249`) and a plain `<img>` tag (`src/app/profile/page.tsx:690`).

### Failing tests

| Test | What happened | Cause |
|---|---|---|
| `tests/unit/employee-delete.test.ts:130` and `:173` | Expected 200, got 500 | The test's database mock has no `.in()` method, which the code now calls. Outdated mock. |
| `tests/unit/payroll-kpi-incentives.test.ts:456` | Expected message not found | The intern exclusion message changed in commit `9bb5f5b`. Outdated test. |
| `tests/unit/payroll-open-period-ui.test.tsx:428` | Expected LOP of 3,889, got 0 | The engine no longer counts unresolved days as LOP in an open month. A product decision is needed on which is right. |
| `tests/unit/walkthrough-and-checkin-ui.test.tsx:48` | The tour contains `/tasks` and `/kpi` | Real defect, see M60. |

### How to read the findings

**Severity**

- **Critical:** lets a user take over privileged access or read other people's private files.
- **High:** can cause wrong payments, data loss, exposure of private data or failure of a main security control.
- **Medium:** causes wrong results or weak protection in specific conditions.
- **Low:** limited effect, or a maintenance problem.

**Evidence**

- **Run** (10): reproduced by running the code, a test or a tool.
- **Read in code** (99): traced in the source, but not reproduced against a running system.
- **Needs confirmation** (4): depends on live settings or behaviour that could not be checked.

## 2. Component-by-Component Flaws

Line numbers refer to commit `45fa0ab`. Code samples show the approach and have not been applied or tested.

### Authentication, sessions and MFA

13 findings: 1 Critical, 3 High, 8 Medium, 1 Low.

#### C1. HR can grant the admin role to anyone, including themselves

- **Severity:** Critical
- **Evidence:** Read in code
- **Location:** `src/app/api/admin/users/update/route.ts` (lines 15, 50, 99-101)
- **Flaw:** The route admits HR callers, allows self-targeting (`allowSelf`) and writes the submitted `role` without checking that the caller is an admin. The sibling route `employees/[id]` does make that check (lines 464-481), so the two paths disagree.
- **Impact:** Any HR account can become an admin, which defeats every admin-only control in the product, including payroll separation of duties. There is also no guard against self-demotion or removing the last admin, and `app_metadata` is not synced with the new role.
- **Recommended fix:** Reject role changes unless the caller is an admin, reject changes to the caller's own role, and refuse to demote the last active admin. Move the rule into one shared function used by both routes.
```ts
if (role !== undefined && role !== current.role) {
  if (caller.role !== "admin") return forbidden("Only admins can change roles.");
  if (targetUserId === caller.userId) return forbidden("You cannot change your own role.");
  if (current.role === "admin" && (await countActiveAdmins(orgId)) <= 1) return conflict("Last admin.");
}
```

#### H1. Most privileged API routes do not enforce MFA

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/lib/supabase/middleware.ts` (line 35); `src/features/auth/require-approved-user.ts` (line 28); `src/features/kpi/auth-helper.ts` (line 27); `src/app/api/payroll/runs/route.ts` (lines 128, 277); `src/app/api/payroll/payouts/initiate/route.ts` (line 18); `src/app/api/payroll/payouts/reconcile/route.ts` (line 40); `src/app/api/payroll/profiles/route.ts` (line 32); `src/app/api/payroll/profiles/bulk/route.ts` (line 25); `src/app/api/payroll/settings/route.ts` (line 61)
- **Flaw:** Middleware returns early for `/api`, so each handler must enforce MFA. All payroll routes, and the shared approval and KPI helpers, pass `requireAal2ForPrivileged: false`. The same setting appears in job titles, attendance calendar, onboarding documents, permissions, workforce count, leave review and request review. Only `verifyAdminRouteCaller` enforces AAL2 (a session that has passed the second factor).
- **Impact:** A stolen HR or admin password is enough to approve payroll, start payouts and read bank details through the API, even though the UI asks for a second factor.
- **Recommended fix:** Make AAL2 the default for admin and HR callers in `resolveTenantCaller`, and require an explicit, commented opt-out for the few self-service routes. Add a test that calls every privileged route with a password-only session and expects 403.

#### H2. The current-password check can be switched off by the user

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/auth/update-password/route.ts` (lines 79-82, 97, 132)
- **Flaw:** The route skips the current-password check when `must_change_password` is set in `user_metadata`. Supabase lets a signed-in user edit their own `user_metadata`. The update also has no AAL2 check and does not revoke other sessions.
- **Impact:** Anyone holding a hijacked session can set the flag, change the password without knowing the old one, and lock the owner out.
- **Recommended fix:** Store the flag in `app_metadata`, which only the service role can write. Require the current password or a fresh recovery session, require AAL2 where a factor is enrolled, and sign out other sessions after the change.

#### H3. "Force sign-out" does not revoke sessions

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/admin/users/force-signout/route.ts` (lines 40-46); `src/app/api/admin/users/deactivate/route.ts` (lines 71-78)
- **Flaw:** Both routes call `auth.admin.signOut(userId, "global")`. The installed SDK expects the user's JWT as the first argument, not their id. The returned error is ignored, and the response says all sessions were revoked.
- **Impact:** After a compromise or dismissal, an admin believes the person is signed out while their sessions still work. Deactivation also bans the account, which limits the damage there, but force sign-out has no effect.
- **Recommended fix:** Revoke by user id through a service-role-only SQL function that deletes the user's rows from `auth.sessions`, check the returned error, and report failure honestly. Access tokens stay valid until they expire, so also check a "revoked after" timestamp in `resolveTenantCaller`.

#### M1. Password expiry and forced change can be cleared by the user

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/lib/supabase/middleware.ts` (lines 228-245)
- **Flaw:** Middleware reads the forced-change and expiry values from user-editable `user_metadata`.
- **Impact:** A user can clear their own forced password change or extend expiry indefinitely.
- **Recommended fix:** Move both values to `app_metadata` or a server-owned table. Same root cause as H2.

#### M2. Removed or invited members can still resolve to an organization

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/auth/tenant-context.ts` (lines 479, 500-600)
- **Flaw:** When there is no membership row, the resolver falls back to the `employees` row and, when several match, takes the first organization (lines 568-575). Members with status `invited` count as active.
- **Impact:** Deleting a membership does not reliably remove access, and people in several organizations can land in the wrong one.
- **Recommended fix:** Treat `organization_members` as the only source of access. Remove the fallback after backfilling missing rows, and accept `active` only.

#### M3. MFA lookup errors are ignored and enrolled users may not be challenged

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/auth/tenant-context.ts` (lines 800-808)
- **Flaw:** Errors from the assurance-level lookup are swallowed. Users who have enrolled a factor are not required to use it when the organization-wide MFA setting is off.
- **Impact:** A temporary auth error lowers protection, and voluntary MFA gives little benefit.
- **Recommended fix:** Deny privileged callers on error, and require AAL2 whenever a verified factor exists.

#### M4. Lost-device MFA reset needs only a password and an email code

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/auth/mfa/reset-lost-device/route.ts` (lines 10-90)
- **Flaw:** A password-only session plus an emailed code removes the second factor.
- **Impact:** Someone with the password and mailbox access bypasses MFA completely, including for admins.
- **Recommended fix:** Require administrator approval for admin and HR accounts, add a waiting period, and notify the user and all admins.

#### M5. Demo mode and rate-limit switches have no production guard

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/lib/config/demo.ts` (lines 7-8); `src/features/auth/rate-limiter.ts` (lines 26-31); `src/app/api/auth/demo-totp/route.ts`; `src/app/api/demo/state/route.ts`
- **Flaw:** Environment flags enable demo endpoints and disable the auth rate limit without checking for production.
- **Impact:** One wrong hosted variable exposes demo state, removes brute-force protection and enables a demo endpoint that can clear MFA factors.
- **Recommended fix:** Return false when `VERCEL_ENV === "production"`, and fail the build if either flag is set there. Check the hosted values now.

#### M6. The login limiter is not atomic and can be used to lock people out

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/auth/rate-limiter.ts` (lines 17-60)
- **Flaw:** The counter is read and then written in separate steps, so parallel attempts can pass together. One limit is keyed by email address alone.
- **Impact:** Brute-force limits can be exceeded, and anyone can lock a colleague out by failing logins with their address.
- **Recommended fix:** Use an atomic increment (Upstash `INCR` with expiry), key on email plus IP, and use delays or a challenge instead of a hard email lockout.

#### M7. Login can break for people in more than one organization

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/auth/login/route.ts` (lines 276, 287, 408, 185-191)
- **Flaw:** Lookups use `.maybeSingle()` by user id, but the unique constraint on `user_id` was dropped in migration 20261128000001, so several rows make the query return an error. Lines 185-191 also page through `listUsers` and auto-confirm unverified emails.
- **Impact:** These users can fail to log in or skip a status check. Auto-confirmation removes proof that the person owns the address.
- **Recommended fix:** Scope lookups by the selected organization and handle several rows. Confirm emails only through the invite or verification flow.

#### M8. Auth cookies are not forced to be secure

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/lib/supabase/middleware.ts` (line 83); `src/app/api/auth/login/route.ts` (line 128)
- **Flaw:** The cookie `secure` option defaults to false even when the request uses HTTPS.
- **Impact:** Session cookies may be sent over plain HTTP if a user reaches a non-HTTPS URL.
- **Recommended fix:** Default `secure` to true for HTTPS requests, in one shared cookie helper used by both files.

#### L1. Cron secret comparison is not timing-safe

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/features/auth/tenant-context.ts` (lines 260-261)
- **Flaw:** The secret is compared with normal string equality.
- **Impact:** A small, theoretical timing leak.
- **Recommended fix:** Compare equal-length buffers with `crypto.timingSafeEqual`.

### Payroll: runs, payouts and persistence

19 findings: 8 High, 9 Medium, 2 Low.

#### H4. Staff can process their own pay

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/payroll/payouts/initiate/route.ts` (lines 25-33); `src/app/api/payroll/runs/route.ts` (lines 439, 850, 897)
- **Flaw:** The self-payout check runs only when the client chooses to send `employeeId`, and the run's real employee is never compared with the caller. Admins are exempt from the self-approval rule, and a creator may approve their own drafts.
- **Impact:** One HR user can start their own payout by leaving out one field. One admin can create, approve and pay their own salary.
- **Recommended fix:** Load the run, then compare `run.employee_id` with the caller on the server for approve, initiate and reconcile. Apply the rule to admins too, with an audited exception only for single-admin organizations.
```ts
if (run.employee_id === caller.employeeId) return forbidden("You cannot process your own payroll run.");
if (action === "approve" && run.created_by === caller.userId) return forbidden("A different person must approve.");
```

#### H5. A future month can be approved at full pay

- **Severity:** High
- **Evidence:** Run
- **Location:** `src/app/api/payroll/runs/route.ts` (lines 438-484, 845-874)
- **Flaw:** Neither single nor batch approval rejects a month that is open or has not started. Running the calculator for February 2027 as of 18 December 2026 gave full gross and net of Rs. 60,000 with no exceptions.
- **Impact:** Salary can be approved and paid for work that has not happened, with nothing warning the reviewer.
- **Recommended fix:** Reject approval until the payroll month has ended in the organization's timezone. Make the calculator return a blocking exception for future months.

#### H6. Batch approve recalculates and approves in one step

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/payroll/runs/route.ts` (lines 438-484)
- **Flaw:** The batch path recalculates each run immediately before approving it, so the stale-data check always passes.
- **Impact:** A reviewer can approve amounts that differ from the ones they saw on screen.
- **Recommended fix:** Send the fingerprint shown to the reviewer with each run. Approve only when it matches; otherwise return the run as "changed, review again".

#### H7. Run status changes can overwrite each other

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/payroll/persistence/payroll-repository.ts` (lines 310-319, 475-481)
- **Flaw:** The update filters by id but not by the status that was read earlier. The draft upsert has the same gap.
- **Impact:** Two people acting at once can both succeed, for example approving a run that was just returned to draft, or starting two payouts.
- **Recommended fix:** Add a compare-and-set condition and treat zero updated rows as a conflict.
```ts
.eq("id", run.id).eq("organization_id", orgId).eq("status", run.status).select("id").maybeSingle();
// no row returned: respond 409
```

#### H8. Payroll revisions can overpay or underpay

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/payroll/persistence/payroll-repository.ts` (lines 512-534, 540-638); `src/features/payroll/mock-data.ts` (lines 1304-1342)
- **Flaw:** There are three linked errors. A failed lookup of earlier paid runs is treated as "nothing paid". Only PAID runs count, although a revision can be created while the earlier payout is still pending. The delta function adds the full net pay of every paid version, although later versions paid only a difference.
- **Impact:** A database error or a pending payout can lead to a second full payment. With versions of 100, 120 and 130, the function treats 220 as already paid instead of 120, so the last 10 is never paid.
- **Recommended fix:** Throw on lookup error. Block revisions until the earlier payout settles. Store the amount actually paid on each run and sum that column.

#### H9. Final salary for leavers is not produced correctly

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payroll-data-loader.ts` (lines 435, 835-847)
- **Flaw:** The calculator prorates by exit date correctly when given one (confirmed by running it), but the loader never selects `exit_date`. The payroll directory lists active employees only.
- **Impact:** Someone still marked active can be scheduled for the full month after leaving. Someone already marked inactive disappears from the run and gets nothing.
- **Recommended fix:** Select `exit_date`, pass it to the calculator, and include employees whose employment overlaps the payroll month whatever their current status.

#### H10. Employment category edits never reach payroll

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/employees/[id]/route.ts` (lines 335, 496); `src/features/payroll/server/payroll-data-loader.ts` (line 845)
- **Flaw:** A comment says the `employees` table has no `employment_category` column, so the edit is saved only to onboarding JSON. Migration 20261117000002 (line 89) adds that column, and payroll reads it.
- **Impact:** Changing someone from intern to full-time appears to save but is lost on reload, and payroll keeps using the old category for the KPI bonus and retention.
- **Recommended fix:** Write the column on `employees` and stop using the JSON copy as a second source.

#### H11. Paid leave can be turned into loss of pay (LOP)

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payroll-data-loader.ts` (lines 1065-1088, 757-824, 379, 403, 1441)
- **Flaw:** The quota calculation subtracts the full length of leave that crosses a month boundary, and counts leave used in later months. Query errors are not detected because the client returns them instead of throwing, so the `.catch` handlers never run. Failed policy loads silently use defaults.
- **Impact:** Employees can lose pay for leave they were entitled to. A temporary database error can change pay across the organization with no visible failure.
- **Recommended fix:** Count only the days inside the payroll month, and only leave up to that month. Check `error` on every query, and stop the calculation if attendance, leave or policy data did not load.

#### M9. A payout can be marked paid without checking the amount

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payout-reconciliation.ts` (lines 37, 291-293)
- **Flaw:** `settledAmount` is optional, and a missing amount counts as a match.
- **Impact:** A partial or wrong transfer is recorded as fully paid.
- **Recommended fix:** Require the amount for every SETTLED result, and send runs without it to RECONCILIATION_REQUIRED.

#### M10. The duplicate bank reference check can fail silently

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payout-reconciliation.ts` (lines 231-256)
- **Flaw:** Lookup errors are treated as "no duplicates". No unique index on the payout reference was found in the migrations.
- **Impact:** One bank transfer can be recorded against two payroll runs.
- **Recommended fix:** Add a unique partial index on organization and payout reference, and stop on lookup error.

#### M11. The payout webhook lacks replay protection and correct attribution

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payout-reconciliation.ts` (line 313); `src/app/api/payroll/payouts/reconcile/route.ts`
- **Flaw:** The signed callback has no timestamp check, its actions are recorded as done by the run creator or employee, and a late SETTLED after a FAILED is refused.
- **Impact:** Old callbacks can be replayed, the audit trail names the wrong person, and a real payment may never be recorded.
- **Recommended fix:** Sign and check a timestamp, store processed event ids, use a dedicated system actor, and route a late settlement to manual review.

#### M12. Stale-run detection misses inputs that change pay

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/persistence/payroll-repository.ts` (lines 122-180); `src/features/payroll/server/payroll-data-loader.ts` (line 1191)
- **Flaw:** The fingerprint leaves out designation, expected office days, the earnings and deductions inside salary segments, and (when the KPI bonus is off) employment category. Fractional KPI overrides can also be rounded differently when reloaded.
- **Impact:** Some changed runs are approved as current, and some unchanged runs are reported as stale.
- **Recommended fix:** Build the fingerprint from the complete normalized calculator input, in one function.

#### M13. Revisions drop the KPI incentive amount

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/persistence/payroll-repository.ts` (lines 579-606)
- **Flaw:** The revision insert omits `kpi_incentive_amount`.
- **Impact:** Revised runs show no KPI bonus in that column, so reports and payslips can disagree with net pay.
- **Recommended fix:** Share one row-mapping function between draft creation and revision.

#### M14. Failed payroll audit writes are ignored

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/persistence/payroll-repository.ts` (line 207)
- **Flaw:** The returned insert error is never checked.
- **Impact:** Approvals and payouts can complete with no audit record.
- **Recommended fix:** Write the status change and the audit row in one SQL function, so both succeed or neither does.

#### M15. Placeholder payment details do not block a payout

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payroll-data-loader.ts` (line 193)
- **Flaw:** A missing UPI id is replaced with `upi-on-file@upi`.
- **Impact:** A payout can be started to a destination that does not exist.
- **Recommended fix:** Return null and raise a blocking "payment details missing" exception.

#### M16. Payroll queries will truncate or slow down as data grows

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payroll-data-loader.ts` (lines 478-488); `src/features/payroll/server/retention-credits-service.ts` (lines 202-209); `supabase/config.toml` (line 18)
- **Flaw:** Payroll history and the retention ledger are read without paging, while the configured API limit is 1,000 rows. Loading also runs about ten queries for each employee.
- **Impact:** Totals become silently wrong after 1,000 rows, and the overview page gets slower with headcount.
- **Recommended fix:** Page through results or aggregate in SQL, and load attendance, leave and KPI data for all employees in single queries.

#### M17. Opening the payroll overview writes to the database

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payroll-data-loader.ts` (lines 568-596)
- **Flaw:** A read request creates missing payroll profiles.
- **Impact:** Prefetches and refreshes cause writes, and two simultaneous requests can conflict.
- **Recommended fix:** Create profiles when an employee is added or through an explicit sync action.

#### L2. A query uses a payroll status that is not defined

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/features/payroll/persistence/payroll-repository.ts` (line 526)
- **Flaw:** The filter includes `PUBLISHED`, which is not a known run status.
- **Impact:** No direct failure, but it misleads readers.
- **Recommended fix:** Remove it and type the list with the shared status union.

#### L3. Errors loading payslip notifications are hidden

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/app/api/payroll/my-payslips/route.ts` (lines 99-106)
- **Flaw:** The notification query reads only `data`, so an error becomes an empty list.
- **Impact:** Employees see "no notifications" when the query failed.
- **Recommended fix:** Check and log the error.

### Payroll engine, LOP and KPI bonus

8 findings: 1 High, 6 Medium, 1 Low.

#### H12. Employees with "intern" inside their job title are treated as interns

- **Severity:** High
- **Evidence:** Run
- **Location:** `src/features/payroll/engine/retention-credits.ts` (line 131)
- **Flaw:** The check looks for the letters "intern" anywhere in the title. When run, "Internal Auditor" and "International Sales" were both classed as interns.
- **Impact:** These employees wrongly lose retention credits and KPI bonuses.
- **Recommended fix:** Prefer `employment_category`, and use a whole-word match only as a fallback.
```ts
return category ? category === "intern" : /\bintern(ship)?s?\b/i.test(designation ?? "");
```

#### M18. 24-day mode can deduct more than a day's pay for a day

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/engine/calculator.ts` (lines 227-237)
- **Flaw:** Each absence deducts 1/24 of salary, while a month can have about 26 scheduled days.
- **Impact:** Someone absent all month reaches zero before all absences are counted, and part-month absences are charged above the real daily rate.
- **Recommended fix:** Confirm the intended policy. If 24 is the fixed divisor, document it and cap the total deduction; otherwise divide by scheduled days.

#### M19. Mid-month salary changes reprice the whole month

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/engine/calculator.ts` (lines 110, 198-201); `src/features/payroll/engine/types.ts` (line 266)
- **Flaw:** The calculator supports salary segments, but no code supplies them. The segment calculation can also add up to more than 100% of a month.
- **Impact:** A raise on the 20th is paid from the 1st.
- **Recommended fix:** Build segments from salary history with effective dates, and check that segment days add up to the month.

#### M20. A manual KPI override has no upper limit and applies to interns

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/engine/calculator.ts` (lines 310-327); `src/app/api/payroll/runs/route.ts` (lines 713-736)
- **Flaw:** A manual override skips both the bonus cap and the intern exclusion.
- **Impact:** A typing mistake or misuse can produce any bonus amount.
- **Recommended fix:** Apply the cap and eligibility rule after the override. Allow exceptions only with a reason and a second approver.

#### M21. Half-day weekly offs are counted as full days

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/engine/reconciler.ts` (lines 542-543)
- **Flaw:** The reconciler treats a half-day weekly off as a full day.
- **Impact:** Scheduled and payable days are wrong for organizations using half Saturdays.
- **Recommended fix:** Carry a 0.5 weight through the calendar and add test cases.

#### M22. Every approved regularization becomes a full present day

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payroll-data-loader.ts` (lines 1010-1015)
- **Flaw:** The requested type and times are ignored.
- **Impact:** A correction for a half day or a missed check-out is paid as a full day.
- **Recommended fix:** Derive the day status from the approved times using the normal attendance rules.

#### M23. Incomplete KPI data is reported as complete

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payroll-data-loader.ts` (lines 1144-1151)
- **Flaw:** Partial data does not change the completeness flag.
- **Impact:** Bonuses can be calculated from missing scores without a warning.
- **Recommended fix:** Pass through a "partial" state and block approval while it is set.

#### L4. Dead code and one-rupee rounding differences

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/features/payroll/engine/calculator.ts` (lines 218-240)
- **Flaw:** Commented-out calculation code remains, and rounded parts may differ from the rounded total by Rs. 1.
- **Impact:** The code is harder to audit, and payslips may not add up exactly.
- **Recommended fix:** Delete the old code, and put the rounding difference in one named line item.

### Retention credits

9 findings: 5 High, 3 Medium, 1 Low.

#### H13. Retention credit is calculated from the wrong amount

- **Severity:** High
- **Evidence:** Run
- **Location:** `src/features/payroll/engine/retention-credits.ts` (lines 231-268)
- **Flaw:** The function reads `proratedBaseBeforeUnpaid` and `unpaidDeduction`, which the calculator never returns, so it falls back to net pay. When run with a salary of Rs. 60,000 and net pay of Rs. 70,000, the basis was Rs. 70,000.
- **Impact:** Bonuses raise the credit and unrelated deductions lower it, so accrued balances are wrong.
- **Recommended fix:** Return the prorated base and unpaid deduction from the calculator with a shared type, remove the fallback, and recalculate existing credits after review.

#### H14. Leavers cannot receive their retention release

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/retention-credits-service.ts` (lines 194-199, 499)
- **Flaw:** Inactive employees are filtered out, but release requires a relieving date that has passed.
- **Impact:** The employees entitled to a release disappear from the screen used to pay them.
- **Recommended fix:** Include inactive employees who have an open retention account.

#### H15. Credit is not reversed when payable salary becomes zero

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/retention-credits-service.ts` (lines 514-531)
- **Flaw:** The sync skips employees whose payable amount is zero, including when an earlier credit exists for that month.
- **Impact:** Credits remain for months that were later corrected to unpaid.
- **Recommended fix:** When a credit already exists, write a reversal entry for the difference, even if the new amount is zero.

#### H16. A retention payout can skip approval

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/retention-credits-service.ts` (lines 796-805, 845)
- **Flaw:** The rule that approver and releaser must differ applies only if an approver already exists. PAID is accepted without approval, and the same person is then recorded as both.
- **Impact:** One person can release money alone, and the record looks as if it was properly approved.
- **Recommended fix:** Require status APPROVED and a different approver before PAID. Enforce the same rule with a database constraint or trigger.

#### H17. Admins can edit retention payment states directly in the database without MFA

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `supabase/migrations/20261217000002_retention_credits.sql` (lines 67-125)
- **Flaw:** Signed-in users have full write grants on retention credits and accounts. The policies limit this to admins of the organization but do not require AAL2.
- **Impact:** An admin session without a second factor can set PAID or approval fields through the Supabase REST API, skipping all application checks.
- **Recommended fix:** Revoke INSERT, UPDATE and DELETE from `authenticated` in a new migration, and write only through the server.

#### M24. A second release in the same month is lost

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/retention-credits-service.ts` (lines 834-885)
- **Flaw:** Ledger entries are keyed by month and a fixed version, and duplicates are ignored. The account is still marked PAID. A PAID account can also be changed to FORFEITED.
- **Impact:** The ledger and the account disagree about money paid.
- **Recommended fix:** Use a unique id for each release, treat a conflict as an error, and define the allowed status changes.

#### M25. Ledger and account updates are not atomic

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/retention-credits-service.ts` (lines 626-635, 676-689, 923-951)
- **Flaw:** They are separate writes whose errors are ignored. Accrual also continues after a release.
- **Impact:** A partial failure leaves balances that cannot be explained from the ledger.
- **Recommended fix:** Use one SQL function that locks the account, writes the ledger and updates the balance.

#### M26. The notice end date can skip a month

- **Severity:** Medium
- **Evidence:** Run
- **Location:** `src/features/payroll/engine/retention-credits.ts` (lines 154-164)
- **Flaw:** Month addition overflows. Two months after 31 December 2026 returned 3 March 2027.
- **Impact:** Release dates are late for notices given at the end of a month.
- **Recommended fix:** Clamp to the last day of the target month, giving 28 February 2027.

#### L5. Notice length and timezone are fixed in the interface text

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/features/payroll/components/retention-credits-tab.tsx`
- **Flaw:** The text says "2-month" and Asia/Kolkata regardless of settings.
- **Impact:** It is wrong for organizations with other settings.
- **Recommended fix:** Read both values from the retention policy.

### Leave management

9 findings: 2 High, 7 Medium.

#### H18. A missing balance record allows unlimited leave

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/leave/zenxea-leave-engine.ts` (lines 413-420); `src/features/leave/leave-review.ts` (lines 370, 456)
- **Flaw:** When the employee has no balance row, both the limit check and the deduction are skipped.
- **Impact:** New employees or new leave types get paid leave with no limit and no record.
- **Recommended fix:** Treat a missing row as zero balance, or create it from the policy in the same transaction.

#### H19. Leave requests notify HR in every organization

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/leave/requests/route.ts` (lines 791-815)
- **Flaw:** The recipient query selects all HR and admin users without filtering by organization.
- **Impact:** Employee names and leave dates are sent to other companies using the product.
- **Recommended fix:** Filter recipients by the caller's organization, and add a test with two organizations.

#### M27. The earned-leave service rule is never applied

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/leave/requests/route.ts` (lines 48-53, 669); `src/features/leave/components/apply-leave-modal.tsx` (line 97)
- **Flaw:** The code reads `joining_date` or `hire_date`, but the column is `joined_on`.
- **Impact:** Employees can take earned leave before completing 12 months.
- **Recommended fix:** Use `joined_on` in both places, and generate database types so wrong column names fail the typecheck.

#### M28. SQL accrual and the TypeScript leave engine disagree

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `supabase/migrations/20261216000003_leave_ledger_structure_and_cleanup.sql` (lines 253-385); `src/features/leave/zenxea-leave-engine.ts` (lines 203-332)
- **Flaw:** The SQL job ignores the joining date, the 45-day cap and the service rule that the TypeScript engine applies.
- **Impact:** Balances differ depending on which path last ran.
- **Recommended fix:** Keep the rules in one place, preferably SQL, and test it with the cases used for the TypeScript engine.

#### M29. Any employee can create a paid leave type

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/leave/requests/route.ts` (lines 580-617)
- **Flaw:** An unknown leave code in a request creates a new paid type with no role check.
- **Impact:** Employees can invent leave types, which also have no balance row (see H18).
- **Recommended fix:** Reject unknown codes, and allow only HR and admins to create types.

#### M30. Leave balances can be overwritten by simultaneous actions

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/leave/leave-review.ts` (lines 457-464); `src/app/api/leave/requests/route.ts` (lines 999-1005)
- **Flaw:** Balances are read and then written back, and the cancel update result is ignored. Overlap checks on submission have the same gap.
- **Impact:** Two approvals can deduct only once, and cancelled leave may not be returned.
- **Recommended fix:** Use one SQL function that changes the balance by a difference while holding a row lock, and add an exclusion constraint for overlapping requests.

#### M31. Leave can change after payroll is final

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/leave/leave-review.ts` (lines 336-353); `src/app/api/leave/requests/route.ts` (lines 999-1005)
- **Flaw:** Approval and cancellation do not check for a finalized payroll month. Errors in the locked-day check are ignored.
- **Impact:** Paid payroll no longer matches leave records.
- **Recommended fix:** Block the change or create a payroll revision, and treat lookup errors as locked.

#### M32. Managers can miss team requests

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/leave/requests/route.ts` (line 329)
- **Flaw:** The query takes 200 requests from the whole organization and then filters to the manager's team.
- **Impact:** In larger organizations, some pending requests are invisible to their approver.
- **Recommended fix:** Filter by team in the query and add paging.

#### M33. Leave accrual and payroll drafts are not scheduled in the repository

- **Severity:** Medium
- **Evidence:** Needs confirmation
- **Location:** `vercel.json`; `src/app/api/cron/leave-accrual/route.ts`; `src/app/api/cron/payroll-drafts/route.ts`
- **Flaw:** `vercel.json` schedules only notifications. No database schedule was found in the migrations. An external scheduler may exist.
- **Impact:** If there is none, leave never accrues and payroll drafts are never created automatically.
- **Recommended fix:** Confirm the live schedule, then add both jobs to `vercel.json` with failure alerts. Validate the payroll month parameter too.

### Attendance and regularizations

12 findings: 1 Critical, 1 High, 9 Medium, 1 Low.

#### C2. A regularization request can be used to read other people's files

- **Severity:** Critical
- **Evidence:** Read in code
- **Location:** `src/app/api/requests/regularizations/route.ts` (lines 148-153, 281-285); `src/app/api/requests/regularizations/attachment/route.ts` (lines 109-125); `src/features/requests/regularization-attachments.ts`
- **Flaw:** The create route accepts a storage bucket and path from the browser and saves them unchecked. The attachment route later downloads that bucket and path with the service role. The owner of a request may always view its attachment.
- **Impact:** An employee can attach the path of another person's onboarding document, such as a PAN card, Aadhaar card or bank proof, and download it, including from another organization. They must know or guess the path. Folder and file names are built from employee details rather than random values, which makes guessing easier.
- **Recommended fix:** Never accept a bucket or path from the client. Store uploads server-side, return an opaque id, and look the path up by id, user and organization. As an immediate patch:
```ts
const prefix = `regularizations/${orgId}/${userId}/`;
if (bucket !== REGULARIZATION_BUCKET || !path.startsWith(prefix) || path.includes("..")) {
  return badRequest("Invalid attachment.");
}
```
Repeat the check when downloading, because unsafe rows may already exist, and search existing rows for paths outside the expected prefix.

#### H20. Attachments can run scripts on the application's own domain

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/requests/regularizations/attachment/route.ts` (lines 105-121, 138-151, 156-157)
- **Flaw:** The route serves attachments inline with the file type supplied by the uploader. The content security policy allows inline scripts. The route also redirects to any saved `document_url`.
- **Impact:** An employee can submit an HTML file that runs with the reviewing manager's or HR user's session. The redirect can send reviewers to a phishing page.
- **Recommended fix:** Allow only PNG, JPEG and PDF after checking the file's contents, send `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`, and remove the external redirect.

#### M34. Managers can see regularizations from the whole organization

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/requests/regularizations/route.ts` (lines 25-36, 60); `src/app/api/requests/regularizations/attachment/route.ts` (lines 95-97)
- **Flaw:** The list is not limited to a manager's team. Rows without an organization are shown to everyone, and the attachment route skips the organization check when a row is missing.
- **Impact:** Managers see private reasons and attendance data for people they do not manage.
- **Recommended fix:** Filter by direct reports and active department assignments, and require an organization match.

#### M35. Regularization can report success without saving

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/requests/regularizations/route.ts` (lines 249-263, 275)
- **Flaw:** A missing table returns a made-up success response, and attachment save failures are ignored.
- **Impact:** An employee believes a correction was filed, and later loses pay.
- **Recommended fix:** Return an error in both cases.

#### M36. Regularization validation blocks night shifts and allows future dates

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/requests/regularizations/route.ts` (lines 170, 177-183)
- **Flaw:** Start and end times are compared as text, so a shift crossing midnight is rejected. There is no future-date check, and the duplicate check uses `.maybeSingle()`, which returns an error once duplicates exist.
- **Impact:** Night workers cannot file corrections, and invalid future corrections can affect payroll.
- **Recommended fix:** Compare full timestamps with an overnight rule, reject future dates, and add a unique index for open requests.

#### M37. Breaks between midnight and 05:30 IST are missing

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/attendance/breaks/route.ts` (lines 61, 80)
- **Flaw:** The route uses the UTC date, while attendance is stored under the local work date.
- **Impact:** Breaks disappear for night shifts and early starts.
- **Recommended fix:** Use the shared organization-timezone date helper.

#### M38. Heartbeats and breaks can overwrite each other

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/attendance/heartbeat/route.ts` (lines 89-102); `src/app/api/attendance/breaks/route.ts` (lines 178-240)
- **Flaw:** Both routes read and rewrite the whole JSON note on the attendance session.
- **Impact:** A break start or end can be lost.
- **Recommended fix:** Store breaks in their own table, or use an atomic JSON update.

#### M39. Any employee can run timeouts for the whole organization

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/attendance/process-timeouts/route.ts` (lines 24-75, 100); `src/features/attendance/session-timeout.ts` (lines 100-109)
- **Flaw:** The route has no role check, changes data on GET, and returns every timed-out session. A fallback query drops the organization filter.
- **Impact:** Employees can see colleagues' sessions and end stale ones. The fallback can touch other organizations.
- **Recommended fix:** Limit it to the cron secret or HR and admin, use POST only, and always filter by organization.

#### M40. Abandoned sessions are credited until the end of the shift

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/features/attendance/session-timeout.ts` (lines 168-175, 271-294)
- **Flaw:** The comment describes ending a session at the last activity after 20 minutes idle. The code credits time up to the shift end plus 20 minutes.
- **Impact:** Worked hours are overstated for people who leave without checking out.
- **Recommended fix:** Confirm the intended policy, make the code match it, and add a test.

#### M41. Check-in and check-out hide failures

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/attendance/check-in/route.ts` (lines 234-239); `src/app/api/attendance/checkout/route.ts` (lines 238-241, 267-272)
- **Flaw:** Errors from `recalculate_day` are ignored. The check-out update does not require the session to still be open.
- **Impact:** Daily totals used by payroll can be out of date, and a double click can replace the first check-out time.
- **Recommended fix:** Check the RPC error and queue a retry, and add `.is("check_out_at", null)` to the update.

#### M42. Heartbeats may not start after sign-in

- **Severity:** Medium
- **Evidence:** Needs confirmation
- **Location:** `src/features/attendance/context/attendance-context.tsx` (lines 237-265, 185, 328)
- **Flaw:** The effect uses `hasAuthenticatedSession` but leaves it out of its dependencies. ESLint reports the same kind of problem at lines 185, 265 and 328.
- **Impact:** If the session loads after the first render, heartbeats may never start, and the person can be timed out while working.
- **Recommended fix:** Add the missing dependencies and test the case where authentication finishes late.

#### L6. Break notes can be stored inside each other

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/app/api/attendance/breaks/route.ts` (line 228)
- **Flaw:** A note that already contains JSON is wrapped again.
- **Impact:** Notes grow and become hard to read.
- **Recommended fix:** Parse first, and write one fixed shape.

### Admin, employees and user management

7 findings: 2 High, 4 Medium, 1 Low.

#### H21. Setting a user inactive from the edit form fails halfway

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/admin/users/update/route.ts` (lines 84-88, 104-134); `src/app/api/employees/[id]/route.ts` (lines 510-513, 534-546); `supabase/migrations/20261107000008_multi_tenancy_and_workforce.sql` (line 65)
- **Flaw:** Both routes write `inactive` to `organization_members.status`, but the database allows only `active`, `suspended` and `invited`. The employee row is updated first.
- **Impact:** The request returns an error after changing the employee row. The membership stays active, so the person may keep access.
- **Recommended fix:** Map inactive to `suspended`, and update both tables in one SQL function.

#### H22. Deleting an employee can destroy history and then fail

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/admin/delete-employee.ts` (lines 162-173, 183-205, 248-255); `supabase/migrations/20261217000003_retention_credits_append_only_ledger.sql` (line 96)
- **Flaw:** Child records are deleted first, one table at a time, with errors ignored and no organization filter. The employee row is deleted last. The append-only retention ledger blocks that last step for anyone with retention entries. The payroll safety check ignores query errors and misses the FAILED and RECONCILIATION_REQUIRED states.
- **Impact:** Attendance, leave and task history can be lost permanently while the employee remains.
- **Recommended fix:** Archive instead of deleting. If deletion is required, run all checks first and do everything in one SQL transaction.

#### M43. Admin actions report success when they failed

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/admin/users/reset-mfa/route.ts` (lines 54-63, 92); `src/app/api/admin/users/shift/route.ts` (lines 55-80)
- **Flaw:** MFA factor deletion errors and shift update errors are not reflected in the response.
- **Impact:** Admins believe a security or schedule change happened when it did not.
- **Recommended fix:** Collect errors and return a failure or partial result.

#### M44. HR can change an administrator's status

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/admin/users/update/route.ts` (lines 84-88); `src/app/api/employees/[id]/route.ts` (lines 510-514)
- **Flaw:** The dedicated deactivation route is limited to admins, but the two edit routes accept a status change from HR without checking the target's role.
- **Impact:** HR can mark an administrator's employee record inactive. Today the membership update then fails (see H21); once that is fixed, HR could lock administrators out.
- **Recommended fix:** Allow only admins to change the status of admins, protect the last active admin, and fix this together with H21.

#### M45. Large bulk imports may time out halfway

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/admin/users/bulk-import/route.ts` (lines 68-75)
- **Flaw:** Up to 250 invitations are sent one after another, and no route sets `maxDuration`. The check for emails in other organizations is not paged.
- **Impact:** An import may stop partway with no clear record, and duplicate checks become unreliable after 1,000 rows.
- **Recommended fix:** Put invitations in a job table, process small batches, and show a result for each row.

#### M46. The departments page shows sample data as real after a failure

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/admin/departments/page.tsx` (lines 68-71, 80-93)
- **Flaw:** When the API fails, the page shows demo data from local storage and labels people as admin.
- **Impact:** Admins may act on records that do not exist.
- **Recommended fix:** Show an error with a retry button, and use sample data only in demo mode.

#### L7. A personal email address is hardcoded

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/app/api/demo/state/route.ts` (line 37); `src/features/kpi/auth-helper.ts` (line 43)
- **Flaw:** A real person's address is in the source code.
- **Impact:** This exposes personal data and creates hidden special behaviour.
- **Recommended fix:** Remove it, or replace it with an example address.

### Onboarding

6 findings: 2 High, 2 Medium, 2 Low.

#### H23. Candidates can write their own verification data

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/onboarding/draft/route.ts` (lines 74-75); `src/app/api/hr/onboarding/approve/route.ts` (lines 109-115); `src/app/api/employees/[id]/route.ts` (line 163)
- **Flaw:** The draft route merges the whole `education_details` object sent by the candidate. The same object stores HR's document approvals, employment category and hourly permissions, which other routes trust.
- **Impact:** A candidate can change their own employment category or permissions. They can also mark documents approved, which counts whenever a document has no separate status of its own.
- **Recommended fix:** Accept only named candidate fields through a strict schema, and store HR decisions in separate columns that candidates cannot write.

#### H24. Onboarding files are exposed across organizations at the storage layer

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `supabase/migrations/20261116230000_onboarding_notes.sql` (lines 205-223)
- **Flaw:** The upload policy lets any signed-in user write to any path in the bucket. The view policy lets HR or admins of any organization read every file.
- **Impact:** HR at one company can read identity and bank documents from another. Any user can plant files in someone else's folder. The live policies were not checked.
- **Recommended fix:** Use `organization/user/file` paths and check both folders in the policies, or remove direct access and use server-issued signed URLs.

#### M47. An approved person can resubmit and lose access

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/onboarding/complete/route.ts` (lines 278-343)
- **Flaw:** The route never rejects an approved profile. It always sets the status back to submitted and under review, and replaces bank details. The draft route does have this lock. The upload route also has no status check.
- **Impact:** A repeated request can lock out an active employee and change their bank details without approval.
- **Recommended fix:** Allow submission only from draft or changes-requested states, checked in the update itself. Use a reviewed process for later bank changes.

#### M48. Identity and bank numbers are stored without extra protection

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/onboarding/complete/route.ts` (lines 331-334); `src/app/onboarding/page.tsx` (line 275)
- **Flaw:** PAN, Aadhaar and bank numbers are stored as plain text. The document list is also kept in browser session storage.
- **Impact:** A database leak or an over-broad query exposes complete identity details.
- **Recommended fix:** Encrypt these columns, return masked values by default, log each full view, and stop caching the list.

#### L8. Onboarding profile update is not filtered by organization

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/app/api/onboarding/profile/route.ts` (lines 180-182)
- **Flaw:** The update filters by user only.
- **Impact:** People with profiles in two organizations can have both changed.
- **Recommended fix:** Add the organization filter.

#### L9. Certificate check relies on the file name

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/app/api/onboarding/complete/route.ts` (line 209)
- **Flaw:** The required qualification document is partly matched by file name.
- **Impact:** A wrong file with the right name passes.
- **Recommended fix:** Use the stored document type only.

### KPI module

4 findings: 4 Medium.

#### M49. KPI settings accept invalid weights

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/kpi/settings/route.ts` (lines 107-118)
- **Flaw:** A weight of 1 on a percentage scale is read as 100%. Negative weights are accepted, and a later object spread replaces the cleaned overall target with the raw value.
- **Impact:** Scores and the bonuses based on them can be wrong.
- **Recommended fix:** Store one scale only, require weights from 0 to 100 that total 100, and apply cleaned values last.

#### M50. KPI adjustments have no limit or period check

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/kpi/adjustments/route.ts` (line 51)
- **Flaw:** Any size is accepted, including for closed months.
- **Impact:** Scores can be pushed up to raise a bonus after the period has ended.
- **Recommended fix:** Set a maximum, reject closed periods, and require a reason and an audit entry.

#### M51. Invalid KPI ratings become 3

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/kpi/reviews/route.ts` (lines 121-127, 136-137)
- **Flaw:** Bad ratings are replaced with a default, and dates are not validated.
- **Impact:** Mistakes are stored as real average reviews.
- **Recommended fix:** Return 400 with field errors.

#### M52. The self-review lock opens when its check fails

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/kpi/self-reviews/route.ts` (lines 219-246)
- **Flaw:** A failed lock query is treated as unlocked.
- **Impact:** Submitted reviews can be changed during a database problem.
- **Recommended fix:** Return an error when the lock state cannot be read.

### Tasks and notifications

5 findings: 1 High, 3 Medium, 1 Low.

#### H25. Task notifications are never sent by this route

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/app/api/tasks/notify/route.ts` (line 16)
- **Flaw:** The recipient query filters `organization_members` by `is_active`, a column no migration creates. The error is ignored, and the route returns success with no recipients.
- **Impact:** People are not told about the task events this route handles, and nothing shows the failure.
- **Recommended fix:** Filter by `status = 'active'`, check the error, and add a test against a real schema.

#### M53. Task creation accepts ids from other organizations

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/tasks/route.ts` (lines 68-78, 233-253)
- **Flaw:** Parent task, task type, recurrence and goal ids are saved without checking their organization.
- **Impact:** Records can be linked across companies and may reveal titles or break reports.
- **Recommended fix:** Check each id against the caller's organization, or use foreign keys that include the organization id.

#### M54. Task editing is less strict than task creation

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/tasks/[id]/route.ts` (lines 79-81); `src/app/api/tasks/route.ts` (lines 43-49)
- **Flaw:** Creation requires MFA for privileged users, but editing does not. Managers can also edit any unassigned task.
- **Impact:** The stricter rule can be avoided by editing.
- **Recommended fix:** Use one shared permission function for create, edit, assign and delete.

#### M55. Due-date changes are never recorded in task history

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/api/tasks/[id]/route.ts` (lines 163-169); `supabase/migrations/20261108000014_task_management.sql` (lines 129-141)
- **Flaw:** The insert uses a `payload` column, but the table has `metadata`. The error is ignored.
- **Impact:** The task history is missing every due-date change made here.
- **Recommended fix:** Change `payload` to `metadata` and check the result.

#### L10. Task deletion matches errors too broadly

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/app/api/tasks/[id]/route.ts` (line 224)
- **Flaw:** Error handling depends on a loose text match.
- **Impact:** Unrelated failures can be mistaken for an expected case.
- **Recommended fix:** Match the Postgres error code.

### Database, RLS and shared server code

6 findings: 1 High, 3 Medium, 2 Low.

#### H26. Database errors are widely ignored

- **Severity:** High
- **Evidence:** Read in code
- **Location:** `src/features/payroll/server/payroll-data-loader.ts` (lines 757-824); `src/features/payroll/persistence/payroll-repository.ts` (lines 512-534); `src/app/api/tasks/notify/route.ts` (line 16); `src/app/api/tasks/[id]/route.ts` (lines 163-169)
- **Flaw:** The Supabase client returns `{ error }` instead of throwing, so many `try/catch` and `.catch()` blocks never detect a failed query. The source has 253 empty catch blocks and 617 uses of `as any`, which also hide wrong column names.
- **Impact:** This is the shared cause of many findings here: wrong pay, missing notifications, missing audits and false success messages.
- **Recommended fix:** Add a small helper that throws on error, use it first in payroll, leave and auth, generate Supabase types, and forbid empty catches in ESLint.
```ts
export async function must<T>(query: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}
```

#### M56. The employee insert policy has no organization check

- **Severity:** Medium
- **Evidence:** Needs confirmation
- **Location:** `supabase/migrations/20261127000005_fix_user_roles_grants.sql` (lines 68, 88-92)
- **Flaw:** Signed-in users have an INSERT grant, and the policy checks the role but not the organization.
- **Impact:** HR or an admin in one organization may be able to add employees to another through the REST API.
- **Recommended fix:** Require the row's organization to match the caller's in `WITH CHECK`, or revoke the grant.

#### M57. Any signed-in user can run two privileged database functions

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `supabase/migrations/20261120000001_automated_task_system.sql` (lines 432, 578-579); `supabase/migrations/20261117000002_complete_employee_and_attendance.sql` (lines 108, 582)
- **Flaw:** `dispatch_recurring_tasks` and `generate_next_employee_number` run with owner rights, are callable by signed-in users, and do not check the caller.
- **Impact:** An employee can trigger task creation for all organizations or use up employee numbers.
- **Recommended fix:** Revoke execute from `authenticated` and `PUBLIC`, and grant it to `service_role` only.

#### M58. Duplicate-request protection is unreliable

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/lib/api/idempotency.ts` (lines 16-21)
- **Flaw:** The lookup ignores the endpoint. The key is stored after the action, and insert errors are not noticed.
- **Impact:** Two fast identical requests both run, and reusing a key on another endpoint can return the wrong response.
- **Recommended fix:** Reserve the key first with a unique constraint on organization, endpoint and key, then run the action and store the response.

#### L11. Several policies are too broad if browser access is ever granted

- **Severity:** Low
- **Evidence:** Needs confirmation
- **Location:** `supabase/migrations/20261207000001_payroll_automation_rev2.sql` (lines 132-168, 231); `supabase/migrations/20261116230000_onboarding_notes.sql` (line 140); `supabase/migrations/20261117000002_complete_employee_and_attendance.sql` (lines 196-205)
- **Flaw:** The payroll run policy has no AAL2 requirement and the guard trigger does not protect approval fields. Policies for teams, career history, internships and department heads lack organization checks.
- **Impact:** The migrations do not grant browsers write access, so this is not exploitable from the repository alone. The hosted grants may differ.
- **Recommended fix:** Compare hosted grants with the migrations, then tighten the policies.

#### L12. There are several copies of the database schema

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `supabase/complete_setup.sql`; `supabase/production_schema.sql`; `supabase/migrations_pending/20261107000008_multi_tenancy_and_workforce.sql`
- **Flaw:** The same objects are defined in migrations, pending migrations and two full setup files.
- **Impact:** It is unclear which version production uses.
- **Recommended fix:** Make migrations the only source, generate snapshots from them, and archive the rest.

### Frontend pages, hooks and state

8 findings: 2 Medium, 6 Low.

#### M59. The payroll page opens on a fixed month and breaks the Back button

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `src/app/payroll/page.tsx` (lines 68, 94, 233-251)
- **Flaw:** The default month is hardcoded as `2026-11`, and month 13 passes validation. Month and employee are read from the URL once, after which the page rewrites the URL.
- **Impact:** Users can work on the wrong month, and Back or Forward changes the address without changing the page.
- **Recommended fix:** Default to the current month in the organization's timezone, accept only months 01 to 12, and use the URL as the source of state.

#### M60. The onboarding tour points to pages that may be disabled

- **Severity:** Medium
- **Evidence:** Run
- **Location:** `src/features/tutorial/tutorial-config.ts` (lines 88, 96, 128); `src/lib/features.ts` (lines 32-41); `src/lib/supabase/middleware.ts` (lines 118-119)
- **Flaw:** The tour always includes Tasks and KPI, although feature flags can block both pages. A unit test fails because of this.
- **Impact:** New users can be sent to a blocked page in their first session.
- **Recommended fix:** Filter tour steps with the same feature-flag function used by middleware.

#### L13. Hook dependency and memo warnings

- **Severity:** Low
- **Evidence:** Run
- **Location:** `src/app/admin/departments/page.tsx` (line 97); `src/app/admin/task-types/page.tsx` (line 97); `src/app/onboarding/page.tsx` (line 285); `src/components/shell/app-shell.tsx` (line 506); `src/features/leave/components/apply-leave-modal.tsx` (line 104); `src/features/tasks/components/tasks-workspace.tsx` (lines 570, 1367); `src/features/tutorial/components/onboarding-tour.tsx` (line 407)
- **Flaw:** ESLint reports missing dependencies. `apply-leave-modal` can keep an old organization id, the tour can use an old path, and `formatPerson` changes on every render and defeats four memos.
- **Impact:** Some screens may show old data after navigation, and the task page does extra work.
- **Recommended fix:** Fix each case separately. Wrap `formatPerson` in `useCallback`. Do not silence the rule.

#### L14. Two controls have incorrect accessibility attributes

- **Severity:** Low
- **Evidence:** Run
- **Location:** `src/app/ems/employees/new/page.tsx` (line 505); `src/components/shared/phone-country-input.tsx` (line 182); `src/features/payroll/components/payroll-runs-tab.tsx` (line 1486)
- **Flaw:** Two comboboxes lack required ARIA attributes, and a switch uses `aria-pressed` instead of `aria-checked`.
- **Impact:** Screen readers may not announce the state correctly.
- **Recommended fix:** Add `aria-controls` and `aria-expanded` to the comboboxes, and use `aria-checked` on the switch.

#### L15. Tour completion failure is not noticed

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/features/tutorial/components/onboarding-tour.tsx` (line 361)
- **Flaw:** The result of the save request is not checked.
- **Impact:** The tour can appear again after it was completed.
- **Recommended fix:** Check `response.ok` and retry.

#### L16. The requests page uses the UTC date

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/app/requests/page.tsx` (line 107)
- **Flaw:** "Today" comes from UTC.
- **Impact:** It shows yesterday until 05:30 in India.
- **Recommended fix:** Use the organization-timezone date helper.

#### L17. The settings page has an unused handler that fakes success

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/app/settings/page.tsx` (lines 67-70)
- **Flaw:** The handler shows success without saving.
- **Impact:** No effect now, but it would mislead users if connected.
- **Recommended fix:** Remove it.

#### L18. Several components are too large to change safely

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/features/tasks/components/tasks-workspace.tsx`; `src/features/payroll/components/payroll-runs-tab.tsx`; `src/app/onboarding/page.tsx`
- **Flaw:** They have about 4,900, 3,500 and 2,500 lines. The reports, requests and payroll pages also load more than 300 kB of JavaScript at first.
- **Impact:** Changes are risky and the pages load slowly.
- **Recommended fix:** Split by tab and dialog, load heavy parts on demand, and move logic into tested hooks.

### Dependencies, configuration, CI and tests

7 findings: 1 High, 4 Medium, 2 Low.

#### H27. The installed Next.js version has a critical advisory

- **Severity:** High
- **Evidence:** Run
- **Location:** `package.json`; `next.config.mjs`
- **Flaw:** `npm audit` reports 12 vulnerable production packages: 1 critical (Next.js 14.2.18), 4 high, 6 moderate and 1 low. The Next.js advisories include a middleware authorization bypass, CVE-2025-29927, fixed in 14.2.25. Others involve zod, unzipper, uuid, postcss and minimatch.
- **Impact:** Page protection in this app runs in middleware, so a bypass matters. Vercel's platform may already block this attack, but that was not checked. API handlers do their own sign-in checks.
- **Recommended fix:** Move to the latest patched 14.2.x release now. Plan a supported major version separately: the version npm suggests (16.x) has breaking changes. Review the other packages one by one, and do not run `npm audit fix --force`.

#### M61. Five unit tests fail

- **Severity:** Medium
- **Evidence:** Run
- **Location:** `tests/unit/employee-delete.test.ts` (lines 130, 173); `tests/unit/payroll-kpi-incentives.test.ts` (line 456); `tests/unit/payroll-open-period-ui.test.tsx` (line 428); `tests/unit/walkthrough-and-checkin-ui.test.tsx` (line 48)
- **Flaw:** The causes are listed under "Failing tests" in the summary. Three tests look outdated, one reveals M60, and one shows that the expected open-month LOP rule and the code disagree.
- **Impact:** CI stays red, so new failures are easy to miss.
- **Recommended fix:** Decide the open-month LOP rule first, fix M60, then update the outdated tests.

#### M62. CI misses some checks

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `.github/workflows/ci.yml`; `next.config.mjs` (line 5); `tsconfig.json` (line 25)
- **Flaw:** CI has no lint step and does not run on pushes to the `riya` branch. The build skips linting, and the typecheck excludes tests and Supabase functions.
- **Impact:** Lint and type errors can reach the main branch.
- **Recommended fix:** Add lint, run on all pull requests and active branches, and add a separate typecheck for tests and functions.

#### M63. Important routes have no tests

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `tests/unit`
- **Flaw:** The routes listed under "Test coverage gaps" are not mentioned by any test file. Existing mocks also hide real database rules, such as wrong columns and status values.
- **Impact:** Several High findings here would have been caught by tests against a real schema.
- **Recommended fix:** Start with payout reconciliation, batch payroll, MFA reset, employee deletion and role updates. Run the database tests in CI.

#### M64. Browser security settings are loose

- **Severity:** Medium
- **Evidence:** Read in code
- **Location:** `next.config.mjs` (lines 11, 122)
- **Flaw:** The content security policy allows inline scripts and `eval`, and the image optimizer accepts any host.
- **Impact:** Script injection such as H20 becomes easier to exploit, and the image service can be misused as a proxy.
- **Recommended fix:** Use a nonce-based policy, remove `unsafe-eval` in production, and list the allowed image hosts.

#### L19. The public health endpoint shows internal details

- **Severity:** Low
- **Evidence:** Read in code
- **Location:** `src/app/api/health/route.ts` (lines 49-53)
- **Flaw:** It returns the version and Supabase host.
- **Impact:** This gives attackers small clues.
- **Recommended fix:** Return only a status publicly.

#### L20. The project status document is out of date

- **Severity:** Low
- **Evidence:** Run
- **Location:** `docs/STATUS.md`
- **Flaw:** It says 583 of 583 unit tests pass. The current result is 610 of 615.
- **Impact:** The next person starts from wrong information.
- **Recommended fix:** Update it after the failing tests are fixed.

### Test coverage gaps

These API routes are not mentioned in any test file. The search looked for route paths in test text, so a route tested in another way could be listed here by mistake.

- **Auth:** `auth/mfa/reset-lost-device`, `auth/mfa/send-reset-code`, `auth/organizations`
- **Admin:** `admin/birthdays`, `admin/users/delete`
- **Payroll:** `payroll/payouts/reconcile`, `payroll/profiles`, `payroll/profiles/bulk`, `payroll/runs/batch`
- **Attendance:** `attendance/breaks`, `attendance/check-out`, `attendance/checkin`, `attendance/live-presence`, `time`
- **Onboarding:** `onboarding/documents`, `onboarding/draft`, `hr/onboarding/drive-link`, `hr/onboarding/request-changes`, `hr/onboarding/resend-email`
- **Tasks:** `tasks/[id]/assign`, `tasks/recurrences`, `tasks/recurrences/[id]`, `tasks/types/[id]`, `tasks/workspace`
- **Scheduled jobs:** `cron/notifications`, `cron/payroll-drafts`
- **Other:** `kpi/history`, `leave/export`, `notifications/preferences`, `permissions`, `permissions/review`, `requests/notify`, `workforce/count`

## 3. Unverified / Blocked Checks

| Not checked | Reason | What is needed |
|---|---|---|
| Live database schema, policies, grants and data | The live database was deliberately not touched | Read-only access. Compare its schema, policies and grants with the migrations. |
| Which migrations are applied in production | The project notes say the hosted database has no migration history | A schema comparison against a fresh database |
| Database tests in `tests/database` | They need Docker and a local Supabase reset | Docker, then `supabase db reset` and the database test script |
| Browser end-to-end tests | They need a running app and test accounts | A staging environment with seeded users |
| `verify:release` | It depends on the environments above | The same access |
| Hosted environment variables | No access. Local secret values were not printed. | Confirm demo mode, rate limiting, MFA, feature flags and the cron secret |
| Scheduled jobs | Only `vercel.json` and the migrations were visible | Confirm any external scheduler (M33) |
| Email, payment provider, Upstash and Sentry | No test credentials | Sandbox accounts |
| Attack reproduction | The security findings come from reading code; no attack was attempted | A staging copy with two organizations |
| Whether each package advisory affects this app | Only `npm audit` was run | Review each advisory |

The following areas got only a light review, so missing findings there do not mean the code is correct: KPI scoring internals, the leave ledger module, projects and recurring tasks, team and EMS pages, permission review, export routes, most HR onboarding and KPI goal routes, and the inside of the largest components and data hooks.

## 4. Prioritized Fix Roadmap

### Step 1. Close the access holes, before anything else

1. Restrict role changes to admins (C1). Review recent role changes for misuse.
2. Stop accepting storage paths from the browser (C2) and make attachments safe to open (H20). Search existing rows for suspicious paths.
3. Update Next.js to a patched 14.2.x release (H27).
4. Restrict onboarding files to their own organization (H24).
5. Require MFA on privileged API routes (H1), fix the password-change bypass (H2) and make forced sign-out work (H3).
6. Confirm that demo mode and the rate-limit switch are off in production (M5).

### Step 2. Make payroll safe, before the next payroll run

1. Block self-approval and self-payout (H4) and future or open months (H5).
2. Make payroll stop when data fails to load (H11, H26).
3. Make status changes conflict-safe (H7) and batch approval match what was reviewed (H6).
4. Correct revision payments (H8) and require the settled amount (M9).
5. Fix intern detection (H12), employment category (H10) and leaver pay (H9).
6. Block payouts with missing payment details (M15) and prevent duplicate bank references (M10).

Until this is done, check every payroll run by hand against attendance, leave and earlier payments.

### Step 3. Correct retention and leave balances

1. Fix the retention basis (H13), reversals (H15), leaver releases (H14), approval (H16) and direct database writes (H17).
2. Review and recalculate existing retention balances after the fix.
3. Enforce limits when a balance is missing (H18) and stop cross-organization notifications (H19).
4. Fix the remaining retention problems (M24, M25, M26).
5. Fix the remaining leave problems (M27, M28, M29, M30, M31, M32) and confirm the schedules (M33).

### Step 4. Repair broken employee workflows

1. Fix deactivation (H21) and replace deletion with archiving (H22).
2. Separate HR decisions from candidate data (H23) and lock approved onboarding (M47).
3. Restore task notifications (H25) and due-date history (M55).
4. Fix regularizations (M34, M35, M36) and attendance (M37, M38, M39, M40, M41, M42).

### Step 5. Make the checks trustworthy

1. Decide the open-month LOP rule and get all unit tests passing (M61, M60).
2. Add lint and wider typechecking to CI (M62).
3. Add database-backed tests for the untested high-risk routes (M63). Include two organizations, every role, and password-only sessions.

### Step 6. Remaining Medium findings

- **Auth:** M1, M2, M3, M4, M6, M7, M8
- **Payroll:** M11, M12, M13, M14, M16, M17, M18, M19, M20, M21, M22, M23
- **KPI:** M49, M50, M51, M52
- **Tasks and admin:** M53, M54, M43, M44, M45, M46
- **Data and platform:** M48, M56, M57, M58, M64, M59

### Step 7. Low findings and cleanup

L1, L2, L3, L4, L5, L6, L7, L8, L9, L10, L11, L12, L13, L14, L15, L16, L17, L18, L19, L20
