import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationHistory } from "@/components/ai/ConversationHistory";
import { AppShell } from "@/components/layout/AppShell";
import {
  calendarPath,
  canHandleSpaUrl,
  installShellMenuCommands,
  installSpaLinkInterceptor,
  navigate,
  settingsReturnPath,
  useAppLocation,
  withModernQuery,
} from "@/bridge/router";

function renderProjectShell(locale: "zh-CN" | "en" = "zh-CN") {
  render(
    <AppShell title="扩散模型" locale={locale} theme="light" readingFont="serif"
      projects={[{ id: "p1", name: "扩散模型" }, { id: "p2", name: "光谱" }]}
      onToggleTheme={vi.fn()} onToggleReadingFont={vi.fn()} onSelectColorSuite={vi.fn()}>
      项目概览
    </AppShell>
  );
}

function LocationProbe() {
  const { pathname, search } = useAppLocation();
  return (
    <div>
      <div data-testid="loc">
        {pathname}
        {search}
      </div>
      <a href="/lab">AI Lab</a>
      <a href="/settings?section=models">Models</a>
      <a href="/settings?ui=classic">Classic</a>
      <a href="/api-docs">API Docs</a>
    </div>
  );
}

describe("SPA client-side router", () => {
  afterEach(() => {
    window.history.replaceState({}, "", "/");
    delete (window as unknown as { sciStationCredentialSession?: string })
      .sciStationCredentialSession;
  });

  it("classifies modern SPA routes and respects desktop credential boundaries", () => {
    expect(canHandleSpaUrl(new URL("/research", window.location.origin))).toBe(true);
    expect(canHandleSpaUrl(new URL("/lab?project=p1", window.location.origin))).toBe(true);
    for (const path of ["/tools", "/studio"]) {
      expect(canHandleSpaUrl(new URL(path, window.location.origin))).toBe(true);
    }
    // Without a credential session, entering /settings from / allows a real document load so Wails injects the proof.
    expect(canHandleSpaUrl(new URL("/settings?section=models", window.location.origin))).toBe(false);
    (window as unknown as { sciStationCredentialSession?: string }).sciStationCredentialSession =
      "proof-1";
    expect(canHandleSpaUrl(new URL("/settings?section=models", window.location.origin))).toBe(true);
    expect(canHandleSpaUrl(new URL("/settings?ui=classic", window.location.origin))).toBe(false);
    expect(canHandleSpaUrl(new URL("/api-docs", window.location.origin))).toBe(true);
    expect(canHandleSpaUrl(new URL("/api-docs?ui=classic", window.location.origin))).toBe(false);
    expect(canHandleSpaUrl(new URL("/openapi.json", window.location.origin))).toBe(false);
    expect(canHandleSpaUrl(new URL("https://example.com/lab"))).toBe(false);
  });

  it.each(["menu", "palette"])("plans a roundtable inside the active conversation via %s", async entry => {
    window.history.replaceState({}, "", "/app/lab?project=p1&session=host&paper=source&ui=modern#last");
    const dispose = installShellMenuCommands();
    try {
      renderProjectShell();
      if (entry === "menu") act(() => { window.SciStationNav?.command?.("roundtable"); });
      else {
        const user = userEvent.setup();
        await user.click(screen.getByRole("button", { name: "搜索工作区" }));
        await user.click(await screen.findByText("调用 · 圆桌讨论工具"));
      }
      expect(window.location.pathname).toBe("/app/lab");
      expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({
        project: "p1", session: "host", paper: "source", ui: "modern", tool: "roundtable",
      });
      expect(window.location.hash).toBe("#last");
    } finally { dispose(); }
  });

  it("routes the native calendar command to the task calendar even from a modern document", () => {
    window.history.replaceState({}, "", "/research?ui=modern&project=p1");
    const url = new URL(calendarPath(), location.origin);
    expect(url.pathname).toBe("/research");
    expect(url.searchParams.get("view")).toBe("tasks");
    expect(url.searchParams.get("tab")).toBe("calendar");
    expect(url.searchParams.get("project")).toBe("p1");
    expect(canHandleSpaUrl(url)).toBe(true);
  });

  it("marks only the selected project and exposes the main content landmark", async () => {
    window.history.replaceState({}, "", "/research?project=p1");
    renderProjectShell();
    const sidebar = screen.getByLabelText("工作区导航");
    expect(within(sidebar).getByRole("link", { name: "扩散模型" })).toHaveAttribute("aria-current", "page");
    expect(within(sidebar).getAllByRole("link", { current: "page" })).toHaveLength(1);
    expect(screen.getByRole("link", { name: /跳.*主/ })).toHaveAttribute("href", "#main-content");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  });

  it("keeps unavailable history actions disabled in both the drawer and workspace search", async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    const sessions = [{id: "pending", title: "Synthetic exchange", topic: "draft", status: "ready"}];
    const shell = (busy: boolean) => <AppShell title="Chat" locale="en" theme="light" readingFont="serif"
      onToggleTheme={vi.fn()} onToggleReadingFont={vi.fn()} onSelectColorSuite={vi.fn()}
      conversationSearch={{ sessions, open, busy }}
      conversationSidebar={<ConversationHistory sessions={sessions} onOpen={open} locale="en" onNew={vi.fn()} busy={busy} />}>
      Transcript
    </AppShell>;
    vi.stubGlobal("innerWidth", 730);
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json([])));
    try {
      const { rerender } = render(shell(true));
      const history = screen.getByRole("button", {name: "Toggle conversations"});
      const row = screen.getByRole("button", {name:/Synthetic exchange/});
      expect(row).toBeDisabled();
      await user.click(row);
      expect(history).toHaveAttribute("aria-expanded", "true");
      await user.click(screen.getByRole("button", {name:"Search workspace"}));
      expect(await screen.findByRole("option", {name:/Synthetic exchange/})).toHaveAttribute("aria-disabled", "true");
      await user.keyboard("{Escape}");
      expect(open).not.toHaveBeenCalled();
      rerender(shell(false));
      await user.click(screen.getByRole("button", {name:/Synthetic exchange/}));
      expect(open).toHaveBeenCalledWith(sessions[0]);
      expect(history).toHaveAttribute("aria-expanded", "false");
      expect(history).toHaveFocus();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps search in the top bar and pairs the navigation toggle with the brand or history controls", async () => {
    const user = userEvent.setup();
    renderProjectShell();
    const sidebar = screen.getByLabelText("工作区导航");
    const brand = within(sidebar).getByRole("link", { name: "Sci-Station" });
    expect(brand.querySelector("img")).toHaveAttribute("src", "/static/roundtable-mark.png");
    const toggle = within(brand.parentElement!).getByRole("button", { name: "切换导航" });
    expect(screen.getAllByText("⌘K")).toHaveLength(1);
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "搜索工作区" })).toBeInTheDocument();
    expect(within(screen.getByLabelText("主导航")).getAllByRole("link").map(a => a.textContent))
      .toEqual(["首页", "项目管理", "文献库", "AI 助手"]);
    await user.click(within(sidebar).getByRole("button", { name: "我的项目" }));
    expect(within(sidebar).queryByRole("link", { name: "扩散模型" })).toBeNull();
    expect(within(sidebar).getByRole("button", { name: "新建项目" })).toBeVisible();
    await user.click(toggle);
    try {
      expect(within(sidebar).getByRole("button", { name: "切换导航" })).toHaveAttribute("aria-expanded", "false");
      expect(sidebar).toHaveStyle({width: "58px"});
      expect(within(sidebar).getByRole("link", {name: "项目管理"})).toHaveAttribute("title", "项目管理");
      expect(screen.getAllByText("⌘K")).toHaveLength(1);
    } finally {
      await user.keyboard("{Control>}b{/Control}");
    }
  });

  it.each([
    [192, undefined, 236],
    [222, undefined, 222],
    [192, 192, 192],
  ] as const)("uses the shared sidebar width while preserving custom sizes (legacy %d, current %s)", (old, saved, expected) => {
    const storage = new Map([["studio.library-sidebar-width", String(old)]]);
    if (saved) storage.set("studio.library-navigation-width", String(saved));
    vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: vi.fn() });
    vi.stubGlobal("innerWidth", 1380);
    try {
      window.history.replaceState({}, "", "/research?view=library");
      render(<AppShell title="Library" locale="en" theme="light" readingFont="serif" libraryTextSize="standard"
        onToggleTheme={vi.fn()} onToggleReadingFont={vi.fn()} onSelectColorSuite={vi.fn()}>
        Papers
      </AppShell>);
      const sidebar = screen.getByLabelText("Workspace navigation");
      expect(sidebar).toHaveClass("bg-surface");
      expect(sidebar).toHaveStyle({ width: expected + "px" });
      expect(within(sidebar).getByText("Workspace")).toBeVisible();
      expect(within(sidebar).getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
      const bar = within(screen.getByRole("banner"));
      for (const name of ["Back", "Forward", "Search workspace"]) {
        expect(bar.getByRole("button", { name })).toBeVisible();
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([
    ["zh-CN", "前往 · 主页", "未找到匹配的命令"],
    ["en", "Go to Home", "No matching commands."],
  ] as const)("shows localized commands and empty results in %s", async (locale, home, empty) => {
    const user = userEvent.setup();
    renderProjectShell(locale);
    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox"), "zzzzzz");
    expect(await screen.findByText(empty)).toBeInTheDocument();
    await user.clear(screen.getByRole("combobox"));
    expect(screen.getByText(home)).toBeInTheDocument();
  });

  it.each([
    ["zh-CN", "命令面板", "导航", "工具", "主题", "字体"],
    ["en", "Command palette", "Navigate", "Tool", "Theme", "Font"],
  ] as const)("labels command search and category hints in %s and restores keyboard focus", async (locale, title, ...hints) => {
    const user = userEvent.setup();
    renderProjectShell(locale);
    const trigger = screen.getByRole("button", { name: locale === "en" ? "Search workspace" : "搜索工作区" });
    await user.click(trigger);
    const input = screen.getByRole("combobox", { name: title });
    expect(input).toHaveFocus();
    expect(input).not.toHaveClass("outline-none");
    const categories = Array.from(document.querySelectorAll("[cmdk-item] kbd"), e => e.textContent);
    expect(categories).toEqual(expect.arrayContaining(hints));
    expect(categories).not.toContain("iris");
    if (locale === "zh-CN") {
      expect(categories).not.toContain("Project");
      expect(categories).not.toContain("Home");
    }
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("combobox", { name: title })).toBeNull();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it.each(["sidebar", "shortcut", "palette", "settings", "plugins"])(
    "retains the second project's MCP scope when opening settings from %s", async entry => {
      const user = userEvent.setup();
      window.history.replaceState({}, "", "/research?project=p2&view=overview");
      vi.stubGlobal("sciStationCredentialSession", "fixture-proof");
      const uninstall = installShellMenuCommands();
      const stopIntercepting = installSpaLinkInterceptor();
      try {
        renderProjectShell();
        if (entry === "sidebar") await user.click(screen.getByRole("link", { name: "设置" }));
        else if (entry === "shortcut") await user.keyboard("{Control>},{/Control}");
        else if (entry === "palette") {
          await user.keyboard("{Control>}k{/Control}");
          await user.click(screen.getByText("打开 · 设置"));
        } else act(() => window.SciStationNav?.command?.(entry));
        expect(window.location.pathname).toBe("/settings");
        const query = new URLSearchParams(window.location.search);
        expect(query.get("project")).toBe("p2");
        expect(query.has("view")).toBe(false);
        if (entry === "plugins") expect(query.get("section")).toBe("extensions");
      } finally {
        stopIntercepting();
        uninstall();
        vi.unstubAllGlobals();
      }
    }
  );

  it.each([
    ["/reader?paper=p1&quote=private&page=3&fingerprint=hash", "/reader?paper=p1"],
    ["/research?project=a&view=tasks&date=2027-01-01&tab=calendar&new=1", "/research?project=a&view=tasks&tab=calendar&date=2027-01-01"],
    ["/lab?session=c&tool=roundtable&project=b", "/lab?project=b&session=c"],
    ["/research?view=library&command=importPDF", "/research?view=library"],
    ["/research?view=library&sub=graph&graphProject=p2", "/research?view=library&sub=graph&graphProject=p2"],
    ["/research?view=tasks&calendar=1", "/research?view=tasks&tab=calendar"],
    ["/tools?tab=calendar", "/research"],
    ["/tools?tab=convert", "/research"],
  ])("returns from Settings to %s without replaying actions", (from, expected) => {
    window.history.replaceState({}, "", from);
    vi.stubGlobal("sciStationCredentialSession", "fixture-proof");
    const project = new URLSearchParams(window.location.search).get("project");
    const suffix = project ? "&project=" + project : "";
    navigate("/settings?section=general" + suffix);
    navigate("/settings?section=storage" + suffix);
    expect(settingsReturnPath("/research")).toBe(expected);
    navigate("/settings?project=other");
    expect(settingsReturnPath("/research?project=other")).toBe("/research?project=other");
    vi.unstubAllGlobals();
  });

  it("consumes a same-window Settings handoff once and rejects unrelated or untrusted routes", () => {
    const key = "sciStationSettingsReturn";
    for (const [next, back, expected] of [
      ["/settings", "/reader?paper=a&command=deletePaper", "/reader?paper=a"],
      ["/settings?section=cli", "/reader?paper=a", "/research"],
      ["/settings", "//example.com/reader?paper=a", "/research"],
      ["/settings", "/api/projects", "/research"],
    ]) {
      window.history.replaceState({}, "", "/settings");
      sessionStorage.setItem(key, JSON.stringify({next, back}));
      const dispose = installSpaLinkInterceptor();
      expect(settingsReturnPath("/research")).toBe(expected);
      expect(sessionStorage.getItem(key)).toBeNull();
      dispose();
    }
  });

  it("handles the desktop Settings accelerator and preserves the current settings category", () => {
    window.history.replaceState({}, "", "/research");
    vi.stubGlobal("sciStationCredentialSession", "fixture-proof");
    const uninstall = installShellMenuCommands();
    try {
      window.SciStationNav?.command?.("plugins");
      expect(window.location.pathname + window.location.search).toBe("/settings?section=extensions");
      window.SciStationNav?.command?.("settings");
      expect(window.location.search).toBe("?section=extensions");
    } finally {
      uninstall();
      vi.unstubAllGlobals();
    }
  });

  it("preserves ?ui=modern on internal routes without overriding ?ui=classic", () => {
    window.history.replaceState({}, "", "/research?ui=modern");
    expect(withModernQuery("/lab")).toBe("/lab?ui=modern");
    expect(withModernQuery("/settings?section=models")).toBe("/settings?section=models&ui=modern");
    expect(withModernQuery("/settings?ui=classic")).toBe("/settings?ui=classic");
  });

  it("intercepts internal link clicks without full reload and supports popstate", () => {
    window.history.replaceState({}, "", "/research");
    (window as unknown as { sciStationCredentialSession?: string }).sciStationCredentialSession =
      "proof-1";
    const uninstall = installSpaLinkInterceptor();
    try {
      render(<LocationProbe />);
      expect(screen.getByTestId("loc").textContent).toBe("/research");

      const labLink = screen.getByRole("link", { name: "AI Lab" });
      const labClick = new MouseEvent("click", { bubbles: true, cancelable: true });
      act(() => {
        labLink.dispatchEvent(labClick);
      });
      expect(labClick.defaultPrevented).toBe(true);
      expect(window.location.pathname).toBe("/lab");
      expect(screen.getByTestId("loc").textContent).toBe("/lab");

      act(() => {
        fireEvent.click(screen.getByRole("link", { name: "Models" }));
      });
      expect(screen.getByTestId("loc").textContent).toBe("/settings?section=models");

      act(() => {
        navigate("/studio");
      });
      expect(screen.getByTestId("loc").textContent).toBe("/studio");

      // Classic opts out. API documentation stays inside the shell.
      // Attach a bubble-phase guard after our interceptor to keep jsdom silent.
      const observed: boolean[] = [];
      const stopJsdomNavigation = (e: MouseEvent) => {
        observed.push(e.defaultPrevented);
        e.preventDefault();
      };
      document.addEventListener("click", stopJsdomNavigation);
      try {
        const classicLink = screen.getByRole("link", { name: "Classic" });
        classicLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

        const apiDocsLink = screen.getByRole("link", { name: "API Docs" });
        act(() => { apiDocsLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
      } finally {
        document.removeEventListener("click", stopJsdomNavigation);
      }
      expect(observed).toEqual([false, true]);
      expect(screen.getByTestId("loc").textContent).toBe("/api-docs");

      // Browser Back / popstate syncs location reactively.
      act(() => {
        window.history.replaceState({}, "", "/reader?paper=p1");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      expect(screen.getByTestId("loc").textContent).toBe("/reader?paper=p1");
    } finally {
      uninstall();
    }
  });
});
