import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";

import { CommandPalette, type CommandPaletteItem } from "../ui";

function makeItems() {
  const onSelectDashboard = vi.fn();
  const onSelectControls = vi.fn();
  const onSelectAudit = vi.fn();
  const onSelectUnits = vi.fn();

  const items: CommandPaletteItem[] = [
    {
      id: "nav-dashboard",
      label: "Governance Overview",
      subtitle: "Institutional posture and open work",
      group: "Navigation",
      keywords: ["home", "summary"],
      onSelect: onSelectDashboard,
    },
    {
      id: "nav-controls",
      label: "Control Catalog",
      subtitle: "NIST OSCAL 1.1.2 controls",
      group: "Navigation",
      keywords: ["oscal", "ac-1", "security"],
      onSelect: onSelectControls,
    },
    {
      id: "nav-audit",
      label: "Audit Ledger",
      subtitle: "Immutable evidence trail",
      group: "Governance",
      keywords: ["logs", "history"],
      onSelect: onSelectAudit,
    },
    {
      id: "nav-units",
      label: "Academic Units",
      subtitle: "Departments and faculties",
      group: "Directory",
      keywords: ["org", "departments"],
      onSelect: onSelectUnits,
    },
  ];

  return {
    items,
    spies: { onSelectDashboard, onSelectControls, onSelectAudit, onSelectUnits },
  };
}

describe("CommandPalette", () => {
  it("renders nothing when closed and renders accessible dialog with focused search input when open", () => {
    const { items } = makeItems();
    const onClose = vi.fn();

    const { rerender } = render(
      <CommandPalette open={false} onClose={onClose} items={items} />
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerender(
      <CommandPalette
        open={true}
        onClose={onClose}
        items={items}
        placeholder="Jump to a screen or action..."
      />
    );

    const dialog = screen.getByRole("dialog", { name: "Quick navigation" });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute("aria-modal", "true");

    const input = screen.getByPlaceholderText("Jump to a screen or action...");
    expect(document.activeElement).toBe(input);

    expect(screen.getByText("Navigation")).toBeInTheDocument();
    expect(screen.getByText("Governance")).toBeInTheDocument();
    expect(screen.getByText("Directory")).toBeInTheDocument();
    expect(screen.getByText("Governance Overview")).toBeInTheDocument();
    expect(screen.getByText("Control Catalog")).toBeInTheDocument();
  });

  it("filters case-insensitively across label, subtitle, group, and keywords", () => {
    const { items } = makeItems();
    render(<CommandPalette open={true} onClose={vi.fn()} items={items} />);

    const input = screen.getByRole("textbox");

    // Match by label
    fireEvent.change(input, { target: { value: "ledger" } });
    expect(screen.getByText("Audit Ledger")).toBeInTheDocument();
    expect(screen.queryByText("Control Catalog")).not.toBeInTheDocument();

    // Match by subtitle
    fireEvent.change(input, { target: { value: "OSCAL" } });
    expect(screen.getByText("Control Catalog")).toBeInTheDocument();
    expect(screen.queryByText("Audit Ledger")).not.toBeInTheDocument();

    // Match by keyword
    fireEvent.change(input, { target: { value: "AC-1" } });
    expect(screen.getByText("Control Catalog")).toBeInTheDocument();
    expect(screen.queryByText("Academic Units")).not.toBeInTheDocument();

    // Match by group
    fireEvent.change(input, { target: { value: "directory" } });
    expect(screen.getByText("Academic Units")).toBeInTheDocument();
    expect(screen.queryByText("Control Catalog")).not.toBeInTheDocument();
  });

  it("navigates with ArrowDown and ArrowUp and executes selected item on Enter", () => {
    const { items, spies } = makeItems();
    const onClose = vi.fn();

    render(<CommandPalette open={true} onClose={onClose} items={items} />);
    const input = screen.getByRole("textbox");

    // Move down twice (0 -> 1 -> 2), then up once (2 -> 1 = Control Catalog)
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(spies.onSelectControls).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape without selecting an item", () => {
    const { items, spies } = makeItems();
    const onClose = vi.fn();

    render(<CommandPalette open={true} onClose={onClose} items={items} />);
    const input = screen.getByRole("textbox");

    fireEvent.keyDown(input, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(spies.onSelectDashboard).not.toHaveBeenCalled();
  });

  it("shows a calm empty state when no items match", () => {
    const { items } = makeItems();
    render(<CommandPalette open={true} onClose={vi.fn()} items={items} />);

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "zzzz-no-match" } });

    expect(screen.getByText(/no matching/i)).toBeInTheDocument();
    expect(screen.queryByText("Governance Overview")).not.toBeInTheDocument();
  });

  it("selects an item and closes on click", () => {
    const { items, spies } = makeItems();
    const onClose = vi.fn();

    render(<CommandPalette open={true} onClose={onClose} items={items} />);

    fireEvent.click(screen.getByText("Audit Ledger"));

    expect(spies.onSelectAudit).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
