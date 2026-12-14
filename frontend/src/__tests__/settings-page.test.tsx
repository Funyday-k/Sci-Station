import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "@/pages/settings/SettingsPage";

function mockSettingsFetch() {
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
      return new Response(JSON.stringify({ root: "/tmp/ws", active: true }), {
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
  afterEach(() => {
    vi.restoreAllMocks();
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

    await user.click(screen.getByRole("button", { name: "项目管理设置" }));
    expect(screen.getByText("工作区目录与项目模块")).toBeInTheDocument();
    expect(screen.getByText("项目任务与日程同步")).toBeInTheDocument();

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
