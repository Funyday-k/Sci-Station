import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioPage } from "@/pages/studio/StudioPage";

describe("StudioPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("configures seats, switches presets and round mode, and starts a roundtable session", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/research/projects") {
        return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/studio/models") {
        return new Response(
          JSON.stringify({
            models: [
              { id: "model-a", label: "Model A" },
              { id: "model-b", label: "Model B" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "/api/studio/sessions" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/studio/sessions" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "rt-1",
            topic: "对比扩散与流匹配",
            status: "ready",
            seats: [
              { seat: "seat-1", label: "主讲席位", model: "model-a" },
              { seat: "seat-2", label: "评审席位", model: "model-b" },
            ],
            rounds: [],
          }),
          { status: 201, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "/api/studio/sessions/rt-1/run") {
        return new Response(
          JSON.stringify({
            id: "rt-1",
            topic: "对比扩散与流匹配",
            status: "done",
            seats: [
              { seat: "seat-1", label: "主讲席位", model: "model-a" },
              { seat: "seat-2", label: "评审席位", model: "model-b" },
            ],
            rounds: [
              {
                number: 1,
                turns: [
                  { seat: "seat-1", model_label: "Model A", status: "done", text: "OT-CFM 轨迹更直。" },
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
    render(<StudioPage />);

    await waitFor(() =>
      expect(screen.getByLabelText("席位模型 1")).toHaveValue("model-a")
    );

    await user.click(screen.getByRole("button", { name: /模拟审稿/ }));
    await user.click(screen.getByLabelText("持续推进"));
    await user.type(screen.getByLabelText("讨论议题"), "对比扩散与流匹配");
    await user.click(screen.getByRole("button", { name: "确认并开始圆桌" }));

    await waitFor(() => expect(screen.getByText("第 1 轮")).toBeInTheDocument());
    expect(screen.getByText("已完成")).toBeVisible();
    expect(screen.queryByText("done")).not.toBeInTheDocument();
    const firstRun = fetchSpy.mock.calls.find(([url]) => url === "/api/studio/sessions/rt-1/run");
    expect(JSON.parse(String(firstRun?.[1]?.body))).toMatchObject({
      expected_round: 0, continuous: { max_rounds: 8 },
    });
    await user.type(screen.getByRole("textbox", { name: "主持人引导意见" }), "复核数据{Enter}");
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/studio/sessions/rt-1/run",
      expect.objectContaining({ body: JSON.stringify({ expected_round: 1, note: "复核数据" }) })));
  });
});
