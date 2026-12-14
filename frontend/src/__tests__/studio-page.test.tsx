import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioPage } from "@/pages/studio/StudioPage";

describe("StudioPage", () => {
  afterEach(() => {
    document.querySelector('meta[name="sci-station-runtime"]')?.remove();
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });
  it.each([
    ["/studio", "/lab?tool=roundtable"],
    ["/studio?session=group", "/lab?session=group&panel=roundtable"],
  ])("replaces %s with %s", (from, to) => {
    window.history.replaceState({}, "", from);
    const length = window.history.length;
    const { container } = render(<StudioPage />);
    expect(container).toBeEmptyDOMElement();
    expect(location.pathname + location.search).toBe(to);
    expect(window.history.length).toBe(length);
  });

  function archiveFixture(id: string, snapshot: unknown) {
    const meta = document.createElement("meta");
    meta.name = "sci-station-runtime";
    meta.dataset.archiveId = id;
    document.head.append(meta);
    window.history.replaceState({}, "", `/studio?session=${id}#round-1-peer`);
    return vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      if (input === "/api/research/projects") return Response.json([]);
      if (input === "/api/research/interface") return Response.json({ language: "zh-Hans" });
      if (input === `/api/studio/sessions/${id}`) return Response.json(snapshot);
      return new Response(null, { status: 404 });
    });
  }

  it("opens a folder-only archive as literal read-only speech, without exposing paths or replay controls", async () => {
    const fetch = archiveFixture("old", {
      id: "old", title: "历史讨论", topic: "历史议题", project: "/private/path", status: "running",
      rounds: [{ number: 1, note: "主持人原文", turns: [
        { seat: "peer", model_label: "研究员", model: "sample-model", text: "发言 <script>test()</script>", thinking: "private trace" },
        { seat: "empty", model_label: "skipped" },
      ] }],
    });
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    const { container } = render(<StudioPage />);
    expect(await screen.findByRole("heading", { name: "历史讨论" })).toBeVisible();
    expect(location.pathname).toBe("/studio");
    expect(screen.getByRole("main")).toHaveTextContent("只读会话记录");
    expect(screen.getByText("历史议题")).toBeVisible();
    expect(screen.getByText("主持人原文")).toBeVisible();
    expect(document.getElementById("round-1-peer")).toHaveTextContent("发言 <script>test()</script>");
    expect(scroll.mock.instances).toContain(document.getElementById("round-1-peer"));
    expect(screen.getByText("sample-model")).toBeVisible();
    expect(screen.getByRole("link", { name: "导出 Markdown" })).toHaveAttribute("href", "/api/studio/sessions/old/export.md");
    expect(container).not.toHaveTextContent(/private|skipped/);
    expect(container.querySelector("script, textarea, [contenteditable=true]")).toBeNull();
    expect(fetch.mock.calls.filter(([url]) => String(url).startsWith("/api/studio/")).map(([url, options]) =>
      [url, options?.method])).toEqual([["/api/studio/sessions/old", "GET"]]);
  });

  it("does not display a snapshot whose project binding changed", async () => {
    archiveFixture("old", { id: "old", topic: "private topic", project: "/private/path", project_id: "new" });
    render(<StudioPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("无法读取");
    expect(screen.queryByText("private topic")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "导出 Markdown" })).not.toBeInTheDocument();
  });
});
