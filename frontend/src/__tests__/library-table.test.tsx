import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultDisplay, displayKey, readDisplay } from "@/components/research/libraryDisplay";
import { ResearchPage } from "@/pages/research/ResearchPage";
import type { ResearchPaper } from "@/bridge/research-api";

describe("Library list and paper details", () => {
  let papers: ResearchPaper[];
  let patches: Record<string, unknown>[];
  let conflict = false;

  beforeEach(() => {
    window.history.replaceState({}, "", "/research?view=library");
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    papers = [
      { id: "p1", title: "A very long title", authors: ["Lin", "Wu"], year: 2025, publication_title: "PRD",
        doi: "10.1111/foo", arxiv: "2601.00123", project_ids: ["atlas"], revision: 2,
        annotations: [{ id: "a1" }], tags: ["Solar"], status: "unread", notes: "Check sample size", has_pdf: true,
        abstract: "A test abstract", citekey: "Lin2025" },
      { id: "p2", title: "Second paper", tags: ["Cluster"], year: 2022, revision: 4 },
    ];
    patches = [];
    conflict = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/research/projects") return Response.json([{ id: "atlas", name: "Atlas" }]);
      if (url === "/api/research/papers") return Response.json(papers);
      if (url === "/api/research/papers/p1/bibtex") return new Response("@article{Lin2025}");
      if (url === "/api/research/papers/p1/removal") return Response.json({
        ...papers[0], confirmation: "reviewed", projects: [], relatedTasks: 0, annotations: 1,
      });
      if (url === "/api/research/papers/p1/removal?revision=2&confirmation=reviewed" && init?.method === "DELETE") {
        papers = papers.slice(1);
        return new Response(null, { status: 204 });
      }
      if (url === "/api/research/papers/p1" && init?.method === "PATCH") {
        expect(new Headers(init.headers).get("X-Sci-Station")).toBe("1");
        const patch = JSON.parse(String(init.body));
        patches.push(patch);
        if (conflict) return Response.json({ error: "Stale" }, { status: 409 });
        papers[0] = { ...papers[0], ...patch, revision: patch.revision + 1 };
        return Response.json(papers[0]);
      }
      if (url === "/api/research/papers/p1") return Response.json(papers[0]);
      return Response.json([]);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
  });

  it("uses one line per paper, opens details separately from bulk selection and double-clicks into the reader", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    const title = await screen.findByText("A very long title");
    const row = title.closest("tr")!;
    expect(title).toHaveClass("truncate");
    expect(row.querySelector("svg,img,a,button")).toBeNull();
    await user.click(title);
    expect(screen.getByRole("checkbox", { name: "A very long title" })).not.toBeChecked();
    const pane = within(await screen.findByRole("complementary", { name: "文献信息" }));
    for (const value of ["Lin, Wu", "PRD", "2025", "10.1111/foo", "2601.00123", "Atlas", "Lin2025", "A test abstract", "Check sample size"]) {
      expect(pane.getByText(value)).toBeVisible();
    }
    expect(pane.getByRole("link", { name: "在阅读器打开" })).toHaveAttribute("href", "/reader?paper=p1&ui=modern");
    await user.click(pane.getByRole("button", { name: "复制 BibTeX" }));
    expect(await navigator.clipboard.readText()).toBe("@article{Lin2025}");
    await user.dblClick(title);
    expect(window.location.pathname).toBe("/reader");
    expect(new URLSearchParams(window.location.search).get("paper")).toBe("p1");
  });

  it("keeps a right-hand cell under the pointer until double-click, and inspects immediately by keyboard", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    const rightCell = await screen.findByRole("cell", { name: "Solar" });
    const row = rightCell.closest("tr")!;
    await user.click(rightCell);
    expect(row).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("complementary", { name: "文献信息" })).toBeNull();
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) {
      expect(fireEvent.keyDown(row, { key: "Enter", ...modifiers })).toBe(true);
      expect(screen.queryByRole("complementary", { name: "文献信息" })).toBeNull();
    }
    fireEvent.keyDown(row, { key: "Enter" });
    expect(screen.getByRole("complementary", { name: "文献信息" })).toBeVisible();
    fireEvent.keyDown(row, { key: "Escape" });
    await user.dblClick(rightCell);
    expect(window.location.pathname).toBe("/reader");
    expect(screen.queryByRole("complementary", { name: "文献信息" })).toBeNull();
  });

  it("exports the generated bibliography for the active scope", async () => {
    const view = render(<ResearchPage />);
    expect(await screen.findByRole("link", { name: "全部 BibTeX" })).toHaveAttribute("href", "/api/research/papers/bibtex");
    view.unmount();
    window.history.replaceState({}, "", "/research?view=library&project=atlas");
    render(<ResearchPage />);
    expect(await screen.findByRole("link", { name: "项目 BibTeX" })).toHaveAttribute("href", "/api/research/papers/bibtex?project=atlas");
  });

  it("edits tags and reading status at the latest revision, then filters and sorts the updated tags", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    await user.click(await screen.findByText("A very long title"));
    const input = await screen.findByRole("combobox", { name: "标签名" });
    await user.type(input, "Dark matter{Enter}");
    await user.click(await screen.findByRole("button", { name: "编辑标签 Dark matter" }));
    await user.clear(input);
    await user.type(input, "DM{Enter}");
    await user.click(await screen.findByRole("button", { name: "移除标签 Solar" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "阅读状态" }), "reading");
    await waitFor(() => expect(patches).toEqual([
      { revision: 2, tags: ["Solar", "Dark matter"] },
      { revision: 3, tags: ["Solar", "DM"] },
      { revision: 4, tags: ["DM"] },
      { revision: 5, status: "reading" },
    ]));
    await user.click(screen.getByRole("button", { name: "标签" }));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Second paper");
    await user.selectOptions(screen.getByRole("combobox", { name: "按标签筛选" }), "DM");
    expect(screen.queryByText("Second paper")).toBeNull();
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("DM");
    expect(localStorage.getItem(displayKey)).not.toContain("DM");
  });

  it("preserves a draft on a conflicting write and refreshes the current paper before an explicit retry", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    await user.click(await screen.findByText("A very long title"));
    conflict = true;
    papers[0] = { ...papers[0], tags: ["Remote"], revision: 9 };
    const input = await screen.findByRole("combobox", { name: "标签名" });
    await user.type(input, "Local{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("核对");
    expect(input).toHaveValue("Local");
    expect(patches).toHaveLength(1);
    conflict = false;
    await user.click(screen.getByRole("button", { name: "添加标签" }));
    expect(patches[1]).toEqual({ revision: 9, tags: ["Remote", "Local"] });
  });

  it("removes only the inspected paper after impact review, keeping other selections intact", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ResearchPage />);
    await user.click(await screen.findByRole("checkbox", { name: "Second paper" }));
    await user.click(screen.getByText("A very long title"));
    const remove = await screen.findByRole("button", { name: "移除文献…" });
    await user.click(remove);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("A very long title"));
    expect(papers).toHaveLength(2);
    await user.click(remove);
    await waitFor(() => expect(screen.queryByText("A very long title")).toBeNull());
    expect(screen.getByRole("checkbox", { name: "Second paper" })).toBeChecked();
  });

  it("persists visible columns, custom labels, order, width, density and sorting, and restores the default list", async () => {
    const user = userEvent.setup();
    const view = render(<ResearchPage />);
    await screen.findByText("A very long title");
    await user.click(screen.getByRole("button", { name: "年份" }));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Second paper");
    await user.click(screen.getByRole("button", { name: "列表显示" }));
    await user.click(await screen.findByRole("button", { name: "标准" }));
    await user.click(screen.getByRole("switch", { name: "格式" }));
    await user.click(screen.getByRole("switch", { name: "期刊 / 会议" }));
    await user.click(screen.getByRole("button", { name: "上移作者" }));
    await user.type(screen.getByRole("textbox", { name: "作者列名" }), "撰稿人");
    const width = screen.getByRole("spinbutton", { name: "作者列宽" });
    await user.clear(width);
    await user.keyboard("192{Enter}");
    const titleWidth = screen.getByRole("spinbutton", { name: "标题列宽" });
    await user.clear(titleWidth);
    await user.keyboard("222");
    expect(titleWidth).toHaveValue(222);
    await user.keyboard("{Enter}");
    expect(readDisplay().columns[1].width).toBe(222);
    await user.keyboard("{Escape}");
    view.unmount();
    render(<ResearchPage />);
    await screen.findByText("A very long title");
    expect(screen.getAllByRole("columnheader").slice(1).map(node => node.textContent)).toEqual(["撰稿人", "标题", "年份", "标签", "格式"]);
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Second paper");
    expect(screen.getAllByRole("row")[1]).toHaveClass("h-10");
    expect(readDisplay().columns[0].width).toBe(192);
    const cols = screen.getByRole("table").querySelectorAll("col");
    expect(readDisplay().columns[1].width).toBe(222);
    expect(cols[2].style.width).toBe("222px");
    expect([...cols].filter(col => !col.style.width)).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "列表显示" }));
    await user.click(await screen.findByRole("button", { name: "恢复默认" }));
    expect(readDisplay()).toEqual(defaultDisplay());
  });

  it("rejects malformed display preferences and ignores stale fields", () => {
    localStorage.setItem(displayKey, "{oops");
    expect(readDisplay()).toEqual(defaultDisplay());
    localStorage.setItem(displayKey, JSON.stringify({ columns: [
      { id: "retired" }, { id: "title", width: -1 }, { id: "title", label: "Duplicate" },
    ], sort: "unknown" }));
    expect(readDisplay()).toEqual(defaultDisplay());
  });
});
