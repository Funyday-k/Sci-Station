import { render, screen, waitFor } from "@testing-library/react";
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
