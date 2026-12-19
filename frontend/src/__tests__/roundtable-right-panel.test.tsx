import { useState, type ComponentProps } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as lab from "@/bridge/lab-api";
import * as api from "@/bridge/roundtable-api";
import { RoundtableRightPanel, type RoundtableDraftMeta } from "@/components/ai/RoundtableRightPanel";

const legacy: lab.LabSession = {
  id: "old", status: "ready", topic: "Known results", rounds: [],
  seats: [{ seat: "a", label: "Analyst", model: "deepseek-chat" }, { seat: "b", model: "claude-4" }, { seat: "legacy" }],
};
const live: lab.LabSession = {
  ...legacy, id: "rt", parent_session_id: "chat", status: "running", continuous: { status: "active" },
  rounds: [{ number: 1, turns: [{ seat: "a", status: "done", text: "New **evidence**." }] }],
};
const paused: lab.LabSession = { ...live, status: "ready", continuous: { status: "paused" } };
const queued = { id: "pending", note: "Compare controls", target: "b", created_at: "2026-01-01" };

function Panel(props: Partial<ComponentProps<typeof RoundtableRightPanel>>) {
  const [draft, setDraft] = useState("");
  return <RoundtableRightPanel current={live} onClose={vi.fn()} onUpdate={vi.fn()} locale="en"
    draft={draft} onDraft={setDraft} models={[]} {...props} />;
}

const input = () => screen.getByRole("textbox", { name: "Roundtable follow-up" });
const button = (name: string) => screen.getByRole("button", { name });

afterEach(() => { vi.restoreAllMocks(); });

describe("Roundtable conversation", () => {
  it("shows all participants before the first turn, including legacy seats without a model", () => {
    render(<Panel current={legacy} starting />);
    const roster = screen.getByRole("list", { name: /members/i });
    const members = within(roster).getAllByRole("listitem");
    expect(members).toHaveLength(3);
    expect(members[0]).toHaveTextContent("Analyst");
    expect(members[0]).toHaveTextContent("deepseek-chat");
    expect(members[0].querySelector("img")).toHaveAttribute("src", "/static/model-brands/deepseek.svg");
    expect(members[1]).toHaveTextContent("claude-4");
    expect(members[2]).toHaveTextContent("legacy");
    expect(screen.queryByText("History")).not.toBeInTheDocument();
  });

  it("keeps keyboard focus and the draft on refresh, and sends legacy messages via runLabRound", async () => {
    const user = userEvent.setup();
    const run = vi.spyOn(lab, "runLabRound").mockResolvedValue(legacy);
    const view = render(<Panel current={legacy} />);
    button("Close panel").focus();
    await user.tab();
    expect(input()).toHaveFocus();
    expect(input()).not.toHaveClass("outline-none");
    await user.keyboard("Check the errors");
    view.rerender(<Panel current={{ ...legacy, rounds: [{ number: 1 }] }} />);
    expect(input()).toHaveFocus();
    expect(input()).toHaveValue("Check the errors");
    await user.keyboard("{Enter}");
    expect(run).toHaveBeenCalledWith("old", 1, "Check the errors");
    expect(input()).toHaveValue("");
  });

  it("can still stop a running legacy group", async () => {
    const cancel = vi.spyOn(lab, "cancelLabSession").mockResolvedValue(legacy);
    const onUpdate = vi.fn();
    render(<Panel current={{ ...legacy, status: "running" }} locale="zh-CN" onUpdate={onUpdate} />);
    await userEvent.setup().click(button("停止"));
    expect(cancel).toHaveBeenCalledWith("old");
    expect(onUpdate).toHaveBeenCalledWith(legacy);
  });

  it("shows the approved brief, models and materials and closes only that dialog on Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Panel current={{
      ...live, rounds: [{ number: 1, phase: "proposal" }, { number: 2, phase: "challenge" }, { number: 3, phase: "synthesis" }],
      roundtable_plan: { question: "Why?", method: "Review", expected_result: "Findings", roles: ["Check samples", "Compare"] },
      materials: [{ id: "paper", name: "observations.pdf" }], continuous: { status: "active", config: { keep_discussing: true } },
    }} locale="zh-CN" onClose={onClose} />);
    expect(screen.getByText("交叉核查")).toBeInTheDocument();
    expect(screen.getByText("综合判断")).toBeInTheDocument();
    expect(screen.queryByText("第 1 轮")).not.toBeInTheDocument();
    await user.click(button("查看圆桌方案"));
    const dialog = within(await screen.findByRole("dialog"));
    for (const text of ["讨论问题", "Why?", "讨论方法", "Review", "预期结果", "Findings",
      "Check samples", "observations.pdf", "持续讨论"]) {
      expect(dialog.getByText(text)).toBeVisible();
    }
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("queues a directed follow-up, keeping both draft and idempotency key for a retry", async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn();
    const updated = { ...live, pending_questions: [queued] };
    const question = vi.spyOn(api, "questionRoundtable").mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(updated);
    const session = { ...live, seats: [{seat:"a", model:"gpt-5"}, {seat:"b", model:"mistral-large"}] };
    render(<Panel current={session} onUpdate={onUpdate} models={[{ id: "mistral-large", label: "Mistral Large" }]} />);
    const picker = screen.getByRole("combobox", { name: "Send to" });
    await user.selectOptions(picker, "b");
    expect(picker.closest("label")?.querySelector("img")).toHaveAttribute("src", "/static/model-brands/mistral.png");
    await user.type(input(), "Compare controls{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
    expect(input()).toHaveValue("Compare controls");
    expect(question).toHaveBeenCalledWith("rt", { target: "b", note: queued.note, request_id: expect.any(String) });
    await user.click(button("Send follow-up"));
    expect(question.mock.calls[1]).toEqual(question.mock.calls[0]);
    expect(onUpdate).toHaveBeenCalledWith(updated);
    expect(input()).toHaveValue("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps a directed draft and its pending request across closing and reopening the pane", async () => {
    const user = userEvent.setup();
    const question = vi.spyOn(api, "questionRoundtable").mockRejectedValueOnce(new Error("Lost response")).mockResolvedValue(live);
    function Chat() {
      const [open, setOpen] = useState(true);
      const [metadata, setMetadata] = useState<RoundtableDraftMeta>();
      const [draft, setDraft] = useState("");
      return open ? <Panel draft={draft} onDraft={setDraft} metadata={metadata} onMetadata={setMetadata}
        onClose={() => setOpen(false)} /> : <button onClick={() => setOpen(true)}>Reopen</button>;
    }
    render(<Chat />);
    const reopen = async () => {
      await user.click(button("Close panel"));
      await user.click(button("Reopen"));
      expect(screen.getByRole("combobox", { name: "Send to" })).toHaveValue("b");
      expect(input()).toHaveValue(queued.note);
    };
    await user.selectOptions(screen.getByRole("combobox", { name: "Send to" }), "b");
    await user.type(input(), queued.note);
    await reopen();
    await user.click(button("Send follow-up"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Lost response");
    await reopen();
    await user.click(button("Send follow-up"));
    expect(question.mock.calls[0]).toEqual(["rt", { note: queued.note, target: "b", request_id: expect.any(String) }]);
    expect(question.mock.calls[1]).toEqual(question.mock.calls[0]);
    expect(input()).toHaveValue("");
    await user.type(input(), queued.note + "{Enter}");
    expect(question.mock.calls[2]).not.toEqual(question.mock.calls[0]);
  });

  it("never silently broadcasts a directed draft when the saved recipient is missing", async () => {
    const user = userEvent.setup();
    const question = vi.spyOn(api, "questionRoundtable").mockResolvedValue(live);
    const request = { note: queued.note, target: "b", request_id: "previous" };
    const view = render(<Panel draft={queued.note} metadata={{ target: "b", request }}
      current={{ ...live, seats: live.seats!.filter(s => s.seat !== "b") }} />);
    expect(screen.getByRole("combobox", { name: "Send to" })).toHaveValue("b");
    expect(button("Send follow-up")).toBeDisabled();
    await user.type(input(), "{Enter}");
    expect(question).not.toHaveBeenCalled();
    view.rerender(<Panel draft={queued.note} metadata={{ target: "a", request }} />);
    await user.click(button("Send follow-up"));
    expect(question).toHaveBeenCalledWith("rt", { note: queued.note, target: "a", request_id: expect.not.stringMatching(/^previous$/) });
  });

  it("withdraws a pending question into the existing draft and prevents an early finish", async () => {
    const question = vi.spyOn(api, "questionRoundtable").mockResolvedValue(paused);
    const user = userEvent.setup();
    render(<Panel current={{ ...paused, pending_questions: [queued] }} />);
    expect(screen.getByText(/On resume.*claude-4/)).toBeInTheDocument();
    expect(button("Finish and summarize")).toBeDisabled();
    await user.type(input(), "Consider noise");
    await user.click(button("Withdraw"));
    expect(question).toHaveBeenCalledWith("rt", { withdraw_id: "pending" });
    expect(input()).toHaveValue("Consider noise\nCompare controls");
  });

  it("pauses, resumes and confirms summarization without stopping on close", async () => {
    const control = vi.spyOn(api, "controlRoundtable").mockResolvedValue(live);
    const onClose = vi.fn();
    const user = userEvent.setup();
    const view = render(<Panel onClose={onClose} />);
    await user.click(button("Pause"));
    expect(control).toHaveBeenCalledWith("rt", "pause", 1);
    view.rerender(<Panel current={paused} onClose={onClose} />);
    await user.click(button("Resume"));
    expect(control).toHaveBeenCalledWith("rt", "resume", 1);
    await user.click(button("Finish and summarize"));
    expect(control).toHaveBeenCalledTimes(2);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Finish and summarize" }));
    expect(control).toHaveBeenCalledWith("rt", "finish", 1);
    view.rerender(<Panel current={{ ...live, continuous: { status: "active", finish_requested: true } }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Summarizing");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    view.rerender(<Panel current={{ ...live, continuous: { status: "completed" } }} onClose={onClose} />);
    expect(screen.getByRole("status")).toHaveTextContent("Completed");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(button("Close panel"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(control).toHaveBeenCalledTimes(3);
  });

  it("retries initial startup on the already-created linked conversation", async () => {
    const start = vi.spyOn(api, "startRoundtable").mockResolvedValue(live);
    const current = { ...live, rounds: [], status: "ready", continuous: { status: "configured" } };
    const view = render(<Panel current={current} starting />);
    expect(screen.queryByText("Retry start")).not.toBeInTheDocument();
    view.rerender(<Panel current={current} />);
    await userEvent.setup().click(button("Retry start"));
    expect(start).toHaveBeenCalledWith(current);
  });

  it("renders Markdown and jumps to a cited turn only once across polling updates", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    const events = ["question_queued", "question_delivered", "question_withdrawn"].map(type => ({
      type, round: 1, seat: "a", detail: "internal-request-id",
    }));
    const view = render(<Panel current={{ ...live, events }} />);
    expect(screen.queryByText("internal-request-id")).not.toBeInTheDocument();
    expect(screen.getByText("evidence").tagName).toBe("STRONG");
    const focusTurn = "turn-rt-1-a";
    view.rerender(<Panel focusTurn={focusTurn} />);
    expect(document.getElementById(focusTurn)).toHaveFocus();
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    input().focus();
    view.rerender(<Panel focusTurn={focusTurn} current={{ ...live, rounds: [...live.rounds!] }} />);
    expect(input()).toHaveFocus();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("restores the reader's position separately for each roundtable", async () => {
    const view = render(<Panel current={{ ...live, id: "reading" }} />);
    const viewport = () => screen.getByRole("list", { name: /members/i }).parentElement!;
    Object.defineProperties(viewport(), { clientHeight: { value: 200 }, scrollHeight: { value: 1100 } });
    fireEvent.scroll(viewport(), { target: { scrollTop: 205 } });
    view.rerender(<Panel current={{ ...live, id: "other" }} />);
    expect(viewport().scrollTop).toBe(0);
    view.rerender(<Panel current={{ ...live, id: "reading" }} />);
    await waitFor(() => expect(viewport().scrollTop).toBe(205));
  });
});
