import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReaderPage } from "@/pages/reader/ReaderPage";

describe("ReaderPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("loads paper details, renders editorial Markdown body, annotations, and toggles PDF view", async () => {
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
    expect(screen.getByText("SHA-256 已校验")).toBeInTheDocument();
    const assistant = screen.getByRole("link", { name: "在 AI 助手中追问" }) as HTMLAnchorElement;
    const link = new URL(assistant.href);
    expect(link.pathname).toBe("/lab");
    expect(Object.fromEntries(link.searchParams)).toEqual({
      paper: "p-1", project: "project-1", ui: "modern",
    });

    await user.click(screen.getByRole("button", { name: "PDF" }));
    expect(screen.getByTitle("Optimal Transport Flow Matching")).toBeInTheDocument();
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
