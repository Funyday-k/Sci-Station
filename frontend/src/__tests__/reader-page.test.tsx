import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReaderPage } from "@/pages/reader/ReaderPage";

describe("ReaderPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("opens the PDF first with the shared inspector and keeps converted text under More", async () => {
    window.history.replaceState({}, "", "/reader?project=project-1&paper=p-1&ui=modern");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/research/projects") {
        return Response.json([{ id: "project-1", name: "Transport", colorHex: "#0D9488", badgeShape: "hex", badgeLabel: "T" }]);
      }
      if (url === "/api/research/papers?project=project-1") {
        return new Response(
          JSON.stringify([{ id: "p-1", title: "Optimal Transport Flow Matching", has_pdf: true }]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "/api/research/papers/p-1") {
        return new Response(
          JSON.stringify({
            id: "p-1",
            title: "Optimal Transport Flow Matching",
            authors: ["Lipman", "Chen"],
            project_ids: ["project-1"],
            tags: ["Simulation"],
            venue: "ICLR",
            year: 2023,
            has_pdf: true,
            file_sha256: "abc123",
            abstract: "Straight-line paths yield low discretization error.",
            annotations: [
              { id: "a1", page: 5, selected_text: "constant velocity", note: "Key NFE finding" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "/api/research/papers/p-1/body") {
        return new Response(
          JSON.stringify({ markdown: "## Section 4\n\nVelocity $v_t = x_1 - x_0$." }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const user = userEvent.setup();
    render(<ReaderPage />);

    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Optimal Transport Flow Matching" })
      ).toBeInTheDocument()
    );
    expect(screen.getByText("Key NFE finding")).toBeInTheDocument();
    const inspector = within(screen.getByRole("complementary", { name: "文献信息" }));
    const projects = inspector.getByRole("group", { name: "所属项目" });
    expect(within(projects).getByText("Transport")).toBeVisible();
    expect(within(projects).getByText("T")).toBeVisible();
    expect(projects.querySelector("svg path")).toHaveAttribute("fill", "#0D9488");
    expect(projects.querySelector("[data-tag-tone]")).toBeNull();
    expect(inspector.getByRole("group", { name: "标签" })).toHaveTextContent("Simulation");
    expect(screen.queryByText(/精读|批注与伴读/)).toBeNull();
    expect(screen.getByTitle("Optimal Transport Flow Matching")).toHaveAttribute("src", "/api/research/papers/p-1/pdf");
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/body"))).toBe(false);
    await user.click(screen.getByRole("button", { name: "更多文献操作" }));
    const assistant = screen.getByRole("link", { name: "在 AI 助手中追问" }) as HTMLAnchorElement;
    const link = new URL(assistant.href);
    expect(link.pathname).toBe("/lab");
    expect(Object.fromEntries(link.searchParams)).toEqual({
      paper: "p-1", project: "project-1", ui: "modern",
    });

    await user.click(screen.getByRole("button", { name: "查看转换正文" }));
    expect(await screen.findByText("Section 4")).toBeInTheDocument();
    expect(screen.getByText("SHA-256 已校验")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "第 5 页" }));
    expect(await screen.findByTitle("Optimal Transport Flow Matching")).toHaveAttribute("src", "/api/research/papers/p-1/pdf#page=5&zoom=page-width");
  });

  it("uses the last explicit page for new notes after continuous reading and resets it for a replaced PDF", async () => {
    window.history.replaceState({}, "", "/reader?paper=a");
    const user = userEvent.setup();
    const paper = {
      id: "a", title: "Capture", has_pdf: true, revision: 1, file_sha256: "original",
      annotations: [{ id: "first", page: 2, note: "Bounds" }],
      reading_position: { page: 1, sourceHash: "original" },
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).endsWith("/pages")) return Response.json({ pages: 3 });
      if (url === "/api/research/papers/a" && init?.method === "PATCH") {
        return Response.json({ ...paper, file_sha256: "replacement", revision: 2, status: "read" });
      }
      if (String(url).endsWith("/papers/a")) return Response.json(paper);
      return Response.json([]);
    });
    render(<ReaderPage />);
    await user.click(await screen.findByRole("button", { name: "第 2 页" }));
    await screen.findByText("2 / 3");
    await user.click(screen.getByRole("button", { name: "下一页" }));
    await user.click(screen.getByRole("button", { name: "返回连续阅读" }));
    expect(screen.getByTitle("Capture")).toHaveAttribute("src", "/api/research/papers/a/pdf#page=3&zoom=page-width");
    await user.click(screen.getByRole("button", { name: "添加批注" }));
    expect(screen.getByLabelText("页码")).toHaveValue(3);
    await user.click(screen.getByRole("button", { name: "取消" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "阅读状态" }), "read");
    await waitFor(() => expect(screen.getByTitle("Capture")).toHaveAttribute("src", "/api/research/papers/a/pdf"));
    await user.click(screen.getByRole("button", { name: "添加批注" }));
    expect(screen.getByLabelText("页码")).toHaveValue(1);
  });

  it("uses the clamped page on return and never carries it over to a different paper", async () => {
    window.history.replaceState({}, "", "/reader?paper=a&project=p&page=99");
    const user = userEvent.setup();
    const papers = [
      { id: "a", title: "First", has_pdf: true, revision: 1 },
      { id: "b", title: "Second", has_pdf: true, revision: 1 },
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      if (String(url).endsWith("/pages")) return Response.json({ pages: 3 });
      if (String(url).endsWith("papers?project=p")) return Response.json(papers);
      return Response.json(papers.find(item => String(url).endsWith("/papers/" + item.id)) ?? []);
    });
    render(<ReaderPage />);
    expect(await screen.findByRole("img", { name: "First，第 3 页" })).toHaveAttribute("src", "/api/research/papers/a/pages/3/image");
    await user.click(screen.getByRole("button", { name: "返回连续阅读" }));
    expect(screen.getByTitle("First")).toHaveAttribute("src", "/api/research/papers/a/pdf#page=3&zoom=page-width");
    await user.click(screen.getByRole("button", { name: "添加批注" }));
    expect(screen.getByLabelText("页码")).toHaveValue(3);
    await user.click(screen.getByRole("button", { name: "取消" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "切换文献" }), "b");
    expect(await screen.findByTitle("Second")).toHaveAttribute("src", "/api/research/papers/b/pdf");
    expect(window.location.search).toBe("?paper=b&project=p");
    await user.click(screen.getByRole("button", { name: "添加批注" }));
    expect(screen.getByLabelText("页码")).toHaveValue(1);
    expect(screen.queryByRole("img", { name: "First，第 3 页" })).toBeNull();
  });

  it.each([
    ["/reader", ""],
    ["/reader?project=p&ui=modern", "&project=p&ui=modern"],
    ["/reader?project=p&paper=missing", "&project=p"],
  ])("preserves the scope of empty and unavailable readers at %s", async (route, suffix) => {
    window.history.replaceState({}, "", route);
    vi.spyOn(globalThis, "fetch").mockImplementation(async url =>
      String(url).endsWith("/papers/missing") ? Response.json({}, { status: 404 }) : Response.json([])
    );
    render(<ReaderPage />);
    expect(await screen.findByRole("link", { name: "文献发现" })).toHaveAttribute("href", "/lab?skill=discover" + suffix);
    expect(screen.getByRole("link", { name: "前往科研工作台" })).toHaveAttribute("href", "/research?view=library" + suffix);
  });

  it("does not offer PDF conversion on a metadata-only paper", async () => {
    window.history.replaceState({}, "", "/reader?paper=metadata");
    vi.spyOn(globalThis, "fetch").mockImplementation(async url =>
      Response.json(url === "/api/research/papers/metadata" ? { id: "metadata", title: "Metadata only" } : [])
    );
    render(<ReaderPage />);
    expect(await screen.findByText("该文献暂无转换正文。")).toBeVisible();
    expect(screen.queryByRole("link", { name: /转换/ })).toBeNull();
  });

  it.each([404, 503])("distinguishes a missing body from a failed read (%i) without uploading the PDF", async status => {
    window.history.replaceState({}, "", "/reader?project=p&paper=a&ui=modern");
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      if (String(url).endsWith("/papers/a/body")) return Response.json({ error: "body" }, { status });
      if (String(url).endsWith("/papers/a")) return Response.json({ id: "a", title: "Paper", has_pdf: true });
      return Response.json([]);
    });
    render(<ReaderPage />);
    await user.click(await screen.findByRole("button", { name: "更多文献操作" }));
    await user.click(screen.getByRole("button", { name: "查看转换正文" }));
    if (status === 404) {
      expect(await screen.findByRole("link", { name: "打开 PDF 转换工具" }))
        .toHaveAttribute("href", "/tools?ui=classic&tab=convert&paper=a&project=p");
      expect(screen.getByRole("link", { name: "配置转换服务" }))
        .toHaveAttribute("href", "/settings?section=storage&project=p&ui=modern#mineru");
    } else {
      expect(await screen.findByText("无法加载文献正文。")).toBeVisible();
      expect(screen.queryByRole("link", { name: /转换/ })).toBeNull();
    }
    expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    await user.click(screen.getByRole("button", { name: "查看原件 PDF" }));
    expect(await screen.findByTitle("Paper")).toHaveAttribute("src", "/api/research/papers/a/pdf");
  });
});
