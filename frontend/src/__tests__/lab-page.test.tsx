import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { LabPage } from "@/pages/lab/LabPage";
import { installShellMenuCommands, navigate } from "@/bridge/router";
import { ATTACHMENT_MARKER, PROGRESS_MARKER, cleanMessageText } from "@/bridge/lab-api";
import { latestQuestion, linkedTo, organizerContext, sharedBackground } from "@/pages/lab/linked-discussions";

async function chooseComposerMenuItem(user: ReturnType<typeof userEvent.setup>, name: string | RegExp) {
  await user.click(screen.getByRole("button", { name: "添加附件" }));
  const menu = await screen.findByRole("menu", { name: "添加附件" });
  await user.click(within(menu).getByRole("menuitem", { name }));
  await waitFor(() => expect(menu).not.toBeInTheDocument());
}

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

describe("Roundtable privacy", () => {
  const parent = {id: "p", project_id: "project", status: "ready", topic: "Research question", seats: [{seat: "a"}]};
  it("excludes source-only notes and legacy first-round excerpts from a bare slash command", () => {
    for (const note of ["private.txt [other]\nconfidential", "Discussing paper: private abstract",
      ATTACHMENT_MARKER.trimStart() + "private", PROGRESS_MARKER.trimStart() + "private"]) {
      const chat = {...parent, rounds: [{number: 1, note}]};
      expect(latestQuestion(chat)).toBe(parent.topic);
      expect(sharedBackground(chat)).toBe("");
    }
    const note = "New question" + ATTACHMENT_MARKER + "File content" + PROGRESS_MARKER + "Past discussion";
    expect(cleanMessageText(note)).toBe("New question");
    expect(latestQuestion({...parent, rounds: [{number: 1, note}]})).toBe("New question");
  });

  it("accepts only linked children in the same scope, with completed public statements", () => {
    const group = {id: "g", topic: "topic", conversation_mode: "roundtable", status: "ready",
      project_id: "project", parent_session_id: "p", rounds: [{number: 2, note: "private", turns: [
        {seat: "a", text: "Published", thinking: "private", status: "done"},
        {seat: "b", text: "private", status: "running"},
      ]}]};
    expect(linkedTo(group, parent)).toBe(true);
    expect(linkedTo({...group, parent_session_id: "other"}, parent)).toBe(false);
    expect(linkedTo({...group, project_id: ""}, parent)).toBe(false);
    expect(linkedTo({...group, project: "/archive", project_id: ""}, {...parent, project_id: ""})).toBe(false);
    const evidence = organizerContext([group], 1000);
    expect(evidence).toContain("Published");
    expect(evidence).toContain("turn-g-2-a");
    expect(evidence).not.toContain("private");
  });
});

describe("LabPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("acknowledges cross-project excerpts alongside files after reopening, without disclosing private text or paths", async () => {
    const room = {id: "qa", topic: "Compare", seats: ["one"], status: "ready",
      materials: [{id: "f", name: "/private/local.txt", added_round: 1}],
      rounds: [
        {number: 1, note: ATTACHMENT_MARKER + "Confidential [other]\\nPrivate snippet", material_ids: ["f"]},
        {number: 2, note: "Check again" + ATTACHMENT_MARKER + "Other private text", material_ids: []},
      ]};
    vi.spyOn(globalThis, "fetch").mockImplementation(async url =>
      Response.json(String(url) === "/api/studio/sessions/qa" ? room : []));
    window.history.replaceState({}, "", "/lab?session=qa");
    render(<LabPage />);
    expect(await screen.findByText("资料摘录 · local.txt")).toBeVisible();
    expect(screen.getByText("资料摘录")).toBeVisible();
    expect(screen.getByText("Check again")).toBeVisible();
    expect(document.body).not.toHaveTextContent(/private|Confidential|Selected sources/i);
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

  it("lets the native Settings command leave an untouched roundtable without configured models", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json([]));
    window.history.replaceState({}, "", "/lab");
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    const dispose = installShellMenuCommands();
    try {
      render(<LabPage />);
      act(() => { window.SciStationNav?.command?.("roundtable"); });
      expect(await screen.findByRole("button", { name: "确认并开始" })).toBeDisabled();
      expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
      act(() => { window.SciStationNav?.command?.("settings"); });
      expect(window.location.pathname).toBe("/settings");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      dispose();
      vi.unstubAllGlobals();
    }
  });

  it("protects roundtable edits until the topic, seats and discussion mode are back to their defaults", async () => {
    let deliver!: (response: Response) => void;
    const catalog = new Promise<Response>(resolve => { deliver = resolve; });
    vi.spyOn(globalThis, "fetch").mockImplementation(async url =>
      String(url) === "/api/studio/models" ? catalog : Response.json([]));
    window.history.replaceState({}, "", "/lab?tool=roundtable");
    const user = userEvent.setup();
    render(<LabPage />);
    const topic = await screen.findByLabelText("讨论议题");
    const canLeave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    await act(async () => deliver(Response.json({ models: [{ id: "a" }, { id: "b" }, { id: "c" }] })));
    expect(canLeave()).toBe(true);
    await user.click(screen.getByLabelText("减少模型"));
    expect(canLeave()).toBe(false);
    await user.click(screen.getByLabelText("增加模型"));
    expect(canLeave()).toBe(true);
    const mode = screen.getByRole("switch", { name: "持续讨论" });
    await user.click(mode);
    expect(canLeave()).toBe(false);
    await user.click(mode);
    expect(canLeave()).toBe(true);
    await user.type(topic, "Keep this question");
    act(() => { navigate("/research"); });
    expect(window.location.pathname).toBe("/lab");
    await user.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(topic).toHaveValue("Keep this question");
    await user.clear(topic);
    act(() => { navigate("/research"); });
    expect(window.location.pathname).toBe("/research");
  });

  it("displays a Reader paper and sends its title with the question in the selected project", async () => {
    const title = "Particle transport in the solar wind";
    const requests: Array<{ url: string; body: string }> = [];
    const room = { id: "s1", project_id: "p1", topic: "Which particles?", seats: ["m1"], status: "ready", rounds: [] };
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
    expect(new URLSearchParams(window.location.search).get("session")).toBe("s1");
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
    expect(screen.getByText("席位 1 · model-a")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "选择模型" })).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "圆桌追问" }), "继续讨论{Enter}");
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
      "/api/studio/sessions/group/run",
      expect.objectContaining({ body: JSON.stringify({ expected_round: 1, note: "继续讨论" }) })
    ));
  });

  it("loads model catalog, shows sidebar history, and creates + runs a new chat thread", async () => {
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

    expect(screen.getByRole("navigation", { name: "历史对话" })).toBeVisible();
    expect(screen.queryByRole("complementary", { name: "会话与讨论" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建对话" })).toBeVisible();
    expect(screen.queryByRole("switch", { name: "自动检索原文" })).not.toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "选择模型" })).toHaveTextContent("Claude Sonnet")
    );

    const input = screen.getByRole("textbox", { name: "向 AI 提问" });
    await user.type(input, "推导 OT-CFM 损失函数");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(screen.getByText(/思考与检索过程/)).toBeInTheDocument());
    expect(screen.getByText("Claude Sonnet", { selector: "strong" })).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith("/api/studio/sessions/sess-1/run", expect.anything());

    const more = screen.getByRole("button", { name: "添加附件" });
    await user.click(more);
    await waitFor(() => expect(more).toHaveAttribute("aria-expanded", "true"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(more).toHaveAttribute("aria-expanded", "false"));
    await waitFor(() => expect(more).toHaveFocus());
    await user.click(more);
    await waitFor(() => expect(more).toHaveAttribute("aria-expanded", "true"));
    await user.click(input);
    await waitFor(() => expect(more).toHaveAttribute("aria-expanded", "false"));

    // Invoke inline Roundtable tool card during conversation and verify the topic is carried over.
    await user.type(input, "/roundtable{Enter}");
    expect(screen.getByText("圆桌方案")).toBeInTheDocument();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/studio/roundtable-plan",
      expect.objectContaining({ body: expect.stringContaining("推导 OT-CFM 损失函数") })));
    expect(screen.getByRole("button", { name: "确认并开始" })).toBeDisabled();
  });
  it("plans before creating a pair and connects the organizer to published statements only", async () => {
    window.history.replaceState({}, "", "/lab");
    let finishOrganizer!: (value: Response) => void;
    const organizer = new Promise<Response>(resolve => { finishOrganizer = resolve; });
    const plan = { question: "讨论证据？", method: "交叉核查", expected_result: "判断可信度", roles: ["检查", "比较", "核对"] };
    const parent = { id: "host", topic: plan.question, seats: ["a"], status: "ready", rounds: [] };
    const group = { id: "rt", parent_session_id: "host", parent_round: 0, roundtable_plan: plan,
      topic: plan.question, seats: ["a", "b", "c"], status: "ready", rounds: [] };
    const running = { ...group, status: "running", continuous: {status: "active"}, rounds: [{ number: 1, turns: [
      { seat: "a", model_label: "Solar", status: "running" },
    ] }] };
    const finished = { ...group, continuous: { status: "completed" }, rounds: [
      { number: 1, phase: "synthesis", turns: [{ seat: "a", model_label: "Solar", status: "done",
        text: "已检查观测结果", thinking: "私有推理" }] },
    ] };
    let created = false;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === "/api/studio/models") return Response.json({ models: [{ id: "a", label: "Solar" }] });
      if (path === "/api/studio/roundtable-plan") return Response.json(plan);
      if (path === "/api/studio/sessions" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.conversation_mode === "single") return organizer;
        created = true;
        return Response.json(group);
      }
      if (path === "/api/studio/sessions") return Response.json(created ? [parent, running] : []);
      if (path === "/api/studio/sessions/rt/run") return Response.json(running);
      if (path === "/api/studio/sessions/rt") return Response.json(finished);
      if (path === "/api/studio/sessions/host/run") return Response.json(parent);
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<LabPage />);
    const composer = screen.getByRole("textbox", { name: "向 AI 提问" });
    await user.type(composer, "/");
    expect(screen.getByRole("option", { name: /\/discover/ })).toBeVisible();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: /\/discover/ })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowUp}{Enter}");
    await user.type(screen.getByLabelText("讨论议题"), "讨论证据{Enter}");
    expect(await screen.findByText("交叉核查")).toBeVisible();
    expect(fetchSpy.mock.calls.filter(([url, init]) => url === "/api/studio/sessions" && init?.method === "POST")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "确认并开始" }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/studio/sessions", expect.objectContaining({method:"POST"})));
    await user.type(composer, "草拟追问");
    await act(async () => finishOrganizer(Response.json(parent)));
    const panel = await screen.findByRole("complementary", { name: "圆桌" });
    expect(within(panel).getByRole("button", { name: "暂停讨论" })).toBeVisible();
    const sidebar = within(screen.getByRole("navigation", { name: "历史对话" }));
    expect(sidebar.getByRole("button", { name: /^对话 ·/ }).querySelector("svg")).toBeTruthy();
    expect(sidebar.getByRole("button", { name: /^圆桌 ·/ }).querySelector("svg")).toBeTruthy();
    expect(await within(panel).findByText("已检查观测结果", {}, { timeout: 3500 })).toBeVisible();
    expect(screen.getByText("讨论结果")).toBeVisible();
    const receipt = screen.getByRole("button", { name: "查看圆桌讨论" });
    expect(panel).not.toContainElement(receipt);
    expect(composer).toHaveValue("草拟追问");
    await user.clear(composer);
    expect(composer).toHaveValue("");
    expect(fetchSpy).toHaveBeenCalledWith("/api/studio/sessions/rt/run",
      expect.objectContaining({ body: expect.stringContaining('"expected_round":0') }));
    await user.click(within(panel).getByRole("button", { name: "收起圆桌" }));
    await user.type(composer, "现在进展如何？{Enter}");
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/studio/sessions/host/run",
      expect.objectContaining({ body: expect.stringContaining("已检查观测结果") })));
    const note = fetchSpy.mock.calls.find(([url]) => url === "/api/studio/sessions/host/run")![1]?.body;
    expect(note).not.toContain("私有推理");
    await user.click(receipt);
    const result = within(await screen.findByRole("complementary", { name: "圆桌" }));
    expect(result.getByText("已检查观测结果")).toBeVisible();
    expect(result.queryByLabelText("圆桌追问")).not.toBeInTheDocument();
  });

  it.each(["slash", "deeplink"])("discovers papers from %s and imports a result to the selected project", async entry => {
    const paper = { title: "Solar transport", arxiv: "2401.12345", authors: ["A. Sun"], abstract: "A solar wind model." };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (input === "/api/research/projects") return Response.json([{ id: "p", name: "Solar" }]);
      if (input === "/api/research/tools/discover") return Response.json(init?.method === "POST"
        ? { id: "run", items: [paper] } : { defaults: { categories: ["astro-ph.HE"] } });
      if (input === "/api/research/papers" && init?.method === "POST") return Response.json({ ...paper, id: "paper" });
      return Response.json([]);
    });
    window.history.replaceState({}, "", entry === "deeplink" ? "/lab?skill=discover&query=solar" : "/lab");
    const user = userEvent.setup();
    render(<LabPage />);
    if (entry === "slash") await user.type(screen.getByLabelText("向 AI 提问"), "/discover solar{Enter}");
    expect(await screen.findByText("Solar transport")).toBeVisible();
    expect(screen.getByLabelText("检索主题")).toHaveValue("solar");
    expect(screen.getByLabelText("arXiv 分类")).toHaveValue("astro-ph.HE");
    await user.selectOptions(screen.getByLabelText("目标项目"), "p");
    await user.click(screen.getByRole("button", { name: "加入文献库" }));
    expect(await screen.findByRole("link", { name: "在阅读器打开" })).toHaveAttribute("href", "/reader?paper=paper&project=p");
    expect(screen.getByRole("button", { name: "已加入" })).toBeDisabled();
    expect(fetchSpy).toHaveBeenCalledWith("/api/research/papers", expect.objectContaining({
      method: "POST", body: expect.stringContaining('"project_ids":["p"]'),
    }));
  });

  it("selects scoped notes and another project's document, removes a chip and sends the selected evidence", async () => {
    const calls = new Map<string, Record<string, unknown>>();
    const room = { id: "chat", project_id: "p", topic: "问题", seats: ["a"], status: "ready" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.body) calls.set(url, JSON.parse(String(init.body)));
      if (url === "/api/research/projects") return Response.json([{ id: "p", name: "太阳" }, { id: "q", name: "地球" }]);
      if (url === "/api/studio/models") return Response.json({ models: [{ id: "a" }] });
      if (url === "/api/research/papers?project=p") return Response.json([{ id: "paper", title: "移除测试" }]);
      if (url === "/api/research/projects/p/notes") return Response.json([{ id: "n1", title: "观测笔记" }]);
      if (url === "/api/research/projects/q/files") return Response.json(["analysis.md"]);
      if (url === "/api/research/projects/q/files?path=analysis.md") return Response.json({ text: "Energy scale 50 GeV" });
      if (url.endsWith("/sources/preview")) return Response.json({ text: "观测数据", hash: "hash", offset: 0 });
      if (url.endsWith("/sources/prepare")) return Response.json([{ id: "material1" }]);
      if (url.startsWith("/api/studio/sessions") && init?.method === "POST") return Response.json(room);
      return Response.json([]);
    });
    window.history.replaceState({}, "", "/lab?project=p");
    const user = userEvent.setup();
    render(<LabPage />);
    await chooseComposerMenuItem(user, "从项目中选择");
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByLabelText("移除测试"));
    await user.click(dialog.getByRole("button", { name: "笔记" }));
    await user.click(await dialog.findByLabelText("观测笔记"));
    await user.selectOptions(dialog.getByLabelText("项目"), "q");
    await user.click(dialog.getByRole("button", { name: "项目文档" }));
    await user.click(await dialog.findByLabelText("analysis.md"));
    await user.click(dialog.getByRole("button", { name: "确认添加" }));
    await user.click(screen.getByRole("button", { name: "移除 移除测试" }));
    expect(screen.getByRole("button", { name: "移除 观测笔记" })).toBeVisible();
    await user.type(screen.getByLabelText("向 AI 提问"), "问题{Enter}");
    await waitFor(() => expect(calls.get("/api/studio/sessions/chat/run")).toMatchObject({
      expected_round: 0, note: expect.stringContaining("Energy scale 50 GeV"), material_ids: ["material1"],
    }));
    expect(calls.get("/api/research/lab/sources/prepare")).toMatchObject({
      projectId: "p", citations: [{ id: "n1", kind: "note", hash: "hash", quote: "观测数据", offset: 0 }],
    });
    expect(screen.queryByRole("button", { name: "移除 观测笔记" })).not.toBeInTheDocument();
  });
  it("searches mixed history and opens groups beside the selected single-chat transcript", async () => {
    const single = { id: "direct", topic: "单人会话", status: "ready", seats: ["a"], rounds: [
      { number: 1, turns: [{ seat: "a", status: "done", text: "原对话消息" }] },
    ] };
    const multi = { id: "multi", topic: "联合分析", status: "running", seats: ["a", "b"], rounds: [
      { number: 1, turns: [{ seat: "a", status: "running", model_label: "Solar" }] },
    ], events: [{ type: "read", seat: "a", round: 1, detail: "读取观测笔记" }] };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      if (input === "/api/studio/sessions") return Response.json({ sessions: [single, multi] });
      if (input === "/api/studio/sessions/direct") return Response.json(single);
      if (input === "/api/studio/sessions/multi") return Response.json(multi);
      if (input === "/api/studio/sessions/multi/cancel") return Response.json({ ...multi, status: "stopped" });
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<LabPage />);
    const history = () => screen.getByRole("navigation", { name: "历史对话" });
    await user.click(await within(history()).findByRole("button", { name: /单人会话/ }));
    expect(await screen.findByText("原对话消息")).toBeVisible();
    expect(within(history()).queryByRole("searchbox")).toBeNull();
    expect(screen.getByLabelText("工作区导航")).not.toContainElement(history());
    await user.click(screen.getByRole("button", { name: "搜索工作区" }));
    await user.type(screen.getByRole("combobox", { name: "命令面板" }), "联合");
    await user.click(await screen.findByRole("option", { name: /联合分析/ }));
    const room = within(await screen.findByRole("complementary", { name: "圆桌" }));
    expect(await room.findByText("席位 1 · Solar")).toBeVisible();
    await user.click(room.getByText("思考与检索过程"));
    expect(room.getByText("读取观测笔记")).toBeVisible();
    await user.click(room.getByRole("button", { name: "停止" }));
    expect(await room.findByText("已停止")).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledWith("/api/studio/sessions/multi/cancel", expect.objectContaining({ method: "POST" }));
    expect(screen.getByText("原对话消息")).toBeVisible();
  });

  it("keeps a global chat's draft and selected project paper after a failed send, then retries with its abstract", async () => {
    const paper = { id: "p1", title: "Paper from a project", abstract: "Measured neutrino spectrum", project_ids: ["p"] };
    const room = { id: "s", topic: "解释结果", seats: ["a"], status: "ready" };
    let fail = true;
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (input === "/api/research/projects") return Response.json([{ id: "p", name: "Solar" }]);
      if (input === "/api/research/papers?project=p") return Response.json([paper]);
      if (input === "/api/research/papers/p1") return Response.json(paper);
      if (input === "/api/studio/models") return Response.json({ models: [{ id: "a" }] });
      if (input === "/api/studio/sessions" && init?.method === "POST") return Response.json(room);
      if (input === "/api/studio/sessions/s/run") {
        calls.push(String(init?.body));
        if (fail) { fail = false; return Response.json({ error: "服务暂不可用" }, { status: 503 }); }
        return Response.json(room);
      }
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<LabPage />);
    await chooseComposerMenuItem(user, "从项目中选择");
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByLabelText(paper.title));
    await user.click(dialog.getByRole("button", { name: "确认添加" }));
    const composer = screen.getByLabelText("向 AI 提问");
    await user.type(composer, "解释结果{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("服务暂不可用");
    await waitFor(() => expect(composer).toHaveValue("解释结果"));
    expect(screen.getByRole("button", { name: "移除 " + paper.title })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(JSON.parse(calls[1]).note).toContain(paper.abstract);
    expect(screen.queryByRole("button", { name: "移除 " + paper.title })).not.toBeInTheDocument();
  });
});

describe("Lab conversation routing", () => {
  const projects = [{ id: "alpha", name: "项目甲" }, { id: "beta", name: "项目乙" }];
  const direct = { id: "direct", project_id: "beta", topic: "乙项目对话", status: "ready", seats: ["a"],
    rounds: [{ number: 1, turns: [{ seat: "a", status: "done", text: "乙项目历史消息" }] }] };
  const globalChat = { id: "global", topic: "全局会话", status: "ready", seats: ["a"],
    rounds: [{ number: 1, turns: [{ seat: "a", status: "done", text: "全局历史消息" }] }] };
  const roundtable = { id: "group", project_id: "alpha", topic: "甲项目圆桌", seats: ["a", "b"], status: "ready",
    rounds: [{ number: 1, turns: [{ seat: "b", status: "done", text: "甲项目讨论结果" }] }] };
  const source = { id: "paper", project_ids: ["beta"], title: "乙项目资料" };

  function mockLab(override?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const response = override?.(url, init);
      if (response) return response;
      if (url === "/api/research/projects") return Response.json(projects);
      if (url === "/api/research/papers?project=beta") return Response.json([source]);
      if (url === "/api/studio/models") return Response.json({ models: [] });
      const history = [direct, globalChat, roundtable];
      if (url === "/api/studio/sessions") return Response.json({ sessions: history });
      const session = history.find(item => url === "/api/studio/sessions/" + item.id);
      return Response.json(session ?? []);
    });
  }

  function expectScope(id: string) {
    const query = new URLSearchParams(window.location.search);
    expect(screen.getByLabelText("对话范围")).toHaveValue(id);
    expect(query.get("project")).toBe(id || null);
    if (id) expect(query.get("scope")).not.toBe("global");
    const project = document.querySelector<HTMLAnchorElement>('#shell-projects a[aria-current="page"]');
    if (id) expect(project).toHaveTextContent(projects.find(p => p.id === id)!.name);
    else {
      expect(project).toBeNull();
      expect(screen.getByRole("link", { name: "AI 助手" })).toHaveAttribute("aria-current", "page");
    }
    for (const name of ["设置", "前往配置模型 →"]) {
      const link = screen.getByRole<HTMLAnchorElement>("link", { name });
      expect(new URL(link.href).searchParams.get("project")).toBe(id || null);
    }
  }

  async function attachSource(user: ReturnType<typeof userEvent.setup>) {
    await chooseComposerMenuItem(user, "从项目中选择");
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByLabelText(source.title));
    await user.click(dialog.getByRole("button", { name: "确认添加" }));
  }

  const panel = () => within(screen.getByRole("navigation", { name: "历史对话" }));
  async function openFromHistory(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
    await user.click(await panel().findByRole("button", { name }));
  }

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("switches between same-name models by route before sending a private follow-up", async () => {
    window.history.replaceState({}, "", "/lab?project=beta&session=direct");
    const user = userEvent.setup();
    const cloud = "external-magpie/openrouter/openai/gpt-5.4";
    const local = "external-magpie/codex/gpt-5.4";
    const record = (model: string) => ({ ...direct, members: [{ id: "a", model, version: 4 }] });
    const calls = mockLab(url => {
      if (url === "/api/studio/models") return Response.json({ default_model: local, models: [
        { id: local, label: "GPT-5.4" }, { id: cloud, label: "GPT-5.4" },
      ] });
      if (url === "/api/studio/sessions/direct") return Response.json(record(cloud));
      if (url === "/api/studio/sessions/direct/members" || url === "/api/studio/sessions/direct/run") return Response.json(record(local));
    });
    render(<LabPage />);
    const select = screen.getByLabelText("选择模型");
    await waitFor(() => expect(select).toHaveAccessibleDescription(/GPT-5.4.*OpenRouter/));
    await user.click(select);
    await user.click(await screen.findByRole("button", { name: "GPT-5.4 Codex CLI" }));
    await waitFor(() => expect(select).toHaveAccessibleDescription(/GPT-5.4.*Codex CLI/));
    const bodyFor = (suffix: string) => calls.mock.calls.find(([url]) => String(url).endsWith(suffix))?.[1]?.body;
    expect(JSON.parse(String(bodyFor("/members")))).toEqual({
      seat_id: "a", model: local, expected_version: 4, effort: "auto",
    });
    expect(bodyFor("/run")).toBeUndefined();
    await user.type(screen.getByLabelText("向 AI 提问"), "私聊{Enter}");
    await waitFor(() => expect(bodyFor("/run")).toBeDefined());
    expect(JSON.parse(String(bodyFor("/run")))).toMatchObject({ note: "私聊", expected_model: local });
  });

  it("restores unsubmitted text by scope without carrying over a file or a project source", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?project=beta");
    mockLab();
    render(<LabPage />);
    const scope = screen.getByRole("combobox", { name: "对话范围" });
    const field = () => screen.getByLabelText("向 AI 提问");
    await user.type(field(), "项目乙草稿");
    await attachSource(user);
    await chooseComposerMenuItem(user, "上传外部文件");
    await user.upload(screen.getByLabelText("选择外部文件"), new File(["fixture"], "data.txt"));
    expect(screen.getByLabelText("移除 data.txt")).toBeVisible();
    await user.selectOptions(scope, "alpha");
    expect(field()).toHaveValue("");
    expect(screen.queryByLabelText("已添加的附件")).toBeNull();
    await user.type(field(), "项目甲草稿");
    await user.selectOptions(scope, "");
    expect(field()).toHaveValue("");
    await user.type(field(), "全局草稿");
    await user.selectOptions(scope, "beta");
    expect(field()).toHaveValue("项目乙草稿");
    expect(screen.queryByLabelText("已添加的附件")).toBeNull();
    await openFromHistory(user, /乙项目对话/);
    await screen.findByText("乙项目历史消息");
    expect(field()).toHaveValue("");
    await user.click(screen.getByRole("button", {name:"新建对话"}));
    expect(field()).toHaveValue("项目乙草稿");
    await user.selectOptions(scope, "alpha");
    expect(field()).toHaveValue("项目甲草稿");
    await user.selectOptions(scope, "");
    expect(field()).toHaveValue("全局草稿");
  });

  it("protects another scope's unsent question while the current submission is pending", async () => {
    const user = userEvent.setup();
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    window.history.replaceState({}, "", "/lab?project=alpha");
    const fetch = mockLab((url, init) => {
      if (url === "/api/studio/models") return Response.json({models:[{id:"a"}]});
      if (url === "/api/studio/sessions" && init?.method === "POST") return delayed;
    });
    render(<LabPage />);
    await user.type(screen.getByLabelText("向 AI 提问"), "保留的文字");
    await user.selectOptions(screen.getByLabelText("对话范围"), "beta");
    await user.type(screen.getByLabelText("向 AI 提问"), "准备发送{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/studio/sessions", expect.objectContaining({method:"POST"})));
    act(() => { navigate("/research"); });
    expect(window.location.pathname).toBe("/lab");
    await user.click(await screen.findByRole("button", {name:"继续编辑"}));
    await user.click(screen.getByRole("button", {name:"停止生成"}));
    await act(async () => finish(Response.json(direct)));
    await user.selectOptions(screen.getByLabelText("对话范围"), "alpha");
    expect(screen.getByLabelText("向 AI 提问")).toHaveValue("保留的文字");
  });

  it("does not overwrite a question typed while a conversation is loading", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    window.history.replaceState({}, "", "/lab?session=direct&project=beta");
    mockLab(url => url.endsWith("/direct") ? delayed : undefined);
    render(<LabPage />);
    const field = screen.getByLabelText("向 AI 提问");
    await userEvent.setup().type(field, "等待加载时输入的问题");
    await act(async () => { finish(Response.json(direct)); });
    await screen.findByText("乙项目历史消息");
    expect(field).toHaveValue("等待加载时输入的问题");
  });

  it("tracks the actual project across history, a new conversation and a global chat", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?ui=modern&project=alpha&keep=one&keep=two#anchor");
    const length = window.history.length;
    mockLab();
    render(<LabPage />);
    await openFromHistory(user, /乙项目对话/);
    await screen.findByText("乙项目历史消息");
    await waitFor(() => expectScope("beta"));
    expect(new URLSearchParams(window.location.search).get("session")).toBe("direct");
    await user.click(screen.getByRole("button", { name: "新建对话" }));
    expectScope("beta");
    expect(screen.getByLabelText("对话范围")).toBeEnabled();
    expect(new URLSearchParams(window.location.search).has("session")).toBe(false);
    await openFromHistory(user, /全局会话/);
    await screen.findByText("全局历史消息");
    await waitFor(() => expectScope(""));
    await user.click(screen.getByRole("button", { name: "新建对话" }));
    expectScope("");
    expect(new URLSearchParams(window.location.search).getAll("keep")).toEqual(["one", "two"]);
    expect(window.location.hash).toBe("#anchor");
    expect(window.history.length).toBe(length);
  });

  it.each(["session", "run"])("resolves a %s deep link before opening the scoped discovery card", async key => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/app/lab?" + key + "=direct&ui=modern&skill=discover&query=solar#round-1");
    const fetch = mockLab(url => url.startsWith("/api/research/tools/discover") ? Response.json({ items: [] }) : undefined);
    render(<LabPage />);
    await screen.findByText("乙项目历史消息");
    await waitFor(() => expectScope("beta"));
    expect(await screen.findByLabelText("检索主题")).toHaveValue("solar");
    expect(fetch).toHaveBeenCalledWith("/api/research/tools/discover?project=beta", expect.anything());
    expect(window.location.pathname).toBe("/app/lab");
    expect(window.location.hash).toBe("#round-1");
    expect(new URLSearchParams(window.location.search).has("skill")).toBe(false);
    await user.click(screen.getByRole("button", { name: "新建对话" }));
    expectScope("beta");
    expect(new URLSearchParams(window.location.search).has(key)).toBe(false);
  });

  it("fixes a stale scope on the same session without dropping edits or reloading its transcript", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?scope=global&session=direct&tool=roundtable");
    const fetch = mockLab();
    render(<LabPage />);
    await screen.findByText("乙项目历史消息");
    await waitFor(() => expectScope("beta"));
    expect(within(await screen.findByLabelText("圆桌讨论工具配置卡片")).getByText(direct.topic)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "收起圆桌配置卡片" }));
    await user.type(screen.getByLabelText("向 AI 提问"), "继续推导");
    act(() => { navigate("/lab?project=alpha&session=direct&extra=1"); });
    await waitFor(() => expectScope("beta"));
    expect(screen.getByLabelText("向 AI 提问")).toHaveValue("继续推导");
    expect(new URLSearchParams(window.location.search).get("extra")).toBe("1");
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/direct"))).toHaveLength(1);
  });

  it("navigates workspace search to a standalone roundtable in its own project", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?project=beta&session=direct");
    mockLab();
    render(<LabPage />);
    await screen.findByText("乙项目历史消息");
    await user.click(screen.getByRole("button", { name: "搜索工作区" }));
    await user.type(screen.getByRole("combobox", { name: "命令面板" }), "甲项目圆桌");
    await user.click(await screen.findByRole("option", {name: /甲项目圆桌/}));
    expect(await screen.findByText("甲项目讨论结果")).toBeVisible();
    expectScope("alpha");
    expect(new URLSearchParams(location.search).get("session")).toBe("group");
    expect(screen.queryByText("乙项目历史消息")).toBeNull();
  });

  it("keeps a side discussion separate and releases the direct chat's draft and attachments on SPA navigation", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?project=beta&session=direct");
    mockLab();
    render(<LabPage />);
    await screen.findByText("乙项目历史消息");
    await attachSource(user);
    await user.type(screen.getByLabelText("向 AI 提问"), "乙项目草稿");
    await openFromHistory(user, /甲项目圆桌/);
    expect(await screen.findByText("甲项目讨论结果")).toBeVisible();
    expect(screen.getByText("乙项目历史消息")).toBeVisible();
    expectScope("beta");
    expect(new URLSearchParams(window.location.search).get("session")).toBe("direct");
    expect(screen.getByRole("button", { name: "移除 乙项目资料" })).toBeVisible();
    expect(screen.getByLabelText("向 AI 提问")).toHaveValue("乙项目草稿");
    act(() => { navigate("/lab?session=global"); });
    await screen.findByText("全局历史消息");
    await waitFor(() => expectScope(""));
    expect(screen.queryByRole("button", { name: "移除 乙项目资料" })).toBeNull();
    expect(screen.getByLabelText("向 AI 提问")).toHaveValue("");
    act(() => { navigate("/lab?project=alpha"); });
    await waitFor(() => expectScope("alpha"));
    expect(screen.getByLabelText("对话范围")).toBeEnabled();
    expect(screen.queryByText("全局历史消息")).toBeNull();
  });

  it("does not let a late response replace a newer route, and a standalone roundtable uses its own project", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    const fetch = mockLab(url => url.endsWith("/direct") ? delayed : undefined);
    window.history.replaceState({}, "", "/lab?session=direct");
    render(<LabPage />);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/studio/sessions/direct", expect.anything()));
    act(() => { navigate("/lab?session=group&panel=roundtable&extra=1"); });
    await screen.findByText("甲项目讨论结果");
    await act(async () => { finish(Response.json(direct)); });
    expect(screen.queryByText("乙项目历史消息")).toBeNull();
    expect(screen.getByLabelText("圆桌追问")).toBeVisible();
    expectScope("alpha");
    expect(new URLSearchParams(window.location.search).get("extra")).toBe("1");
  });

  it("does not send a prior direct chat's attachment to the next route while preparing it", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    const fetch = mockLab((url, init) => {
      if (url === "/api/studio/models") return Response.json({ models: [{ id: "a" }] });
      if (url === "/api/research/papers/paper") return delayed;
      if (init?.method === "POST" && url.endsWith("/run")) return Response.json(direct);
    });
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?project=beta&session=direct");
    render(<LabPage />);
    await screen.findByText("乙项目历史消息");
    await attachSource(user);
    await user.type(screen.getByLabelText("向 AI 提问"), "追问{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/research/papers/paper", expect.anything()));
    act(() => { navigate("/lab?session=global"); });
    await screen.findByText("全局历史消息");
    await act(async () => { finish(Response.json(source)); });
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/run"))).toHaveLength(0);
    expect(screen.getByText("全局历史消息")).toBeVisible();
    expect(screen.getByLabelText("向 AI 提问")).toBeEnabled();
  });

  it.each([false, true])("stops attachment preparation and keeps the draft in an existing chat: %s", async existing => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    let prepares = 0;
    const fetch = mockLab((url, init) => {
      if (url === "/api/studio/models") return Response.json({ models: [{ id: "a" }] });
      if (url === "/api/research/papers/paper") return ++prepares === 1 ? delayed : Response.json(source);
      if (init?.method === "POST" && (url === "/api/studio/sessions" || url.endsWith("/run"))) return Response.json(direct);
    });
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?project=beta" + (existing ? "&session=direct" : ""));
    render(<LabPage />);
    if (existing) await screen.findByText("乙项目历史消息");
    await waitFor(() => expect(screen.getByLabelText("选择模型")).toHaveAccessibleDescription("a"));
    await attachSource(user);
    await user.type(screen.getByLabelText("向 AI 提问"), "保留原稿{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/research/papers/paper", expect.anything()));

    await user.click(screen.getByRole("button", { name: "停止生成" }));
    expect(screen.getByLabelText("向 AI 提问")).toHaveValue("保留原稿");
    expect(screen.getByRole("button", { name: "移除 乙项目资料" })).toBeVisible();
    await act(async () => { finish(Response.json(source)); });
    const writes = (suffix: string) => fetch.mock.calls.filter(([url, init]) =>
      init?.method === "POST" && String(url).endsWith(suffix));
    expect(writes("/run")).toHaveLength(0);
    expect(writes("/cancel")).toHaveLength(0);
    expect(writes("/api/studio/sessions")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(writes("/run")).toHaveLength(1));
    expect(prepares).toBe(2);
  });

  it.each(["delayed", "navigation", "lost", "early"])("stops exactly the submitted turn even with a %s run response", async mode => {
    let finish!: (value: Response) => void;
    let fail!: (error: Error) => void;
    let stops = 0;
    const delayed = new Promise<Response>((resolve, reject) => { finish = resolve; fail = reject; });
    const fetch = mockLab((url, init) => {
      if (url === "/api/studio/models") return Response.json({ models: [{ id: "a" }] });
      if (init?.method === "POST" && url.endsWith("/run")) return delayed;
      if (url.endsWith("/cancel") && ++stops === 1 && mode === "early") return Response.json({ error: "Not accepted yet" }, { status: 409 });
      if (init?.method === "POST" && url.endsWith("/cancel")) return Response.json({ ...direct, status: "stopped" });
    });
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?project=beta&session=direct");
    render(<LabPage />);
    await screen.findByText("乙项目历史消息");
    await user.type(screen.getByLabelText("向 AI 提问"), "追问{Enter}");
    const path = "/api/studio/sessions/direct";
    const request = expect.objectContaining({ method: "POST" });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(path + "/run", request));
    await user.click(screen.getByRole("button", { name: "停止生成" }));
    const sent = JSON.parse(String(fetch.mock.calls.find(([url]) => url === path + "/run")![1]?.body));
    expect(sent.expected_round).toBe(1);
    expect(sent.request_id).toMatch(/^[a-z0-9-]+$/);
    expect(stops).toBe(1);
    if (mode === "navigation" || mode === "early") {
      act(() => { navigate("/lab?session=global"); });
      await screen.findByText("全局历史消息");
    }
    await act(async () => {
      if (mode === "lost") fail(new Error("Lost 202"));
      else finish(Response.json({ ...direct, status: "running" }));
    });
    const cancellations = fetch.mock.calls.filter(([url]) => String(url).endsWith("/cancel"));
    expect(cancellations).toHaveLength(mode === "early" ? 2 : 1);
    for (const [url, init] of cancellations) {
      expect(url).toBe(path + "/cancel");
      expect(init?.keepalive).toBe(true);
      expect(JSON.parse(String(init?.body))).toEqual({ expected_round: 2, request_id: sent.request_id });
    }
    if (mode === "navigation" || mode === "early") expect(screen.getByText("全局历史消息")).toBeVisible();
    expect(screen.queryByRole("button", { name: "停止生成" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("向 AI 提问")).toHaveValue("");
  });

  it("forwards a reopened multiline question and uses it for a bare /roundtable without exposing legacy quotes", async () => {
    const note = "第一行\n第二行";
    const parent = { ...direct, rounds: [
      { number: 1, note: "legacy.txt [beta]\nPRIVATE", turns: [] },
      { number: 2, note, turns: [] },
      { number: 3, note: "paper [beta]\nPRIVATE", turns: [] },
    ] };
    const child = { ...roundtable, project_id: "beta", parent_session_id: direct.id, parent_round: 1,
      continuous: { status: "active" }, conversation_mode: "roundtable" };
    const fetch = mockLab(url => {
      if (url === "/api/studio/models") return Response.json({ models: [{ id: "a" }] });
      if (url.endsWith("/direct")) return Response.json(parent);
      if (url.endsWith("/group")) return Response.json(child);
      if (url === "/api/studio/sessions") return Response.json([parent, child]);
    });
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?project=beta&session=direct");
    render(<LabPage />);
    const question = await screen.findByText("第一行 第二行");
    expect(screen.queryByText(/PRIVATE/)).toBeNull();
    expect(await within(question.parentElement!).findByRole("button", { name: "带到圆桌" })).toBeVisible();
    await user.type(screen.getByLabelText("向 AI 提问"), "/roundtable{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/studio/roundtable-plan", expect.anything()));
    const plan = fetch.mock.calls.find(([url]) => url === "/api/studio/roundtable-plan")![1]!;
    expect(JSON.parse(String(plan.body)).topic).toBe(note);
    expect(String(plan.body)).not.toContain("PRIVATE");
  });

  it.each(["create", "run"])("ignores a late %s response after switching chats", async stage => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    const path = stage === "create" ? "/api/studio/sessions" : "/api/studio/sessions/direct/run";
    const fetch = mockLab((url, init) => {
      if (url === "/api/studio/models") return Response.json({ models: [{ id: "a" }] });
      if (init?.method === "POST" && url === path) return delayed;
    });
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/lab?project=beta" + (stage === "run" ? "&session=direct" : ""));
    render(<LabPage />);
    if (stage === "run") await screen.findByText("乙项目历史消息");
    await waitFor(() => expect(screen.getByLabelText("选择模型")).toHaveAccessibleDescription("a"));
    await user.type(screen.getByLabelText("向 AI 提问"), "乙项目追问{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(path, expect.objectContaining({ method: "POST" })));
    act(() => { navigate("/lab?session=global"); });
    await screen.findByText("全局历史消息");
    await user.type(screen.getByLabelText("向 AI 提问"), "全局草稿");
    await act(async () => { finish(Response.json(direct)); });
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/run"))).toHaveLength(stage === "run" ? 1 : 0);
    expect(screen.getByText("全局历史消息")).toBeVisible();
    expect(screen.getByLabelText("向 AI 提问")).toHaveValue("全局草稿");
    expect(new URLSearchParams(window.location.search).get("session")).toBe("global");
  });
});
