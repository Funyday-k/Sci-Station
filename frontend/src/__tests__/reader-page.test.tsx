import { render, screen, waitFor } from "@testing-library/react";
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
        return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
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
    expect(screen.getByRole("complementary", { name: "文献信息" })).toBeVisible();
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
  it("opens an annotation at its page and never carries it over to a different paper", async () => {
    window.history.replaceState({}, "", "/reader?paper=a&project=p&page=2");
    const user = userEvent.setup();
    const papers = [{id:"a", title:"First",has_pdf:true}, {id:"b",title:"Second",has_pdf:true}];
    vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      if (String(url).endsWith("/pages")) return Response.json({pages:3});
      if (String(url).endsWith("papers?project=p")) return Response.json(papers);
      return Response.json(papers.find(item => String(url).endsWith("/papers/" + item.id)) ?? []);
    });
    render(<ReaderPage />);
    expect(await screen.findByRole("img", {name:"First，第 2 页"})).toHaveAttribute("src", "/api/research/papers/a/pages/2/image");
    await user.selectOptions(screen.getByRole("combobox", { name: "切换文献" }), "b");
    expect(await screen.findByTitle("Second")).toHaveAttribute("src", "/api/research/papers/b/pdf");
    expect(window.location.search).toBe("?paper=b&project=p");
    expect(screen.queryByRole("img", {name:"First，第 2 页"})).toBeNull();
  });

  it("links discovery and conversion to their current destinations", async () => {
    window.history.replaceState({}, "", "/reader");
    vi.spyOn(globalThis, "fetch").mockImplementation(async url =>
      Response.json(url === "/api/research/papers/metadata" ? { id: "metadata", title: "Metadata only" } : [])
    );
    const reader = render(<ReaderPage />);
    expect(screen.getByRole("link", { name: "文献发现" })).toHaveAttribute("href", "/lab?skill=discover");
    reader.unmount();
    window.history.replaceState({}, "", "/reader?paper=metadata");
    render(<ReaderPage />);
    expect(await screen.findByRole("link", { name: "前往 PDF 转换 →" })).toHaveAttribute("href", "/settings?section=storage#mineru");
  });
});
