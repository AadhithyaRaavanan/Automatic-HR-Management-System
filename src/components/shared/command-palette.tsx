"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Command } from "cmdk";
import { useTheme } from "next-themes";
import {
  Search,
  Clock,
  Calendar,
  FileSpreadsheet,
  Moon,
  Sun,
  Shield,
  FileText,
  UserCheck,
  CheckCircle2,
  Target,
  X,
  PanelLeft,
  Bell,
  CheckSquare,
  User,
  Plus,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { useSidebar } from "@/components/shell/sidebar-context";
import { FEATURES, isKpiEnabledForUser, isTasksEnabledForUser } from "@/lib/features";
import { useAppSession } from "@/components/shell/app-shell";
import { useOptionalAttendanceContext } from "@/features/attendance/context/attendance-context";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userRole?: string;
}

const COMMAND_ITEM_CLASS =
  "flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium text-text-primary hover:bg-card-subtle data-[selected=true]:bg-card-subtle data-[selected=true]:text-text-primary data-[selected=true]:ring-1 data-[selected=true]:ring-border-focus/20 aria-selected:bg-card-subtle aria-selected:text-text-primary aria-selected:ring-1 aria-selected:ring-border-focus/20 cursor-pointer transition-colors";

export function CommandPalette({ open, onOpenChange, userRole = "employee" }: CommandPaletteProps) {
  const router = useRouter();
  const { setTheme, theme } = useTheme();
  const { isCollapsed, toggleSidebar } = useSidebar();
  const { userEmail } = useAppSession();
  const tasksEnabled = isTasksEnabledForUser(userEmail);
  const kpiEnabled = isKpiEnabledForUser(userEmail, userRole) && userRole === "admin";
  const attendance = useOptionalAttendanceContext();
  const isCheckedIn = Boolean(attendance?.isCheckedIn);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const [selectedValue, setSelectedValue] = React.useState<string>("apply for leave");
  const selectedValueRef = React.useRef<string>("apply for leave");

  const updateSelectedValue = React.useCallback((nextVal: string) => {
    selectedValueRef.current = nextVal;
    setSelectedValue(nextVal);
  }, []);

  // OS detection for modifier key
  const [modKey, setModKey] = React.useState<string>("Ctrl");
  React.useEffect(() => {
    if (typeof navigator !== "undefined") {
      const isMac = /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform || navigator.userAgent);
      setModKey(isMac ? "⌘" : "Ctrl");
    }
  }, []);

  // Listen for custom open event
  React.useEffect(() => {
    const handleCustomOpen = () => onOpenChange(true);
    window.addEventListener("pulse_open_command_palette", handleCustomOpen);
    return () => window.removeEventListener("pulse_open_command_palette", handleCustomOpen);
  }, [onOpenChange]);

  // Hotkey listener for Cmd/Ctrl+K and G-then-X, N
  React.useEffect(() => {
    let pendingG = false;
    let gTimer: NodeJS.Timeout | null = null;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Toggle palette: Cmd+K / Ctrl+K
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onOpenChange(!open);
        return;
      }

      // Skip global navigation keys if typing in form inputs or inside open dialogs
      const activeEl = document.activeElement;
      const isInput =
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        activeEl instanceof HTMLSelectElement ||
        activeEl?.getAttribute("contenteditable") === "true";

      if (isInput || open) return;

      const key = e.key.toLowerCase();

      // "N" for new task
      if (tasksEnabled && key === "n" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        router.push("/tasks?create=1");
        return;
      }

      // "G" key sequence
      if (key === "g" && !pendingG && !e.metaKey && !e.ctrlKey) {
        pendingG = true;
        if (gTimer) clearTimeout(gTimer);
        gTimer = setTimeout(() => {
          pendingG = false;
        }, 1200);
        return;
      }

      if (pendingG) {
        pendingG = false;
        if (gTimer) clearTimeout(gTimer);
        if (key === "d") {
          e.preventDefault();
          router.push("/");
        } else if (key === "a") {
          e.preventDefault();
          router.push("/attendance");
        } else if (key === "t") {
          e.preventDefault();
          if (tasksEnabled) {
            router.push("/tasks");
          }
        } else if (key === "l") {
          e.preventDefault();
          router.push("/leave");
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (gTimer) clearTimeout(gTimer);
    };
  }, [open, onOpenChange, router, tasksEnabled]);

  const prevOpenRef = React.useRef(false);
  // Reset selection to the first visible item synchronously when opening
  React.useEffect(() => {
    if (open && !prevOpenRef.current) {
      const firstItem = dialogRef.current?.querySelector<HTMLElement>(
        '[cmdk-item=""]:not([aria-disabled="true"])'
      );
      const firstVal = firstItem?.getAttribute("data-value") || "apply for leave";
      updateSelectedValue(firstVal);
    }
    prevOpenRef.current = open;
  }, [open, updateSelectedValue]);

  const handleDialogKeyDownCapture = React.useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;

      const items = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          '[cmdk-item=""]:not([aria-disabled="true"])'
        ) || []
      ).filter((el) => !el.closest("[hidden]"));

      if (items.length === 0) return;

      e.preventDefault();

      const activeVal = selectedValueRef.current;
      let currentIndex = items.findIndex((el) => {
        const val = el.getAttribute("data-value");
        return val !== null && val === activeVal;
      });
      if (currentIndex < 0) {
        currentIndex = items.findIndex(
          (el) =>
            el.getAttribute("aria-selected") === "true" ||
            el.getAttribute("data-selected") === "true"
        );
      }

      const nextIndex =
        e.key === "ArrowDown"
          ? currentIndex < 0
            ? 0
            : (currentIndex + 1) % items.length
          : currentIndex <= 0
            ? items.length - 1
            : currentIndex - 1;

      const nextItem = items[nextIndex];
      const nextVal = nextItem.getAttribute("data-value") || "";
      if (nextVal) {
        updateSelectedValue(nextVal);
      }
      if (typeof nextItem.scrollIntoView === "function") {
        nextItem.scrollIntoView({ block: "nearest" });
      }
    },
    [updateSelectedValue]
  );

  // Close Command Palette cleanly on Escape even while Command.Input is focused
  React.useEffect(() => {
    if (!open) return;

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onOpenChange(false);
      }
    };

    window.addEventListener("keydown", handleEscape, true);
    return () => {
      window.removeEventListener("keydown", handleEscape, true);
    };
  }, [open, onOpenChange]);

  if (!open) return null;

  const navigate = (url: string) => {
    router.push(url);
    onOpenChange(false);
  };

  const handleMarkAllNotificationsRead = async () => {
    try {
      await fetch("/api/notifications/read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ all: true }),
      });
      toast.success("All notifications marked as read");
    } catch {
      toast.error("Failed to mark notifications as read");
    }
    onOpenChange(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in-0"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onOpenChange(false);
        }
      }}
    >
      <div
        ref={dialogRef}
        onKeyDownCapture={handleDialogKeyDownCapture}
        className="w-full max-w-lg bg-card rounded-xl shadow-float border border-border-light overflow-hidden flex flex-col"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
      >
        <Command
          value={selectedValue}
          onValueChange={updateSelectedValue}
          loop
          className="flex flex-col w-full"
        >
          <div className="flex items-center px-4 py-3.5 border-b border-border-light">
            <Search className="w-4 h-4 text-text-secondary mr-2 shrink-0" />
            <Command.Input
              autoFocus
              placeholder="Search actions or type a command..."
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onOpenChange(false);
                }
              }}
              className="w-full bg-transparent text-sm font-medium text-text-primary placeholder:text-text-tertiary focus:outline-none"
            />
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="Close command palette"
              className="p-1 rounded-md text-text-tertiary hover:text-text-primary hover:bg-card-subtle transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <Command.List className="max-h-80 overflow-y-auto p-2 space-y-1">
            <Command.Empty className="py-6 text-center text-xs text-text-tertiary font-medium">
              No matching commands found.
            </Command.Empty>

            {/* Quick Actions */}
            <Command.Group heading="Quick actions" className="px-2 py-1 text-[11px] font-medium text-text-tertiary">
              <Command.Item
                value="apply for leave"
                onSelect={() => navigate("/leave")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <Calendar className="w-4 h-4 text-text-secondary" />
                  <span>Apply for leave</span>
                </div>
                <kbd className="px-1.5 py-0.5 rounded text-[10px] tabular-nums bg-card border border-border-light text-text-tertiary">
                  G L
                </kbd>
              </Command.Item>

              {tasksEnabled && (
                <Command.Item
                  value="new task"
                  onSelect={() => navigate("/tasks?create=1")}
                  className={COMMAND_ITEM_CLASS}
                >
                  <div className="flex items-center gap-2.5">
                    <Plus className="w-4 h-4 text-text-secondary" />
                    <span>New task</span>
                  </div>
                  <kbd className="px-1.5 py-0.5 rounded text-[10px] tabular-nums bg-card border border-border-light text-text-tertiary">
                    N
                  </kbd>
                </Command.Item>
              )}

              <Command.Item
                value="submit correction request"
                onSelect={() => navigate("/requests")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <FileText className="w-4 h-4 text-text-secondary" />
                  <span>Submit correction request</span>
                </div>
              </Command.Item>

              <Command.Item
                value={isCheckedIn ? "check out" : "check in"}
                onSelect={() => navigate("/")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  {isCheckedIn ? (
                    <Clock className="w-4 h-4 text-status-danger-dot" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-status-success-dot" />
                  )}
                  <span>{isCheckedIn ? "Check out" : "Check in"}</span>
                </div>
                <span className="text-[10px] text-text-tertiary tabular-nums">
                  {isCheckedIn ? "Active" : "Ready"}
                </span>
              </Command.Item>

              <Command.Item
                value="mark all notifications as read"
                onSelect={handleMarkAllNotificationsRead}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <Bell className="w-4 h-4 text-text-secondary" />
                  <span>Mark all notifications as read</span>
                </div>
              </Command.Item>
            </Command.Group>

            {/* Navigation Destinations */}
            <Command.Group heading="Navigation" className="px-2 py-1 text-[11px] font-medium text-text-tertiary mt-2">
              <Command.Item
                value="dashboard"
                onSelect={() => navigate("/")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <Clock className="w-4 h-4 text-text-secondary" />
                  <span>Dashboard</span>
                </div>
                <kbd className="px-1.5 py-0.5 rounded text-[10px] tabular-nums bg-card border border-border-light text-text-tertiary">
                  G D
                </kbd>
              </Command.Item>

              <Command.Item
                value="attendance"
                onSelect={() => navigate("/attendance")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <Calendar className="w-4 h-4 text-text-secondary" />
                  <span>Attendance</span>
                </div>
                <kbd className="px-1.5 py-0.5 rounded text-[10px] tabular-nums bg-card border border-border-light text-text-tertiary">
                  G A
                </kbd>
              </Command.Item>

              {tasksEnabled && (
                <Command.Item
                  value="tasks"
                  onSelect={() => navigate("/tasks")}
                  className={COMMAND_ITEM_CLASS}
                >
                  <div className="flex items-center gap-2.5">
                    <CheckSquare className="w-4 h-4 text-text-secondary" />
                    <span>Tasks</span>
                  </div>
                  <kbd className="px-1.5 py-0.5 rounded text-[10px] tabular-nums bg-card border border-border-light text-text-tertiary">
                    G T
                  </kbd>
                </Command.Item>
              )}

              <Command.Item
                value="leave"
                onSelect={() => navigate("/leave")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <Calendar className="w-4 h-4 text-text-secondary" />
                  <span>Leave</span>
                </div>
                <kbd className="px-1.5 py-0.5 rounded text-[10px] tabular-nums bg-card border border-border-light text-text-tertiary">
                  G L
                </kbd>
              </Command.Item>

              <Command.Item
                value="requests"
                onSelect={() => navigate("/requests")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <FileText className="w-4 h-4 text-text-secondary" />
                  <span>Requests</span>
                </div>
              </Command.Item>

              <Command.Item
                value="holidays"
                onSelect={() => navigate("/holidays")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <Calendar className="w-4 h-4 text-text-secondary" />
                  <span>Holidays</span>
                </div>
              </Command.Item>

              <Command.Item
                value="notifications"
                onSelect={() => navigate("/notifications")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <Bell className="w-4 h-4 text-text-secondary" />
                  <span>Notifications</span>
                </div>
              </Command.Item>

              <Command.Item
                value="profile"
                onSelect={() => navigate("/profile")}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <User className="w-4 h-4 text-text-secondary" />
                  <span>Profile</span>
                </div>
              </Command.Item>

              {kpiEnabled && (
                <Command.Item
                  value="performance"
                  onSelect={() => navigate("/kpi")}
                  className={COMMAND_ITEM_CLASS}
                >
                  <div className="flex items-center gap-2.5">
                    <Target className="w-4 h-4 text-text-secondary" />
                    <span>Performance</span>
                  </div>
                </Command.Item>
              )}

              {(userRole === "hr" || userRole === "admin") && (
                <>
                  <Command.Item
                    value="employees"
                    onSelect={() => navigate("/ems")}
                    className={COMMAND_ITEM_CLASS}
                  >
                    <div className="flex items-center gap-2.5">
                      <Users className="w-4 h-4 text-text-secondary" />
                      <span>Employees</span>
                    </div>
                  </Command.Item>

                  <Command.Item
                    value="onboarding reviews"
                    onSelect={() => navigate("/hr/onboarding")}
                    className={COMMAND_ITEM_CLASS}
                  >
                    <div className="flex items-center gap-2.5">
                      <UserCheck className="w-4 h-4 text-text-secondary" />
                      <span>Onboarding reviews</span>
                    </div>
                  </Command.Item>
                </>
              )}
            </Command.Group>

            {/* Preferences & Tools */}
            <Command.Group heading="Preferences and tools" className="px-2 py-1 text-[11px] font-medium text-text-tertiary mt-2">
              <Command.Item
                value="collapse sidebar"
                onSelect={() => {
                  if (!isCollapsed) toggleSidebar();
                  onOpenChange(false);
                }}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <PanelLeft className="w-4 h-4 text-text-secondary" />
                  <span>Collapse sidebar</span>
                </div>
                <kbd className="px-1.5 py-0.5 rounded text-[10px] tabular-nums bg-card border border-border-light text-text-tertiary">
                  {modKey === "⌘" ? "⌘B" : "Ctrl+B"}
                </kbd>
              </Command.Item>

              <Command.Item
                value="expand sidebar"
                onSelect={() => {
                  if (isCollapsed) toggleSidebar();
                  onOpenChange(false);
                }}
                className={COMMAND_ITEM_CLASS}
              >
                <div className="flex items-center gap-2.5">
                  <PanelLeft className="w-4 h-4 text-text-secondary" />
                  <span>Expand sidebar</span>
                </div>
                <kbd className="px-1.5 py-0.5 rounded text-[10px] tabular-nums bg-card border border-border-light text-text-tertiary">
                  {modKey === "⌘" ? "⌘B" : "Ctrl+B"}
                </kbd>
              </Command.Item>

              {(userRole === "hr" || userRole === "admin") && (
                <Command.Item
                  value="export attendance xlsx"
                  onSelect={() => {
                    toast.success("Preparing attendance export (.xlsx)...");
                    window.open("/api/attendance/export?format=xlsx", "_blank");
                    onOpenChange(false);
                  }}
                  className={COMMAND_ITEM_CLASS}
                >
                  <div className="flex items-center gap-2.5">
                    <FileSpreadsheet className="w-4 h-4 text-text-secondary" />
                    <span>Export attendance (.xlsx)</span>
                  </div>
                </Command.Item>
              )}

              {isDemoModeEnabled() && (
                <Command.Item
                  value="component gallery"
                  onSelect={() => navigate("/gallery")}
                  className={COMMAND_ITEM_CLASS}
                >
                  <div className="flex items-center gap-2.5">
                    <Shield className="w-4 h-4 text-text-secondary" />
                    <span>Component gallery</span>
                  </div>
                </Command.Item>
              )}
            </Command.Group>
          </Command.List>

          <div className="p-3 bg-card-subtle border-t border-border-light flex items-center justify-between text-[11px] text-text-tertiary">
            <span>Use ↑↓ to navigate, ↵ to select</span>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="font-mono bg-card px-1.5 py-0.5 rounded border border-border-light hover:text-text-primary hover:bg-card-subtle transition-colors cursor-pointer"
            >
              ESC to close
            </button>
          </div>
        </Command>
      </div>
    </div>
  );
}
