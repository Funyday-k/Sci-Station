import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResearchPage } from "@/pages/research/ResearchPage";

describe("ResearchPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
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
});
