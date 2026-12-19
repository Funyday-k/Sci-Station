import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ResearchPaper } from "@/bridge/research-api";
import { createAnnotationStore } from "@/components/research/annotationDrafts";
import { PaperInspector } from "@/components/research/PaperInspector";
import { PaperDetailsPane } from "@/components/research/PaperDetailsPane";
import { defaults, panelKey, readLayout } from "@/components/research/paperSections";
import { PaperTag } from "@/components/research/PaperTag";
import { paperFields } from "@/components/research/libraryDisplay";

vi.mock("@/components/research/PaperReferences", () => ({
  CitationSettingsButton: () => null,
  PaperReferences: () => <span>Citation preview</span>,
}));

function Inspector({ tag, en = false, revision = 3, more = [] }: {
  tag: string; en?: boolean; revision?: number; more?: string[];
}) {
  const [paper, setPaper] = useState<ResearchPaper>({ id: "p1", title: "Orbit", tags: [tag, ...more], revision });
  const [busy, setBusy] = useState(false);
  return <>
    <PaperTag name={tag} className="sidebar-chip"><small>4</small></PaperTag>
    <PaperInspector row={{ paper, values: paperFields(paper, new Map(), en) }} allTags={[tag, "Orbit"]}
      onBusy={setBusy} onChange={setPaper} busy={busy} en={en} onPage={() => {}} reader="/reader?paper=p1" />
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
    expect(button("Edit metadata")).toBeDisabled();
    expect(screen.queryByRole("combobox", { name: "Reading status" })).toBeNull();
  });
});

describe("Shared paper sections", () => {
  it("uses the new default order and merges older visibility and folding preferences", () => {
    const order = ["info", "identifiers", "attachments", "projects", "tags", "annotations", "abstract", "notes"];
    storage.set(panelKey, JSON.stringify({ order, hidden: ["tags", "notes"], folded: ["info", "identifiers"] }));
    expect(readLayout()).toEqual({ order: defaults.order, hidden: [], folded: ["info"] });
    storage.set(panelKey, JSON.stringify({
      order: ["tags", "abstract", "identifiers", "projects", "info", "future", "abstract"],
      hidden: ["tags", "projects", "identifiers"], folded: ["projects", "annotations"],
    }));
    expect(readLayout()).toEqual({
      order: ["abstract", "references", "info", "attachments", "annotations"],
      hidden: [], folded: ["annotations"],
    });
    storage.set(panelKey, "{malformed");
    expect(readLayout()).toEqual(defaults);
    storage.set(panelKey, JSON.stringify({ order: [null, "notes", "notes"], hidden: "notes", folded: [false] }));
    expect(readLayout().order).toEqual(["info", "abstract", "references", "attachments", "annotations"]);
  });

  it("restores a paper-specific tag draft after closing details and inspecting another paper", async () => {
    const user = userEvent.setup();
    const drafts = createAnnotationStore();
    const fetch = vi.spyOn(globalThis, "fetch");
    const view = (id: string) => {
      const paper = { id, title: id, revision: 1 };
      return <PaperDetailsPane en={false} width={320} record={{
        en: false, row: { paper, values: paperFields(paper, new Map(), false) }, allTags: [], drafts, busy: false,
        onBusy: vi.fn(), onPage: vi.fn(), onChange: vi.fn(),
      }} />;
    };
    const { rerender } = render(view("one"));
    await user.click(button("添加标签"));
    await user.type(input(), "Unsubmitted");
    await user.click(button("玫红"));
    rerender(<div />);
    rerender(view("two"));
    expect(screen.queryByRole("combobox", { name: "标签名" })).toBeNull();
    rerender(view("one"));
    expect(input()).toHaveValue("Unsubmitted");
    expect(button("玫红")).toHaveAttribute("aria-pressed", "true");
    expect(fetch).not.toHaveBeenCalled();
    await user.click(button("取消"));
    rerender(<div />);
    rerender(view("one"));
    expect(screen.queryByRole("combobox", { name: "标签名" })).toBeNull();
  });

  it("shows the publication date or source revision without the local record timestamp", () => {
    const paper = { id: "p1", title: "Orbit", published_date: "2025-02-18",
      source_updated_date: "2025-02-20", updated_at: "2026-01-01T08:00:00Z", revision: 1 };
    const view = (record: ResearchPaper) => <PaperInspector row={{ paper: record, values: paperFields(record, new Map(), true) }}
      allTags={[]} onBusy={vi.fn()} onChange={vi.fn()} busy={false} en onPage={vi.fn()} />;
    const { rerender } = render(view(paper));
    expect(screen.getByText("Published")).toBeVisible();
    expect(screen.getByText("2025-02-18")).toBeVisible();
    expect(screen.queryByText("2025-02-20")).toBeNull();
    rerender(view({ ...paper, published_date: "" }));
    expect(screen.getByText("Source updated")).toBeVisible();
    expect(screen.getByText("2025-02-20")).toBeVisible();
    expect(screen.queryByText(/2026-01-01/)).toBeNull();
  });

  it("lets readers expand clipped abstracts and collapse them again", async () => {
    const user = userEvent.setup();
    const paper = { id: "p1", title: "Orbit", abstract: "A long abstract ".repeat(30).trim() };
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(100);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(160);
    render(<PaperInspector row={{ paper, values: paperFields(paper, new Map(), true) }} allTags={[]}
      onBusy={vi.fn()} onChange={vi.fn()} busy={false} en onPage={vi.fn()} />);
    const prose = screen.getByText(paper.abstract);
    expect(prose).toHaveClass("line-clamp-5", "text-[length:var(--library-font,16px)]");
    await user.click(button("Read full abstract"));
    expect(prose).not.toHaveClass("line-clamp-5");
    await user.click(button("Show less"));
    expect(prose).toHaveClass("line-clamp-5");
  });

  it("moves sections by their handles and keeps annotations accessible when hidden and folded", async () => {
    const user = userEvent.setup();
    const paper = { id: "p1", revision: 1, title: "Orbit", doi: "10.1234/demo", abstract: "A short abstract",
      project_ids: ["missing"], notes: "Key result", tags: ["Sky"] };
    const props = {
      en: false, row: { paper, values: paperFields(paper, new Map(), false) }, allTags: ["Sky"], busy: false,
      onBusy: vi.fn(), onPage: vi.fn(), onChange: vi.fn(),
    };
    const view = (request: number) => <PaperDetailsPane width={320} en={false} record={props} annotationRequest={request} />;
    const { container, rerender } = render(view(0));
    const order = () => Array.from(container.querySelectorAll<HTMLElement>("[data-paper-section]"), node => node.dataset.paperSection);
    expect(order()).toEqual(["info", "abstract", "references", "attachments", "annotations"]);
    expect(screen.getByText("10.1234/demo").closest("section")).toHaveAttribute("data-paper-section", "info");
    expect(within(screen.getByRole("group", { name: "所属项目" })).getByText("missing").closest("section"))
      .toHaveAttribute("data-paper-section", "info");
    expect(container.querySelector("[data-paper-section]")?.previousElementSibling)
      .toContainElement(screen.getByRole("group", { name: "标签" }));
    expect(screen.queryByRole("button", { name: "收起文献信息" })).toBeNull();
    expect(screen.queryByRole("button", { name: "复制 BibTeX" })).toBeNull();
    expect(screen.getByText("Key result")).toBeVisible();
    expect(screen.queryByRole("button", { name: "展开摘要" })).toBeNull();
    await user.click(button("批注 0"));
    fireEvent.contextMenu(button("摘要"), { button: 2 });
    const menu = within(await screen.findByRole("dialog", { name: "自定义信息栏" }));
    const handle = menu.getByRole("button", { name: "拖动调整顺序 · 附件" });
    const rows = menu.getAllByRole("switch").map(node => node.closest<HTMLElement>("[data-reorder-item]")!);
    rows.forEach((row, i) => vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, i * 40, 280, 40)));
    fireEvent.pointerDown(handle, { button: 0, clientX: 15, clientY: 140 });
    fireEvent.pointerMove(handle, { clientX: 15, clientY: 60 });
    fireEvent.pointerUp(handle, { clientX: 15, clientY: 60 });
    expect(order()).toEqual(["info", "attachments", "abstract", "references", "annotations"]);
    await user.click(menu.getByRole("switch", { name: "批注" }));
    await user.keyboard("{Escape}");
    expect(readLayout()).toEqual({ order: order(), hidden: ["annotations"], folded: ["annotations"] });
    rerender(view(1));
    expect(button("添加批注")).toBeVisible();
    expect(readLayout()).toEqual({ order: order(), hidden: [], folded: [] });
  });

  it("reorders single-line tags with a single revision-checked write, without activating the editor", async () => {
    const user = userEvent.setup();
    const tags = ["Gas", "Dust", "Sun"];
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "p1", tags, revision: 4 }));
    render(<Inspector tag="Sun" more={["Gas", "Dust"]} />);
    const first = button("编辑标签 Sun");
    const order = () => within(screen.getByRole("group", { name: "标签" })).getAllByRole("button", { name: /^编辑标签/ });
    order().forEach((node, i) => vi.spyOn(node, "getBoundingClientRect").mockReturnValue(new DOMRect(i * 60, 0, 54, 24)));
    fireEvent.pointerDown(first, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(first, { clientX: 130, clientY: 10 });
    fireEvent.pointerCancel(first);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.pointerDown(first, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(first, { clientX: 130, clientY: 10 });
    fireEvent.pointerUp(first, { clientX: 130, clientY: 10 });
    await waitFor(() => expect(order().map(node => node.textContent)).toEqual(tags));
    fireEvent.click(first, { detail: 1 });
    expect(screen.queryByRole("combobox", { name: "标签名" })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("/api/research/papers/p1", expect.objectContaining({ method: "PATCH" }));
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ revision: 3, tags });
    await user.click(first);
    expect(input()).toHaveValue("Sun");
    fireEvent.keyDown(first, { key: "ArrowLeft", altKey: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
