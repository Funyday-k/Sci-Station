import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { LabPage } from "@/pages/lab/LabPage";

describe("ScientificMarkdown", () => {
  it("renders KaTeX equations and strips unsafe XSS scripts via DOMPurify", () => {
    const { container } = render(
      <ScientificMarkdown content={'Formula $E = mc^2$ and <img src=x onerror="alert(1)"><script>window.__xss=1</script>'} />
    );

    expect(container.querySelector(".katex")).not.toBeNull();
    expect(container.querySelector("script")).toBeNull();
    const img = container.querySelector("img");
    expect(img?.getAttribute("onerror")).toBeNull();
  });
});

describe("LabPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads model catalog, opens collapsed history drawer, and creates + runs a new chat thread", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/research/projects") {
        return new Response(JSON.stringify([{ id: "proj-1", name: "扩散模型" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "/api/studio/models") {
        return new Response(
          JSON.stringify({ models: [{ id: "claude-sonnet", label: "Claude Sonnet" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "/api/studio/sessions" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "/api/studio/sessions" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "sess-1",
            topic: "推导 OT-CFM 损失函数",
            status: "ready",
            seats: [{ seat: "assistant", model: "claude-sonnet" }],
            rounds: [],
          }),
          { status: 201, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "/api/studio/sessions/sess-1/run" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "sess-1",
            topic: "推导 OT-CFM 损失函数",
            status: "done",
            seats: [{ seat: "assistant", model: "claude-sonnet" }],
            rounds: [
              {
                number: 1,
                turns: [
                  {
                    seat: "assistant",
                    model: "claude-sonnet",
                    model_label: "Claude Sonnet",
                    status: "done",
                    thinking: "检查最优传输直线轨迹假设",
                    text: "核心目标函数为 $$L = \\|v_\\theta(x_t, t) - (x_1 - x_0)\\|^2$$。",
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const user = userEvent.setup();
    render(<LabPage />);

    // History drawer starts collapsed by default per UI-DESIGN-SYSTEM.md.
    expect(screen.queryByRole("complementary", { name: "对话历史" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "对话管理" }));
    expect(screen.getByRole("complementary", { name: "对话历史" })).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "选择模型" })).toHaveValue("claude-sonnet")
    );

    const input = screen.getByRole("textbox", { name: "向 AI 提问" });
    await user.type(input, "推导 OT-CFM 损失函数");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(screen.getByText(/思考与检索过程/)).toBeInTheDocument());
    expect(screen.getByText("Claude Sonnet", { selector: "strong" })).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith("/api/studio/sessions/sess-1/run", expect.anything());

    // Invoke inline Roundtable tool card during conversation and verify AI pre-filled topic.
    await user.click(screen.getByRole("button", { name: "圆桌讨论" }));
    expect(screen.getByText("AI 工具 · 圆桌群聊配置")).toBeInTheDocument();
    expect(screen.getByLabelText("讨论议题")).toHaveValue("推导 OT-CFM 损失函数");
    expect(screen.getByRole("button", { name: "启动圆桌群聊" })).toBeInTheDocument();
  });
});
