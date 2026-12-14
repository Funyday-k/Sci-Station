import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoundtableToolCard, buildPrefilledRoundtableProposal } from "@/components/ai/RoundtableToolCard";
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

describe("RoundtableToolCard", () => {
  it("keeps edits when models arrive and resets fields when a new proposal opens", async () => {
    const user = userEvent.setup();
    const props = {
      projects: [], locale: "en" as const, launching: false, onDismiss: vi.fn(), onLaunch: vi.fn(),
    };
    const proposal = buildPrefilledRoundtableProposal({ locale: "en", models: [] });
    const models = [{ id: "a", label: "A" }, { id: "b", label: "B" }];
    const { rerender } = render(<RoundtableToolCard {...props} proposal={proposal} models={[]} />);
    expect(screen.queryByText("AI Pre-filled")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Discussion topic"), "My edits");
    rerender(<RoundtableToolCard {...props} proposal={proposal} models={models} />);
    expect(screen.getByLabelText("Discussion topic")).toHaveValue("My edits");
    expect(screen.getAllByRole("combobox", { name: /Model for/ }).map((el) =>
      (el as HTMLSelectElement).value)).toEqual(["a", "b", "a"]);
    const suggested = buildPrefilledRoundtableProposal({
      contextTopic: "Review the results", models, locale: "en", prefilledByAI: true,
    });
    rerender(<RoundtableToolCard {...props} proposal={suggested} models={models} />);
    expect(screen.getByLabelText("Discussion topic")).toHaveValue("Review the results");
    expect(screen.getByText("AI Pre-filled")).toBeVisible();
  });
});

describe("LabPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("consumes the roundtable deep link once and keeps unrelated URL parameters", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json([]));
    window.history.replaceState({}, "", "/lab?ui=modern&project=p1&tool=roundtable");
    const historyLength = window.history.length;
    const user = userEvent.setup();
    render(<LabPage />);

    await user.click(await screen.findByRole("button", { name: "收起圆桌配置卡片" }));
    await user.type(screen.getByRole("textbox", { name: "向 AI 提问" }), "new question");
    expect(screen.queryByLabelText("讨论议题")).not.toBeInTheDocument();
    const query = new URLSearchParams(window.location.search);
    expect(query.has("tool")).toBe(false);
    expect(query.get("ui")).toBe("modern");
    expect(query.get("project")).toBe("p1");
    expect(window.history.length).toBe(historyLength);
  });

  it("displays a Reader paper and sends its title with the question in the selected project", async () => {
    const title = "Particle transport in the solar wind";
    const requests: Array<{ url: string; body: string }> = [];
    const room = { id: "s1", topic: "Which particles?", seats: ["m1"], status: "ready", rounds: [] };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/research/papers/paper-1") return Response.json({ id: "paper-1", title });
      if (url === "/api/research/projects") return Response.json([{ id: "p1", name: "太阳风" }]);
      if (url === "/api/studio/models") return Response.json({ models: [{ id: "model-a" }] });
      if (init?.method === "POST") {
        requests.push({ url, body: String(init.body) });
        return Response.json(room);
      }
      return Response.json({ sessions: [] });
    });
    window.history.replaceState({}, "", "/lab?paper=paper-1&project=p1");
    const user = userEvent.setup();
    render(<LabPage />);

    expect(await screen.findByText(new RegExp(title))).toBeVisible();
    const scope = screen.getByRole("combobox", { name: "对话范围" });
    await user.selectOptions(scope, "");
    expect(new URLSearchParams(window.location.search).has("project")).toBe(false);
    await user.selectOptions(scope, "p1");
    expect(new URLSearchParams(window.location.search).get("project")).toBe("p1");
    await user.type(screen.getByRole("textbox", { name: "向 AI 提问" }), "Which particles?{Enter}");
    await waitFor(() => expect(requests.map(({ url }) => url)).toContain("/api/studio/sessions/s1/run"));
    expect(JSON.parse(requests[0].body)).toMatchObject({ projectId: "p1" });
    expect(requests.some(({ body }) => body.includes(title))).toBe(true);
    expect(requests.some(({ body }) => body.includes("Which particles?"))).toBe(true);
    expect(JSON.parse(requests[1].body)).toMatchObject({ expected_round: 0 });
    await user.click(screen.getByRole("button", { name: "移除伴读文献" }));
    expect(new URLSearchParams(window.location.search).has("paper")).toBe(false);
    expect(screen.queryByText(new RegExp(title))).not.toBeInTheDocument();
  });

  it("sends to an existing group with an empty model catalog and localizes session and turn statuses", async () => {
    const summary = {
      id: "group", topic: "群聊测试", status: "ready", seats: ["m1", "m2"],
      members: [{ id: "m1", model: "model-a" }, { id: "m2", model: "model-b" }],
    };
    const room = {
      ...summary,
      rounds: [{ number: 1, turns: [{ seat: "m1", status: "failed", error: "example" }] }],
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/studio/sessions") return Response.json({ sessions: [summary] });
      if (url.startsWith("/api/studio/sessions/group")) return Response.json(room);
      if (url === "/api/studio/models") return Response.json({ models: [] });
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<LabPage />);
    await user.click(await screen.findByRole("button", { name: /群聊测试.*就绪/ }));
    expect(await screen.findByText(/失败/, { selector: "span" })).toBeVisible();
    expect(screen.getByText(/2\s*AI\s*席位参与回复/)).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "选择模型" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "向 AI 提问" }), "继续讨论{Enter}");
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
      "/api/studio/sessions/group/run",
      expect.objectContaining({ body: JSON.stringify({ expected_round: 1, note: "继续讨论" }) })
    ));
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
    expect(screen.getByRole("button", { name: "新建对话" })).toBeVisible();
    expect(screen.queryByRole("switch", { name: "自动检索原文" })).not.toBeInTheDocument();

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

    // Invoke inline Roundtable tool card during conversation and verify the topic is carried over.
    await user.click(screen.getByRole("button", { name: "圆桌讨论" }));
    expect(screen.getByText("AI 工具 · 圆桌群聊配置")).toBeInTheDocument();
    expect(screen.queryByText("AI 已预填")).not.toBeInTheDocument();
    expect(screen.getByLabelText("讨论议题")).toHaveValue("推导 OT-CFM 损失函数");
    expect(screen.getByRole("button", { name: "启动圆桌群聊" })).toBeInTheDocument();
  });
});
