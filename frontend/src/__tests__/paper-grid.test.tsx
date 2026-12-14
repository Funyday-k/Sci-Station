import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { LibraryColumns } from "@/components/research/LibraryColumns";
import { defaultDisplay, paperFields, type Display } from "@/components/research/libraryDisplay";
import { PaperGrid } from "@/components/research/PaperGrid";

const rows = [
  { id: "a", title: "Solar capture", tags: ["Solar", "Orbit", "Theory"] },
  { id: "b", title: "Atmospheric cascades", tags: ["Air"] },
].map(paper => ({ paper, values: paperFields(paper, new Map(), true) }));

function setup(batch = false) {
  const actions = { onInspect: vi.fn(), onSelect: vi.fn(), onDisplay: vi.fn(), onStartBatch: vi.fn(), onOpen: vi.fn() };
  function Grid() {
    const [display, setDisplay] = useState(defaultDisplay);
    const [active, setActive] = useState("a");
    const [selected, setSelected] = useState(new Set(["outside"]));
    return <PaperGrid en batch={batch} busy={false} selected={selected} active={active} rows={rows}
      display={display} {...actions}
      onInspect={(id, open) => { actions.onInspect(id, open); setActive(id); }}
      onSelect={next => { actions.onSelect(next); setSelected(next); }}
      onDisplay={next => { actions.onDisplay(next); setDisplay(next); }} />;
  }
  render(<Grid />);
  return actions;
}

describe("PaperGrid", () => {
  it("keeps titles on a single line and separates inspection from opening a paper", () => {
    const actions = setup();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getAllByRole("columnheader")).toHaveLength(5);
    const title = screen.getByText("Solar capture");
    expect(title).toHaveClass("truncate");
    expect(title).toHaveAttribute("title", title.textContent);
    expect(screen.getByTitle("Solar · Orbit · Theory")).toHaveTextContent("Solar+2");
    fireEvent.click(screen.getByText("Air"));
    expect(actions.onInspect).toHaveBeenCalledWith("b", true);
    const row = screen.getByText("Atmospheric cascades").closest("tr")!;
    expect(row).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(row, { key: "ArrowUp" });
    expect(actions.onInspect).toHaveBeenLastCalledWith("a", false);
    const first = title.closest("tr")!;
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(first, { key: "Enter", isComposing: true });
    expect(actions.onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(first, { key: "Enter" });
    expect(actions.onOpen).toHaveBeenCalledWith("a");
    fireEvent.doubleClick(row);
    expect(actions.onOpen).toHaveBeenLastCalledWith("b");
    fireEvent.click(title, { metaKey: true });
    expect(actions.onStartBatch).toHaveBeenCalledWith("a");
  });

  it("selects visible IDs only and never opens a reader in batch mode", () => {
    const actions = setup(true);
    const all = screen.getByRole("checkbox", { name: "Select all visible papers" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Solar capture" }));
    expect(actions.onSelect).toHaveBeenCalledTimes(1);
    expect(actions.onSelect).toHaveBeenLastCalledWith(new Set(["a"]));
    expect(all).toBePartiallyChecked();
    fireEvent.click(all);
    expect(actions.onSelect).toHaveBeenLastCalledWith(new Set(["a", "b"]));
    expect(all).toBeChecked();
    const row = screen.getByText("Solar capture").closest("tr")!;
    fireEvent.keyDown(row, { key: " " });
    expect(actions.onSelect).toHaveBeenLastCalledWith(new Set(["b"]));
    fireEvent.click(screen.getByText("Air"));
    expect(actions.onSelect).toHaveBeenLastCalledWith(new Set());
    fireEvent.doubleClick(row);
    expect(actions.onInspect).not.toHaveBeenCalled();
    expect(actions.onOpen).not.toHaveBeenCalled();
  });

  it("previews captured pointer movement, persists once and cancels without sorting", () => {
    const actions = setup();
    const grip = screen.getByRole("separator", { name: "Resize Authors" });
    const width = Number(grip.getAttribute("aria-valuenow"));
    const col = screen.getByRole("table").querySelectorAll("col")[1];
    grip.setPointerCapture = vi.fn();
    fireEvent.pointerDown(grip, { button: 0, clientX: 230 });
    fireEvent.pointerMove(grip, { clientX: 265 });
    expect(grip.setPointerCapture).toHaveBeenCalledTimes(1);
    expect(col.style.width).toBe(`${width + 35}px`);
    expect(actions.onDisplay).not.toHaveBeenCalled();
    fireEvent.pointerCancel(grip);
    expect(col.style.width).toBe(`${width}px`);
    fireEvent.pointerDown(grip, { button: 0, clientX: 230 });
    fireEvent.pointerMove(grip, { clientX: 280 });
    fireEvent.pointerUp(grip, { clientX: 280 });
    expect(actions.onDisplay).toHaveBeenCalledTimes(1);
    const saved: Display = actions.onDisplay.mock.calls[0][0];
    expect(saved.columns[1]).toMatchObject({ id: "authors", fixed: true, width: width + 50 });
    expect(saved.sort).toBeNull();
    fireEvent.doubleClick(grip);
    expect(col.style.width).toBe(`${width}px`);
  });

  it("adjusts a column from the keyboard and sorts only from its heading", () => {
    const actions = setup();
    const grip = screen.getByRole("separator", { name: "Resize Title" });
    const value = () => Number(grip.getAttribute("aria-valuenow"));
    const original = value();
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    expect(value()).toBe(original + 8);
    fireEvent.keyDown(grip, { key: "ArrowLeft", shiftKey: true });
    expect(value()).toBe(original + 7);
    fireEvent.keyDown(grip, { key: "End" });
    expect(value()).toBe(960);
    fireEvent.keyDown(grip, { key: "Home" });
    expect(value()).toBe(64);
    fireEvent.keyDown(grip, { key: "Enter" });
    expect(value()).toBe(original);
    expect(actions.onDisplay).toHaveBeenLastCalledWith(defaultDisplay());
    const heading = grip.closest("th")!;
    fireEvent.click(within(heading).getByRole("button", { name: "Title" }));
    expect(heading).toHaveAttribute("aria-sort", "ascending");
    fireEvent.click(within(heading).getByRole("button", { name: "Title" }));
    expect(heading).toHaveAttribute("aria-sort", "descending");
  });

  it("keeps density out of the 18-column chooser and preserves it on reset", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<LibraryColumns en display={{ ...defaultDisplay(), density: "relaxed", sort: "year" }} onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Choose columns" }));
    expect(await screen.findAllByRole("switch")).toHaveLength(18);
    expect(screen.queryByText("Row density")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Restore defaults" }));
    expect(onChange).toHaveBeenCalledWith({ ...defaultDisplay(), density: "relaxed" });
  });
});
