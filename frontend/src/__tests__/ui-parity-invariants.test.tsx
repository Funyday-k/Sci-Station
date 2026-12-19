import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { useState, type ComponentProps } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import type { PromptAuthorInput, PromptChangeInput, PromptReview, PromptReviewDecision, PromptTemplate } from "@/bridge/prompts-api";
import { saveProviderConfig, type ProviderConfigV2 } from "@/bridge/provider-api";
import { navigate } from "@/bridge/router";
import { FloatingComposer, type ChatCommand } from "@/components/ai/FloatingComposer";
import { resolveCliLogoSrc } from "@/components/shared/CliLogo";
import { PromptsPage } from "@/pages/prompts/PromptsPage";
import { SettingsPage } from "@/pages/settings/SettingsPage";

function expectTrustedWrite(init: RequestInit | undefined) {
  expect(init).toMatchObject({
    method: "POST",
    credentials: "same-origin",
    referrerPolicy: "same-origin",
    cache: "no-store",
  });
  const headers = new Headers(init?.headers);
  expect(headers.get("X-Sci-Station")).toBe("1");
  expect(headers.get("Content-Type")).toBe("application/json");
}

const promptEndpoint = "/api/studio/prompt-settings";
const plannerTemplate: PromptTemplate = {
  id: "planner-fixture",
  surface: "planner",
  version: 1,
  digest: "planner-digest",
  title: "议程模板",
  description: "Fixture template description",
  system: "Summarize the evidence.",
  body: "Cite supplied sources.",
  enabled: true,
  active: true,
};

function promptReview(id: string, before: PromptTemplate | null, after: PromptTemplate | null): PromptReview {
  return {
    id,
    surface: "planner",
    source: "工作区设置",
    rationale: "应用此模板草稿。",
    changes: [{ before, after }],
  };
}

function mockPromptFetch(handlers: Record<string, (init?: RequestInit) => Response>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const handler = handlers[String(input)];
    if (handler) return handler(init);
    if (input === "/api/research/interface") return Response.json({ language: "zh-Hans" });
    return Response.json({});
  });
}

type ComposerActions = Pick<ComponentProps<typeof FloatingComposer>, "onAttach" | "onCommand">;

function ComposerFixture({ locale, onAttach, onCommand }: ComposerActions & { locale: "zh-CN" | "en" }) {
  const [value, setValue] = useState("");
  const [model, setModel] = useState("codex");
  return <FloatingComposer
    value={value}
    onChange={setValue}
    models={[{ id: "codex", label: "Codex" }, { id: "claude", label: "Claude" }]}
    selectedModel={model}
    onSelectModel={setModel}
    onAttach={onAttach}
    onCommand={(command, fromSlash) => {
      onCommand(command, fromSlash);
      if (fromSlash) setValue("");
    }}
    onSubmit={() => {}}
    onCancel={() => {}}
    attachments={[]}
    onRemove={() => {}}
    running={false}
    disabled={false}
    locale={locale}
  />;
}

function callsRawFetch(node: ts.Node): boolean {
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (ts.isIdentifier(callee) && callee.text === "fetch") return true;
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === "fetch") return true;
    if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)
      && callee.argumentExpression.text === "fetch") return true;
  }
  return ts.forEachChild(node, child => callsRawFetch(child) || undefined) === true;
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
  vi.unstubAllGlobals();
});

describe("Issue #125 classic parity invariants", () => {
  it.each([
    {
      locale: "zh-CN",
      plus: "添加附件",
      model: "选择模型",
      send: "发送消息",
      ask: "向 AI 提问",
      attach: "从项目中选择",
      upload: "上传外部文件",
      discover: "发现论文",
      roundtable: "圆桌讨论",
      autocomplete: "聊天命令",
    },
    {
      locale: "en",
      plus: "Add attachments",
      model: "Select model",
      send: "Send message",
      ask: "Ask AI",
      attach: "Choose from a project",
      upload: "Upload external files",
      discover: "Discover papers",
      roundtable: "Start roundtable",
      autocomplete: "Chat commands",
    },
  ] as const)("INV-04 keeps composer actions inside the two-control toolbar in $locale", async labels => {
    const user = userEvent.setup();
    const onAttach = vi.fn();
    const onCommand = vi.fn<(command: ChatCommand, fromSlash: boolean) => void>();
    render(<ComposerFixture locale={labels.locale} onAttach={onAttach} onCommand={onCommand} />);

    const send = screen.getByRole("button", { name: labels.send });
    const toolbarElement = send.parentElement!;
    const toolbar = within(toolbarElement);
    const add = toolbar.getByRole("button", { name: labels.plus });
    expect(add).toHaveAttribute("aria-haspopup", "menu");
    expect(add).toHaveAttribute("aria-expanded", "false");
    const model = toolbar.getByRole("combobox", { name: labels.model });
    expect(Array.from(toolbarElement.querySelectorAll("button, select, a[href], input, [tabindex]"))
      .filter(element => element.getAttribute("aria-hidden") !== "true"))
      .toEqual([add, model, send]);
    for (const name of [labels.attach, labels.upload, labels.discover, labels.roundtable]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    await user.click(model);
    await user.click(await screen.findByRole("button", { name: "Claude" }));
    expect(model).toHaveTextContent("Claude");

    await user.click(add);
    const menu = await screen.findByRole("menu", { name: labels.plus });
    expect(add).toHaveAttribute("aria-expanded", "true");
    expect(within(menu).getAllByRole("menuitem").map(entry => entry.textContent)).toEqual([labels.upload, labels.attach]);
    await user.click(within(menu).getByRole("menuitem", { name: labels.attach }));
    expect(onAttach).toHaveBeenCalledWith("project");
    expect(onCommand).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    await user.click(add);
    const actions = within(await screen.findByRole("menu", { name: labels.plus }));
    await user.click(actions.getByRole("menuitem", { name: labels.upload }));
    expect(onAttach).toHaveBeenLastCalledWith("external");
    expect(onCommand).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    const input = screen.getByRole("textbox", { name: labels.ask });
    await user.type(input, "/");
    const autocomplete = within(screen.getByRole("listbox", { name: labels.autocomplete }));
    expect(autocomplete.getAllByRole("option")).toHaveLength(2);
    expect(autocomplete.getByRole("option", { name: /\/discover/ })).toBeVisible();
    expect(autocomplete.getByRole("option", { name: /\/roundtable/ })).toBeVisible();
    await user.type(input, "rou{Enter}");
    expect(onCommand).toHaveBeenLastCalledWith("roundtable", true);
    expect(onCommand).toHaveBeenCalledTimes(1);
    await user.type(input, "/discover{Enter}");
    expect(onCommand).toHaveBeenLastCalledWith("discover", true);
    expect(input).toHaveValue("");
    expect(screen.queryByRole("listbox", { name: labels.autocomplete })).not.toBeInTheDocument();
  });

  it("INV-05 confines raw fetch calls to the trusted bridge client", () => {
    const sourceDir = dirname(dirname(fileURLToPath(import.meta.url)));
    const sources = readdirSync(sourceDir, { encoding: "utf8", recursive: true }).filter(
      name => /\.[jt]sx?$/.test(name) && name !== join("bridge", "api-client.ts"),
    );
    expect(sources).toContain(join("bridge", "provider-api.ts"));
    const offenders = sources.filter(name => {
      const source = readFileSync(join(sourceDir, name), "utf8");
      return callsRawFetch(ts.createSourceFile(name, source, ts.ScriptTarget.Latest));
    });
    expect(offenders).toEqual([]);
  });

  it("INV-05 saves provider config with both the trust and credential-session headers", async () => {
    const config: ProviderConfigV2 = {
      version: 2,
      profiles: [],
      routes: [],
      external_magpie: { enabled: true, port: 3425 },
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ ...config, revision: "revision-2", key_status: [] }),
    );

    await expect(saveProviderConfig("fixture-session", config, "revision-1")).resolves.toEqual({
      config,
      revision: "revision-2",
      slots: [],
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("/api/settings/provider-profiles?version=2");
    expectTrustedWrite(init);
    expect(new Headers(init?.headers).get("X-Sci-Station-Credential-Session")).toBe("fixture-session");
    expect(JSON.parse(String(init?.body))).toEqual({
      action: "save_config",
      config,
      expected_revision: "revision-1",
    });
  });

  it("INV-06 renders official marks for detected CLIs in Settings", async () => {
    const logos = {
      codex: "/static/codex-avatar.svg",
      cursor: "/static/cursor-avatar.svg",
      claude: "/static/cli-claude.svg",
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      switch (String(input)) {
        case "/api/studio/settings":
          return Response.json({
            appearance: "system",
            color_theme: "codex-gray",
            text_size: "standard",
            reading_font: "serif",
            timeout: 180,
            max_steps: 10,
            max_children: 1,
          });
        case "/api/studio/cli-health":
          return Response.json({
            clients: Object.keys(logos).map(name => ({
              id: name, name, installed: true, state: "ready", version: "1.0", path: `/fixture/bin/${name}`,
            })),
          });
        case "/api/research/interface":
          return Response.json({ language: "zh-Hans" });
        case "/api/research/projects":
          return Response.json([]);
        default:
          return Response.json({});
      }
    });
    window.history.replaceState({}, "", "/settings?section=cli");
    render(<SettingsPage />);

    const heading = await screen.findByRole("heading", { name: "已检测的 CLI 工具" });
    const card = heading.closest("section")!;
    for (const [name, src] of Object.entries(logos)) {
      const details = await within(card).findByText(new RegExp(`/fixture/bin/${name}$`));
      const row = details.parentElement?.parentElement;
      expect(row?.querySelector(`img[src="${src}"]`)).toBeVisible();
    }
  });

  it("INV-06 normalizes CLI and provider names and falls back for unknown CLIs", () => {
    expect(resolveCliLogoSrc("  Cursor Agent  ")).toBe("/static/cursor-avatar.svg");
    expect(resolveCliLogoSrc("Anthropic")).toBe("/static/cli-claude.svg");
    expect(resolveCliLogoSrc("fixture-unknown")).toBeNull();
  });

  it("INV-07 switches prompt purposes and reviews an edit before applying it", async () => {
    const templates = ([
      ["planner", "议程模板"],
      ["tool_loop", "讨论模板"],
      ["paper_summary", "精读模板"],
    ] as const).map(([surface, title]) => ({
      ...plannerTemplate,
      surface,
      id: `${surface}-fixture`,
      digest: `${surface}-digest`,
      title,
    }));
    const library = { schema_version: 1, revision: 4, templates };
    const endpoint = promptEndpoint;
    const before = templates[0];
    const title = "证据优先计划";
    const after = { ...before, title, version: 2, digest: "updated-digest" };
    const reviewId = "review-fixture";
    const updated = { ...library, revision: 5, templates: [after, ...templates.slice(1)] };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      switch (String(input)) {
        case endpoint:
          return Response.json(library);
        case endpoint + "/preview":
          return Response.json({
            id: reviewId,
            surface: before.surface,
            source: "工作区设置",
            rationale: "应用此模板草稿。",
            changes: [{ before, after }],
          });
        case endpoint + "/decision":
          return Response.json(updated);
        case "/api/research/interface":
          return Response.json({ language: "zh-Hans" });
        default:
          return Response.json({});
      }
    });

    window.history.replaceState({}, "", "/prompts");
    const user = userEvent.setup();
    render(<PromptsPage />);

    const name = "模板名称";
    const nameField = await screen.findByRole("textbox", { name });
    expect(nameField).toHaveValue(before.title);
    expect(fetchSpy).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: "GET" }));
    const tabNames = ["议程规划", "讨论与追问", "单席论文精读"];
    const tabs = tabNames.map(label => screen.getByRole("tab", { name: label }));
    expect(screen.getAllByRole("tab")).toEqual(tabs);
    for (const index of [1, 2, 0]) {
      await user.click(tabs[index]);
      expect(tabs[index]).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("textbox", { name })).toHaveValue(templates[index].title);
    }

    await user.clear(screen.getByRole("textbox", { name }));
    await user.type(screen.getByRole("textbox", { name }), title);
    await user.click(screen.getByRole("button", { name: "审核并保存" }));

    const review = await screen.findByRole("dialog");
    expect(review).toHaveTextContent(before.title);
    expect(review).toHaveTextContent(title);
    const mutations = () => fetchSpy.mock.calls.filter(([url]) =>
      url === endpoint + "/preview" || url === endpoint + "/decision",
    );
    expect(mutations().map(([url]) => url)).toEqual([endpoint + "/preview"]);
    const [, preview] = mutations()[0];
    expectTrustedWrite(preview);
    expect(JSON.parse(String(preview?.body))).toMatchObject({
      revision: library.revision,
      action: "edit",
      template: { id: before.id, surface: before.surface, title, body: before.body },
    });

    await user.click(within(review).getByRole("button", { name: "确认应用" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mutations().map(([url]) => url)).toEqual([endpoint + "/preview", endpoint + "/decision"]);
    const [, decision] = mutations()[1];
    expectTrustedWrite(decision);
    expect(JSON.parse(String(decision?.body))).toEqual({ id: reviewId, action: "apply" });
    await user.click(tabs[1]);
    await user.click(tabs[0]);
    expect(screen.getByRole("textbox", { name })).toHaveValue(title);
  });

  it("INV-07 opens prompt management from Settings and keeps the project on return", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture-session");
    window.history.replaceState({}, "", "/settings?section=cli&project=fixture&ui=modern");
    mockPromptFetch({
      [promptEndpoint]: () => Response.json({ schema_version: 1, revision: 0, templates: [] }),
      "/api/studio/settings": () => Response.json({
        timeout: 180, max_steps: 10, max_children: 1, tool_budget: { auto_read: true },
        appearance: "system", color_theme: "codex-gray", text_size: "standard", reading_font: "serif",
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("link", { name: /打开提示词管理/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "提示词管理" })).toBeVisible();
    expect(window.location.pathname).toBe("/prompts");
    expect(new URLSearchParams(window.location.search).get("project")).toBe("fixture");
    const categories = within(screen.getByRole("navigation", { name: "设置分类" }));
    expect(categories.getAllByRole("button")).toHaveLength(8);
    expect(categories.getByRole("button", { name: "AI、CLI 与提示词" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "返回" })).toHaveAttribute("href", "/research?project=fixture&ui=modern");
    await user.click(screen.getByRole("link", { name: "返回 AI 设置" }));
    expect(await screen.findByRole("heading", { level: 1, name: "AI、CLI 与提示词" })).toBeVisible();
    expect(window.location.pathname + window.location.search).toBe("/settings?section=cli&project=fixture&ui=modern");
  });

  it("INV-07 sends the co-writing interview and requires review before setting its draft as default", async () => {
    const plan = plannerTemplate;
    const library = { schema_version: 1, revision: 7, templates: [plan] };
    const opening = "帮我完善议程模板";
    const question = "这个议程要支持哪一种讨论？";
    const answer = "先比较证据，再规划复核。";
    const drafted = {
      title: "证据核对议程",
      description: "核对观点和证据",
      system: "Organize the evidence.",
      body: "Compare the evidence before planning follow-up checks.",
    };
    const updatedTemplate = { ...plan, ...drafted, version: 2, digest: "updated-digest" };
    const turns: PromptAuthorInput[] = [];
    const previews: PromptChangeInput[] = [];
    const decisions: PromptReviewDecision[] = [];
    mockPromptFetch({
      [promptEndpoint]: () => Response.json(library),
      "/api/research/modules?project=project-fixture": () => Response.json({ modules: [{ id: "ai-lab", effective: true }] }),
      "/api/studio/models": () => Response.json({
        default_model: "fixture-model",
        models: [{ id: "fixture-model", label: "Fixture model", efforts: ["high"] }],
      }),
      "/api/studio/model-favorites": init => Response.json({ model_ids: init?.method === "POST" ? ["fixture-model"] : [] }),
      [promptEndpoint + "/author"]: init => {
        expectTrustedWrite(init);
        turns.push(JSON.parse(String(init?.body)));
        return Response.json(turns.length === 1
          ? { message: question }
          : { message: "草稿可供审核。", draft: drafted });
      },
      [promptEndpoint + "/preview"]: init => {
        expectTrustedWrite(init);
        previews.push(JSON.parse(String(init?.body)));
        return Response.json(promptReview("author-review", plan, updatedTemplate));
      },
      [promptEndpoint + "/decision"]: init => {
        expectTrustedWrite(init);
        decisions.push(JSON.parse(String(init?.body)));
        return Response.json({ ...library, revision: 8, templates: [updatedTemplate] });
      },
    });
    window.history.replaceState({}, "", "/prompts?project=project-fixture");
    const user = userEvent.setup();
    render(<PromptsPage />);

    const start = screen.getByRole("button", { name: "由已链接 AI 协助组织生成" });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "已链接模型" })).toHaveTextContent("Fixture model"));
    await user.selectOptions(screen.getByRole("combobox", { name: "思考程度" }), "high");
    await user.click(screen.getByRole("combobox", {name:"已链接模型"}));
    const star = await screen.findByRole("button", {name:"收藏 Fixture model"});
    await user.click(star);
    await waitFor(() => expect(star).toHaveAttribute("aria-pressed","true"));
    await user.click(screen.getByRole("button", {name:"Fixture model"}));
    expect(screen.getByRole("combobox", {name:"思考程度"})).toHaveValue("high");
    expect(turns).toHaveLength(0);
    const input = screen.getByRole("textbox", { name: "发给 AI 的消息" });
    const send = () => screen.getByRole("button", { name: "发送" });
    await user.clear(input);
    await user.type(input, opening);
    await user.click(send());
    expect(await screen.findByText(question)).toBeVisible();
    expect(screen.queryByRole("button", { name: "审核并保存草稿" })).not.toBeInTheDocument();

    await user.type(input, answer);
    await user.click(send());
    await user.click(await screen.findByRole("button", { name: "审核并保存草稿" }));
    const dialog = await screen.findByRole("dialog", { name: "审核提示词修改" });
    expect(dialog).toHaveTextContent(drafted.body);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toEqual({
      revision: 7, surface: "planner", template_id: plan.id, project: "project-fixture",
      model: "fixture-model", effort: "high", language: "zh-Hans",
      turns: [
        { role: "user", text: opening },
        { role: "assistant", text: question },
        { role: "user", text: answer },
      ],
    });
    expect(previews).toEqual([{
      revision: 7, action: "edit",
      template: { ...drafted, id: plan.id, surface: "planner", active: true, enabled: true },
    }]);
    expect(decisions).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "确认应用" }));
    expect(await screen.findByRole("heading", { name: drafted.title })).toBeVisible();
    expect(decisions).toEqual([{ id: "author-review", action: "apply" }]);
    expect(screen.queryByRole("log", { name: "访谈记录" })).not.toBeInTheDocument();
  });

  it("INV-07 keeps manual editing available when a project's AI module is disabled", async () => {
    window.history.replaceState({}, "", "/prompts?project=offline");
    const requests = mockPromptFetch({
      [promptEndpoint]: () => Response.json({ schema_version: 1, revision: 1, templates: [plannerTemplate] }),
      "/api/research/modules?project=offline": () => Response.json({ modules: [{ id: "ai-lab", effective: false }] }),
    });
    const user = userEvent.setup();
    render(<PromptsPage />);
    await screen.findByRole("heading", { name: plannerTemplate.title });
    await user.click(screen.getByRole("button", { name: "由已链接 AI 协助组织生成" }));
    expect(await screen.findByText("此范围未启用 AI 对话。")).toBeVisible();
    expect(requests.mock.calls.map(([url]) => url)).not.toContain("/api/studio/models");
    expect(screen.getByRole("button", { name: "审核并保存" })).toBeEnabled();
    await user.type(screen.getByRole("textbox", { name: "模板名称" }), "草稿");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(navigate("/lab")).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/prompts");
    expect(screen.getByRole("textbox", { name: "模板名称" })).toHaveValue(plannerTemplate.title + "草稿");
  });

  it("INV-07 retains a manual draft after discarding a preview and rechecks the revision after a conflict", async () => {
    const plan = plannerTemplate;
    const library = { schema_version: 1, revision: 4, templates: [plan] };
    const title = "待保存的议程草稿";
    const external = { ...plan, title: "另处保存的模板", version: 2, digest: "external-digest" };
    const previews: PromptChangeInput[] = [];
    const decisions: PromptReviewDecision[] = [];
    let conflict = false;
    mockPromptFetch({
      [promptEndpoint]: () => Response.json(conflict ? { ...library, revision: 5, templates: [external] } : library),
      [promptEndpoint + "/preview"]: init => {
        expectTrustedWrite(init);
        previews.push(JSON.parse(String(init?.body)));
        return Response.json(promptReview("manual-review-" + previews.length, conflict ? external : plan,
          { ...plan, title, digest: "edited-digest", version: conflict ? 3 : 2 }));
      },
      [promptEndpoint + "/decision"]: init => {
        expectTrustedWrite(init);
        const decision = JSON.parse(String(init?.body)) as PromptReviewDecision;
        decisions.push(decision);
        if (decision.action === "discard") return Response.json(library);
        conflict = true;
        return Response.json({ error: "此预览已失效，请重新生成并核对" }, { status: 409 });
      },
    });

    window.history.replaceState({}, "", "/prompts");
    const user = userEvent.setup();
    render(<PromptsPage />);
    const name = screen.getByRole("textbox", { name: "模板名称" });
    await waitFor(() => expect(name).toHaveValue(plan.title));
    await user.clear(name);
    await user.type(name, title);
    const save = screen.getByRole("button", { name: "审核并保存" });
    const dialog = () => screen.findByRole("dialog", { name: "审核提示词修改" });

    await user.click(save);
    await user.click(within(await dialog()).getByRole("button", { name: "取消" }));
    expect(await screen.findByText("已取消修改。")).toBeVisible();
    expect(name).toHaveValue(title);
    expect(screen.getByRole("heading", { name: plan.title })).toBeVisible();
    expect(decisions).toEqual([{ id: "manual-review-1", action: "discard" }]);

    await user.click(save);
    await user.click(within(await dialog()).getByRole("button", { name: "确认应用" }));
    expect(await screen.findByText("提示词库已更新，请核对最新模板并重新预览。")).toBeVisible();
    expect(screen.getByRole("heading", { name: external.title })).toBeVisible();
    expect(name).toHaveValue(title);

    await user.click(save);
    expect(await dialog()).toHaveTextContent(external.title);
    expect(previews.map(({ revision, template }) => ({ revision, template }))).toEqual(
      [4, 4, 5].map(revision => ({
        revision,
        template: {
          id: plan.id, surface: plan.surface, title, description: plan.description,
          system: plan.system, body: plan.body, enabled: true, active: true,
        },
      })),
    );
  });

  it("INV-07 reviews copy, delete and restore with the current library revision", async () => {
    const plan = plannerTemplate;
    const copied = {
      ...plan, id: "copy-fixture", title: plan.title + "（副本）", digest: "copy-digest", active: false,
    };
    const inactive = { ...plan, active: false };
    let library = { schema_version: 1, revision: 4, templates: [plan] };
    let next = library;
    const previews: PromptChangeInput[] = [];
    const decisions: PromptReviewDecision[] = [];
    mockPromptFetch({
      [promptEndpoint]: () => Response.json(library),
      [promptEndpoint + "/preview"]: init => {
        expectTrustedWrite(init);
        const preview = JSON.parse(String(init?.body)) as PromptChangeInput;
        previews.push(preview);
        const revision = library.revision + 1;
        switch (preview.action) {
          case "edit":
            next = { ...library, revision, templates: [plan, copied] };
            return Response.json(promptReview("copy-review", null, copied));
          case "remove":
            next = { ...library, revision, templates: [plan] };
            return Response.json(promptReview("remove-review", copied, null));
          case "restore":
            next = { ...library, revision, templates: [inactive] };
            return Response.json(promptReview("restore-review", plan, inactive));
          default:
            throw new Error("Unexpected prompt preview fixture action");
        }
      },
      [promptEndpoint + "/decision"]: init => {
        expectTrustedWrite(init);
        decisions.push(JSON.parse(String(init?.body)));
        library = next;
        return Response.json(library);
      },
    });

    window.history.replaceState({}, "", "/prompts");
    const user = userEvent.setup();
    render(<PromptsPage />);
    expect(await screen.findByRole("heading", { name: plan.title })).toBeVisible();
    const name = screen.getByRole("textbox", { name: "模板名称" });
    async function reviewAndApply(action: string, expectedTitle: string) {
      await user.click(screen.getByRole("button", { name: action }));
      const dialog = await screen.findByRole("dialog", { name: "审核提示词修改" });
      expect(dialog).toHaveTextContent(expectedTitle);
      await user.click(within(dialog).getByRole("button", { name: "确认应用" }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
    }

    const remove = screen.getByRole("button", { name: "删除模板" });
    expect(remove).toBeDisabled();
    await reviewAndApply("复制为新模板", copied.title);
    expect(name).toHaveValue(copied.title);
    expect(remove).toBeEnabled();
    await reviewAndApply("删除模板", copied.title);
    expect(name).toHaveValue(plan.title);
    expect(remove).toBeDisabled();
    await reviewAndApply("恢复内置默认", plan.title);
    expect(screen.getByRole("heading", { name: "内置提示词" })).toBeVisible();
    expect(name).toHaveValue(plan.title);
    expect(screen.getByRole("button", { name: "恢复内置默认" })).toBeDisabled();

    expect(previews).toEqual([
      {
        revision: 4, action: "edit",
        template: {
          id: "", surface: "planner", title: copied.title, description: copied.description,
          system: copied.system, body: copied.body, enabled: true, active: false,
        },
      },
      { revision: 5, action: "remove", template: { id: copied.id, surface: "planner" } },
      { revision: 6, action: "restore", template: { surface: "planner" } },
    ]);
    expect(decisions).toEqual([
      { id: "copy-review", action: "apply" },
      { id: "remove-review", action: "apply" },
      { id: "restore-review", action: "apply" },
    ]);
  });
});
