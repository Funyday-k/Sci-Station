import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ResearchPaper } from "@/bridge/research-api";
import { PaperInspector } from "@/components/research/PaperInspector";
import { PaperTag } from "@/components/research/PaperTag";
import { paperFields } from "@/components/research/libraryDisplay";

function Inspector({ tag, en = false, revision = 3 }: { tag: string; en?: boolean; revision?: number }) {
  const [paper, setPaper] = useState<ResearchPaper>({ id: "p1", title: "Orbit", tags: [tag], revision });
  const [busy, setBusy] = useState(false);
  return <>
    <PaperTag name={tag} className="sidebar-chip"><small>4</small></PaperTag>
    <PaperInspector row={{ paper, values: paperFields(paper, new Map(), en) }} allTags={[tag, "Orbit"]}
      onBusy={setBusy} onChange={setPaper} busy={busy} en={en} onRemove={() => {}} reader="/reader?paper=p1" />
  </>;
}

const button = (name: string) => screen.getByRole("button", { name });
const input = () => screen.getByRole("combobox", { name: "标签名" });

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Paper inspector and shared tag colors", () => {
  it("applies explicit color changes to all same-name chips without patching the paper", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch");
    const { container } = render(<Inspector tag="Sun" />);
    const chip = container.querySelector(".sidebar-chip")!;
    expect(chip).toHaveTextContent("Sun4");
    const before = chip.getAttribute("data-tag-tone");
    const edit = button("编辑标签 Sun");
    await user.click(edit);
    expect(input()).toHaveFocus();
    const colors = within(screen.getByRole("group", { name: "标签颜色" }));
    const next = colors.getAllByRole("button", { pressed: false })[0];
    await user.click(next);
    expect(chip).toHaveAttribute("data-tag-tone", before);
    await user.click(button("保存标签"));
    expect(chip).toHaveAttribute("data-tag-tone", next.getAttribute("data-tag-tone"));
    expect(edit.firstElementChild).toHaveAttribute("data-tag-tone", next.getAttribute("data-tag-tone"));
    expect(edit).toHaveFocus();
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(Array.from(storage))).not.toContain("Sun");

    const key = Array.from(storage.keys()).find(k => k.startsWith("sci-station.library.tag-color."))!;
    expect(key).toBeTruthy();
    localStorage.setItem(key, "broken");
    act(() => window.dispatchEvent(new StorageEvent("storage", { key })));
    expect(chip).toHaveAttribute("data-tag-tone", before);
  });

  it("retains the draft on conflict and applies the chosen color only after a successful save", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ error: "Conflict" }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ id: "p1", tags: ["Remote"], revision: 8 }))
      .mockResolvedValueOnce(Response.json({ id: "p1", tags: ["Remote", "Local"], revision: 9 }));
    render(<Inspector tag="Sky" />);
    await user.click(button("添加标签"));
    await user.type(input(), "Local");
    await user.click(button("玫红"));
    await user.click(button("保存标签"));
    expect(await screen.findByRole("alert")).toHaveTextContent("核对");
    expect(input()).toHaveValue("Local");
    expect(button("玫红")).toHaveAttribute("aria-pressed", "true");
    expect(storage.size).toBe(0);
    await user.click(button("保存标签"));
    expect((await screen.findByRole("button", { name: "编辑标签 Local" })).firstElementChild).toHaveAttribute("data-tag-tone", "4");
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual({ revision: 8, tags: ["Remote", "Local"] });
    expect(storage.size).toBe(1);
  });

  it("rejects duplicates, handles Escape and removes only the edited tag", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "p1", tags: [], revision: 4 }));
    render(<Inspector tag="Gas" />);
    await user.click(button("添加标签"));
    await user.type(input(), "Gas{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("已有此标签");
    await user.keyboard("{Escape}");
    expect(button("添加标签")).toHaveFocus();
    expect(fetch).not.toHaveBeenCalled();
    await user.click(button("编辑标签 Gas"));
    await user.click(button("移除标签 Gas"));
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ revision: 3, tags: [] });
    expect(screen.queryByRole("button", { name: "编辑标签 Gas" })).toBeNull();
    expect(storage.size).toBe(0);
  });

  it("keeps the color visible and warns when local storage is unavailable", async () => {
    const user = userEvent.setup();
    const { container } = render(<Inspector tag="Cloud" en />);
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("Unavailable"); });
    await user.click(button("Edit tag Cloud"));
    const next = within(screen.getByRole("group", { name: "Tag color" })).getAllByRole("button", { pressed: false })[0];
    await user.click(next);
    await user.click(button("Save tag"));
    expect(screen.getByRole("alert")).toHaveTextContent("this session only");
    expect(container.querySelector(".sidebar-chip")).toHaveAttribute("data-tag-tone", next.getAttribute("data-tag-tone"));
  });

  it("disables metadata writes when the revision is missing", () => {
    render(<Inspector tag="Neon" en revision={0} />);
    expect(button("Edit tag Neon")).toBeDisabled();
    expect(button("Add tag")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Reading status" })).toBeDisabled();
  });
});
