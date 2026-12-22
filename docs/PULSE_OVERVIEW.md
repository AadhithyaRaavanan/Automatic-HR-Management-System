# Pulse (Automatic HR Management System) — Project Overview

**Pulse** is an all-in-one HR and workforce management web application. It helps companies manage their entire employee lifecycle in one place — from onboarding and daily attendance to leave, tasks, performance (KPIs), payroll, and retention credits.

---

## Who Uses Pulse?

Pulse supports multiple companies (organizations) inside the same app while keeping each company's data strictly separated. Users fall into three main roles:

- **Employees**: Check in/out each day, apply for leave, request attendance corrections, track assigned tasks, view personal KPIs, and download published payslips (and view retention credits if eligible).
- **HR / Managers**: Approve leave and attendance regularization requests, onboard new employees, manage holidays and teams, review KPI goals, and run monthly payroll.
- **Admins**: Manage organization settings, departments, user roles, data retention/archiving, and final approvals.

---

## Main Features (In Simple Terms)

### 1. Sign-In, Security & Onboarding
- Secure email/password login with multi-factor authentication (2FA/TOTP) support (`src/app/(auth)/`, `src/features/auth/`).
- Guided onboarding flow where new hires submit personal, bank, and document details for HR approval (`src/app/onboarding/`, `src/features/onboarding/`).

### 2. Attendance & Time Tracking
- Daily **Check-In / Break / Check-Out** with live shift timers and automatic break/timeout tracking (`src/app/attendance/`, `src/features/attendance/`).
- Monthly timesheet calendar showing `Present`, `Half Day`, `Checked In`, `Absent`, `Holiday`, `Approved Leave`, and `Weekend`.
- **Regularization & Permission Requests** so employees can request corrections for missed punches or short permissions, with HR approval (`src/app/requests/`, `src/features/requests/`).

### 3. Leave & Holidays
- Employees can apply for **Casual Leave (CL)**, **Sick Leave (SL)**, **Earned Leave (EL)**, or unpaid leave, and track their balances (`src/app/leave/`, `src/features/leave/`).
- Every balance change (credits, deductions, reversals, manual adjustments) is recorded in an **Auditable Balance Ledger**.
- HR manages leave policies, approvals (`/hr/leave`), and company holidays (`/holidays`).

### 4. Employee Directory & Organization Tree (EMS)
- Central directory of employees, profiles, certifications/credentials, and job details (`src/app/employees/`, `src/app/ems/`, `src/features/ems/`).
- Interactive organization hierarchy tree showing departments, teams, and reporting structure (`/ems/organization`).

### 5. Tasks & Collaboration
- Create, assign, and track daily work tasks with due dates, statuses, comments, and board/list views (`src/app/tasks/`, `src/features/tasks/`).

### 6. KPI & Performance Tracking
- Calculates employee performance scores from attendance reliability and task delivery (`src/app/kpi/`, `src/features/kpi/`).
- Includes goal tracking, self-reviews, manager reviews, and team performance comparisons.

### 7. Payroll, Payslips & Retention Credits
- **Monthly Payroll Engine** (`src/app/payroll/`, `src/features/payroll/`):
  - Automatically reconciles worked days, holidays, weekly offs, paid leaves, and unpaid Loss of Pay (LOP).
  - Supports mid-month joiners/leavers, salary revisions, and optional KPI performance bonuses.
  - Enforces **maker-checker separation** (the person who creates/approves a run cannot verify or pay out their own run) and keeps immutable snapshots + audit logs.
- **Payslips**: Employees view and print/download published monthly payslips with masked UPI / Net Banking payout details.
- **Retention Credits**: Automatically accrues 10% of payable base salary for eligible non-intern employees into a held ledger, tracked through notice period, KT sign-off, and final release or forfeiture.

### 8. Reports, Notifications & Admin Tools
- Exportable HR/attendance reports (`src/app/reports/`, `src/features/reports/`).
- In-app and email notifications for approvals, reminders, and published payslips (`src/app/notifications/`, `src/features/notifications/`).
- Data retention and archiving (`src/features/retention/`, `supabase/functions/retention-archiver/`).

---

## How It Is Built (Tech Stack)

Pulse is built as a **modular monolith** — one codebase and one Next.js deployment serving both the UI and backend APIs:

- **Frontend & Backend APIs**: Next.js 14 (App Router), React 18, TypeScript
- **Styling & UI**: Tailwind CSS, Radix UI primitives, Lucide icons, Recharts (charts)
- **Database, Auth & File Storage**: Supabase (PostgreSQL with Row-Level Security, Auth/MFA, Storage buckets, and Edge Functions)
- **Email & Infrastructure**: Resend / Nodemailer (emails), Upstash Redis (rate limiting), Sentry (error monitoring)
- **Testing**: Vitest (unit & database tests) and Playwright (end-to-end browser tests)

---

## Project Folder Structure

| Folder | What lives there |
| :--- | :--- |
| `src/app/` | Web pages (`page.tsx`) and backend API endpoints (`src/app/api/**/route.ts`) |
| `src/features/` | Business logic, hooks, server loaders, and feature UI grouped by module (`attendance`, `leave`, `payroll`, `kpi`, `tasks`, `ems`, etc.) |
| `src/components/` | Shared UI components, navigation sidebar, and layout shells |
| `src/lib/` | Shared helpers for Supabase clients, dates/timezones, email, and feature flags |
| `supabase/` | SQL database migrations (`supabase/migrations/`) and Edge Functions (`supabase/functions/`) |
| `tests/` | Unit tests (`tests/unit/`), database tests (`tests/database/`), and E2E tests (`tests/e2e/`) |
| `docs/` | Architecture guides, module maps, runbooks, and release checklists |

---

## Common Commands

Run these from the `Automatic-HR-Management-System` folder:

- `npm run dev` — Start the local development server (`http://localhost:3000`)
- `npm run build` — Build the production Next.js app
- `npm run lint` — Check code style and lint rules
- `npm test` — Run all Vitest unit tests (`tests/unit`)
- `npm run test:e2e` — Run Playwright end-to-end browser tests
