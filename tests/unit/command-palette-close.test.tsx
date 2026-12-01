import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ setTheme: vi.fn(), theme: "light" }),
}));

vi.mock("@/components/shell/sidebar-context", () => ({
  useSidebar: () => ({ isCollapsed: false, toggleSidebar: vi.fn() }),
}));

vi.mock("@/features/attendance/context/attendance-context", () => ({
  useOptionalAttendanceContext: () => null,
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => false,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("cmdk", () => {
  const Command = ({ children, className }: any) => (
    <div className={className}>{children}</div>
  );
  Command.Input = ({ onKeyDown, placeholder, className }: any) => (
    <input
      autoFocus
      placeholder={placeholder}
      onKeyDown={onKeyDown}
      className={className}
    />
  );
  Command.List = ({ children, className }: any) => (
    <div className={className}>{children}</div>
  );
  Command.Empty = ({ children, className }: any) => (
    <div className={className}>{children}</div>
  );
  Command.Group = ({ children, heading, className }: any) => (
    <div className={className} aria-label={heading}>
      {children}
    </div>
  );
  Command.Item = ({ children, onSelect, className }: any) => (
    <button type="button" onClick={onSelect} className={className}>
      {children}
    </button>
  );
  return { Command };
});

import { CommandPalette } from "@/components/shared/command-palette";

describe("CommandPalette close interactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("closes when pressing Escape while the search input is focused", () => {
    const onOpenChange = vi.fn();
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />);

    const input = screen.getByPlaceholderText("Search actions or type a command...");
    input.focus();

    fireEvent.keyDown(input, { key: "Escape", code: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes when pressing Escape on window", () => {
    const onOpenChange = vi.fn();
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />);

    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes when clicking the ESC to close button", () => {
    const onOpenChange = vi.fn();
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />);

    fireEvent.click(screen.getByRole("button", { name: /ESC to close/i }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes when clicking the top-right close (X) button", () => {
    const onOpenChange = vi.fn();
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />);

    fireEvent.click(screen.getByRole("button", { name: /Close command palette/i }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes when clicking the backdrop but not when clicking inside the dialog", () => {
    const onOpenChange = vi.fn();
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />);

    const dialog = screen.getByRole("dialog", { name: /Command palette/i });
    fireEvent.click(dialog);
    expect(onOpenChange).not.toHaveBeenCalled();

    const backdrop = dialog.parentElement as HTMLElement;
    fireEvent.click(backdrop);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
