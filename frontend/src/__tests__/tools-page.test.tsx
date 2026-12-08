import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolsPage } from "@/pages/tools/ToolsPage";

describe("ToolsPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs literature discovery and switches cleanly across Discover, Convert, and Calendar tabs", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/research/projects") {
        return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/research/papers") {
        return new Response(
          JSON.stringify([{ id: "pdf-1", title: "Local Converted Paper", has_pdf: true, markdown_source: { available: true } }]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "/api/research/tools/discover" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "run-1",
            papers: [{ id: "d1", title: "Straight-Line Flow Sampling", arxiv: "2405.00001", authors: ["Alice"] }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "/api/research/tools/discover") {
        return new Response(JSON.stringify({ papers: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/research/tools/reminder-settings") {
        return new Response(JSON.stringify({ available: false }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const user = userEvent.setup();
    render(<ToolsPage />);

    await user.type(screen.getByLabelText("检索主题或关键词"), "flow matching");
    await user.click(screen.getByRole("button", { name: "开始发现" }));

    await waitFor(() =>
      expect(screen.getByText("Straight-Line Flow Sampling")).toBeInTheDocument()
    );

    await user.click(screen.getByRole("button", { name: "PDF 转换" }));
    expect(screen.getByText("Local Converted Paper")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "日历与提醒" }));
    expect(screen.getByText(/EventKit/)).toBeInTheDocument();
  });
});
