import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProfileFromPreset, type ProviderConfigV2 } from "@/bridge/provider-api";
import { displayKey, readDisplay } from "@/components/research/libraryDisplay";
import { contrastRatio, useAppearance } from "@/bridge/appearance";
import { installShellMenuCommands, installSpaLinkInterceptor, navigate } from "@/bridge/router";
import { readRoundtablePreferences } from "@/bridge/roundtable-preferences";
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

  it("shares only the question by default and saves roundtable context exclusively on this device", async () => {
    const api = mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=cli");
    const page = render(<SettingsPage />);
    expect(screen.getByRole("radio", { name: "仅本次提问" })).toBeChecked();
    expect(readRoundtablePreferences()).toEqual({ scope: "question", background: "" });
    await user.click(screen.getByRole("radio", { name: "自定义背景" }));
    const save = screen.getByRole("button", { name: "保存共享偏好" });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText("要共享的背景"), "只分析图二");
    expect(readRoundtablePreferences().scope).toBe("question");
    await user.click(save);
    expect(readRoundtablePreferences()).toEqual({ scope: "custom", background: "只分析图二" });
    page.unmount();
    render(<SettingsPage />);
    expect(screen.getByLabelText("要共享的背景")).toHaveValue("只分析图二");
    await user.click(screen.getByRole("radio", { name: "当前对话摘要" }));
    await user.click(screen.getByRole("button", { name: "保存共享偏好" }));
    expect(readRoundtablePreferences()).toEqual({ scope: "summary", background: "" });
    expect(api.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("protects a roundtable draft if local storage is unavailable and discards it on request", async () => {
    mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=cli");
    render(<SettingsPage />);
    await user.click(screen.getByRole("radio", { name: "当前对话摘要" }));
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("Storage unavailable"); });
    await user.click(screen.getByRole("button", { name: "保存共享偏好" }));
    expect(screen.getByText("无法保存到本机。")).toBeVisible();
    expect(readRoundtablePreferences().scope).toBe("question");
    act(() => { navigate("/settings?section=about"); });
    await user.click(screen.getByRole("button", { name: /放弃.*离开/ }));
    await user.click(screen.getByRole("button", { name: "AI、CLI 与提示词" }));
    expect(screen.getByRole("radio", { name: "仅本次提问" })).toBeChecked();
  });

  it("ignores invalid stored context instead of sharing a stale background", () => {
    for (const raw of ["malformed", '{"scope":"all","background":"old"}', '{"scope":"custom","background":1}']) {
      vi.spyOn(localStorage, "getItem").mockReturnValueOnce(raw);
      expect(readRoundtablePreferences()).toEqual({ scope: "question", background: "" });
    }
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

  it("keeps collaboration drafts on cancelled Back, then retries the original history entry", async () => {
    mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=about");
    const stop = installSpaLinkInterceptor();
    try {
      navigate("/settings?section=cli");
      render(<SettingsPage />);
      const timeout = screen.getByLabelText("单次超时（秒）");
      await waitFor(() => expect(timeout).toBeEnabled());
      fireEvent.change(timeout, { target: { value: "210" } });
      for (const discard of [false, true]) {
        window.history.back();
        const warning = await screen.findByRole("dialog", { name: /未保存/ });
        await waitFor(() => expect(location.search).toBe("?section=cli"));
        await user.click(within(warning).getByRole("button", { name: discard ? /放弃.*离开/ : "继续编辑" }));
        if (!discard) expect(timeout).toHaveValue(210);
      }
      await waitFor(() => expect(location.search).toBe("?section=about"));
      window.history.forward();
      await waitFor(() => expect(location.search).toBe("?section=cli"));
      expect(await screen.findByLabelText("单次超时（秒）")).toHaveValue(180);
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally { stop(); }
  });

  it("guards direct, prompt and native settings exits without losing their project scope", async () => {
    mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=cli&project=proj%2F1");
    const stop = installSpaLinkInterceptor();
    const stopMenu = installShellMenuCommands();
    try {
      render(<SettingsPage />);
      const timeout = screen.getByLabelText("单次超时（秒）");
      await waitFor(() => expect(timeout).toBeEnabled());
      fireEvent.change(timeout, { target: { value: "210" } });
      for (const name of ["返回", "打开提示词管理"]) {
        await user.click(screen.getByRole("link", { name }));
        expect(location.pathname).toBe("/settings");
        expect(screen.getByRole("dialog", { name: /未保存/ })).toBeVisible();
        await user.keyboard("{Escape}");
        expect(timeout).toHaveValue(210);
      }
      act(() => window.SciStationNav?.command?.("calendar"));
      expect(location.search).toBe("?section=cli&project=proj%2F1");
      await user.click(screen.getByRole("button", { name: "继续编辑" }));
      expect(timeout).toHaveValue(210);
      act(() => window.SciStationNav?.command?.("plugins"));
      expect(location.search).toBe("?section=cli&project=proj%2F1");
      await user.click(screen.getByRole("button", { name: /放弃.*离开/ }));
      expect(location.search).toBe("?section=extensions&project=proj%2F1");
    } finally { stopMenu(); stop(); }
  });

  it.each([true, false])("waits for collaboration writes before retrying navigation (success=%s)", async succeeds => {
    const api = mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=cli");
    render(<SettingsPage />);
    const input = screen.getByLabelText("单次超时（秒）");
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: "270" } });
    const normal = api.getMockImplementation()!;
    let finish!: () => void;
    api.mockImplementationOnce((url, init) => new Promise(resolve => {
      finish = () => resolve(succeeds ? normal(url, init) : Response.json({ error: "fixture failure" }, { status: 409 }));
    }));
    await user.click(screen.getByRole("button", { name: "保存设置" }));
    act(() => { navigate("/settings?section=about"); });
    expect(location.search).toBe("?section=cli");
    expect(screen.queryByRole("button", { name: /放弃.*离开/ })).toBeNull();
    await act(async () => finish());
    if (succeeds) {
      await waitFor(() => expect(location.search).toBe("?section=about"));
      expect(screen.queryByRole("dialog")).toBeNull();
    } else {
      await user.click(await screen.findByRole("button", { name: "继续编辑" }));
      expect(input).toHaveValue(270);
      expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
    }
  });

  it("keeps a visible, guarded bridge draft when collapsed and restores native focus styling", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    const api = mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=models");
    render(<SettingsPage />);
    const port = await screen.findByRole("spinbutton", { name: "Magpie 端口" });
    fireEvent.change(port, { target: { value: "4567" } });
    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(screen.getByText("未保存")).toBeVisible();
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    await user.click(screen.getByRole("button", { name: "通用" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Magpie");
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    await user.click(screen.getByRole("button", { name: "展开配置" }));
    const restored = screen.getByRole("spinbutton", { name: "Magpie 端口" });
    expect(restored).toHaveValue(4567);
    expect(restored).not.toHaveClass("outline-none");
    act(() => { navigate("/settings?section=about"); });
    await user.click(screen.getByRole("button", { name: /放弃.*离开/ }));
    expect(location.search).toBe("?section=about");
    expect(api.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  });

  it("guards provider Escape separately from the bridge, including pending key-only drafts", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    const api = mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=models");
    render(<SettingsPage />);
    const port = await screen.findByRole("spinbutton", { name: "Magpie 端口" });
    fireEvent.change(port, { target: { value: "4567" } });
    await user.click(screen.getByRole("button", { name: "添加服务商" }));
    const key = screen.getByPlaceholderText(/粘贴 API Key/);
    await user.type(key, "test-fixture");
    await user.keyboard("{Escape}");
    const warning = await screen.findByRole("dialog", { name: /未保存/ });
    expect(warning).not.toHaveTextContent("test-fixture");
    expect(warning).not.toHaveTextContent("Magpie");
    await user.click(within(warning).getByRole("button", { name: "继续编辑" }));
    expect(key).toHaveValue("test-fixture");
    await user.click(screen.getAllByRole("button", { name: "关闭" })[0]);
    await user.click(screen.getByRole("button", { name: /放弃.*关闭/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(port).toHaveValue(4567);
    expect(screen.getByText("未保存")).toBeVisible();
    expect(api.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("never carries a pending key across provider presets and requires a desktop session to write", async () => {
    const api = mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=models");
    render(<SettingsPage />);
    await user.click(await screen.findByRole("button", { name: /单独添加模型/ }));
    const key = screen.getByPlaceholderText(/粘贴 API Key/);
    await user.type(key, "test-fixture");
    const deepseek = screen.getByRole("button", { name: "DeepSeek" });
    await user.click(deepseek);
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(key).toHaveValue("test-fixture");
    await user.click(deepseek);
    await user.click(screen.getByRole("button", { name: /放弃.*切换/ }));
    expect(screen.getByLabelText("显示名称")).toHaveValue("DeepSeek");
    expect(screen.getByPlaceholderText(/粘贴 API Key/)).toHaveValue("");
    expect(screen.getByRole("button", { name: "保存服务商" })).toBeDisabled();
    expect(api.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("keeps a failed key write editable and retries the slot without duplicating the saved profile", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    const api = mockSettingsFetch();
    const normal = api.getMockImplementation()!;
    const writes: string[] = [];
    let failKey!: () => void;
    api.mockImplementation((url, init) => {
      if (init?.method === "POST") {
        const { action } = JSON.parse(String(init.body));
        writes.push(action);
        if (action === "set_slot" && writes.length === 2) {
          return new Promise(resolve => {
            failKey = () => resolve(Response.json({ error: "fixture failure" }, { status: 409 }));
          });
        }
      }
      return normal(url, init);
    });
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=models");
    render(<SettingsPage />);
    await user.click(await screen.findByRole("button", { name: "添加服务商" }));
    await user.type(screen.getByPlaceholderText(/粘贴 API Key/), "test-fixture");
    await user.click(screen.getByRole("button", { name: "保存服务商" }));
    await waitFor(() => expect(writes).toEqual(["save_config", "set_slot"]));
    act(() => { navigate("/settings?section=about"); });
    expect(screen.queryByRole("button", { name: /放弃.*离开/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "留在此页" }));
    await act(async () => failKey());
    expect(screen.getByPlaceholderText("输入 API 密钥…")).toHaveValue("test-fixture");
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    await user.click(screen.getByRole("button", { name: "保存密钥" }));
    await screen.findByText("API 密钥已安全保存至系统凭据库。");
    expect(writes).toEqual(["save_config", "set_slot", "set_slot"]);
    expect(location.search).toBe("?section=models");
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  });

  it("protects provider changes during navigation and stops prompting after a successful save", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    mockSettingsFetch();
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=models");
    render(<SettingsPage />);
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    const name = screen.getByLabelText("显示名称");
    fireEvent.change(name, { target: { value: "Updated provider" } });
    act(() => { navigate("/settings?section=about"); });
    expect(location.search).toBe("?section=models");
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(name).toHaveValue("Updated provider");
    await user.click(screen.getByRole("button", { name: "保存服务商" }));
    await screen.findByText("服务商配置已保存。");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => { navigate("/settings?section=about"); });
    expect(location.search).toBe("?section=about");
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
    fireEvent.change(screen.getByLabelText("显示名称"), { target: { value: "Uncommitted" } });
    fireEvent.change(screen.getByLabelText("API 地址"), { target: { value: "https://example.invalid/v1" } });
    const actions = () => fetchSpy.mock.calls
      .filter(([url, init]) => url === "/api/settings/provider-profiles?version=2" && init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)).action);
    await user.click(screen.getByRole("button", { name: action }));
    const confirmation = await screen.findByRole("dialog", { name: new RegExp(action) });
    expect(confirmation).toHaveTextContent("OpenAI");
    expect(confirmation).not.toHaveTextContent("Uncommitted");
    if (action === "清除") {
      expect(confirmation).toHaveTextContent("主密钥");
      expect(confirmation).not.toHaveTextContent("default");
    }
    expect(actions()).toEqual([]);
    await user.click(within(confirmation).getByRole("button", { name: "取消" }));
    expect(actions()).toEqual([]);
    await user.click(screen.getByRole("button", { name: action }));
    const reopened = await screen.findByRole("dialog", { name: new RegExp(action) });
    await user.click(within(reopened).getByRole("button", { name: new RegExp(action) }));
    await waitFor(() => expect(actions()).toEqual(writes));
    const clear = fetchSpy.mock.calls.find(([,init]) => init?.method === "POST" && JSON.parse(String(init.body)).action === "clear_slot");
    expect(JSON.parse(String(clear?.[1]?.body))).toMatchObject({ slot_id: "default", expected_base_url: "https://api.openai.com/v1", expected_revision: "fixture-revision" });
  });

  it.each([
    ["active route", "移除服务商", /路由.*literature/],
    ["new revision", "移除服务商", /配置已变更/],
    ["changed endpoint", "清除", /配置已变更/],
    ["unavailable second key", "移除服务商", /密钥状态已变化或不可用/],
  ] as const)("rechecks the saved provider before touching any credential (%s)", async (scenario, action, message) => {
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    const api = mockSettingsFetch();
    const normal = api.getMockImplementation()!;
    let reads = 0;
    api.mockImplementation(async (url, init) => {
      const response = await normal(url, init);
      if (url !== "/api/settings/provider-profiles?version=2" || init?.method === "POST") return response;
      const current = await response.json();
      const profile = current.profiles[0];
      reads++;
      if (scenario === "active route") {
        current.routes = [{ id: "literature", members: [profile.models[0].id] }];
      } else if (scenario === "unavailable second key") {
        profile.key_slots.push("backup");
        current.key_status.push({ profile_id: profile.id, slot_id: "backup", key_unavailable: true });
      } else if (reads > 1) {
        if (scenario === "new revision") current.revision = "new-revision";
        else profile.base_url = "https://new.invalid/v1";
      }
      return Response.json(current);
    });
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=models");
    render(<SettingsPage />);
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    await user.click(screen.getByRole("button", { name: action }));
    const confirmation = await screen.findByRole("dialog", { name: new RegExp(action) });
    await user.click(within(confirmation).getByRole("button", { name: new RegExp(action) }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(reads).toBe(2);
    expect(api.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(screen.getByRole("button", { name: "清除" })).toBeEnabled();
  });

  it("refreshes the vault after a partial removal and retries without clearing a key twice", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    const api = mockSettingsFetch();
    const normal = api.getMockImplementation()!;
    const writes: string[] = [];
    api.mockImplementation(async (url, init) => {
      if (url === "/api/settings/provider-profiles?version=2" && init?.method === "POST") {
        const { action } = JSON.parse(String(init.body));
        writes.push(action);
        if (action === "save_config" && writes.length === 2) return Response.json({ error: "Conflict" }, { status: 409 });
      }
      return normal(url, init);
    });
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/settings?section=models");
    render(<SettingsPage />);
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    async function remove() {
      await user.click(screen.getByRole("button", { name: "移除服务商" }));
      const confirmation = await screen.findByRole("dialog", { name: "移除服务商" });
      await user.click(within(confirmation).getByRole("button", { name: "移除服务商" }));
    }
    await remove();
    expect(await screen.findByRole("alert")).toHaveTextContent(/Conflict.*已刷新密钥状态/);
    expect(screen.queryByRole("button", { name: "清除" })).toBeNull();
    expect(screen.getByPlaceholderText("输入 API 密钥…")).toHaveValue("");
    await remove();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes).toEqual(["clear_slot", "save_config", "save_config"]);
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

  it("requests calendar access only from the explicit Settings action and separates reminder status", async () => {
    const user = userEvent.setup();
    const api = mockSettingsFetch();
    const current = api.getMockImplementation()!;
    api.mockImplementation(async (url, init) => {
      if (url === "/api/research/tools/schedule") return Response.json({items: [], remindersError:"提醒事项未授权"});
      return current(url,init);
    });
    window.history.replaceState({}, "", "/settings?section=storage#calendar");
    render(<SettingsPage />);
    const connect = screen.getByRole("button", { name:"连接 Apple 日历" });
    await waitFor(() => expect(connect).toBeEnabled());
    const requests = () => api.mock.calls.filter(([url])=>url==="/api/research/tools/schedule");
    expect(requests()).toHaveLength(0);
    await user.click(connect);
    expect(await screen.findByText(/日历 · 可用.*提醒事项未授权/)).toBeVisible();
    expect(requests()).toHaveLength(1);
    expect(JSON.parse(String(requests()[0][1]?.body))).toEqual({reference:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),prompt:true});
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
