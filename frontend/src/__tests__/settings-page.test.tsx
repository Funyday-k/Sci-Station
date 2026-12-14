import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProfileFromPreset, type ProviderConfigV2 } from "@/bridge/provider-api";
import { displayKey, readDisplay } from "@/components/research/libraryDisplay";
import { contrastRatio, useAppearance } from "@/bridge/appearance";
import { SettingsPage } from "@/pages/settings/SettingsPage";

function mockSettingsFetch() {
  const profile = createProfileFromPreset("openai");
  let keyConfigured = true;
  let minerConfigured = false;
  let config: ProviderConfigV2 = {
    version: 2,
    profiles: [profile],
    routes: [],
    external_magpie: { enabled: true, port: 4321 },
  };
  const saved = {
    appearance: "light" as const,
    color_theme: "terracotta" as const,
    text_size: "standard" as const,
    reading_font: "serif" as const,
    timeout: 180,
    max_steps: 10,
    max_children: 1,
    cli_status: {
      codex: { available: true, path: "/legacy/bin/codex" },
      cursor: { available: false },
    },
    tool_budget: {
      max_calls: 240,
      context_chars: 5_000_000,
      total_results: 5_000_000,
      per_result: 5_000_000,
      auto_read: true,
    },
  };

  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === "/api/settings/provider-profiles?version=2") {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.action === "save_config") config = body.config;
        if (body.action === "clear_slot") keyConfigured = false;
      }
      return Response.json({
        ...config,
        revision: "fixture-revision",
        key_status: [{ profile_id: profile.id, slot_id: "default", configured: keyConfigured }],
      });
    }
    if (url === "/api/studio/settings" && (!init?.method || init.method === "GET")) {
      return new Response(JSON.stringify(saved), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/studio/settings" && init?.method === "POST") {
      const patch = JSON.parse(String(init.body || "{}"));
      Object.assign(saved, patch);
      return new Response(JSON.stringify(saved), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/research/tools/mineru/credential") {
      if (init?.method === "POST") minerConfigured = JSON.parse(String(init.body)).action === "save";
      return Response.json({ configured: minerConfigured });
    }
    if (url === "/api/research/tools/reminder-settings") {
      return Response.json(init?.method === "PATCH" ? JSON.parse(String(init.body)) : { syncNewAppleReminders: false });
    }
    if (url === "/api/research/projects") {
      return new Response(JSON.stringify([{ id: "p1", name: "扩散模型" }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/workspace") {
      return new Response(JSON.stringify({ id: "ws-1", name: "测试工作区", folder: "fixture-workspace", desktop: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/research/modules") {
      return new Response(
        JSON.stringify({
          revision: "fixture-revision",
          modules: [
            { id: "ai-lab", title: "AI Lab", chineseTitle: "AI 实验室", effective: true, configurable: true },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (url === "/api/research/interface" && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body || "{}")) as { language: string };
      return new Response(JSON.stringify({ language: body.language }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/research/interface") {
      return new Response(JSON.stringify({ language: "zh-Hans" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/studio/cli-health") {
      return Response.json({ clients: [
        { id: "codex", name: "Codex", installed: true, state: "ready", version: "1.2.3", path: "/test/bin/codex" },
      ] });
    }
    if (url === "/api/studio/models") {
      return new Response(JSON.stringify({ models: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
}

describe("SettingsPage", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    window.history.replaceState({}, "", "/settings");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
  });

  it("links the current category to its URL and follows browser history", async () => {
    mockSettingsFetch();
    const user = userEvent.setup();
    const view = render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "工作区与存储" }));
    expect(window.location.search).toBe("?section=storage");
    view.unmount();
    render(<SettingsPage />);
    expect(screen.getByRole("button", { name: "工作区与存储" })).toHaveAttribute("aria-current", "page");
    await act(async () => window.history.back());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "通用" })).toHaveAttribute("aria-current", "page")
    );
    await act(async () => window.history.forward());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "工作区与存储" })).toHaveAttribute("aria-current", "page")
    );
  });

  it("places the back link and collapse button in the same settings header", async () => {
    mockSettingsFetch();
    render(<SettingsPage />);
    const back = screen.getByRole("link", { name: "返回" });
    expect(within(back.parentElement!).getByRole("button", { name: "切换导航" })).toHaveAttribute("aria-expanded", "true");
    expect(back).toHaveAttribute("href", "/research");
    await screen.findByRole("button", { name: "English" });
  });

  it("saves disabling a previously enabled bridge with its existing port", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    const fetchSpy = mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=models");
    render(<SettingsPage />);
    const toggle = await screen.findByRole("switch", { name: "启用本机桥接" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    const apply = screen.getByRole("button", { name: "应用" });
    expect(apply).toBeEnabled();
    expect(screen.getByText("未保存")).toBeInTheDocument();
    await user.click(apply);
    const write = fetchSpy.mock.calls.find(([url, init]) =>
      url === "/api/settings/provider-profiles?version=2" && init?.method === "POST"
    );
    expect(write?.[1]).toMatchObject({
      credentials: "same-origin",
      referrerPolicy: "same-origin",
      cache: "no-store",
    });
    const headers = new Headers(write?.[1]?.headers);
    expect(headers.get("X-Sci-Station")).toBe("1");
    expect(headers.get("X-Sci-Station-Credential-Session")).toBe("fixture-session");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({
      action: "save_config",
      expected_revision: "fixture-revision",
      config: { external_magpie: { enabled: false, port: 4321 } },
    });
    await waitFor(() => expect(screen.queryByText("未保存")).not.toBeInTheDocument());
  });

  it("shows the CLI mark and version and path in a single detected tool row", async () => {
    mockSettingsFetch();
    window.history.replaceState({}, "", "/settings?section=cli");
    render(<SettingsPage />);

    const row = (await screen.findByText("Codex")).parentElement!.parentElement!;
    expect(within(row).getByText("1.2.3 · /test/bin/codex")).toBeInTheDocument();
    expect(within(row).getByText("可用")).toBeInTheDocument();
    expect(screen.queryByText(/legacy\/bin/)).not.toBeInTheDocument();
    const logo = row.querySelector("img")!;
    expect(logo).toHaveAttribute("src", "/static/codex-avatar.svg");
    fireEvent.error(logo);
    expect(row.querySelector("svg")).toHaveClass("lucide-terminal");
  });

  it("keeps the project scope in the prompt entry and settings navigation", async () => {
    mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=cli&project=p%2F1&ui=modern");
    render(<SettingsPage />);

    expect(screen.getByRole("link", { name: "打开提示词管理" }))
      .toHaveAttribute("href", "/prompts?project=p%2F1&ui=modern");
    expect(screen.getByRole("link", { name: "返回" }))
      .toHaveAttribute("href", "/research?project=p%2F1&ui=modern");
    await user.click(screen.getByRole("button", { name: "工作区与存储" }));
    expect(window.location.search).toBe("?section=storage&project=p%2F1&ui=modern");
  });

  it("keeps unsaved collaboration edits when the user cancels a section switch", async () => {
    mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=cli");
    render(<SettingsPage />);
    const timeout = screen.getByLabelText("单次超时（秒）");
    await waitFor(() => expect(timeout).toBeEnabled());
    await user.clear(timeout);
    await user.type(timeout, "240");
    await user.click(screen.getByRole("button", { name: "工作区与存储" }));
    const warning = screen.getByRole("dialog");
    expect(window.location.search).toBe("?section=cli");
    await user.click(within(warning).getByRole("button", { name: /继续编辑|取消/ }));
    expect(timeout).toHaveValue(240);
    expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "工作区与存储" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "放弃修改并离开" }));
    expect(window.location.search).toBe("?section=storage");
    await user.click(screen.getByRole("button", { name: "AI、CLI 与提示词" }));
    expect(screen.getByLabelText("单次超时（秒）")).toHaveValue(180);
  });

  it.each([
    ["清除", ["clear_slot"]],
    ["移除服务商", ["clear_slot", "save_config"]],
  ] as const)("requires confirmation before %s can change stored credentials", async (action, writes) => {
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    const fetchSpy = mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=models");
    render(<SettingsPage />);
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    const actions = () => fetchSpy.mock.calls
      .filter(([url, init]) => url === "/api/settings/provider-profiles?version=2" && init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)).action);
    await user.click(screen.getByRole("button", { name: action }));
    const confirmation = await screen.findByRole("dialog", { name: new RegExp(action) });
    expect(actions()).toEqual([]);
    await user.click(within(confirmation).getByRole("button", { name: "取消" }));
    expect(actions()).toEqual([]);
    await user.click(screen.getByRole("button", { name: action }));
    const reopened = await screen.findByRole("dialog", { name: new RegExp(action) });
    await user.click(within(reopened).getByRole("button", { name: new RegExp(action) }));
    await waitFor(() => expect(actions()).toEqual(writes));
  });

  it("applies color suite and reading font immediately and posts to /api/studio/settings", async () => {
    const fetchSpy = mockSettingsFetch();
    const user = userEvent.setup();
    render(<SettingsPage />);

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/studio/settings", expect.anything()));

    await user.click(screen.getByRole("button", { name: "外观与主题" }));
    expect(document.documentElement.dataset.colorTheme).toBe("codex-gray");
    await user.click(screen.getByRole("button", { name: /晴蓝纸/ }));
    expect(document.documentElement.dataset.colorTheme).toBe("blue");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("晴蓝纸")
    );

    await user.selectOptions(screen.getByLabelText("阅读字体"), "sans");
    expect(document.documentElement.dataset.readingFont).toBe("sans");
    expect(fetchSpy.mock.calls.filter(([url, init]) => url === "/api/studio/settings" && init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ color_theme: "blue" }, { reading_font: "sans" }]);

    await user.click(screen.getByRole("button", { name: "工作区与存储" }));
    expect(screen.getByRole("heading", { name: "系统日历与提醒" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "关于" }));
    expect(screen.getByText(/测试工作区/)).toBeInTheDocument();
    expect(screen.getByText("桌面应用")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "模型与服务商" }));
    expect(screen.getByRole("button", { name: /单独添加模型/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /链接 Magpie/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /单独添加模型/ }));
    expect(screen.getByRole("heading", { name: "单独添加模型服务商" })).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "关闭" })[0]);

    await user.click(screen.getByRole("button", { name: "通用" }));

    await user.click(screen.getByRole("button", { name: "English" }));
    await waitFor(() => expect(document.documentElement.lang).toBe("en"));
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/research/interface",
      expect.objectContaining({ method: "PATCH" })
    );
  });

  it.each(["library", "projects"])("resolves old %s settings links and filters categories live", async alias => {
    mockSettingsFetch();
    window.history.replaceState({}, "", "/settings?section=" + alias);
    const user = userEvent.setup();
    render(<SettingsPage />);
    const nav = screen.getByLabelText("设置分类");
    expect(within(nav).getAllByRole("button")).toHaveLength(8);
    expect(within(nav).getByRole("button", { current: "page" })).toHaveTextContent("工作区与存储");
    expect(within(screen.getByRole("banner")).getByText("工作区与存储")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox"), "MinerU");
    expect(within(nav).getAllByRole("button")).toHaveLength(1);
    await user.clear(screen.getByRole("searchbox"));
    await user.click(within(nav).getByRole("button", { name: "快捷键" }));
    expect(within(screen.getByRole("table")).getByText("Shift+Enter")).toBeInTheDocument();
  });

  it("starts at 16 px, applies UI sizing independently of reading font and restores saved sizes", async () => {
    const fetchSpy = mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=appearance");
    const first = render(<SettingsPage />);
    await waitFor(() => expect(localStorage.getItem("studio.text-size")).toBe("large"));
    const size = screen.getByLabelText("界面字号");
    expect(size).toHaveDisplayValue("16 px");
    expect(screen.getByText("文献库预览")).toBeInTheDocument();
    await user.selectOptions(size, "extra-large");
    expect(document.documentElement.dataset.textSize).toBe("extra-large");
    expect(document.documentElement.dataset.readingFont).toBe("serif");
    await user.selectOptions(size, "standard");
    expect(size).toHaveDisplayValue("14 px");
    expect(fetchSpy.mock.calls.filter(([url, init]) => url === "/api/studio/settings" && init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ text_size: "extra-large" }, { text_size: "standard" }]);
    first.unmount();
    render(<SettingsPage />);
    expect(screen.getByLabelText("界面字号")).toHaveDisplayValue("14 px");
    await waitFor(() => expect(document.documentElement.dataset.textSize).toBe("standard"));
  });

  it("restores saved server typography on entering a workspace with an empty local cache", async () => {
    const meta = document.createElement("meta");
    meta.name = "sci-station-runtime";
    meta.dataset.suite = "teal";
    document.head.append(meta);
    try {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ text_size: "extra-large", reading_font: "sans" })
      );
      const first = renderHook(() => useAppearance());
      await waitFor(() => expect(document.documentElement.dataset).toMatchObject({ textSize: "extra-large", readingFont: "sans" }));
      first.unmount();
      renderHook(() => useAppearance());
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith("/api/studio/settings", expect.objectContaining({ method: "GET" }));
    } finally {
      meta.remove();
    }
  });

  it("links to library spacing and preserves project scope, columns and unknown display keys", async () => {
    mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=appearance&project=p1");
    const existing = { ...readDisplay(), sort: "year", future: true };
    existing.columns[0].label = "Article";
    localStorage.setItem(displayKey, JSON.stringify(existing));
    render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "列表行距" }));
    expect(window.location.search + window.location.hash).toBe("?section=storage&project=p1#library");
    const density = await screen.findByLabelText("列表行距");
    await user.selectOptions(density, "relaxed");
    expect(JSON.parse(localStorage.getItem(displayKey)!)).toEqual({ ...existing, density: "relaxed" });
    expect(readDisplay().density).toBe("relaxed");
    expect(screen.getByText("文献库行距已保存")).toBeInTheDocument();
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    await user.selectOptions(density, "standard");
    expect(screen.getByText("无法在此设备上保存行距。")).toBeInTheDocument();
    expect(density).toHaveValue("relaxed");
  });

  it("preserves a saved paper suite and restores a custom preset, contrast and fonts after remount", async () => {
    mockSettingsFetch();
    localStorage.setItem("studio.color-theme", "terracotta");
    window.history.replaceState({}, "", "/settings?section=appearance");
    const user = userEvent.setup();
    const page = render(<SettingsPage />);
    const root = document.documentElement;
    expect(root.dataset.colorTheme).toBe("terracotta");
    expect(contrastRatio("#ffffff", "#000000")).toBe(21);
    expect(contrastRatio("#2563eb", "#f4f4f5")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#60a5fa", "#1c1c1f")).toBeGreaterThanOrEqual(4.5);
    await user.click(screen.getByRole("button", { name: "增强" }));
    await user.selectOptions(screen.getByLabelText("界面字体"), "system");
    await user.selectOptions(screen.getByLabelText("代码字体"), "system");
    await user.click(screen.getByRole("button", { name: "+ 新建自定义主题" }));
    await user.type(screen.getByLabelText("预设名称"), "Slate");
    fireEvent.change(screen.getByLabelText("文字", { exact: true }), { target: { value: "#ffffff" } });
    expect(screen.getByRole("button", { name: "保存预设" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("文字", { exact: true }), { target: { value: "#111111" } });
    await user.click(screen.getByRole("button", { name: "保存预设" }));
    expect(root.style.getPropertyValue("--custom-ink")).toBe("#111111");
    page.unmount();
    render(<SettingsPage />);
    expect(root.dataset).toMatchObject({ contrast: "strong", uiFont: "system", codeFont: "system", customPreset: "Slate" });
    await user.click(screen.getByRole("button", { name: "清爽白" }));
    expect(root.dataset.colorTheme).toBe("clean");
    expect(root.style.getPropertyValue("--custom-ink")).toBe("");
    await user.click(screen.getByRole("button", { name: "删除 Slate" }));
    expect(JSON.parse(localStorage.getItem("studio.custom-presets")!)).toEqual([]);
  });

  it("uses a late desktop proof for MinerU and persists calendar and module choices via the backend contracts", async () => {
    const fetchSpy = mockSettingsFetch();
    window.history.replaceState({}, "", "/settings#mineru");
    const user = userEvent.setup();
    render(<SettingsPage />);
    const token = screen.getByLabelText("MinerU Token");
    expect(token).toBeDisabled();
    act(() => {
      vi.stubGlobal("sciStationCredentialSession", "fixture-proof");
      window.dispatchEvent(new Event("scistation:credential-session"));
    });
    await screen.findByText("尚未配置令牌");
    await user.type(token, "fixture-token");
    await user.click(screen.getByRole("button", { name: "保存令牌" }));
    await screen.findByText("已配置令牌");
    expect(token).toHaveValue("");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "清除令牌" }));
    await screen.findByText("尚未配置令牌");
    const credentialCalls = fetchSpy.mock.calls.filter(([url]) => url === "/api/research/tools/mineru/credential");
    expect(credentialCalls.map(([,init]) => init?.method)).toEqual(["GET", "POST", "POST"]);
    for (const [, init] of credentialCalls) expect(new Headers(init?.headers).get("X-Sci-Station-Credential-Session")).toBe("fixture-proof");
    await user.click(screen.getByRole("switch", { name: "将新任务自动同步到 Apple 提醒事项" }));
    expect(fetchSpy).toHaveBeenCalledWith("/api/research/tools/reminder-settings",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ syncNewAppleReminders: true }) }));
    await user.click(screen.getByRole("switch", { name: "AI 实验室" }));
    expect(fetchSpy).toHaveBeenCalledWith("/api/research/modules", expect.objectContaining({
      method: "PATCH", body: JSON.stringify({ revision: "fixture-revision", action: "set", id: "ai-lab", enabled: false }),
    }));
  });

  it("keeps collaboration settings explicit-save until Save Changes is clicked", async () => {
    const fetchSpy = mockSettingsFetch();
    const user = userEvent.setup();
    render(<SettingsPage />);

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/studio/settings", expect.anything()));
    await user.click(screen.getByRole("button", { name: "AI、CLI 与提示词" }));

    const saveBtn = screen.getByRole("button", { name: "保存设置" });
    expect(saveBtn).toBeDisabled();

    const timeoutInput = screen.getByLabelText("单次超时（秒）");
    await user.clear(timeoutInput);
    await user.type(timeoutInput, "240");
    expect(saveBtn).not.toBeDisabled();

    await user.click(saveBtn);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("协作与执行参数已保存")
    );
  });
});
