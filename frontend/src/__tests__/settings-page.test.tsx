import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProfileFromPreset, type ProviderConfigV2 } from "@/bridge/provider-api";
import { SettingsPage } from "@/pages/settings/SettingsPage";

function mockSettingsFetch() {
  const profile = createProfileFromPreset("openai");
  let keyConfigured = true;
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
          revision: 1,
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
    await user.click(screen.getByRole("button", { name: "文献库设置" }));
    expect(window.location.search).toBe("?section=library");
    view.unmount();
    render(<SettingsPage />);
    expect(screen.getByRole("button", { name: "文献库设置" })).toHaveAttribute("aria-current", "page");
    await act(async () => window.history.back());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "通用与外观" })).toHaveAttribute("aria-current", "page")
    );
    await act(async () => window.history.forward());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "文献库设置" })).toHaveAttribute("aria-current", "page")
    );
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
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({
      action: "save_config",
      expected_revision: "fixture-revision",
      config: { external_magpie: { enabled: false, port: 4321 } },
    });
    await waitFor(() => expect(screen.queryByText("未保存")).not.toBeInTheDocument());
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
    await user.click(screen.getByRole("button", { name: "文献库设置" }));
    const warning = screen.getByRole("dialog");
    expect(window.location.search).toBe("?section=cli");
    await user.click(within(warning).getByRole("button", { name: /继续编辑|取消/ }));
    expect(timeout).toHaveValue(240);
    expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "文献库设置" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "放弃修改并离开" }));
    expect(window.location.search).toBe("?section=library");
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

    await user.click(screen.getByRole("button", { name: /晴蓝纸/ }));
    expect(document.documentElement.dataset.colorTheme).toBe("blue");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("晴蓝纸")
    );

    const serifSwitch = screen.getByRole("switch", { name: "启用衬线阅读字体" });
    await user.click(serifSwitch);
    expect(document.documentElement.dataset.readingFont).toBe("sans");

    // Verify new Library & Project settings categories exist and render without Warm Editorial copy.
    await user.click(screen.getByRole("button", { name: "文献库设置" }));
    expect(screen.getByText("文献库存储与解析")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "更改工作区数据文件夹 →" }));
    expect(window.location.search).toBe("?section=projects");
    expect(screen.getByText("工作区目录与项目模块")).toBeInTheDocument();
    expect(screen.getByText("项目任务与日程同步")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "关于" }));
    expect(screen.getByText(/测试工作区/)).toBeInTheDocument();
    expect(screen.getByText("桌面应用")).toBeInTheDocument();

    // Verify two-entry Models & Providers layout opens Add Provider dialog.
    await user.click(screen.getByRole("button", { name: "模型与服务商" }));
    expect(screen.getByRole("button", { name: /单独添加模型/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /链接 Magpie/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /单独添加模型/ }));
    expect(screen.getByRole("heading", { name: "单独添加模型服务商" })).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "关闭" })[0]);

    await user.click(screen.getByRole("button", { name: "通用与外观" }));

    // Interface language switcher lives inside Settings -> General & Appearance (not the topbar).
    await user.click(screen.getByRole("button", { name: "English" }));
    await waitFor(() => expect(document.documentElement.lang).toBe("en"));
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/research/interface",
      expect.objectContaining({ method: "PATCH" })
    );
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
