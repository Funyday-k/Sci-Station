import { StrictMode, useState, type ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FloatingComposer } from "@/components/ai/FloatingComposer";
import { modelPickerGroups } from "@/components/ai/model-picker-options";
import { ModelLogo } from "@/components/ai/ModelLogo";
import { buildPrefilledRoundtableProposal, RoundtableToolCard, type RoundtablePlan,
  type RoundtableToolProposal } from "@/components/ai/RoundtableToolCard";

declare const __MODEL_MARKS__: string[];
const a = { id: "direct/a", label: "Alpha" };
const b = { id: "direct/b", label: "Beta" };
const c = { id: "direct/c", label: "Gamma" };
const models = [a, b, c];
const plan: RoundtablePlan = {
  question: "Is the sample representative?", method: "Compare independent estimates.",
  expected_result: "State the uncertainty.", roles: ["Analyst", "Reviewer", "Skeptic"],
};
type Planner = NonNullable<ComponentProps<typeof RoundtableToolCard>["onPlan"]>;
const generate: Planner = async (_, ids) => ({ ...plan, roles: ids.map((_, i) => plan.roles[i] || `Model ${i}`) });

function setup(catalog = models, locale: "zh-CN" | "en" = "en", topic = "Solar capture", onPlan = vi.fn(generate)) {
  const user = userEvent.setup();
  const onLaunch = vi.fn<(config: RoundtableToolProposal) => void>();
  const proposal = buildPrefilledRoundtableProposal({ contextTopic: topic, locale, models: catalog });
  const props = { locale, proposal, onPlan, onLaunch, onDismiss: vi.fn(), models: catalog };
  const view = render(<StrictMode><RoundtableToolCard {...props} /></StrictMode>);
  const refresh = (next: typeof a[], replacement = proposal) => view.rerender(
    <StrictMode><RoundtableToolCard {...props} models={next} proposal={replacement} /></StrictMode>);
  const selectors = () => screen.getAllByRole("combobox", { name: /^(?:Model|模型) \d+$/ });
  const shown = () => selectors().map(select => models.find(model => select.textContent?.includes(model.label))?.id ?? "");
  async function choose(index: number, option: typeof a) {
    await user.click(selectors()[index]);
    await user.click(await screen.findByRole("button", { name: new RegExp("^" + option.label) }));
  }
  const submit = screen.getByRole("button", { name: locale === "en" ? "Confirm and start" : "确认并开始" });
  return { user, onLaunch, onPlan, refresh, selectors, shown, choose, submit, proposal, view };
}

afterEach(() => vi.restoreAllMocks());

describe("Roundtable model changes", () => {
  it("keeps the plan and seats unchanged when starring a route or reselecting the current one", async () => {
    const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) =>
      Response.json({model_ids: init?.method === "POST" ? [b.id] : []}));
    const {user, selectors, onPlan, shown, submit} = setup();
    await screen.findByText(plan.method);
    await user.click(selectors()[0]);
    const star = await screen.findByRole("button", {name:"Favorite Beta · direct"});
    await user.click(star);
    await waitFor(() => expect(star).toHaveAttribute("aria-pressed", "true"));
    await user.click(screen.getByRole("button", {name:"Alpha direct"}));
    expect(submit).toBeEnabled();
    expect(screen.getByText(plan.method)).toBeVisible();
    expect(shown()).toEqual([a.id, b.id, c.id]);
    expect(onPlan).toHaveBeenCalledTimes(1);
    expect(calls.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("blocks direct form submission when models disappear, even if other models remain", () => {
    const { onLaunch, refresh, submit, shown } = setup([a]);
    refresh([b]);
    fireEvent.submit(submit.closest("form")!);
    expect(onLaunch).not.toHaveBeenCalled();
    expect(shown()).toEqual(["", "", ""]);
    expect(submit).toBeDisabled();
  });

  it("keeps the draft and requires explicit replacement of every affected seat", async () => {
    const { user, onLaunch, refresh, selectors, shown, choose, submit } = setup();
    await screen.findByText(plan.method);
    await user.type(screen.getByLabelText("Suggest changes"), "Check the measurements.");
    await user.click(screen.getByRole("switch"));
    await choose(2, b);
    refresh([c, a]);
    expect(shown()).toEqual([a.id, "", ""]);
    expect(selectors()[0]).not.toBeInvalid();
    expect(selectors()[1]).toBeInvalid();
    expect(selectors()[2]).toBeInvalid();
    expect(screen.getByRole("alert")).toHaveTextContent(/select/i);
    expect(submit).toBeDisabled();
    await choose(1, c);
    expect(submit).toBeDisabled();
    await choose(2, a);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Suggest changes")).toHaveValue("Check the measurements.");
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    expect(onLaunch).toHaveBeenCalledOnce();
    const [config] = onLaunch.mock.calls[0];
    expect(config).toMatchObject({ topic: plan.question, plan, continuous: true });
    expect(config.seats.map(seat => seat.label)).toEqual(plan.roles);
    expect(config.seats.map(seat => seat.model)).toEqual(shown());
    expect(shown()).toEqual([a.id, c.id, a.id]);
  });

  it("fills initially empty seats, but never silently substitutes unavailable models after refresh", async () => {
    const { user, onLaunch, refresh, shown, choose, submit } = setup([], "zh-CN");
    await user.click(screen.getByRole("button", { name: "增加模型" }));
    expect(submit).toBeDisabled();
    refresh(models);
    expect(shown()).toEqual([a.id, b.id, c.id, a.id]);
    refresh([]);
    expect(submit).toBeDisabled();
    refresh([c, a]);
    expect(shown()).toEqual([a.id, "", c.id, a.id]);
    expect(screen.getByRole("alert")).toHaveTextContent(/重新选择/);
    await choose(1, c);
    expect(shown()).toEqual([a.id, c.id, c.id, a.id]);
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    expect(onLaunch).toHaveBeenCalledOnce();
    expect(onLaunch.mock.calls[0][0].seats.map(seat => seat.model)).toEqual(shown());
  });

  it("preserves topic edits while the catalog loads and clears them for a fresh proposal", async () => {
    const { user, refresh, shown, onPlan, submit } = setup([], "en", "");
    await user.type(screen.getByLabelText("Discussion topic"), "Personal draft");
    await user.click(screen.getByRole("switch"));
    refresh([a, b]);
    expect(screen.getByLabelText("Discussion topic")).toHaveValue("Personal draft");
    expect(shown()).toEqual([a.id, b.id, a.id]);
    expect(onPlan).not.toHaveBeenCalled();
    refresh(models, buildPrefilledRoundtableProposal({ contextTopic: "New topic", models, locale: "en" }));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(onPlan.mock.calls[0][0]).toBe("New topic");
    expect(screen.getByRole("switch")).not.toBeChecked();
    expect(shown()).toEqual([a.id, b.id, c.id]);
  });

  it("displays the controls before a question exists and enforces the 2–6 model range", async () => {
    const { user, onLaunch, onPlan, shown, submit } = setup(models, "zh-CN", "");
    expect(screen.getByRole("region", { name: "圆桌讨论工具配置卡片" })).toBeVisible();
    const topic = screen.getByLabelText("讨论议题");
    expect(topic).toHaveFocus();
    expect(shown()).toHaveLength(3);
    expect(screen.getByRole("switch", { name: "持续讨论" })).not.toBeChecked();
    expect(screen.queryByText(/角色|轮次|成果|讨论模式|共享/)).toBeNull();
    const plus = screen.getByLabelText("增加模型");
    const minus = screen.getByLabelText("减少模型");
    await user.click(minus);
    expect(minus).toBeDisabled();
    for (let i = 0; i < 4; ++i) await user.click(plus);
    expect(plus).toBeDisabled();
    expect(shown()).toHaveLength(6);
    expect(onPlan).not.toHaveBeenCalled();
    expect(submit).toBeDisabled();
    await user.type(topic, "怎样判断采样偏差？{Enter}");
    await screen.findByText("预期结果");
    expect(onPlan).toHaveBeenCalledOnce();
    expect(onPlan.mock.calls[0][0]).toBe("怎样判断采样偏差？");
    expect(onLaunch).not.toHaveBeenCalled();
    expect(submit).toHaveAttribute("type", "submit");
    await user.dblClick(submit);
    expect(onLaunch).toHaveBeenCalledOnce();
  });
});

describe("Planning, materials and revisions", () => {
  it("shows the real failure, retries and ignores duplicate, IME and newline submissions", async () => {
    const planner = vi.fn(generate).mockRejectedValueOnce(new Error("Organizer timed out"));
    const { user, onLaunch, submit, onPlan } = setup(models, "en", "Solar capture", planner);
    expect(await screen.findByRole("alert")).toHaveTextContent("Organizer timed out");
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText(plan.question);
    expect(screen.getByText(plan.method)).toBeVisible();
    expect(screen.getByText(plan.expected_result)).toBeVisible();
    const input = screen.getByLabelText("Suggest changes");
    await user.type(input, "Check sampling{Shift>}{Enter}{/Shift}first");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", repeat: true });
    expect(onPlan).toHaveBeenCalledTimes(2);
    planner.mockRejectedValueOnce(new Error("Insufficient evidence"));
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Insufficient evidence");
    expect(input).toHaveValue("Check sampling\nfirst");
    expect(submit).toBeDisabled();
    planner.mockResolvedValueOnce({ ...plan, method: "Check sampling first." });
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Check sampling first.");
    expect(onPlan.mock.calls[3].slice(0, 4)).toEqual(["Solar capture", [a.id, b.id, c.id], "Check sampling\nfirst", plan]);
    expect(onLaunch).not.toHaveBeenCalled();
    expect(input).toHaveValue("");
  });

  it("blocks launch on an incomplete response and replans with the new model on retry", async () => {
    const planner = vi.fn(generate).mockResolvedValueOnce({ ...plan, roles: [] });
    const { user, submit, choose, onLaunch } = setup(models, "en", "Solar capture", planner);
    expect(await screen.findByRole("alert")).toHaveTextContent(/incomplete plan/);
    fireEvent.submit(submit.closest("form")!);
    expect(onLaunch).not.toHaveBeenCalled();
    await choose(0, c);
    await user.click(screen.getByRole("button", { name: "Generate plan" }));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(planner.mock.calls[1][1]).toEqual([c.id, b.id, c.id]);
  });

  it("aborts outdated planning, skips stale results, and cancels on unmount", async () => {
    let finish!: (value: RoundtablePlan) => void;
    const old = new Promise<RoundtablePlan>(resolve => { finish = resolve; });
    const planner = vi.fn(generate).mockReturnValueOnce(old);
    const { onPlan, refresh, view, choose } = setup(models, "en", "First", planner);
    await waitFor(() => expect(onPlan).toHaveBeenCalledOnce());
    expect(onPlan.mock.calls[0][5]?.aborted).toBe(false);
    refresh(models, buildPrefilledRoundtableProposal({ contextTopic: "Second", models, locale: "en" }));
    await screen.findByText(plan.question);
    expect(onPlan.mock.calls[0][5]?.aborted).toBe(true);
    await act(async () => finish({ ...plan, question: "Old question" }));
    expect(screen.queryByText("Old question")).toBeNull();
    const pending = new Promise<RoundtablePlan>(() => {});
    planner.mockReturnValueOnce(pending);
    await choose(0, c);
    await waitFor(() => expect(onPlan).toHaveBeenCalledTimes(3));
    view.unmount();
    expect(onPlan.mock.calls[2][5]?.aborted).toBe(true);
  });

  it("attaches library papers and actual File objects and preserves both across revisions", async () => {
    const api = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json([{ id: "paper1", title: "Measurements" }]));
    const { user, onPlan, onLaunch, shown, submit } = setup(models, "zh-CN");
    await screen.findByText(plan.question);
    await user.click(screen.getByRole("button", { name: "添加讨论材料" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByRole("checkbox", { name: "Measurements" }));
    expect(api).toHaveBeenCalledWith("/api/research/papers", expect.anything());
    const tooLarge = new File(["oversized"], "too-large.pdf");
    Object.defineProperty(tooLarge, "size", { value: 12 * 1024 * 1024 + 1 });
    await user.upload(dialog.getByLabelText("本地文件"), tooLarge);
    expect(dialog.getByRole("alert")).toHaveTextContent("12 MiB");
    expect(dialog.getByRole("button", { name: "添加" })).toBeDisabled();
    await user.click(dialog.getByLabelText("移除 too-large.pdf"));
    const notes = new File(["sample"], "notes.txt", { type: "text/plain" });
    const other = new File(["extra"], "other.txt");
    await user.upload(dialog.getByLabelText("本地文件"), [notes, other, notes]);
    expect(dialog.getByText("已选择 · 3")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "添加" }));
    await user.click(await screen.findByRole("button", { name: "移除 other.txt" }));
    await waitFor(() => expect(submit).toBeEnabled());
    const input = screen.getByLabelText("提出修改建议");
    await user.type(input, "使用两个模型，开启持续讨论");
    await user.click(screen.getByLabelText("提交修改建议"));
    await waitFor(() => expect(input).toHaveValue(""));
    expect(shown()).toEqual([a.id, b.id]);
    expect(screen.getByRole("switch")).toBeChecked();
    const materials = { attachments: [{ id: "paper1", kind: "paper", projectId: "", title: "Measurements" }], files: [notes] };
    expect(onPlan.mock.calls.at(-1)?.[4]).toEqual(materials);
    expect(screen.getByLabelText("移除 Measurements")).toBeVisible();
    expect(onLaunch).not.toHaveBeenCalled();
    await user.click(submit);
    expect(onLaunch.mock.calls[0][0]).toMatchObject({ ...materials, continuous: true });
    expect(onLaunch.mock.calls[0][0].files?.[0]).toBe(notes);
  });
});

describe("Roundtable composer", () => {
  it("offers Chinese autocomplete and sends either spelling with a question directly to the command handler", async () => {
    const onCommand = vi.fn(), onSubmit = vi.fn(), user = userEvent.setup();
    function Composer() {
      const [value, setValue] = useState("");
      return <FloatingComposer value={value} onChange={setValue} onSubmit={onSubmit}
        onCancel={vi.fn()} running={false} disabled={false} models={[]} selectedModel=""
        onSelectModel={vi.fn()} onCommand={(id, slash) => { onCommand(id, slash); setValue(""); }}
        onAttach={vi.fn()} attachments={[]} onRemove={vi.fn()} locale="zh-CN" />;
    }
    render(<Composer />);
    const input = screen.getByLabelText("向 AI 提问");
    await user.type(input, "/圆");
    await user.click(screen.getByRole("option", { name: /\/圆桌/ }));
    expect(input).toHaveFocus();
    await user.type(input, "/圆桌 轨道偏差{Enter}");
    await user.type(input, "/roundtable Sampling");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    expect(onCommand.mock.calls).toEqual(Array.from({ length: 3 }, () => ["roundtable", true]));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("uses the model family before gateway branding and falls back safely", () => {
    const { container, rerender } = render(<ModelLogo model="openrouter/anthropic/claude-sonnet-4" provider="openrouter" />);
    const img = () => container.querySelector("img");
    const [group] = modelPickerGroups([{id:"openrouter/anthropic/claude-sonnet-4", provider:"openrouter", label:""}], true);
    expect(group.items[0].mark).toBe("claude");
    expect(img()?.getAttribute("src") ?? null).toBe(__MODEL_MARKS__.includes("claude.svg") ? "/static/model-brands/claude.svg" : null);
    rerender(<ModelLogo model="opaque/id" label="GPT-5.4" source="codex" />);
    expect(modelPickerGroups([{id:"opaque/id", label:"GPT-5.4", source:"codex"}], true)[0].mark).toBe("openai");
    const openAI = ["openai-light.svg", "openai-dark.svg"].every(file => __MODEL_MARKS__.includes(file));
    expect(img()?.getAttribute("src") ?? null).toBe(openAI ? "/static/model-brands/openai-light.svg" : null);
    rerender(<ModelLogo model="opaque/id" provider="deepseek" />);
    expect(img()).toHaveAttribute("src", "/static/model-brands/deepseek.svg");
    fireEvent.error(img()!);
    expect(img()).toBeNull();
    rerender(<ModelLogo model="unknown" provider="custom-openai-compatible" />);
    expect(img()).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
  });
});
