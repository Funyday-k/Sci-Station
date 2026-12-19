import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workspaceModelFavorites } from "@/bridge/model-favorites";
import { ModelPicker } from "@/components/ai/ModelPicker";
import { modelPickerGroups, type ModelOption } from "@/components/ai/model-picker-options";

const cli = { id: "external-magpie/codex/gpt-5.4", label: "GPT-5.4", source: "codex" };
const gateway = { id: "external-magpie/openrouter/openai/gpt-5.4", label: "GPT-5.4", source: "openai" };
const codex = { id: "external-magpie/codex/gpt-5.4-codex", label: "GPT-5.4 Codex", source: "codex" };
const models: ModelOption[] = [
  { id: "external-magpie/openrouter/z-ai/glm-5", label: "GLM-5", source: "openrouter" },
  { id: "direct-claude", label: "Lab profile · Claude Sonnet 4.6", profile_id: "profile-1", source: "openai-compatible" },
  cli,
  gateway,
  codex,
  { id: "external-magpie/openrouter/google/gemini-3-pro", label: "Gemini 3 Pro", source: "openrouter" },
  { id: "shared", label: "Shared workspace route", source: "group" },
  { id: "opaque", label: "Opaque model", source: "vllm" },
];

describe("Model picker", () => {
  afterEach(() => vi.restoreAllMocks());
  it("uses the upstream family and locally verified artwork while keeping exact destinations", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    function Fixture() {
      const [selectedId, setSelectedId] = useState(cli.id);
      return <ModelPicker models={models} selectedId={selectedId} en label="Select model"
        placeholder="Model unavailable" favorites={async () => []} onSelect={id => { onSelect(id); setSelectedId(id); }} />;
    }
    render(<Fixture />);
    const trigger = screen.getByRole("combobox", { name: "Select model" });
    expect(trigger).toHaveAccessibleDescription(/GPT-5.4.*Codex CLI/);
    await user.click(trigger);
    const list = await screen.findByRole("group", { name: "Available models" });
    const categories = within(screen.getByRole("navigation", { name: "Model categories" }));
    expect(categories.getAllByRole("button").map(button => button.textContent))
      .toEqual(["All models", "Favorites", "OpenAI", "Anthropic", "Google", "Z.ai", "Routes", "Other models"]);
    expect(categories.getByRole("button", { name: "Other models" }).querySelector("img")).toBeNull();
    expect(within(list).getByRole("button", { name: "GPT-5.4 Codex CLI" })).toHaveAttribute("aria-pressed", "true");
    expect(within(list).getByRole("button", { name: "Claude Sonnet 4.6 Lab profile" })).toBeVisible();
    expect(within(list).getByRole("button", { name: "GPT-5.4 Codex Codex CLI" })).toBeVisible();

    const search = screen.getByRole("searchbox", { name: "Search models and sources" });
    await user.type(search, "gpt openrouter");
    expect(within(list).getAllByRole("button")).toHaveLength(2);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(gateway.id);
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAccessibleDescription(/GPT-5.4.*OpenRouter/);

    await user.keyboard("{Enter}");
    expect(await screen.findByRole("button", { name: "GPT-5.4 OpenRouter" })).toHaveAttribute("aria-pressed", "true");
    await user.type(screen.getByRole("searchbox", { name: "Search models and sources" }), "missing name");
    expect(screen.getByText("No matching models")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("keeps same-name routes separate and restores focus after removing a favorite", async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    const ids = new Set(["missing", cli.id]);
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      expect(url).toBe("/api/studio/model-favorites");
      expect(new Headers(init?.headers).get("X-Sci-Station")).toBe("1");
      if (init?.method === "POST") {
        const { model_id, favorite } = JSON.parse(String(init.body));
        if (favorite) ids.add(model_id);
        else ids.delete(model_id);
      }
      return Response.json({ model_ids: [...ids] });
    });
    const picker = (label: string) => <ModelPicker models={models} selectedId={cli.id} label={label} placeholder="" en onSelect={select} />;
    render(<>{picker("Chat")}{picker("Seat")}</>);
    const trigger = screen.getByRole("combobox", { name: "Chat" });
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    const search = await screen.findByRole("searchbox");
    await waitFor(() => expect(search).toHaveFocus());
    await user.click(screen.getByRole("button", {name: "Anthropic"}));
    expect(screen.queryByRole("button", {name: "GPT-5.4 OpenRouter"})).toBeNull();
    await user.type(search, "router");
    expect(screen.getByText("No matching models")).toBeVisible();
    await user.click(screen.getByRole("button", {name: "OpenAI"}));
    expect(search).toHaveValue("router");
    const star = screen.getByRole("button", {name: "Favorite GPT-5.4 · OpenRouter"});
    await user.click(star);
    await waitFor(() => expect(star).toHaveAttribute("aria-pressed", "true"));
    expect(fetch.mock.calls.map(call => call[1]?.method)).toEqual(["GET", "POST"]);
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({model_id: gateway.id, favorite: true});
    expect(trigger).toHaveAccessibleDescription(/Codex CLI/);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("combobox", {name: "Seat"}));
    await user.click(await screen.findByRole("button", {name: "Favorites"}));
    const cloud = await screen.findByRole("button", {name: "Favorite GPT-5.4 · OpenRouter"});
    await user.click(cloud);
    const remaining = screen.getByRole("button", { name: "Favorite GPT-5.4 · Codex CLI" });
    await waitFor(() => expect(remaining).toHaveFocus());
    await user.keyboard(" ");
    await waitFor(() => expect(screen.getByRole("searchbox")).toHaveFocus());
    expect(screen.getByText("No favorites available")).toBeVisible();
    expect([...ids]).toEqual(["missing"]);
    expect(select).not.toHaveBeenCalled();
  });

  it("leaves model selection available when loading fails and retries a failed write", async () => {
    const user = userEvent.setup();
    const favorites = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error()).mockResolvedValueOnce([cli.id]);
    const select = vi.fn();
    render(<ModelPicker models={models} selectedId={gateway.id} label="选择模型" placeholder="" en={false}
      favorites={favorites} onSelect={select} />);
    await user.click(screen.getByRole("combobox"));
    expect(await screen.findByRole("alert")).toHaveTextContent("未能读取收藏");
    expect(screen.getByRole("button", {name: "GPT-5.4 OpenRouter"})).toBeEnabled();
    await user.click(screen.getByRole("button", {name: "重试"}));
    const star = screen.getByRole("button", {name: "收藏 GPT-5.4 · Codex CLI"});
    await user.click(star);
    expect(await screen.findByRole("alert")).toHaveTextContent("未能保存收藏");
    expect(star).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", {name: "重试"}));
    await waitFor(() => expect(star).toHaveAttribute("aria-pressed", "true"));
    expect(favorites.mock.calls.slice(2)).toEqual(Array(2).fill([{model_id:cli.id, favorite:true}]));
    expect(select).not.toHaveBeenCalled();
  });

  it("recovers failed changes after closing and reconciles a lost reply against the workspace", async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    let rejectSave!: (error: Error) => void;
    const writing = new Promise<Response>((_, reject) => { rejectSave = reject; });
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({model_ids: []}))
      .mockReturnValueOnce(writing)
      .mockResolvedValueOnce(Response.json({model_ids: []}))
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(Response.json({model_ids:[gateway.id]}));
    render(<ModelPicker models={models} selectedId={cli.id} label="Chat" placeholder="" en onSelect={select} />);
    const trigger = screen.getByRole("combobox");
    await user.click(trigger);
    await user.click(await screen.findByRole("button", {name:"Favorite GPT-5.4 · OpenRouter"}));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    rejectSave(new Error("disconnected"));
    await user.click(trigger);
    expect(await screen.findByRole("alert")).toHaveTextContent("GPT-5.4 · OpenRouter");
    await user.click(screen.getByRole("button", {name:"Retry"}));
    await screen.findByRole("alert");
    await user.keyboard("{Escape}");
    await user.click(trigger);
    await waitFor(() => expect(screen.getByRole("button", {name:"Favorite GPT-5.4 · OpenRouter"})).toHaveAttribute("aria-pressed","true"));
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", {name:"GPT-5.4 Codex CLI"}));
    expect(select).not.toHaveBeenCalled();
    expect(fetch.mock.calls.map(call => call[1]?.method)).toEqual(["GET","POST","GET","POST","GET"]);
  });

  it("waits for in-flight writes before another seat reads, even on a write error", async () => {
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    const fetch = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(delayed)
      .mockResolvedValueOnce(Response.json({model_ids:[cli.id]}));
    const pending = workspaceModelFavorites({model_id:cli.id, favorite:false});
    const read = workspaceModelFavorites();
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    finish(Response.json({error:"unavailable"}, {status:503}));
    await expect(pending).rejects.toThrow("unavailable");
    await expect(read).resolves.toEqual([cli.id]);
  });

  it("uses verified upstream marks and never borrows a gateway icon for unrelated models", () => {
    const catalog = ["deepseek-chat", "mistral-small", "grok-4", "qwen3", "llama-4", "kimi-k2", "unknown"]
      .map(label => ({id: "external-magpie/gateway/" + label, label, source: "gateway"}));
    const marks = Object.fromEntries(modelPickerGroups(catalog, false).map(group => [group.key, group.mark]));
    expect(marks).toEqual({
      deepseek: "deepseek", mistral: "mistral", xai: "spacexsi",
      alibaba: undefined, meta: undefined, moonshot: undefined, other: undefined,
    });
  });

  it("disambiguates identical profile labels and keeps explicit routes separate", () => {
    const local = { label: "Shared profile · gpt-5.4", source: "openai", profile_id: "one" };
    const groups = modelPickerGroups([
      { ...local, id: "direct-a" },
      { ...local, id: "direct-b", profile_id: "two" },
      { ...local, id: "direct-a" },
      { id: "gpt-5.4", label: "GPT-5.4", source: "group" },
    ], false);
    expect(groups.map(group => group.label)).toEqual(["OpenAI", "路由组"]);
    expect(groups[0].items.map(({ id, name, route }) => [id, name, route])).toEqual([
      ["direct-a", "gpt-5.4", "Shared profile · direct-a"],
      ["direct-b", "gpt-5.4", "Shared profile · direct-b"],
    ]);
    expect(groups[1].items[0]).toMatchObject({ id: "gpt-5.4", route: "本机路由" });
  });
});
