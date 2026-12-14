import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FittedTags } from "@/components/research/FittedTags";
import { LibraryColumns } from "@/components/research/LibraryColumns";
import { defaultDisplay, paperFields, type Display } from "@/components/research/libraryDisplay";
import { PaperGrid } from "@/components/research/PaperGrid";

const rows = [
  { id: "a", title: "Solar capture", tags: ["Solar", "Orbit", "Theory"] },
  { id: "b", title: "Atmospheric cascades", doi: "10.1234/air", tags: ["Air"] },
].map(paper => ({ paper, values: paperFields(paper, new Map(), true) }));

function setup(batch = false, busy = false) {
  const actions = { onPaperAction: vi.fn(), onInspect: vi.fn(), onSelect: vi.fn(), onDisplay: vi.fn(), onStartBatch: vi.fn(), onOpen: vi.fn() };
  function Grid() {
    const [display, setDisplay] = useState(defaultDisplay);
    const [active, setActive] = useState("a");
    const [selected, setSelected] = useState(new Set(["outside"]));
    return <PaperGrid en batch={batch} busy={busy} selected={selected} active={active} rows={rows}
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

  it("observes the live tag width, counts overflow, and shows a sole remaining tag after edits", () => {
    let measure!: () => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { measure = callback; }
      observe() {}
      disconnect() {}
    });
    try {
      const view = render(<FittedTags tags={["A", "B", "C"]} title="Tags" />);
      const row = screen.getByTitle("Tags");
      const probe = row.querySelector<HTMLElement>('[aria-hidden="true"]')!;
      for (const child of probe.children) {
        vi.spyOn(child, "getBoundingClientRect").mockReturnValue({ width: child.tagName === "SMALL" ? 18 : 40 } as DOMRect);
      }
      const resize = (width: number) => {
        vi.spyOn(row, "getBoundingClientRect").mockReturnValue({ width } as DOMRect);
        act(() => measure());
      };
      resize(140);
      expect(row.textContent).toBe("ABC");
      resize(110);
      expect(row.textContent).toBe("AB+1");
      resize(35);
      expect(row.textContent).toBe("+3");
      view.rerender(<FittedTags tags={["A"]} title="Tags" />);
      expect(row.textContent).toBe("A");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the same maximum for an auto-filled last column and its resize handle", () => {
    const size = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(3000);
    try {
      setup();
      const grip = screen.getByRole("separator", { name: "Resize Tags" });
      expect(grip).toHaveAttribute("aria-valuenow", "960");
      expect(screen.getByRole("table").querySelectorAll("col")[4].style.width).toBe("960px");
      fireEvent.keyDown(grip, { key: "ArrowRight" });
      expect(grip).toHaveAttribute("aria-valuenow", "960");
    } finally {
      size.mockRestore();
    }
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

  it("targets the right-clicked paper without opening or selecting another row", async () => {
    const actions = setup();
    const user = userEvent.setup();
    const cell = screen.getByText("Air");
    fireEvent.contextMenu(cell, { clientX: 1018, clientY: 759, button: 2 });
    const menu = within(await screen.findByRole("menu", { name: "Paper actions" }));
    expect(menu.getByRole("menuitem", { name: "Export BibTeX" })).toHaveAttribute("href", "/api/research/papers/bibtex?paper=b");
    await user.click(menu.getByRole("menuitem", { name: "Remove from library…" }));
    expect(actions.onPaperAction).toHaveBeenCalledWith("remove", "b");
    expect(actions.onOpen).not.toHaveBeenCalled();
    expect(actions.onSelect).not.toHaveBeenCalled();
    expect(actions.onInspect).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("supports keyboard opening, dismissal and a row-specific reader action", async () => {
    const actions = setup();
    const user = userEvent.setup();
    const row = screen.getByText("Solar capture").closest("tr")!;
    row.focus();
    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    await screen.findByRole("menu");
    expect(screen.queryByRole("menuitem", { name: "Copy DOI" })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(row).toHaveFocus());
    fireEvent.keyDown(row, { key: "ContextMenu" });
    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(menu).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard("{Home}{Enter}");
    expect(actions.onOpen).toHaveBeenCalledWith("a");
  });

  it("copies the right-clicked DOI and delegates reading and annotation actions", async () => {
    const actions = setup();
    const user = userEvent.setup();
    const cell = screen.getByText("Air");
    fireEvent.contextMenu(cell);
    await user.click(await screen.findByRole("menuitem", { name: "Copy DOI" }));
    expect(await navigator.clipboard.readText()).toBe("10.1234/air");
    for (const [label, key] of [["Mark as read", "read"], ["Paper details", "inspect"], ["Annotations", "annotate"]]) {
      fireEvent.contextMenu(cell);
      await user.click(await screen.findByRole("menuitem", { name: label }));
      expect(actions.onPaperAction).toHaveBeenLastCalledWith(key, "b");
    }
  });

  it.each([[true, false], [false, true]])("hides the menu during batch %s or busy %s", (batch, busy) => {
    setup(batch, busy);
    const row = screen.getByText("Air").closest("tr")!;
    fireEvent.contextMenu(row);
    fireEvent.keyDown(row, { key: "ContextMenu" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(row).not.toHaveAttribute("aria-haspopup");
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

  it("moves header labels directly, suppresses the drop click and cancels aborted gestures", () => {
    const actions = setup();
    const headers = () => screen.getAllByRole("columnheader");
    headers().forEach((th, i) => vi.spyOn(th, "getBoundingClientRect").mockReturnValue({
      left:i*100, right:(i+1)*100, top:0, bottom:32, width:100, height:32,
    } as DOMRect));
    const source = screen.getByRole("button", {name:"Title"});
    fireEvent.pointerDown(source, {clientX:25, button:0});
    fireEvent.pointerMove(source, {clientX:155});
    fireEvent.pointerCancel(source);
    expect(actions.onDisplay).not.toHaveBeenCalled();
    fireEvent.pointerDown(source, {clientX:25, button:0});
    fireEvent.pointerMove(source, {clientX:217});
    fireEvent.pointerUp(source);
    fireEvent.click(source, {detail:1});
    expect(headers().map(th => th.textContent)).toEqual(["Authors","Year","Title","Journal / Venue","Tags"]);
    expect(actions.onDisplay).toHaveBeenCalledTimes(1);
    expect(document.querySelector("thead svg")).toBeNull();
    fireEvent.pointerDown(source, {clientX:218, button:0});
    fireEvent.pointerUp(source);
    fireEvent.click(source, {detail:1});
    expect(document.querySelectorAll("thead svg")).toHaveLength(1);
    expect(headers()[2]).toHaveAttribute("aria-sort","ascending");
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
