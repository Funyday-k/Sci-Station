import { installShellMenuCommands, installSpaLinkInterceptor, navigate } from "@/bridge/router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImportPaperDialog } from "@/components/research/ImportPaperDialog";
import { ResearchPage } from "@/pages/research/ResearchPage";

describe("ResearchPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("loads projects and papers, filters library, and creates a project via canonical dialog", async () => {
    window.history.replaceState({}, "", "/research?view=library");
    const projects = [{ id: "p1", name: "扩散模型" }];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/research/projects" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify(projects), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "/api/research/projects" && init?.method === "POST") {
        const body = JSON.parse(String(init.body || "{}")) as { name: string };
        const created = { id: "p2", name: body.name };
        projects.push(created);
        return new Response(JSON.stringify(created), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("/api/research/papers")) {
        return new Response(
          JSON.stringify([
            {
              id: "paper-1",
              title: "Flow Matching for Generative Modeling",
              authors: ["Lipman"],
              venue: "ICLR 2023",
              has_pdf: true,
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const user = userEvent.setup();
    render(<ResearchPage />);

    await waitFor(() =>
      expect(screen.getByText("Flow Matching for Generative Modeling")).toBeInTheDocument()
    );

    await user.click(screen.getByRole("button",{name:"筛选文献"}));
    const search = await screen.findByRole("searchbox", { name: "搜索文献" });
    await user.type(search, "nonexistent");
    expect(screen.getByText("未找到匹配的文献。")).toBeInTheDocument();
    await user.clear(search);
    expect(screen.getByText("Flow Matching for Generative Modeling")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    const createButtons = screen.getAllByRole("button", { name: "新建项目" });
    await user.click(createButtons[createButtons.length - 1]);
    await user.type(screen.getByLabelText("项目名称"), "分子采样");
    await user.click(screen.getByRole("button", { name: "青绿" }));
    await user.click(screen.getByRole("button", { name: "六边形" }));
    await user.click(screen.getByRole("button", { name: "创建项目" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("分子采样")
    );
  });

  it("consumes only the new-project flag and reopens after cancelling repeated native commands", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/app/research?view=projects&new=1&ui=modern&keep=a&keep=b#projects");
    const historyLength = window.history.length;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json([]));
    const uninstall = installShellMenuCommands();
    try {
      render(<ResearchPage />);
      const cancelProject = async () => {
        const dialog = await screen.findByRole("dialog", { name: "新建项目" });
        await user.click(within(dialog).getByRole("button", { name: "取消" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      };
      await cancelProject();
      expect(window.location.pathname + window.location.search + window.location.hash)
        .toBe("/app/research?view=projects&ui=modern&keep=a&keep=b#projects");
      expect(window.history.length).toBe(historyLength);

      for (let i = 0; i < 2; i++) {
        act(() => { window.SciStationNav?.command?.("newProject"); });
        await cancelProject();
        expect(new URLSearchParams(window.location.search).has("new")).toBe(false);
      }
    } finally { uninstall(); }
  });

  it("prioritizes import and keeps keyboard, selection count and row clicks in sync", async () => {
    window.history.replaceState({}, "", "/research?view=library");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      Response.json(url === "/api/research/papers" ? [
        { id: "a", title: "Paper A", revision: 1 },
        { id: "b", title: "Paper B", revision: 2 },
      ] : [])
    );
    const user = userEvent.setup();
    render(<ResearchPage />);
    await screen.findByRole("cell",{name:"Paper A"});
    const bar = within(screen.getByRole("group", { name: "文献工具栏" }));
    expect(within(screen.getByRole("banner")).getByRole("heading", { name: "文献库" })).toBeVisible();
    expect(bar.getByText("2 篇")).toBeVisible();
    expect(bar.getByRole("button", { name: "导入文件" })).toHaveClass("bg-accent");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(bar.queryByRole("button", { name: "多选" })).toBeNull();
    const first = screen.getByRole("cell", {name: "Paper A"});
    const second = screen.getByRole("cell", {name: "Paper B"});
    await user.click(first);
    expect(first.closest("tr")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(first.closest("tr")!, {key: "a", metaKey: true});
    expect(await screen.findByText("已选 2 篇")).toBeVisible();
    expect(second.closest("tr")).toHaveAttribute("aria-selected", "true");
    await user.click(second);
    expect(screen.queryByText(/已选.*篇/)).toBeNull();
    expect(first.closest("tr")).toHaveAttribute("aria-selected", "false");
    expect(second.closest("tr")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("detaches library portals, including an open menu, while a different project is loading", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/research?view=library");
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      if (url === "/api/research/projects") return Response.json([{ id: "shell-test", name: "Sun" }]);
      if (url === "/api/research/papers") return Response.json([{ id: "old", title: "Earlier data", tags: ["Local"] }]);
      if (url === "/api/research/papers?project=shell-test") return pending;
      return Response.json([]);
    });
    vi.stubGlobal("innerWidth", 1380);
    try {
      render(<ResearchPage />);
      const oldCell = await screen.findByRole("cell", { name: "Earlier data" });
      const bar = within(screen.getByRole("group", { name: "文献工具栏" }));
      await user.click(bar.getByRole("button", { name: "更多文献操作" }));
      expect(await screen.findByRole("link", { name: "全部 BibTeX" })).toBeVisible();
      expect(screen.getAllByRole("button", { name: "搜索工作区" })).toHaveLength(1);
      await act(async () => navigate("/research?view=library&project=shell-test"));
      expect(oldCell.closest("[inert]")).toHaveAttribute("aria-busy", "true");
      expect(screen.queryByRole("button", { name: "Local，1 篇" })).toBeNull();
      expect(screen.queryByRole("link", { name: "全部 BibTeX" })).toBeNull();
      expect(bar.queryByRole("button", { name: "导入文件" })).toBeNull();
      expect(bar.queryByText("1 篇")).toBeNull();
      await act(async () => finish(Response.json([{ id: "new", title: "Fresh data" }])));
      expect(await screen.findByRole("cell", { name: "Fresh data" })).toBeVisible();
      expect(bar.getByRole("button", { name: "导入文件" })).toBeEnabled();
      expect(within(screen.getByRole("banner")).getByRole("button", { name: "文献" })).toHaveAttribute("aria-pressed", "true");
      expect(within(screen.getByRole("banner")).getByRole("heading", { name: "Sun / 文献" })).toBeVisible();

      vi.stubGlobal("innerWidth", 900);
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(within(screen.getByRole("banner")).getByRole("button", { name: "文献" })).toBeVisible();
      expect(within(screen.getByRole("banner")).queryByRole("button", { name: "更多文献操作" })).toBeNull();
      await user.click(await screen.findByRole("button", { name: "任务" }));
      expect(new URLSearchParams(location.search).get("view")).toBe("tasks");
      expect(new URLSearchParams(location.search).get("project")).toBe("shell-test");
      expect(bar.queryByRole("button", { name: "更多文献操作" })).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it("routes project cards and toggles a task with the last acknowledged revision", async () => {
    window.history.replaceState({}, "", "/research?project=proj&ui=modern");
    const task = { id: "t1", title: "阅读模型", status: "open", revision: 7 };
    const patchBodies: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/research/projects") return Response.json([
        { id: "proj", name: "星图", description: "研究恒星分布" }, { id: "other", name: "模拟" },
      ]);
      if (url === "/api/research/projects/proj/tasks") return Response.json([task]);
      if (url === "/api/research/projects/proj/tasks/t1" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        patchBodies.push(body);
        return Response.json({ ...task, status: body.status, revision: body.revision + 1 });
      }
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<ResearchPage />);
    expect(await screen.findByText("研究恒星分布")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "我的科研项目" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /笔记.*主张/ }));
    expect(new URLSearchParams(window.location.search).get("view")).toBe("notes");
    await user.click(screen.getByRole("button", { name: "任务" }));
    expect(new URLSearchParams(window.location.search).get("project")).toBe("proj");
    expect(await screen.findByText("待办", { exact: true })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "完成 · 阅读模型" }));
    await user.click(screen.getByRole("button", { name: "已关闭" }));
    expect(await screen.findByText("已完成", { exact: true })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "重新打开 · 阅读模型" }));
    await user.click(screen.getByRole("button", { name: "待办" }));
    expect(await screen.findByText("待办", { exact: true })).toBeVisible();
    expect(patchBodies).toEqual([{ status: "done", revision: 7 }, { status: "open", revision: 8 }]);
  });

  it("retains memberships on assignment and requires a reviewed removal preview", async () => {
    window.history.replaceState({}, "", "/research?view=library");
    let paper = { id: "a", title: "Paper A", revision: 3, project_ids: ["existing"] };
    let removed = false;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/research/projects") return Response.json([{ id: "target", name: "星图" }]);
      if (url === "/api/research/papers") return Response.json(removed ? [] : [paper]);
      if (url === "/api/research/papers/a" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        expect(body).toEqual({ revision: 3, project_ids: ["existing", "target"] });
        paper = { ...paper, ...body, revision: 4 };
        return Response.json(paper);
      }
      if (url === "/api/research/papers/a/removal") return Response.json({
        title: paper.title, revision: 4, confirmation: "reviewed", relatedTasks: 1, annotations: 2, projects: [],
      });
      if (url === "/api/research/papers/a/removal?revision=4&confirmation=reviewed" && init?.method === "DELETE") {
        removed = true;
        return new Response(null, { status: 204 });
      }
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<ResearchPage />);
    await screen.findByRole("cell",{name:"Paper A"});
    const first = () => screen.getByRole("cell", { name: "Paper A" });
    fireEvent.contextMenu(first(), {button: 2});
    await user.click(await screen.findByRole("menuitem", { name: "加入项目…" }));
    const assignment = within(await screen.findByRole("dialog", { name: "加入项目" }));
    await user.click(assignment.getByRole("checkbox", { name: /星图/ }));
    await user.click(assignment.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(paper.revision).toBe(4));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    async function reviewRemoval() {
      fireEvent.contextMenu(first(), {button: 2});
      await user.click(await screen.findByRole("menuitem", { name: "从文献库移除…" }));
    }
    await reviewRemoval();
    const review = await screen.findByRole("dialog", { name: "从文献库移除文献" });
    expect(review).toHaveTextContent("整个文献库");
    expect(review).toHaveTextContent("Paper A");
    expect(review).toHaveTextContent("2 条批注");
    expect(review).toHaveTextContent("1 个任务");
    await user.click(within(review).getByRole("button", { name: "取消" }));
    expect(first().closest("tr")).toHaveAttribute("aria-selected", "true");
    expect(fetchSpy.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    await reviewRemoval();
    await user.click(await screen.findByRole("button", { name: "确认移除" }));
    await waitFor(() => expect(screen.queryByRole("cell", { name: "Paper A" })).toBeNull());
    expect(removed).toBe(true);
  });

  it("dismisses an open removal review on a route change, then requires fresh approval for each batch", async () => {
    window.history.replaceState({}, "", "/research?view=library");
    const papers = [{ id: "a", title: "Paper A" }, { id: "b", title: "Paper B" }];
    let revision = 1;
    const deletions: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/research/papers") return Response.json(papers);
      if (init?.method === "DELETE") {
        deletions.push(url);
        if (url.includes("/b/")) return Response.json({ error: "Review changed" }, { status: 409 });
        papers.shift();
        return new Response(null, { status: 204 });
      }
      const paper = papers.find(item => url === `/api/research/papers/${item.id}/removal`);
      if (paper) return Response.json({
        title: paper.title, revision, confirmation: paper.id + revision, relatedTasks: 0, annotations: 0,
        projects: [{ name: "Atlas", wikiPages: 3, archivedWikiPages: 1 }],
      });
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<ResearchPage />);
    await screen.findByRole("cell", { name: "Paper A" });
    async function reviewBatch() {
      const first = screen.getByRole("cell", {name:"Paper A"});
      const second = screen.getByRole("cell", {name:"Paper B"});
      await user.click(first);
      fireEvent.click(second, {shiftKey:true});
      expect(await screen.findByText("已选 2 篇")).toBeVisible();
      fireEvent.contextMenu(second, {button:2});
      await user.click(await screen.findByRole("menuitem", { name: "从文献库移除…" }));
    }
    await reviewBatch();
    const dialog = await screen.findByRole("dialog", { name: "从文献库移除文献" });
    expect(dialog).toHaveTextContent("2 篇文献");
    expect(dialog).toHaveTextContent("Paper A");
    expect(dialog).toHaveTextContent("Paper B");
    expect(dialog).toHaveTextContent("4 篇 Wiki 笔记");
    // A second route can reuse the same WorkspaceContent instance.
    await act(async () => navigate("/research?view=library&ui=modern"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deletions).toEqual([]);
    revision++;
    await reviewBatch();
    await user.click(await screen.findByRole("button", { name: "确认移除" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Paper B");
    expect(deletions).toEqual([
      "/api/research/papers/a/removal?revision=2&confirmation=a2",
      "/api/research/papers/b/removal?revision=2&confirmation=b2",
    ]);
    expect(screen.getByRole("cell", { name: "Paper B" }).closest("tr")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("cell", { name: "Paper A" })).toBeNull();
  });

  it("shows descriptions and aligned actions in project management", async () => {
    window.history.replaceState({}, "", "/research?view=projects");
    const id = "/fixture/project-id";
    const path = "/private/workspace/project";
    vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      if (url === "/api/research/projects") return Response.json([
        { id, path, name: "Atlas", description: "恒星观测目录", color: "#123456" },
        { id: "empty", name: "Unnamed study", description: " " },
      ]);
      if (url === "/api/research/papers") return Response.json([{ id: "star", title: "Catalogue", project_ids: [id] }]);
      if (url === "/api/research/tools/reminder-settings") return Response.json({ syncNewAppleReminders: false });
      return Response.json([]);
    });
    render(<ResearchPage />);
    const card = within(await screen.findByRole("region", { name: "Atlas" }));
    expect(card.getByText("恒星观测目录")).toHaveClass("line-clamp-2");
    expect(await card.findByText("1 篇文献")).toBeVisible();
    expect(card.getByRole("link", { name: "Atlas" })).toHaveAttribute("href", "/research?project=" + encodeURIComponent(id));
    expect(card.queryByRole("button", { name: "AI 讨论" })).toBeNull();
    expect(card.queryByRole("button", { name: /打开项目|管理项目/ })).toBeNull();
    expect(screen.getByText(/暂未填写项目简介/)).toBeVisible();
    expect(document.body).not.toHaveTextContent(path);
    expect(document.body).not.toHaveTextContent(id);
  });

  it("shows live Home counts, filters the local week, and writes back shared tasks", async () => {
    window.history.replaceState({}, "", "/research");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 30, 10));
    const meta = document.createElement("meta");
    meta.name = "sci-station-runtime";
    meta.dataset.apple = "true";
    document.head.append(meta);
    const shared = { id: "shared", title: "核对曝光", revision: 4, status: "open" };
    const today = { id: "today", title: "校准", revision: 2, status: "open", dueDate: "2026-12-30", appleReminderId: "linked" };
    const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/research/projects") return Response.json([{ id: "atlas", name: "星图" }, { id: "deep", name: "深场" }]);
      if (url === "/api/research/papers") return Response.json([{ id: "p", title: "Library only", project_ids: ["atlas", "deep"] }]);
      if (url.endsWith("/reminder-settings")) return Response.json({ syncNewAppleReminders: true });
      if (url.endsWith("/tools/schedule")) return Response.json({ items: [
        { id: "meet", kind: "event", title: "交接班", start: "2026-12-29T23:30:00", end: "2026-12-30T01:30:00", calendar: "观测日历" },
        { id: "linked", kind: "reminder", title: "已关联提醒", start: "2026-12-30T10:00:00" },
        { id: "remind", kind: "reminder", title: "提交观测申请", start: "2027-01-06T00:00:00", calendar: "个人事项" },
        { id: "later", kind: "event", title: "下周之外", start: "2027-01-07T00:00:00" },
      ] });
      if (url.endsWith("/atlas/tasks")) return Response.json([shared, today,
        { id: "up", title: "整理下月样本", status: "open", revision: 1, due_date: "2027-01-06" },
        { id: "old", title: "已取消", status: "cancelled", revision: 1 },
      ]);
      if (url.endsWith("/deep/tasks")) return Response.json([shared]);
      if (url.endsWith("/tasks/shared") || url.endsWith("/tasks/today")) {
        const task = url.endsWith("/shared") ? shared : today;
        const patch = JSON.parse(String(init?.body));
        expect(patch).toEqual({ status: "done", revision: task.revision });
        return Response.json({ ...task, status: "done", revision: task.revision + 1 });
      }
      return Response.json([]);
    });
    try {
      const user = userEvent.setup();
      render(<ResearchPage />);
      const main = within(screen.getByRole("main"));
      expect(within(screen.getByRole("navigation", { name: "主导航" })).getAllByRole("link").map(link => link.textContent))
        .toEqual(["首页", "项目管理", "文献库", "AI 助手"]);
      expect(main.getByRole("heading", { name: "研究工作台" })).toBeVisible();
      expect(main.getByText("12 月 30 日 · 星期三")).toBeVisible();
      expect(await main.findByText("3 项待办")).toBeVisible();
      expect(main.getByText("2 个项目")).toBeVisible();
      expect(main.getByText("1 篇文献")).toBeVisible();
      const schedule = within(main.getByRole("region", { name: "日程" }));
      const projects = within(main.getByRole("region", { name: "我的项目" }));
      const pending = within(main.getByRole("region", { name: "未排期待办" }));
      expect(main.queryByRole("table")).toBeNull();
      expect(main.queryByText("Library only")).toBeNull();
      expect(projects.getByRole("link", { name: /星图.*1 篇文献.*3 项待办/ })).toHaveAttribute("href", "/research?project=atlas");
      expect(projects.getByRole("link", { name: "管理项目" })).toHaveAttribute("href", "/research?view=projects");
      expect(schedule.queryByRole("link", { name: /日历与提醒/ })).toBeNull();
      const request = calls.mock.calls.find(([url]) => String(url).endsWith("/tools/schedule"))?.[1];
      expect(request?.method).toBe("POST");
      expect(JSON.parse(String(request?.body))).toEqual({ reference: "2026-12-30", prompt: false });
      expect(new Headers(request?.headers).get("X-Sci-Station")).toBe("1");
      expect(schedule.getByText("交接班")).toBeVisible();
      expect(schedule.getByText("观测日历")).toBeVisible();
      expect(schedule.queryByText("已关联提醒")).toBeNull();
      expect(schedule.queryByText("提交观测申请")).toBeNull();
      await user.click(schedule.getByRole("checkbox", { name: "校准" }));
      expect(schedule.getByRole("checkbox", { name: "校准" })).toBeChecked();
      await user.click(pending.getAllByRole("checkbox", { name: "核对曝光" })[0]);
      expect(await pending.findByText("暂无未排期待办。")).toBeVisible();
      expect(main.getByText("1 项待办")).toBeVisible();
      expect(projects.getByRole("link", { name: /深场.*0 项待办/ })).toBeVisible();
      await user.click(schedule.getByRole("button", { name: "即将到来" }));
      expect(schedule.getByRole("button", { name: "即将到来", pressed: true })).toBeVisible();
      expect(schedule.getByText("提交观测申请")).toBeVisible();
      expect(schedule.getByText("全天")).toBeVisible();
      expect(schedule.queryByText("下周之外")).toBeNull();
      expect(schedule.getByRole("checkbox", { name: "整理下月样本" })).toBeVisible();
      expect(schedule.queryByRole("checkbox", { name: "校准" })).toBeNull();
    } finally {
      meta.remove();
      vi.useRealTimers();
    }
  });

  it("keeps an acknowledged checkbox ahead of a late read from another project", async () => {
    window.history.replaceState({}, "", "/research");
    const task = { id: "overlap", title: "合并样本", status: "open", revision: 7 };
    let finishRead!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith("/projects")) return Response.json([{ id: "late", name: "甲" }, { id: "early", name: "乙" }]);
      if (url.endsWith("/late/tasks")) return new Promise<Response>(resolve => { finishRead = resolve; });
      if (url.endsWith("/early/tasks")) return Response.json([task]);
      if (url.endsWith("/tasks/overlap")) return Response.json({ ...task, status: "done", revision: 8 });
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<ResearchPage />);
    const main = within(screen.getByRole("main"));
    await user.click(await main.findByRole("checkbox", { name: "合并样本" }));
    await waitFor(() => expect(main.queryByRole("checkbox", { name: "合并样本" })).toBeNull());
    await act(async () => finishRead(Response.json([task])));
    expect(main.getByText("0 项待办")).toBeVisible();
    expect(main.getByText("暂无未排期待办。")).toBeVisible();
    expect(main.getByRole("link", { name: /甲.*0 项待办/ })).toBeVisible();
  });

  it("retains readable tasks when another project and the desktop calendar are unavailable", async () => {
    window.history.replaceState({}, "", "/research");
    const meta = document.createElement("meta");
    meta.name = "sci-station-runtime";
    meta.dataset.apple = "true";
    document.head.append(meta);
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith("/projects")) return Response.json([{ id: "ok", name: "甲" }, { id: "bad", name: "乙" }]);
      if (url.endsWith("/ok/tasks")) return Response.json([{ id: "ok", title: "检查仪器", status: "open", revision: 1 }]);
      if (url.endsWith("/reminder-settings")) return Response.json({ syncNewAppleReminders: true });
      if (url.endsWith("/bad/tasks") || url.endsWith("/tools/schedule")) return Response.json({}, { status: 409 });
      return Response.json([]);
    });
    try {
      render(<ResearchPage />);
      const main = within(screen.getByRole("main"));
      expect(await main.findByText("部分工作区数据未能刷新。")).toBeVisible();
      expect(main.getByRole("checkbox", { name: "检查仪器" })).toBeEnabled();
      expect(main.queryByRole("link", { name: "连接 Apple 日历" })).toBeNull();
      expect(main.getByText("— 项待办")).toBeVisible();
    } finally {
      meta.remove();
    }
  });

  it("keeps an empty Home usable without Apple Calendar and opens the project editor", async () => {
    window.history.replaceState({}, "", "/research?view=overview");
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async input =>
      Response.json(String(input).endsWith("reminder-settings") ? { syncNewAppleReminders: false } : []));
    const user = userEvent.setup();
    render(<ResearchPage />);
    const main = within(screen.getByRole("main"));
    expect(await main.findByText("暂无未排期待办。")).toBeVisible();
    expect(main.queryByText("日历与提醒已关闭")).toBeNull();
    expect(main.getByText("此范围没有日程。")).toBeVisible();
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/tools/schedule"))).toBe(false);
    await user.click(main.getByRole("button", { name: "新建项目" }));
    expect(screen.getByLabelText("项目名称")).toBeVisible();
  });

  it("keeps the previous layout on cold navigation and restores the cached project before revalidation", async () => {
    window.history.replaceState({}, "", "/research");
    const user = userEvent.setup();
    const requests: Record<string, ((response: Response) => void)[]> = { alpha: [], beta: [] };
    const task = { id: "task", title: "Measure exposure", status: "open", revision: 4 };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/research/projects") return Response.json([
        { id: "alpha", name: "LHAASO" }, { id: "beta", name: "HAWC" },
      ]);
      if (url.startsWith("/api/research/papers?project=")) {
        const id = new URL(url, location.origin).searchParams.get("project")!;
        return new Promise<Response>(resolve => requests[id].push(resolve));
      }
      if (url.endsWith("alpha/tasks") && init?.method === "POST") return Response.json({ ...task, id: "new", title: "Calibrate" });
      if (url.endsWith("alpha/tasks/task")) return Response.json({ ...task, status: "done", revision: 5 });
      if (url.endsWith("alpha/tasks")) return Response.json([task]);
      if (url.endsWith("alpha/notes")) return Response.json([{ id: "note", title: "Exposure notes" }]);
      if (url.endsWith("records?project=alpha")) return Response.json([{ id: "claim", title: "Exposure claim", source_health: "changed" }]);
      if (url.endsWith("reminder-settings")) return Response.json({ syncNewAppleReminders: true });
      return Response.json([]);
    });
    const stop = installSpaLinkInterceptor();
    try {
      render(<ResearchPage />);
      await user.click(await screen.findByRole("link", { name: "LHAASO" }));
      expect(screen.getByRole("heading", { name: "研究工作台" }).closest("[aria-busy]")).toHaveAttribute("aria-busy", "true");
      await act(async () => requests.alpha[0](Response.json([{ id: "first", title: "First observation" }])));
      for (const name of ["核心文献", "项目笔记与溯源主张", "待办任务", "日程与提醒同步"]) {
        expect(screen.getByRole("heading", { name })).toBeVisible();
      }
      expect(screen.getByText("项目", { selector: "span.truncate" }).parentElement).toHaveTextContent("项目/LHAASO");
      expect(screen.getByRole("button", { name: /笔记与知识主张/ })).toHaveTextContent("2");
      expect(screen.getByText("来源已变更")).toBeVisible();
      expect(screen.getByRole("link", { name: "向 AI 提问" })).toHaveAttribute("href", "/lab?paper=first&project=alpha");
      expect(screen.getByRole("link", { name: /日历与提醒设置/ })).toHaveAttribute("href", "/settings?section=storage&project=alpha#calendar");
      await user.click(screen.getByRole("button", { name: "Measure exposure" }));
      expect(await screen.findByText("已完成")).toBeVisible();
      await user.type(screen.getByRole("textbox", { name: "任务标题" }), "Calibrate");
      await user.click(screen.getByRole("button", { name: "添加" }));
      expect(await screen.findByText("Calibrate")).toBeVisible();

      await user.click(screen.getByRole("link", { name: "HAWC" }));
      expect(screen.getByText("First observation").closest("[inert]")).toHaveAttribute("aria-busy", "true");
      await act(async () => requests.beta[0](Response.json([{ id: "second", title: "Second observation" }])));
      expect(screen.getByText("Second observation")).toBeVisible();
      await user.click(screen.getByRole("link", { name: "LHAASO" }));
      expect(screen.getByText("First observation").closest("[aria-busy]")).toHaveAttribute("aria-busy", "true");
      expect(screen.getByText("Calibrate")).toBeVisible();
      await user.click(screen.getByRole("link", { name: "HAWC" }));
      await act(async () => requests.beta[1](Response.json([{ id: "updated", title: "Updated HAWC result" }])));
      await act(async () => requests.alpha[1](Response.json([{ id: "old", title: "Late LHAASO response" }])));
      expect(screen.getByText("Updated HAWC result")).toBeVisible();
      expect(screen.queryByText("Late LHAASO response")).toBeNull();
    } finally { stop(); }
  });

  it("restores the library graph from its URL and resolves reviewed claims, sources and project filters", async () => {
    window.history.replaceState({}, "", "/research?view=library&sub=graph");
    const user = userEvent.setup();
    const project = "graph-a";
    const graph = {
      nodes: [
        { id: "paper", label: "Flux measurement", kind: "paper" },
        { id: "claim", label: "Flux model", kind: "claim", knowledge: { body: "Original statement", sources: [{ paper_id: "paper", health: "fresh" }] } },
      ],
      edges: [{ source: "claim", target: "paper", kind: "evidence" }],
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      if (url === "/api/research/projects") return Response.json([{ id: project, name: "Flux" }, { id: "graph-b", name: "Calibration" }]);
      if (url === `/api/research/projects/${project}/graph`) return Response.json(graph);
      if (url === "/api/research/projects/graph-b/graph") return Response.json({ nodes: null, edges: null });
      if (url === `/api/research/knowledge/records?project=${project}`) return Response.json([{
        record: { fields: { id: "claim", title: "Flux model" }, body: "Measured at the detector." },
        status: "accepted", path: "knowledge/atoms/flux.md", health: ["changed"],
      }]);
      return Response.json([]);
    });
    render(<ResearchPage />);
    expect(screen.getByRole("tab", { name: "知识图谱" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("按项目查看：")).toBeVisible();
    const canvas = await screen.findByRole("group", { name: "项目知识图谱" });
    expect(Array.from(canvas.children, child => child.getAttribute("class"))).toEqual(["edges", "nodes", "labels"]);
    const halo = canvas.querySelector("text")!.style;
    expect(halo.paintOrder).toBe("stroke");
    expect(halo.stroke).toBe("var(--bg-elevated)");
    expect(halo.strokeWidth).toBe("5");
    expect(halo.strokeLinejoin).toBe("round");
    await user.click(within(canvas).getByRole("button", { name: "Flux model" }));
    const details = within(screen.getByRole("region", { name: "节点详情" }));
    expect(await details.findByText("Measured at the detector.")).toBeVisible();
    expect(details.getByText("来源已变更")).toBeVisible();
    expect(details.getByRole("link", { name: "Flux measurement" })).toHaveAttribute("href", "/reader?paper=paper&project=graph-a");
    expect(details.getByRole("link", { name: "在 AI 中讨论此概念" })).toHaveAttribute("href", "/lab?project=graph-a");
    await user.click(screen.getByRole("button", { name: "Calibration" }));
    expect(await screen.findByText("该项目暂无可展示的图谱节点。")).toHaveClass("empty-row");
    await user.click(screen.getByRole("tab", { name: "文献列表" }));
    expect(window.location.search).toBe("?view=library");
    expect(screen.queryByText("按项目查看：")).toBeNull();
    act(() => window.history.back());
    expect(await screen.findByText("该项目暂无可展示的图谱节点。")).toBeVisible();
    expect(screen.getByRole("button", { name: "Calibration" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps batch identifiers separate from the optional local PDF identifier", async () => {
    const upload = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "local" }));
    const user = userEvent.setup();
    render(<ImportPaperDialog open onOpenChange={() => {}} locale="en" projectId="p1" onImported={() => {}} />);
    await user.type(screen.getByRole("textbox"), "2405.00001\n2405.00002");
    await user.click(screen.getByRole("button", { name: "Local PDF" }));
    expect(screen.queryByRole("switch", { name: "Fetch PDF automatically" })).toBeNull();
    const file = new File(["fixture"], "local.pdf", { type: "application/pdf" });
    await user.upload(screen.getByLabelText("Choose PDF file…"), file);
    await user.click(screen.getByRole("button", { name: "Clear file" }));
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "DOI / arXiv / URL" }));
    expect(screen.getByRole("textbox")).toHaveValue("2405.00001\n2405.00002");
    await user.click(screen.getByRole("button", { name: "Local PDF" }));
    await user.upload(screen.getByLabelText("Choose PDF file…"), file);
    await user.type(screen.getByRole("textbox"), "2405.00003");
    await user.click(screen.getByRole("button", { name: "Import" }));
    const form = upload.mock.calls[0][1]?.body as FormData;
    expect(form.get("file")).toEqual(file);
    expect(JSON.parse(String(form.get("metadata")))).toMatchObject({ identifier: "2405.00003", project_ids: ["p1"] });
  });
});
