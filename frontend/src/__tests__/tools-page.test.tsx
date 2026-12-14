import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolsPage } from "@/pages/tools/ToolsPage";

describe("legacy tools routes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
  });

  it.each([
    ["/tools", "/lab?skill=discover", "发现论文"],
    ["/tools?tab=discover", "/lab?skill=discover", "发现论文"],
    ["/tools?tab=convert", "/settings?section=storage#mineru", "存储与转换设置"],
    ["/tools?tab=calendar", "/settings?section=storage#calendar", "日程与提醒"],
    ["/app/tools?tab=calendar&ui=modern", "/settings?section=storage&ui=modern#calendar", "日程与提醒"],
  ])("replaces %s with %s", async (from, to, label) => {
    if (from.startsWith("/app/tools")) vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    window.history.replaceState({}, "", from);
    const replace = vi.spyOn(window.history, "replaceState");
    const push = vi.spyOn(window.history, "pushState");
    render(<ToolsPage />);
    await waitFor(() => expect(window.location.href).toBe(new URL(to, window.location.origin).href));
    expect(replace).toHaveBeenCalledWith({}, "", to);
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: label })).toHaveAttribute("href", to);
  });
});
