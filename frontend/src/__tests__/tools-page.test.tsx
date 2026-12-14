import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolsPage } from "@/pages/tools/ToolsPage";

describe("ToolsPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
  });

  it("runs literature discovery and switches cleanly across Discover, Convert, and Calendar tabs", async () => {
    window.history.replaceState({}, "", "/tools?ui=modern");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/research/projects") {
        return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/research/papers" && init?.method === "POST") {
        return Response.json({ id: "imported-1", arxiv: "2405.00001" }, { status: 201 });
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
            items: [{ title: "Straight-Line Flow Sampling", arxiv: "2405.00001", authors: ["Alice"] }],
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

    const importButton = screen.getByRole("button", { name: "导入文献库" });
    expect(screen.getByRole("link", { name: /arXiv/i })).toHaveAttribute("href", "https://arxiv.org/abs/2405.00001");
    await user.click(importButton);
    expect(await screen.findByRole("button", { name: /已导入/ })).toBeDisabled();
    const importRequest = fetchSpy.mock.calls.find(([url, init]) =>
      url === "/api/research/papers" && init?.method === "POST"
    );
    expect(JSON.parse(String(importRequest?.[1]?.body))).toMatchObject({ identifier: "2405.00001" });

    await user.click(screen.getByRole("button", { name: "PDF 转换" }));
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("convert");
    expect(screen.getByText("Local Converted Paper")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "日历与提醒" }));
    expect(screen.getByText(/EventKit/)).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("calendar");
    window.history.back();
    expect(await screen.findByText("Local Converted Paper")).toBeVisible();
  });

  it("configures MinerU, confirms upload, and saves the reviewed result against the paper revision", async () => {
    window.history.replaceState({}, "", "/tools?tab=convert");
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const paper = { id: "local", title: "Local PDF", has_pdf: true, revision: 3 };
    const requests: { route: string; body?: object }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/research/papers") return Response.json([paper]);
      const prefix = "/api/research/tools/mineru/";
      if (!String(url).startsWith(prefix)) return Response.json([]);
      const route = String(url).slice(prefix.length);
      expect(new Headers(init?.headers).get("X-Sci-Station-Credential-Session")).toBe("fixture-session");
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ route, body });
      if (route === "credential") return Response.json({ configured: body?.action === "save" });
      if (route === "start") return Response.json({ batch: "batch1" });
      if (route === "status") return Response.json({ state: "done" });
      if (body.saveSource) return Response.json({ ...paper, markdown_source: { sha256: "body-hash" } });
      return Response.json({ bound: true, markdown: "Reviewed text", sha256: "body-hash", assetsSha256: "assets-hash" });
    });
    const user = userEvent.setup();
    render(<ToolsPage />);
    expect(await screen.findByRole("button", { name: "转换为 Markdown" })).toBeDisabled();
    await user.type(screen.getByLabelText("MinerU Token"), "fixture-token");
    await user.click(screen.getByRole("button", { name: "保存 Token" }));
    await user.click(screen.getByRole("button", { name: "转换为 Markdown" }));
    expect(requests.some(r => r.route === "start")).toBe(false);
    await user.click(screen.getByRole("button", { name: "转换为 Markdown" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    await user.click(await screen.findByRole("button", { name: "查看进度" }));
    expect(await screen.findByText("Reviewed text")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "保存 Markdown" }));
    expect(await screen.findByText("已生成结构化 Markdown")).toBeVisible();
    expect(requests.map(r => r.route)).toEqual(["credential", "credential", "start", "status", "result", "result"]);
    expect(requests.at(-1)?.body).toEqual({ batch: "batch1", paper: "local", revision: 3,
      saveSource: true, expectedHash: "body-hash", expectedAssetsHash: "assets-hash" });
  });
});
