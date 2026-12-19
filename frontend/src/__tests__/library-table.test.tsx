import { installShellMenuCommands, installSpaLinkInterceptor, navigate } from "@/bridge/router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    vi.stubGlobal("innerWidth", 1380);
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
      { id: "p2", title: "Second paper", tags: ["Cluster"], year: 2022, source_updated_date: "2022", revision: 4 },
    ];
    patches = [];
    conflict = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/research/projects") return Response.json([{ id: "atlas", name: "Atlas" }]);
      if (url === "/api/research/papers") return Response.json(papers);
      if (url === "/api/research/papers?project=atlas") return Response.json(papers.filter(p => p.project_ids?.includes("atlas")));
      if (url === "/api/research/papers/bibtex?current=true&paper=p1&paper=p2") return new Response("@article{Lin2025}\n@article{Second}");
      if (url === "/api/research/papers/bibtex/save?current=true&paper=p1&paper=p2") return Response.json({ saved: true });
      if (/^\/api\/research\/papers\/p\d+\/citation$/.test(String(url)) && init?.method === "POST") {
        const request = JSON.parse(String(init.body));
        return Response.json({ revision: request.revision, source: request.source,
          formats: { bibtex: "@article{Lin2025}" }, confirmations: { bibtex: "hash" }, suggested_key: "Lin2025" });
      }
      if (url === "/api/research/papers/p1/bibtex?current=true") return new Response("@article{Lin2025}");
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

  describe("native library commands", () => {
    beforeEach(() => installShellMenuCommands());
    const command = (id: string) => act(async () => { window.SciStationNav?.command?.(id); });

    it("opens each import mode in the current project and consumes entry commands only once", async () => {
      const user = userEvent.setup();
      window.history.replaceState({}, "", "/research?view=papers&project=atlas&command=importPDF&ui=modern");
      render(<ResearchPage />);
      const sheet = await screen.findByRole("dialog", { name: "导入文献" });
      expect(within(sheet).getByRole("button", {name:"本地 PDF"})).toHaveAttribute("aria-pressed", "true");
      expect(within(sheet).queryByRole("switch", {name:"自动补全元数据"})).toBeNull();
      expect(location.search).toBe("?view=papers&project=atlas&ui=modern");
      await command("deletePaper");
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/removal"))).toBe(false);
      await user.click(within(sheet).getByRole("button", { name: "取消" }));
      await command("importIdentifier");
      const editor = await screen.findByRole("dialog", { name: "导入文献" });
      expect(within(editor).getByRole("switch", {name:"自动补全元数据"})).toBeChecked();
      await user.type(within(editor).getByRole("textbox"), "2404.10066");
      await user.click(within(editor).getByRole("button", { name: "开始导入" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const write = vi.mocked(fetch).mock.calls.find(([url, init]) => url === "/api/research/papers" && init?.method === "POST");
      expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({identifier:"2404.10066", project_ids:["atlas"]});
      expect(location.search).toBe("?view=papers&project=atlas&ui=modern");
    });

    it.each([1380, 780])("focuses the real search box and advances within visible results at %dpx", async width => {
      vi.stubGlobal("innerWidth", width);
      const user = userEvent.setup();
      window.history.replaceState({}, "", "/research?view=library&command=find");
      render(<ResearchPage />);
      const search = await screen.findByRole<HTMLInputElement>("searchbox", {name:"搜索文献"});
      await waitFor(() => expect(search).toHaveFocus());
      expect(location.search).toBe("?view=library");
      const selected = () => document.querySelector("tr[aria-selected=true]")?.getAttribute("data-paper-id");
      expect(selected()).toBe("p1");
      await command("findNext");
      expect(selected()).toBe("p2");
      await command("findPrevious");
      expect(selected()).toBe("p1");
      await user.type(search, "second");
      expect(selected()).toBeUndefined();
      await command("findPrevious");
      expect(selected()).toBe("p2");
      await command("find");
      expect(search.selectionEnd).toBe(6);
      expect(search.selectionStart).toBe(0);
      await user.keyboard("{Escape}");
      await command("reader");
      expect(location.pathname).toBe("/reader");
      expect(new URLSearchParams(location.search).get("paper")).toBe("p2");
    });

    it("uses the current paper, native PDF actions, clipboard and inspector without crossing projects", async () => {
      userEvent.setup();
      window.history.replaceState({}, "", "/research?view=library&project=atlas");
      render(<ResearchPage />);
      await screen.findByRole("cell", {name:"Solar"});
      await waitFor(() => expect(screen.getByRole("button", { name: "导入文件" })).toBeEnabled());
      await command("inspector");
      expect(screen.queryByRole("complementary", {name:"文献信息"})).toBeNull();
      await command("inspector");
      expect(screen.getByRole("complementary", {name:"文献信息"})).toBeVisible();
      await command("copyCitation");
      await waitFor(async () => expect(await navigator.clipboard.readText()).toBe("Lin, Wu (2025). A very long title. PRD."));
      for (const id of ["externalPDF", "preview", "reveal"]) await command(id);
      const calls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("native-file"));
      expect(calls.map(([url, init]) => [url, init?.method, JSON.parse(String(init?.body)).action])).toEqual(
        ["open","open","reveal"].map(action => ["/api/research/papers/p1/native-file","POST",action]));
      await command("reader");
      expect(new URLSearchParams(location.search).get("project")).toBe("atlas");
      expect(new URLSearchParams(location.search).get("paper")).toBe("p1");
    });

    it("uses exactly the selected rows for copying and saving, without opening an unrelated paper", async () => {
      const user = userEvent.setup();
      render(<ResearchPage />);
      await user.click(await screen.findByRole("cell", {name:"Second paper"}));
      await command("externalPDF");
      expect(await screen.findByText("所选文献没有本地 PDF。")).toBeVisible();
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("native-file"))).toBe(false);
      fireEvent.click(screen.getByRole("cell", { name: "A very long title" }), { metaKey: true });
      await command("reader");
      expect(location.pathname).toBe("/research");
      expect(screen.queryByRole("checkbox")).toBeNull();
      await command("copyBibtex");
      await waitFor(async () => expect(await navigator.clipboard.readText()).toBe("@article{Lin2025}\n@article{Second}"));
      await command("bibtex");
      expect(await screen.findByText("已保存 BibTeX")).toBeVisible();
      await command("reader");
      expect(location.pathname).toBe("/research");
    });

    it("never deletes from a link, text editor or cancelled event, and uses the existing review dialog", async () => {
      const user = userEvent.setup();
      window.history.replaceState({}, "", "/research?view=library&command=deletePaper");
      render(<ResearchPage />);
      const first = await screen.findByRole("cell", { name: "Solar" });
      await user.click(screen.getByRole("button", {name:"添加批注"}));
      await user.click(screen.getByLabelText("批注内容"));
      await command("deletePaper");
      const vetoed = new CustomEvent("scistation:command", {detail:"deletePaper", cancelable:true});
      vetoed.preventDefault();
      await user.click(first);
      fireEvent(window, vetoed);
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/removal"))).toBe(false);
      await command("deletePaper");
      const review = await screen.findByRole("dialog", { name: "从文献库移除文献" });
      expect(review).toHaveTextContent("A very long title");
      await user.click(within(review).getByRole("button", {name:"取消"}));
      expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    });
  });

  it("uses one line per paper, opens details separately from bulk selection and double-clicks into the reader", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    const title = await screen.findByRole("cell", { name: "A very long title" });
    const row = title.closest("tr")!;
    expect(title.firstElementChild).toHaveClass("truncate");
    expect(row.querySelector("svg,img,a,button")).toBeNull();
    await user.click(title);
    expect(screen.queryByRole("checkbox")).toBeNull();
    const pane = within(await screen.findByRole("complementary", { name: "文献信息" }));
    for (const value of ["Lin, Wu", "PRD", "2025", "10.1111/foo", "2601.00123", "Atlas", "Lin2025", "A test abstract", "Check sample size"]) {
      expect(pane.getByText(value)).toBeVisible();
    }
    expect(pane.getByRole("link", { name: "打开 PDF" })).toHaveAttribute("href", "/reader?paper=p1&ui=modern");
    await user.click(pane.getByRole("button", { name: "复制 BibTeX" }));
    expect(await navigator.clipboard.readText()).toBe("@article{Lin2025}");
    await user.dblClick(title);
    expect(window.location.pathname).toBe("/reader");
    expect(new URLSearchParams(window.location.search).get("paper")).toBe("p1");
  });

  it("keeps the inspector stable, responds immediately, and respects explicitly collapsed details", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    const rightCell = await screen.findByRole("cell", { name: "Solar" });
    const pane = screen.getByRole("complementary", { name: "文献信息" });
    const row = rightCell.closest("tr")!;
    await user.click(screen.getByRole("cell", { name: "Second paper" }));
    expect(within(pane).getByRole("heading", { name: "Second paper" })).toBeVisible();
    await user.click(rightCell);
    expect(row).toHaveAttribute("aria-selected", "true");
    expect(within(pane).getByRole("heading", { name: "A very long title" })).toBeVisible();
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) {
      expect(fireEvent.keyDown(row, { key: "Enter", ...modifiers })).toBe(true);
      expect(window.location.pathname).toBe("/research");
    }
    fireEvent.keyDown(row, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "文献信息" })).toBeNull();
    await user.dblClick(rightCell);
    expect(window.location.pathname).toBe("/reader");
    expect(screen.queryByRole("complementary", { name: "文献信息" })).toBeNull();
  });

  it("supports pane resizing, keyboard restore, compact navigation and a separate drawer", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    await screen.findByRole("cell", { name: "Solar" });
    const sep = (name: string) => screen.getByRole("separator", {name});
    const nav = sep("调整导航栏宽度");
    fireEvent.pointerDown(nav, {button:0, clientX:190});
    fireEvent.pointerMove(nav, {clientX:220});
    fireEvent.pointerUp(nav);
    expect(nav).toHaveAttribute("aria-valuenow", "266");
    fireEvent.doubleClick(nav);
    expect(nav).toHaveAttribute("aria-valuenow", "236");
    fireEvent.keyDown(sep("调整标签区高度"), {key:"ArrowUp"});
    expect(sep("调整标签区高度")).toHaveAttribute("aria-valuenow", "254");
    fireEvent.keyDown(sep("调整文献信息栏宽度"), {key:"ArrowLeft"});
    expect(sep("调整文献信息栏宽度")).toHaveAttribute("aria-valuenow", "328");
    vi.stubGlobal("innerWidth",900);
    fireEvent(window, new Event("resize"));
    expect(screen.getByRole("button",{name:"筛选文献"})).toBeVisible();
    expect(screen.queryByRole("complementary",{name:"文献信息"})).toBeNull();
    await user.click(screen.getByRole("cell",{name:"Solar"}));
    expect(sep("调整文献信息栏宽度")).toHaveAttribute("aria-valuenow","356");
    const toggle = screen.getByRole("button", { name: "文献信息" });
    expect(within(screen.getByRole("complementary", { name: "文献信息" })).queryByRole("button", { name: "收起文献信息" })).toBeNull();
    toggle.focus();
    await user.keyboard("{Escape}");
    expect(toggle).toHaveFocus();
    expect(screen.queryByRole("complementary", { name: "文献信息" })).toBeNull();
    vi.stubGlobal("innerWidth",1380);
    await act(async () => { fireEvent(window,new Event("resize")); });
    expect(sep("调整文献信息栏宽度")).toHaveAttribute("aria-valuenow","328");
  });

  it("keeps the second click reachable when a compact drawer would cover the pointer", async () => {
    vi.stubGlobal("innerWidth", 900);
    render(<ResearchPage />);
    const tag = await screen.findByRole("cell", { name: "Cluster" });
    const drawer = () => screen.queryByRole("complementary", { name: "文献信息" });
    vi.useFakeTimers();
    try {
      fireEvent.click(tag, {clientX:830, detail:1});
      expect(tag.closest("tr")).toHaveAttribute("aria-selected", "true");
      expect(drawer()).toBeNull();
      fireEvent.click(tag, {clientX:830, detail:2});
      await act(async () => { fireEvent.doubleClick(tag, {clientX:830}); });
      expect(window.location.search).toContain("paper=p2");
      act(() => { vi.advanceTimersByTime(700); });
      expect(drawer()).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("reveals a compact drawer after a single covered click and keeps other clicks immediate", async () => {
    vi.stubGlobal("innerWidth", 900);
    render(<ResearchPage />);
    const tag = await screen.findByRole("cell", { name: "Cluster" });
    const drawer = () => screen.queryByRole("complementary", { name: "文献信息" });
    vi.useFakeTimers();
    try {
      fireEvent.click(tag, {clientX:830, detail:1});
      expect(drawer()).toBeNull();
      await act(async () => { vi.advanceTimersByTime(700); });
      expect(drawer()).toHaveTextContent("Second paper");
      fireEvent.click(screen.getByRole("button", {name:"文献信息"}));
      await act(async () => { fireEvent.click(screen.getByRole("cell", {name:"A very long title"}), {clientX:120, detail:1}); });
      expect(drawer()).toHaveTextContent("A very long title");
    } finally { vi.useRealTimers(); }
  });

  it("closes a right-click customization menu on Escape without also closing paper details", async () => {
    render(<ResearchPage />);
    const pane = await screen.findByRole("complementary", {name:"文献信息"});
    const heading = await within(pane).findByRole("heading", {name:"A very long title"});
    fireEvent.contextMenu(heading, {button:2});
    await screen.findByRole("dialog", {name:"自定义信息栏"});
    fireEvent.keyDown(heading, {key:"Escape"});
    expect(pane).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("dialog", {name:"自定义信息栏"})).toBeNull());
  });

  it("exports the generated bibliography for the active scope", async () => {
    const user = userEvent.setup();
    const view = render(<ResearchPage />);
    const menu = async () => user.click(await screen.findByRole("button", { name: "更多文献操作" }));
    await screen.findByRole("cell", {name:"Solar"});
    await menu();
    expect(await screen.findByRole("link", { name: "全部 BibTeX" })).toHaveAttribute("href", "/api/research/papers/bibtex?current=true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button",{name:"Solar，1 篇"}));
    await menu();
    expect(await screen.findByRole("link", {name:"当前结果 BibTeX"})).toHaveAttribute("href","/api/research/papers/bibtex?current=true&paper=p1");
    view.unmount();
    window.history.replaceState({}, "", "/research?view=library&project=atlas");
    render(<ResearchPage />);
    await screen.findByRole("cell", {name:"Solar"});
    await menu();
    expect(await screen.findByRole("link", { name: "项目 BibTeX" })).toHaveAttribute("href", "/api/research/papers/bibtex?current=true&project=atlas");
  });

  it("drags a sidebar tag without filtering, persists ordering and leaves papers unchanged", async () => {
    const view = render(<ResearchPage />);
    const labels = () => screen.getAllByRole("button", { name: /^(Cluster|Solar)，1 篇$/ });
    await screen.findByRole("button", { name: "Solar，1 篇" });
    const [source, target] = labels();
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue({ left: 5, right: 65, top: 10, bottom: 35 } as DOMRect);
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({ left: 85, right: 145, top: 10, bottom: 35 } as DOMRect);
    fireEvent.pointerDown(source, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(source, { clientX: 120, clientY: 20 });
    fireEvent.pointerUp(source);
    fireEvent.click(source, { detail: 1 });
    expect(labels()).toEqual([target, source]);
    expect(source).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(patches).toHaveLength(0);
    view.unmount();
    render(<ResearchPage />);
    await screen.findByRole("button", { name: "Solar，1 篇" });
    expect(labels()[0]).toHaveAccessibleName("Solar，1 篇");
  });

  it("edits tags and reading status at the latest revision, then filters and sorts the updated tags", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    await user.click(await screen.findByRole("cell", { name: "A very long title" }));
    await user.click(screen.getByRole("button", {name:"添加标签"}));
    const input = await screen.findByRole("combobox", { name: "标签名" });
    await user.type(input, "Dark matter{Enter}");
    await user.click(await screen.findByRole("button", { name: "编辑标签 Dark matter" }));
    const editing = screen.getByRole("combobox", {name:"标签名"});
    await user.clear(editing);
    await user.type(editing, "DM{Enter}");
    await user.click(screen.getByRole("button",{name:"编辑标签 Solar"}));
    await user.click(await screen.findByRole("button", { name: "移除标签 Solar" }));
    fireEvent.contextMenu(screen.getByRole("cell", { name: "A very long title" }), { button: 2 });
    await user.click(await screen.findByRole("menuitem", { name: "标为已读" }));
    await waitFor(() => expect(patches).toEqual([
      { revision: 2, tags: ["Solar", "Dark matter"] },
      { revision: 3, tags: ["Solar", "DM"] },
      { revision: 4, tags: ["DM"] },
      { revision: 5, status: "read" },
    ]));
    await user.click(screen.getByRole("button", { name: "标签" }));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Second paper");
    await user.click(screen.getByRole("button", { name: "DM，1 篇" }));
    expect(screen.queryByText("Second paper")).toBeNull();
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("DM");
    expect(localStorage.getItem(displayKey)).not.toContain("DM");
  });

  it("preserves a draft on a conflicting write and refreshes the current paper before an explicit retry", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    await user.click(await screen.findByRole("cell", { name: "A very long title" }));
    conflict = true;
    papers[0] = { ...papers[0], tags: ["Remote"], revision: 9 };
    await user.click(screen.getByRole("button", {name:"添加标签"}));
    const input = await screen.findByRole("combobox", { name: "标签名" });
    await user.type(input, "Local{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("核对");
    expect(input).toHaveValue("Local");
    expect(patches).toHaveLength(1);
    conflict = false;
    await user.click(screen.getByRole("button", { name: "保存标签" }));
    expect(patches[1]).toEqual({ revision: 9, tags: ["Remote", "Local"] });
  });

  it("retargets the selection by right-click and removes just that paper after impact review", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    await screen.findByRole("cell",{name:"Second paper"});
    await user.click(screen.getByRole("cell", { name: "Second paper" }));
    expect(screen.getByRole("cell", { name: "Second paper" }).closest("tr")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("button", { name: "移除文献…" })).toBeNull();
    const remove = async () => {
      fireEvent.contextMenu(screen.getByRole("cell", { name: "A very long title" }), {button:2});
      await user.click(await screen.findByRole("menuitem", { name: "从文献库移除…" }));
    };
    await remove();
    const review = await screen.findByRole("dialog", { name: "从文献库移除文献" });
    expect(review).toHaveTextContent("A very long title");
    expect(review).not.toHaveTextContent("Second paper");
    await user.keyboard("{Escape}");
    expect(papers).toHaveLength(2);
    await remove();
    await user.click(await screen.findByRole("button", { name: "确认移除" }));
    await waitFor(() => expect(screen.queryByText("A very long title")).toBeNull());
    expect(screen.getByRole("cell", { name: "Second paper" })).toBeVisible();
  });

  it("releases the removal dialog and context menu without waiting for a WebView animation frame", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    const cell = await screen.findByRole("cell", { name: "Solar" });
    fireEvent.contextMenu(cell, {button:2});
    const menu = await screen.findByRole("menu");
    // Background WKWebViews can suspend animation frames indefinitely.
    Object.defineProperty(menu, "getAnimations", { value: () => [] });
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    await user.click(screen.getByRole("menuitem", { name: "从文献库移除…" }));
    const review = await screen.findByRole("dialog", { name: "从文献库移除文献" });
    Object.defineProperty(review, "getAnimations", { value: () => [] });
    await user.click(within(review).getByRole("button", {name:"取消"}));
    expect(review).not.toBeInTheDocument();
    expect(menu).not.toBeInTheDocument();
    expect(papers).toHaveLength(2);
    fireEvent.contextMenu(cell, {button:2});
    expect(await screen.findByRole("menuitem", {name:"导出引用…"})).toBeVisible();
  });

  it("customizes sections independently from columns and restores hidden annotations via the row menu", async () => {
    const user = userEvent.setup();
    const view = render(<ResearchPage />);
    const title = await screen.findByRole("cell", { name: "A very long title" });
    const pane = screen.getByRole("complementary", {name:"文献信息"});
    const toolbar = screen.getByRole("button", { name: "文献信息" });
    expect(toolbar.parentElement!.lastElementChild).toBe(toolbar);
    fireEvent.contextMenu(within(pane).getByText("A very long title"), {button:2});
    const menu = within(await screen.findByRole("dialog", {name:"自定义信息栏"}));
    await user.click(menu.getByRole("switch", {name:"批注"}));
    fireEvent.keyDown(menu.getByRole("button", {name:"拖动调整顺序 · 附件"}), {altKey:true, key:"ArrowUp"});
    await user.keyboard("{Escape}");
    expect(within(pane).queryByRole("button",{name:"添加批注"})).toBeNull();
    const order = () => Array.from(document.querySelectorAll<HTMLElement>("[data-paper-section]"), el => el.dataset.paperSection);
    expect(order().slice(0, 4)).toEqual(["info", "abstract", "attachments", "references"]);
    await user.click(within(pane).getByRole("button",{name:"论文信息"}));
    expect(within(pane).getByText("PRD")).not.toBeVisible();
    fireEvent.contextMenu(title, {button:2});
    await user.click(await screen.findByRole("menuitem", {name:"批注"}));
    expect(await within(pane).findByRole("button",{name:"添加批注"})).toBeVisible();
    view.unmount();
    render(<ResearchPage />);
    await screen.findByRole("cell", {name:"Solar"});
    expect(screen.getByRole("button",{name:"论文信息"})).toHaveAttribute("aria-expanded","false");
    expect(order().slice(0, 4)).toEqual(["info", "abstract", "attachments", "references"]);
    await user.click(screen.getByRole("button",{name:"文献信息"}));
    fireEvent.contextMenu(screen.getByRole("button", {name:"标题"}), {button:2});
    expect(await screen.findByRole("dialog",{name:"选择列"})).toBeVisible();
    expect(screen.queryByRole("complementary", {name:"文献信息"})).toBeNull();
  });

  it("retains annotation drafts by paper when hiding the pane or changing the highlighted row", async () => {
    const user = userEvent.setup();
    const unload = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    render(<ResearchPage />);
    const first = await screen.findByRole("cell", { name: "A very long title" });
    const second = screen.getByRole("cell", { name: "Second paper" });
    const choose = async (target: HTMLElement, name: string) => {
      fireEvent.contextMenu(target, {button:2});
      await user.click(await screen.findByRole("menuitem", {name}));
    };
    expect(unload()).toBe(false);
    await choose(first,"批注");
    await user.click(screen.getByRole("button", {name:"添加批注"}));
    await user.type(screen.getByLabelText("批注内容"), "private note");
    await user.click(screen.getByRole("button", {name:"文献信息"}));
    expect(unload()).toBe(true);
    await user.click(screen.getByRole("button", {name:"文献信息"}));
    expect(screen.getByLabelText("批注内容")).toHaveValue("private note");
    await choose(second, "文献信息");
    expect(screen.queryByLabelText("批注内容")).toBeNull();
    await user.click(screen.getByRole("button", {name:/^批注 0/}));
    await choose(second, "批注");
    expect(screen.getByRole("button", {name:"添加批注"})).toBeVisible();
    await user.click(first);
    expect(screen.getByLabelText("批注内容")).toHaveValue("private note");
    await user.dblClick(first);
    const prompt = await screen.findByRole("dialog", { name: "放弃未保存的批注？" });
    expect(window.location.pathname).toBe("/research");
    await user.click(within(prompt).getByRole("button", { name: "继续编辑" }));
    expect(screen.getByLabelText("批注内容")).toHaveValue("private note");
    await user.dblClick(first);
    await user.click(await screen.findByRole("button", { name: "放弃并离开" }));
    expect(window.location.pathname).toBe("/reader");
    expect(unload()).toBe(false);
  });

  it("protects a hidden draft when Settings requires a full document load", async () => {
    const user = userEvent.setup();
    const stop = installSpaLinkInterceptor();
    try {
      render(<ResearchPage />);
      await user.click(await screen.findByRole("button", {name:"添加批注"}));
      await user.type(screen.getByLabelText("批注内容"), "keep this note");
      await user.click(screen.getByRole("button", {name:"文献信息"}));
      await user.click(screen.getByRole("link", {name:"设置"}));
      await screen.findByRole("dialog", {name:"放弃未保存的批注？"});
      await user.keyboard("{Escape}");
      expect(window.location.pathname).toBe("/research");
      await user.click(screen.getByRole("button", {name:"文献信息"}));
      expect(screen.getByLabelText("批注内容")).toHaveValue("keep this note");
    } finally { stop(); }
  });

  it("restores a rejected Back traversal and retries the original history entry on discard", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab");
    const stop = installSpaLinkInterceptor();
    try {
      navigate("/research?view=library");
      render(<ResearchPage />);
      await user.click(await screen.findByRole("button", {name:"添加批注"}));
      await user.type(screen.getByLabelText("批注内容"), "unsaved");
      window.history.back();
      await screen.findByRole("dialog", {name:"放弃未保存的批注？"});
      await waitFor(() => expect(window.location.pathname).toBe("/research"));
      await user.click(screen.getByRole("button", { name: "放弃并离开" }));
      await waitFor(() => expect(window.location.pathname).toBe("/lab"));
    } finally { stop(); }
  });

  it.each(["row", "batch"])("protects the unsaved paper before a %s removal review", async mode => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    const first = await screen.findByRole("cell", {name:"A very long title"});
    await user.click(screen.getByRole("button", {name:"添加批注"}));
    await user.type(screen.getByLabelText("批注内容"), "pending");
    await user.click(screen.getByRole("cell", {name:"Second paper"}));
    if (mode === "batch") fireEvent.click(first, { metaKey: true });
    fireEvent.contextMenu(first, { button: 2 });
    await user.click(await screen.findByRole("menuitem", { name: "从文献库移除…" }));
    const review = await screen.findByRole("dialog", {name:"有未保存的批注"});
    expect(review).toHaveTextContent("A very long title");
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/removal"))).toBe(false);
    await user.click(within(review).getByRole("button", { name:"查看批注" }));
    expect(screen.getByLabelText("批注内容")).toHaveValue("pending");
    expect(papers).toHaveLength(2);
  });

  it.each(["batch", "row editor", "inspector editor"])("blocks removal from the current project with a draft via the %s", async mode => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/research?view=library&project=atlas");
    papers[0] = { ...papers[0], project_ids: ["atlas", "orion"] };
    papers[1] = { ...papers[1], project_ids: ["atlas"] };
    const fetcher = vi.mocked(fetch);
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (url === "/api/research/projects") return Response.json([{id:"atlas",name:"Atlas"}, {id:"orion",name:"Orion"}]);
      return fallback(url, init);
    });
    render(<ResearchPage />);
    const first = await screen.findByRole("cell", {name:"A very long title"});
    fireEvent.contextMenu(first, {button:2});
    await user.click(await screen.findByRole("menuitem", {name:"批注"}));
    await user.click(screen.getByRole("button", {name:"添加批注"}));
    await user.type(screen.getByLabelText("批注内容"), "keep the draft");
    if (mode === "batch") {
      const second = screen.getByRole("cell", {name:"Second paper"});
      fireEvent.click(second, {metaKey:true});
      fireEvent.contextMenu(second, {button:2});
      await user.click(await screen.findByRole("menuitem", {name:"移出项目…"}));
      const membership = within(await screen.findByRole("dialog", {name:"移出项目"}));
      await user.click(membership.getByRole("checkbox", {name:/Atlas/}));
      await user.click(membership.getByRole("button", {name:"应用"}));
      const blocked = within(await screen.findByRole("dialog", {name:"有未保存的批注"}));
      expect(blocked.getByText("A very long title")).toBeVisible();
      expect(fetcher.mock.calls.some(([,init]) => init?.method === "PATCH")).toBe(false);
      await user.click(blocked.getByRole("button", {name:"查看批注"}));
    } else {
      if (mode === "row editor") {
        fireEvent.contextMenu(first, {button:2});
        await user.click(await screen.findByRole("menuitem", {name:"编辑全部元数据…"}));
      } else {
        await user.click(screen.getByRole("button", {name:"编辑元数据"}));
      }
      const metadata = within(await screen.findByRole("dialog", {name:"编辑全部元数据"}));
      await user.click(metadata.getByText("阅读、标签与项目"));
      await user.click(metadata.getByRole("switch", {name:"Atlas"}));
      await user.click(metadata.getByRole("button", {name:"保存修改"}));
      expect(metadata.getByRole("alert")).toHaveTextContent("请先保存或取消这条批注");
      expect(patches).toHaveLength(0);
      await user.click(metadata.getByRole("button", {name:"取消"}));
      await user.click(metadata.getByRole("button", {name:"放弃修改"}));
    }
    expect(screen.getByRole("cell", {name:"A very long title"})).toBeVisible();
    expect(screen.getByLabelText("批注内容")).toHaveValue("keep the draft");
  });

  it("allows another project's membership to change while retaining the current annotation draft", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/research?view=library&project=atlas");
    papers[0] = { ...papers[0], project_ids: ["atlas", "orion"] };
    render(<ResearchPage />);
    const first = await screen.findByRole("cell", {name:"A very long title"});
    fireEvent.contextMenu(first, {button:2});
    await user.click(await screen.findByRole("menuitem", {name:"批注"}));
    await user.click(screen.getByRole("button", {name:"添加批注"}));
    await user.type(screen.getByLabelText("批注内容"), "keep the draft");
    fireEvent.contextMenu(first, {button:2});
    await user.click(await screen.findByRole("menuitem", {name:"移出项目…"}));
    const membership = within(await screen.findByRole("dialog", {name:"移出项目"}));
    await user.click(membership.getByRole("checkbox", {name:/orion/i}));
    await user.click(membership.getByRole("button", {name:"应用"}));
    await waitFor(() => expect(screen.queryByRole("dialog", {name:"移出项目"})).toBeNull());
    expect(patches).toEqual([{revision:2, project_ids:["atlas"]}]);
    expect(screen.getByLabelText("批注内容")).toHaveValue("keep the draft");
  });

  it("keeps annotation and metadata confirmations active across native and keyboard navigation", async () => {
    const user = userEvent.setup();
    const stop = installShellMenuCommands();
    vi.stubGlobal("sciStationCredentialSession", "fixture");
    try {
      render(<ResearchPage />);
      const row = await screen.findByRole("cell", {name:"A very long title"});
      await user.click(screen.getByRole("button", {name:"添加批注"}));
      await user.type(screen.getByLabelText("批注内容"), "unsaved annotation");
      fireEvent.contextMenu(row, {button:2});
      await user.click(await screen.findByRole("menuitem", {name:"编辑全部元数据…"}));
      const metadata = within(await screen.findByRole("dialog", {name:"编辑全部元数据"}));
      fireEvent.change(metadata.getByLabelText("标题"), {target:{value:"unsaved metadata"}});
      act(() => { window.SciStationNav?.command?.("lab"); });
      const annotation = within(await screen.findByRole("dialog", {name:"放弃未保存的批注？"}));
      await user.click(annotation.getByRole("button", {name:"放弃并离开"}));
      expect(await metadata.findByText("放弃未保存的修改？")).toBeVisible();
      expect(window.location.pathname).toBe("/research");
      await user.click(metadata.getByRole("button", {name:"继续编辑"}));
      fireEvent.keyDown(window, {key:",", ctrlKey:true});
      expect(await metadata.findByText("放弃未保存的修改？")).toBeVisible();
      await user.click(metadata.getByRole("button", {name:"继续编辑"}));
      expect(metadata.getByLabelText("标题")).toHaveValue("unsaved metadata");
      expect(window.location.pathname).toBe("/research");
    } finally { stop(); }
  });

  it.each([true, false])("waits for the pending note before navigation (save succeeds: %s)", async success => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    await user.click(await screen.findByRole("cell", { name: "Second paper" }));
    await user.click(screen.getByRole("button", {name:"添加批注"}));
    await user.type(screen.getByLabelText("批注内容"), "in flight");
    let resolve!: (res: Response) => void;
    const pending = new Promise<Response>(done => { resolve = done; });
    vi.mocked(fetch).mockImplementationOnce(() => pending)
      .mockResolvedValueOnce(Response.json({...papers[1], revision:5, annotations:[{id:"n", page:1, note:"in flight"}]}));
    await user.click(screen.getByRole("button", {name:"保存批注"}));
    act(() => { navigate("/lab"); });
    await screen.findByRole("dialog", {name:"正在保存批注"});
    expect(screen.queryByRole("button", {name:"放弃并离开"})).toBeNull();
    expect(window.location.pathname).toBe("/research");
    await act(async () => resolve(Response.json({}, {status:success ? 201 : 500})));
    if (success) {
      await waitFor(() => expect(window.location.pathname).toBe("/lab"));
    } else {
      await user.click(await screen.findByRole("button", {name:"继续编辑"}));
      expect(window.location.pathname).toBe("/research");
      expect(screen.getByLabelText("批注内容")).toHaveValue("in flight");
      expect(await screen.findByRole("alert")).toHaveTextContent("未能保存批注");
    }
  });

  it("does not resurrect an annotation when the pane reopens during a pending save", async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);
    await user.click(await screen.findByRole("cell", { name: "Second paper" }));
    await user.click(screen.getByRole("button", { name: "添加批注" }));
    await user.type(screen.getByLabelText("批注内容"), "only once");
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>(done => { resolve = done; });
    // Reopening the pane can also request a citation preview. Only fail
    // the first annotation refresh, irrespective of that independent read.
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    let refreshes = 0;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).includes("/annotations") && init?.method === "POST") return pending;
      if (url === "/api/research/papers/p2" && (init?.method || "GET") === "GET") {
        if (++refreshes === 1) return Response.json({}, {status:500});
        return Response.json({...papers[1], revision:5, annotations:[{id:"n", page:1, note:"only once"}]});
      }
      return fallback(url, init);
    });
    await user.click(screen.getByRole("button", { name: "保存批注" }));
    await user.click(screen.getByRole("button", { name: "文献信息" }));
    await user.click(screen.getByRole("button", { name: "文献信息" }));
    await act(async () => resolve(Response.json({id:"n", note:"only once"}, {status:201})));
    await user.click(await screen.findByRole("button", {name:"重新读取"}));
    expect(await screen.findByText("only once")).toBeVisible();
    expect(refreshes).toBe(2);
    expect(screen.queryByLabelText("批注内容")).toBeNull();
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).includes("/annotations") && init?.method === "POST")).toHaveLength(1);
  });

  it("persists visible columns, custom labels, order, width, density and sorting, and restores the default list", async () => {
    const user = userEvent.setup();
    localStorage.setItem(displayKey, JSON.stringify({...defaultDisplay(),density:"standard"}));
    const view = render(<ResearchPage />);
    await screen.findByRole("cell", { name: "A very long title" });
    await user.click(screen.getByRole("button", { name: "日期" }));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Second paper");
    fireEvent.contextMenu(screen.getByRole("button", { name: "日期" }), { button: 2 });
    await screen.findByRole("dialog", { name: "选择列" });
    expect(screen.queryByRole("button", { name: "标准" })).toBeNull();
    await user.click(screen.getByRole("switch", { name: "格式" }));
    await user.click(screen.getByRole("switch", { name: "期刊 / 会议" }));
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(screen.queryByRole("button", {name:"清除排序"})).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", {name:"拖动调整顺序 · 作者"}), {altKey:true, key:"ArrowUp"});
    await user.type(screen.getByRole("textbox", { name: "作者列名" }), "撰稿人");
    await user.keyboard("{Escape}");
    const resize = (name: string, delta: number) => {
      const separator = screen.getByRole("separator", { name });
      separator.setPointerCapture = vi.fn();
      fireEvent.pointerDown(separator, { button:0, clientX:300 });
      fireEvent.pointerMove(separator, { clientX:300 + delta });
      fireEvent.pointerUp(separator);
    };
    resize("调整撰稿人列宽", 56);
    resize("调整标题列宽", -38);
    expect(readDisplay().columns[1].width).toBe(222);
    view.unmount();
    render(<ResearchPage />);
    await screen.findByRole("cell", { name: "A very long title" });
    expect(screen.getAllByRole("columnheader").map(node => node.textContent)).toEqual(["撰稿人", "标题", "日期", "标签", "格式"]);
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Second paper");
    expect(readDisplay().density).toBe("standard");
    expect(readDisplay().columns[0].width).toBe(192);
    const cols = screen.getByRole("table").querySelectorAll("col");
    expect(readDisplay().columns[1].width).toBe(222);
    expect(cols[1].style.width).toBe("222px");
    expect([...cols].filter(col => !col.style.width)).toHaveLength(1);
    fireEvent.contextMenu(screen.getByRole("button", { name: "日期" }), { button: 2 });
    await screen.findByRole("dialog", { name: "选择列" });
    await user.click(await screen.findByRole("button", { name: "恢复默认" }));
    expect(readDisplay()).toEqual({...defaultDisplay(),density:"standard"});
  });

  it("extends from the selected paper in the current sort order and unions a modified range", async () => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Win32");
    papers.push(
      { id: "p3", title: "Middle paper", published_date: "2023", revision: 1 },
      { id: "p4", title: "Last paper", published_date: "2027", revision: 1 },
    );
    const user = userEvent.setup();
    render(<ResearchPage />);
    const first = await screen.findByRole("cell", { name: "A very long title" });
    const second = screen.getByRole("cell", { name: "Second paper" });
    const middle = screen.getByRole("cell", { name: "Middle paper" });
    const last = screen.getByRole("cell", { name: "Last paper" });
    await user.click(last);
    fireEvent.click(first, { ctrlKey: true });
    await user.click(screen.getByRole("button", { name: "日期" }));
    fireEvent.click(second, { ctrlKey: true, shiftKey: true });
    const picked = () => [...document.querySelectorAll("tr[aria-selected=true]")].map(row => row.getAttribute("data-paper-id"));
    expect(picked()).toEqual(["p2", "p3", "p1", "p4"]);
    expect(screen.getByText("已选 4 篇")).toBeVisible();
    expect(screen.queryByRole("button", { name: "多选" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(middle, { shiftKey: true });
    expect(picked()).toEqual(["p3", "p1"]);
    fireEvent.keyDown(middle.closest("tr")!, { key: "ArrowUp", shiftKey: true });
    expect(picked()).toEqual(["p2", "p3", "p1"]);
    fireEvent.click(first, { ctrlKey: true });
    expect(picked()).toEqual(["p2", "p3"]);
  });

  it("distinguishes a cleared selection from an empty library and keeps batch help accessible", async () => {
    render(<ResearchPage />);
    const first = await screen.findByRole("cell", {name:"A very long title"});
    fireEvent.click(first, {metaKey:true});
    expect(screen.getByText("选择一篇文献查看详情。")).toBeVisible();
    fireEvent.click(first);
    fireEvent.click(screen.getByRole("cell", {name:"Second paper"}), {shiftKey:true});
    const hint = screen.getByText("已选 2 篇文献。右键可批量操作。");
    expect(hint.closest("[inert]")).toBeNull();
  });

  it("keeps a macOS Ctrl-click on a selected row as a context-menu gesture", async () => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
    const user = userEvent.setup();
    render(<ResearchPage />);
    const first = await screen.findByRole("cell", { name: "A very long title" });
    const second = screen.getByRole("cell", { name: "Second paper" });
    await user.click(first);
    fireEvent.click(second, { metaKey: true });
    fireEvent.click(second, { ctrlKey: true });
    fireEvent.contextMenu(second, { ctrlKey: true, button: 2 });
    const menu = within(await screen.findByRole("menu", { name: "文献操作" }));
    expect(menu.getByText("已选 2 篇文献")).toBeVisible();
    expect(menu.queryByRole("menuitem", { name: "编辑全部元数据…" })).toBeNull();
    await user.click(menu.getByRole("menuitem", { name: "导出引用…" }));
    expect(await screen.findByRole("dialog", { name: "导出引用 · 2 篇" })).toBeVisible();
  });

  it("keeps the compact drawer closed and applies up to three ordered sort rules from a header", async () => {
    vi.stubGlobal("innerWidth", 900);
    const user = userEvent.setup();
    render(<ResearchPage />);
    const year = await screen.findByRole("button", {name:"日期"});
    expect(document.querySelectorAll("thead svg")).toHaveLength(0);
    fireEvent.keyDown(year, {key:"F10", shiftKey:true});
    const menu = within(await screen.findByRole("dialog", {name:"选择列"}));
    expect(screen.queryByRole("complementary", {name:"文献信息"})).toBeNull();
    const button = (name: string) => menu.getByRole("button", {name});
    await user.click(button("日期降序"));
    await user.click(button("作者升序"));
    await user.click(button("标题升序"));
    expect(button("标签降序")).toBeDisabled();
    expect(button("作者升序")).toHaveAttribute("aria-pressed", "true");
    expect(readDisplay()).toMatchObject({sort:"year", ascending:false,
      secondary:[{id:"authors", ascending:true}, {id:"title", ascending:true}]});
    expect(document.querySelectorAll("thead svg")).toHaveLength(3);
    expect(document.querySelectorAll("thead [aria-sort]")).toHaveLength(1);
    await user.click(button("作者降序"));
    expect(readDisplay().secondary?.[0]).toEqual({id:"authors",ascending:false});
    await user.click(button("作者降序"));
    expect(button("标签降序")).toBeEnabled();
    await user.click(menu.getByRole("switch", {name:"日期"}));
    expect(readDisplay().sort).toBe("title");
    expect(document.querySelectorAll("thead svg")).toHaveLength(1);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("complementary", {name:"文献信息"})).toBeNull();
  });

  it("discards an old removal review after switching projects", async () => {
    const user = userEvent.setup();
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    const fetcher = vi.mocked(globalThis.fetch);
    render(<ResearchPage />);
    await screen.findByRole("cell", {name:"Solar"});
    fetcher.mockImplementationOnce(async url => {
      expect(url).toBe("/api/research/papers/p1/removal");
      return pending;
    });
    fireEvent.contextMenu(screen.getByRole("cell", { name: "Solar" }), {button:2});
    await user.click(await screen.findByRole("menuitem", { name: "从文献库移除…" }));
    await act(async () => navigate("/research?view=library&project=atlas"));
    await screen.findByRole("heading", {name:"Atlas / 文献"});
    await act(async () => release(Response.json({title:"A very long title",projects:[],annotations:1,relatedTasks:0,revision:2,confirmation:"reviewed"})));
    expect(screen.queryByRole("dialog", { name: "从文献库移除文献" })).toBeNull();
    expect(fetcher.mock.calls.some(([,init]) => init?.method === "DELETE")).toBe(false);
  });

  it("retains a newer paper receipt when another project's pending read completes", async () => {
    const user = userEvent.setup();
    const fetcher = vi.mocked(globalThis.fetch);
    let finishPatch!: (response: Response) => void;
    let finishFetch!: (response: Response) => void;
    const patch = new Promise<Response>(resolve => {finishPatch=resolve});
    const display = defaultDisplay();
    display.columns = display.columns.map(column => column.id === "status" ? { ...column, visible: true } : column);
    localStorage.setItem(displayKey, JSON.stringify(display));
    const stale = new Promise<Response>(resolve => {finishFetch=resolve});
    render(<ResearchPage />);
    await screen.findByRole("cell", {name:"Solar"});
    const normal = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (url === "/api/research/papers?project=atlas") return stale;
      if (url === "/api/research/papers/p1" && init?.method === "PATCH") return patch;
      return normal(url, init);
    });
    fireEvent.contextMenu(screen.getByRole("cell", { name: "Solar" }), { button: 2 });
    await user.click(await screen.findByRole("menuitem", { name: "标为已读" }));
    await act(async () => navigate("/research?view=library&project=atlas"));
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url === "/api/research/papers?project=atlas")).toBe(true));
    await act(async () => finishPatch(Response.json({...papers[0],status:"read",revision:3})));
    await act(async () => finishFetch(Response.json([papers[0]])));
    await screen.findByRole("heading", {name:"Atlas / 文献"});
    expect(screen.getByRole("cell", { name: "已读" })).toBeVisible();
  });

  it.each(["", "atlas"])("marks only selected visible papers from the shared menu in scope %s", async project => {
    papers[1] = { ...papers[1], project_ids: ["atlas"] };
    window.history.replaceState({}, "", "/research?view=library" + (project ? "&project=" + project : ""));
    const user = userEvent.setup();
    render(<ResearchPage />);
    const first = await screen.findByRole("cell", { name: "A very long title" });
    await user.click(first);
    fireEvent.click(screen.getByRole("cell", { name: "Second paper" }), { metaKey: true });
    expect(screen.getByRole("button", { name: "筛选文献" })).toBeEnabled();
    const nav = screen.getByRole("button", { name: "切换导航" });
    if (nav.getAttribute("aria-expanded") === "false") await user.click(nav);
    await user.click(screen.getByRole("button", { name: "Solar，1 篇" }));
    expect(screen.queryByRole("cell", { name: "Second paper" })).toBeNull();
    const filter = screen.getByRole("button", { name: "筛选文献" });
    expect(filter).toHaveAttribute("aria-pressed", "true");
    await user.click(nav);
    expect(screen.queryByRole("button", { name: "Solar，1 篇" })).toBeNull();
    expect(screen.getByRole("button", { name: "筛选文献" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "筛选文献" }));
    const filters = within(await screen.findByRole("dialog", { name: "筛选文献" }));
    expect(filters.getByRole("button", { name: "Solar，1 篇" })).toHaveAttribute("aria-pressed", "true");
    await user.keyboard("{Escape}");
    fireEvent.contextMenu(screen.getByRole("cell", { name: "A very long title" }), { button: 2 });
    await user.click(await screen.findByRole("menuitem", { name: "标为已读" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "筛选文献" })).toBeEnabled());
    expect(patches).toEqual([{ revision: 2, status: "read" }]);
    await user.click(screen.getByRole("button", { name: "筛选文献" }));
    await user.click(within(await screen.findByRole("dialog", { name: "筛选文献" })).getByRole("button", { name: "清除筛选" }));
    expect(screen.getByRole("cell", { name: "Second paper" }).closest("tr")).toHaveAttribute("aria-selected", "false");
  });

  it("routes batch project and tag dialogs to the active selection and removes only membership", async () => {
    const user = userEvent.setup();
    papers[0] = { ...papers[0], core_project_ids: ["atlas"] };
    render(<ResearchPage />);
    const firstCell = await screen.findByRole("cell", { name: "A very long title" });
    await user.click(firstCell);
    fireEvent.click(screen.getByRole("cell", { name: "Second paper" }), { metaKey: true });
    fireEvent.contextMenu(firstCell, { button: 2 });
    await user.click(await screen.findByRole("menuitem", { name: "添加标签…" }));
    const tags = within(await screen.findByRole("dialog", { name: "添加标签" }));
    expect(tags.getByText("已选 2 篇文献")).toBeVisible();
    await user.click(tags.getByRole("button", { name: "取消" }));
    fireEvent.contextMenu(firstCell, { button: 2 });
    await user.click(await screen.findByRole("menuitem", { name: "移出项目…" }));
    const projects = within(await screen.findByRole("dialog", { name: "移出项目" }));
    expect(projects.getByText("已选 2 篇文献")).toBeVisible();
    await user.click(projects.getByRole("checkbox", { name: /Atlas/ }));
    await user.click(projects.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "移出项目" })).toBeNull());
    expect(patches).toEqual([{ revision: 2, project_ids: [], core_project_ids: [] }]);
    expect(screen.getByRole("cell", { name: "A very long title" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "Second paper" })).toBeVisible();
  });

  it.each(["complete", "cancel", "retry", "residue"] as const)("keeps the selection consistent after a tag rename with outcome %s", async outcome => {
    papers[1] = { ...papers[1], tags: ["Solar"] };
    papers.push({ id: "p3", title: "Unrelated paper", tags: ["Cluster"], revision: 1 });
    const user = userEvent.setup();
    const fetcher = vi.mocked(fetch);
    const normal = fetcher.getMockImplementation()!;
    let completeFirstAttempt!: (response: Response) => void;
    const secondWrite = new Promise<Response>(resolve => { completeFirstAttempt = resolve; });
    let writes = 0;
    fetcher.mockImplementation(async (url, init) => {
      if (url !== "/api/research/papers/p2") return normal(url, init);
      if (init?.method !== "PATCH") return Response.json(papers[1]);
      const patch = JSON.parse(String(init.body));
      expect(patch.tags).toEqual(["Sol"]);
      if (++writes === 1) return secondWrite;
      papers[1] = { ...papers[1], tags: patch.tags, revision: patch.revision + 1 };
      return Response.json(papers[1]);
    });
    render(<ResearchPage />);
    await screen.findByRole("cell", { name: "A very long title" });
    const nav = screen.getByRole("button", { name: "切换导航" });
    if (nav.getAttribute("aria-expanded") === "false") await user.click(nav);
    await user.click(screen.getByRole("button", { name: "Solar，2 篇" }));
    const first = screen.getByRole("cell", { name: "A very long title" });
    await user.click(first);
    fireEvent.click(screen.getByRole("cell", { name: "Second paper" }), { metaKey: true });
    fireEvent.contextMenu(first, { button: 2 });
    await user.click(await screen.findByRole("menuitem", { name: "管理标签…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "管理标签" }));
    await user.selectOptions(await dialog.findByLabelText("全库标签"), "Solar");
    await user.type(dialog.getByLabelText("新标签名"), "Sol");
    await user.click(dialog.getByRole("button", { name: "重命名标签" }));

    const row = (id: string) => document.querySelector(`tr[data-paper-id="${id}"]`);
    await waitFor(() => expect(writes).toBe(1));
    expect(row("p1")).toBeNull();
    expect(row("p2")).toHaveAttribute("aria-selected", "true");
    expect(row("p3")).toBeNull();
    if (outcome === "complete" || outcome === "residue") {
      papers[1] = { ...papers[1], tags: ["Sol"], revision: 5 };
      if (outcome === "residue") papers[2] = { ...papers[2], tags: ["Solar"], revision: 2 };
      await act(async () => completeFirstAttempt(Response.json(papers[1])));
      if (outcome === "residue") await user.click(await dialog.findByRole("button", { name: "完成" }));
    } else {
      await act(async () => completeFirstAttempt(Response.json({ error: "Stale" }, { status: 409 })));
      expect(await dialog.findByRole("alert")).toHaveTextContent("Second paper");
      if (outcome === "retry") await user.click(dialog.getByRole("button", { name: "重试" }));
      else await user.click(dialog.getByRole("button", { name: "取消" }));
    }

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "管理标签" })).toBeNull());
    expect(writes).toBe(outcome === "retry" ? 2 : 1);
    expect(patches).toEqual([{ revision: 2, tags: ["Sol"] }]);
    if (outcome === "residue") {
      expect(row("p1")).toBeNull();
      expect(row("p2")).toBeNull();
      expect(row("p3")).toHaveAttribute("aria-selected", "false");
      expect(screen.getByRole("button", { name: "Solar，1 篇" })).toHaveAttribute("aria-pressed", "true");
    } else if (outcome === "cancel") {
      expect(row("p3")).toBeNull();
      expect(row("p1")).toBeNull();
      expect(row("p2")).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("button", { name: "Solar，1 篇" })).toHaveAttribute("aria-pressed", "true");
      await user.click(screen.getByRole("button", { name: "Sol，1 篇" }));
      expect(row("p1")).toHaveAttribute("aria-selected", "false");
      expect(row("p2")).toBeNull();
    } else {
      expect(row("p3")).toBeNull();
      expect(row("p1")).toHaveAttribute("aria-selected", "true");
      expect(row("p2")).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("button", { name: "Sol，2 篇" })).toHaveAttribute("aria-pressed", "true");
    }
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
