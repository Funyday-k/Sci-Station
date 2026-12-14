import { installSpaLinkInterceptor } from "@/bridge/router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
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

    const search = screen.getByRole("searchbox", { name: "搜索文献" });
    await user.type(search, "nonexistent");
    expect(screen.getByText("未找到匹配的文献。")).toBeInTheDocument();
    await user.clear(search);
    expect(screen.getByText("Flow Matching for Generative Modeling")).toBeInTheDocument();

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

  it("prioritizes import and keeps selection, select-all and clear in sync", async () => {
    window.history.replaceState({}, "", "/research?view=library");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      Response.json(url === "/api/research/papers" ? [
        { id: "a", title: "Paper A", revision: 1 },
        { id: "b", title: "Paper B", revision: 2 },
      ] : [])
    );
    const user = userEvent.setup();
    render(<ResearchPage />);
    const firstPaper = await screen.findByRole("checkbox", { name: "Paper A" });
    expect(screen.getByRole("button", { name: "导入文献" })).toHaveClass("bg-accent");
    const selectAll = screen.getByRole("checkbox", { name: /全选/ });
    await user.click(firstPaper);
    expect(screen.getByText("已选 1 篇文献")).toBeVisible();
    expect(selectAll).toBePartiallyChecked();
    await user.click(selectAll);
    expect(screen.getByText("已选 2 篇文献")).toBeVisible();
    expect(selectAll).toBeChecked();
    await user.click(screen.getByRole("button", { name: "清除选择" }));
    expect(screen.queryByText(/已选.*篇文献/)).toBeNull();
    expect(firstPaper).not.toBeChecked();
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
    await user.click(screen.getByRole("button", { name: /阅读模型/ }));
    expect(await screen.findByText("已完成", { exact: true })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /阅读模型/ }));
    expect(await screen.findByText("待办", { exact: true })).toBeVisible();
    expect(patchBodies).toEqual([{ status: "done", revision: 7 }, { status: "open", revision: 8 }]);
  });

  it("retains memberships on assignment and requires a reviewed removal preview", async () => {
    window.history.replaceState({}, "", "/research?view=library");
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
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
    await user.click(await screen.findByRole("checkbox", { name: "Paper A" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "目标项目" }), "target");
    await user.click(screen.getByRole("button", { name: "添加到项目" }));
    await waitFor(() => expect(screen.queryByText("已选 1 篇文献")).toBeNull());
    await user.click(screen.getByRole("checkbox", { name: "Paper A" }));
    await user.click(screen.getByRole("button", { name: /从文献库移除/ }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Paper A"));
    expect(fetchSpy.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    await user.click(screen.getByRole("button", { name: /从文献库移除/ }));
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Paper A" })).toBeNull());
    expect(removed).toBe(true);
  });

  it.each(["overview", "projects"])("shows descriptions and aligned project actions on %s", async view => {
    window.history.replaceState({}, "", `/research?view=${view}`);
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
    expect(card.getByRole("button", { name: "打开项目" })).toHaveClass("h-7");
    expect(card.getByRole("button", { name: "AI 讨论" })).toHaveClass("h-7");
    expect(screen.getByText(/暂未填写项目简介/)).toBeVisible();
    expect(document.body).not.toHaveTextContent(path);
    expect(document.body).not.toHaveTextContent(id);
    if (view === "overview") {
      expect(await screen.findByText(/已关闭新任务同步/)).toBeVisible();
      expect(screen.getByRole("link", { name: "日历与提醒设置 →" })).toHaveAttribute("href", "/settings?section=storage#calendar");
    }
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
      expect(screen.getByRole("heading", { name: "主页" }).closest("[aria-busy]")).toHaveAttribute("aria-busy", "true");
      await act(async () => requests.alpha[0](Response.json([{ id: "first", title: "First observation" }])));
      for (const name of ["核心文献", "项目笔记与溯源主张", "待办任务", "日程与提醒同步"]) {
        expect(screen.getByRole("heading", { name })).toBeVisible();
      }
      expect(screen.getByText("项目", { selector: "span.truncate" }).parentElement).toHaveTextContent("项目/LHAASO");
      expect(screen.getByRole("button", { name: /笔记与知识主张/ })).toHaveTextContent("2");
      expect(screen.getByText("来源已变更")).toBeVisible();
      expect(screen.getByRole("link", { name: "向 AI 提问" })).toHaveAttribute("href", "/lab?paper=first&project=alpha");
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
