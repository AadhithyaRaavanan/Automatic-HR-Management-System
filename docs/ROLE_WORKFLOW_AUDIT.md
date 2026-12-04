# Pulse role and workflow audit

Tested revision `05b5087` on 28 November 2026 using production builds against a fresh local Supabase database. Fixtures included an employee, a team lead, a manager with a direct report, HR, an admin and invited candidates. All five roles completed browser sign-in. This is evidence for the checked revision. Hosted email, scheduled jobs and deployed configuration require a staging check.

## Coverage

| Check | Result |
|---|---|
| Fresh install, migrations and production build | Passed. A second build enabled Locations, Shifts and Audits. |
| Unit tests | 295 passed |
| Database suite | 325 passed, 23 failed, 4 pending. The 32 cross-organization isolation tests passed. |
| Browser suite | Default discovery collected unit/database files and failed before running browser cases. With browser files explicitly selected, 37 passed, 46 failed and 3 did not run. Used 15 seconds per test. Two independently selected failures also failed at the normal timeout. |
| Independent role checks | 35 desktop destinations and 17 supported API reads per role. These checks record access, landing page and page headings. They do not establish that every action on a page works. |
| Mobile | At 390 px all ten tested signed-in employee pages displayed “Desktop Workspace”. This is an intentional gate below 1024 px and a major constraint for field staff. |

## Observed role access

| Destination | Employee | Team Lead | Manager | HR | Admin |
|---|---|---|---|---|---|
| Dashboard, attendance, tasks, KPI, leave, requests, notifications, profile, settings and holidays in initial desktop sweep | Open | Open | Open | Open | Open |
| Team | Home | Open | Open | Open | Open |
| Directory page / directory API | Denied / denied | Denied / allowed | Open / allowed | Open / allowed | Open / allowed |
| EMS overview | Denied | Denied | Open | Open | Open |
| Reports, attendance and leave exports | Restricted | Restricted | Restricted | Open | Open |
| Team KPI API | Denied | Allowed | Allowed | Allowed | Allowed |
| HR leave and onboarding | Denied | Denied | Denied | Open | Open |
| Task types page / management list API | Denied / denied | Denied / denied | Denied / denied | Denied / allowed | Open / allowed |
| Admin users | Denied | Denied | Denied | Open | Open |

## Fix before a multi-organization release

1. **Employee directory scope.** Team Lead received directory API success while the page denied access. In `src/app/api/employees/route.ts` only Employee is explicitly denied and the manager department filter disappears when the manager has no department. Define the permitted population for each role and use it for page, API and fallback reads. Verify returned fixture identities for direct reports, unrelated peers and empty departments. HR's Task Types page and API also need a consistent policy.
2. **Organization-specific onboarding and profile changes.** Source review found approval shortcuts in login, middleware and tenant-context that can use account-wide approval or look up a profile by user alone. Login also consults editable user metadata. The onboarding profile GET scopes to the selected organization, but PATCH updates onboarding profiles by user alone after updating the employee. Make both writes atomic and scoped, and check two memberships with different review states. No production disclosure or cross-organization mutation was observed.
3. **KPI omits completed tasks.** A manager assigned work, the employee saw the assignment and notification, completed it, and the manager saw Done. Two persisted completed tasks gave 2/2 with the same computation against a fresh database client. The running web app returned zero eligible tasks with healthy source status, and the HR CSV also omitted them. Investigate the production-build data path and freshness before changing scoring math. Check overview, detail, team, dashboard badge and CSV using the same person, dates and organization.
4. **Auth links and recovery.** The issued invite in a local production build pointed onboarding at the live Pulse host. A new magic link verified successfully, then the redirect changed loopback hostname and lost the cookie. A fresh same-host control reached onboarding and replay was rejected. This reproduces a host mismatch locally. Hosted link behavior remains unverified. Check `src/lib/site-url.ts`, invitation and auth callback code. Password recovery sent six digits without a sign-in button, accepted the code and allowed sign-in with the new password. Bind its verification request explicitly to recovery. Lost-device recovery delivered a code to a local SMTP sink, removed the old factor, rejected replay and allowed replacement enrollment.
5. **False success and local data.** With flags enabled and a simulated rejected database save, Locations and Shifts both displayed the new record and a success toast. Use returned IDs and show success after persistence. The Audits page merges local data into live results. The Requests hook also stores a correction locally and reports success on write failure, and falls back to stored rows on read failure. Restrict demo storage to demo mode and clear sensitive cached state on workspace/account changes. Preserve form values for retry.
6. **Attendance and correction times.** In-range check-in and checkout worked for a shift starting at 00:15. A shift starting at 00:00 and ending at 23:59 rejected an in-shift check-in. The five-minute early window wraps into the previous date. UTC employee settings also fall back to Kolkata in the check-in route. The correction form appends Z to entered clock times and the card shows UTC without a timezone label. Test local midnight, overnight checkout, UTC and non-UTC employees through reports and KPI. The database night-shift test left the session open past its expected cutoff.
7. **Release evidence.** Reconcile the failing provisioning permission assertion, grants, policy inventory, privileged KPI export before MFA, last-admin fixture isolation and retention scheduling. A grant difference alone does not establish unauthorized row access. The suite also disagrees with provisioning's temporary-password contract and default export format. Resolve the intended behavior before refreshing snapshots. Browser setup omits Team Lead, can silently continue with insufficient authentication, mixes demo expectations with production mode and uses fixed fixture IDs. A leave test failed because its hardcoded leave type did not exist. Admin and HR MFA worked. Fresh employee and manager login requested MFA enrollment, contrary to the optional assumption in the persona tests. Verify the organization policy used for each test.

## Other workflows and gaps

- A one-day leave request approved by the direct manager consumed exactly one day and notified the employee. A correction approved through Requests produced a present day with 480 minutes. These are useful regression fixtures.
- A holiday added through the admin UI was present in the database. An organization name change also persisted, although the immediate post-reload UI assertion failed. Check hydration and wait for saved values before deciding the settings page is defective.
- HR attendance CSV and leave workbook downloaded with their expected file types. Notification preferences persisted and mandatory security alerts stayed enabled.
- The profile loaded during the initial sweep, but a later signed-in edit attempt landed on Home twice. The profile-edit journey remains unverified. Test a settled sign-in, direct navigation, update, clear a contact field and reload. The form sends null for cleared fields while the server accepts string updates, which can retain old values.
- Browser failures leave gaps in tutorial completion, employee onboarding documents, delegated approvals, some dashboard and report interactions, and retention/system health. Verify on a dedicated staging workspace with the actual mail, scheduler, archive storage and sign-in configuration. Database checks and route visits do not certify those workflows.
- Useful additions after the fixes are mobile check-in, task completion and leave submission, a visible current workspace on sensitive forms, and an explanation when a disabled or restricted link returns someone home. Reuse existing screens and permission rules.
