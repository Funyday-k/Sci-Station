import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaperAnnotations } from "@/components/research/PaperAnnotations";
import type { PaperAnnotation, ResearchPaper } from "@/bridge/research-api";

const annotation: PaperAnnotation = {
  id: "a1", page: 7, kind: "highlight", selected_text: "quoted", note: "original", color: "yellow",
  rects: [{ x: .1, y: .2, width: .3, height: .4 }], selectionStart: 0, selectionEnd: 6, ocr: true,
};
const paper: ResearchPaper = { id: "p1", has_pdf: true, revision: 3, annotations: [annotation] };
const path = "/api/research/papers/p1";

function setup(initial = paper) {
  const go = vi.fn();
  function Host() {
    const [record, update] = useState(initial);
    const [busy, setBusy] = useState(false);
    return <PaperAnnotations paper={record} en={false} busy={busy} onBusy={setBusy} onChange={update} onPage={go} />;
  }
  render(<Host />);
  return { go, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole("button", { name });

describe("Paper annotations", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("jumps to a passage and edits its note without losing the OCR, selection or geometry", async () => {
    const updated = { ...annotation, note: "changed" };
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(updated))
      .mockResolvedValueOnce(Response.json({ ...paper, revision: 4, annotations: [updated] }));
    const { user, go } = setup();
    expect(screen.getByText("quoted")).toBeInTheDocument();
    await user.click(button("第 7 页"));
    expect(go).toHaveBeenCalledWith(7, annotation);
    await user.click(button("编辑批注 1"));
    expect(button("第 7 页")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("批注内容"), { target: { value: "changed" } });
    await user.click(button("保存批注"));
    expect(await screen.findByText("changed")).toBeInTheDocument();
    expect(fetch.mock.calls[0][0]).toBe(path + "/annotations/a1?revision=3");
    expect(fetch.mock.calls[0][1]?.method).toBe("PUT");
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(updated);
    expect(fetch.mock.calls[1][0]).toBe(path);
  });

  it("creates a page note and only repeats the GET if refreshing the committed write failed", async () => {
    const added = { id: "a2", kind: "note", page: 9, note: "saved" };
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({pages: 10}))
      .mockResolvedValueOnce(Response.json(added, { status: 201 }))
      .mockResolvedValueOnce(Response.json({}, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ ...paper, revision: 4, annotations: [added] }));
    const { user } = setup({ ...paper, annotations: [], file_sha256: "hash", reading_position: { page: 9, sourceHash: "hash" } });
    await user.click(button("添加批注"));
    expect(screen.getByLabelText("页码")).toHaveValue(9);
    expect(button("保存批注")).toBeDisabled();
    await user.type(screen.getByLabelText("批注内容"), "saved");
    await user.click(button("保存批注"));
    await user.click(await screen.findByRole("button", { name: "重新读取" }));
    expect(await screen.findByText("saved")).toBeInTheDocument();
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [path + "/pages", "GET"], [path + "/annotations?revision=3", "POST"], [path, "GET"], [path, "GET"],
    ]);
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ kind: "note", page: 9, note: "saved" });
  });

  it("edits the saved sidebar note after its receipt is lost and the draft changes", async () => {
    let record: PaperAnnotation | undefined;
    const writes: string[] = [];
    vi.spyOn(globalThis,"fetch").mockImplementation(async (url, init) => {
      if (String(url).endsWith("/pages")) return Response.json({pages: 4});
      if (init?.method === "GET") return Response.json({...paper, revision: writes.length + 2, annotations: [record]});
      writes.push(String(init?.method) + " " + url);
      if (init?.method === "PUT") {
        record = JSON.parse(String(init.body));
        return Response.json(record);
      }
      if (record) return Response.json({}, {status: 409});
      record = {...JSON.parse(String(init?.body)), id: new Headers(init?.headers).get("Idempotency-Key")};
      throw new TypeError("lost receipt");
    });
    const {user} = setup({...paper, annotations: []});
    await user.click(button("添加批注"));
    await user.type(screen.getByLabelText("批注内容"), "first");
    await user.click(button("保存批注"));
    expect(await screen.findByRole("alert")).toHaveTextContent("已保留草稿");
    await user.type(screen.getByLabelText("批注内容"), " revision");
    await user.click(button("保存批注"));
    await user.click(await screen.findByRole("button",{name:"已核对，继续编辑"}));
    expect(screen.getByLabelText("批注内容")).toHaveValue("first revision");
    await user.click(button("保存批注"));
    expect(await screen.findByText("first revision")).toBeVisible();
    expect(writes).toEqual(["POST " + path + "/annotations?revision=3","POST " + path + "/annotations?revision=3",
      "PUT " + path + "/annotations/" + record?.id + "?revision=4"]);
  });

  it("keeps an out-of-range note editable and prevents sending it", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({pages: 2}));
    const { user } = setup();
    await user.click(button("添加批注"));
    await user.type(screen.getByLabelText("批注内容"), "typed");
    fireEvent.change(screen.getByLabelText("页码"), {target:{value:"99"}});
    expect(await screen.findByRole("alert")).toHaveTextContent("只有 2 页");
    expect(button("保存批注")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("页码"), {target:{value:"2"}});
    expect(button("保存批注")).toBeEnabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("requires a successful PDF lookup before saving and preserves text on retry", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({}, {status:500}))
      .mockResolvedValueOnce(Response.json({pages:2}));
    const { user } = setup();
    await user.click(button("添加批注"));
    await user.type(screen.getByLabelText("批注内容"), "keep");
    fireEvent.change(screen.getByLabelText("页码"), {target:{value:"99"}});
    expect(button("保存批注")).toBeDisabled();
    await user.click(button("重新读取页数"));
    expect(await screen.findByRole("alert")).toHaveTextContent("只有 2 页");
    expect(screen.getByLabelText("批注内容")).toHaveValue("keep");
    expect(fetcher.mock.calls.map(([,init]) => init?.method)).toEqual(["GET", "GET"]);
  });

  it("allows manual page entry on platforms that explicitly return the browser renderer", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({renderer:"browser",pages:0}));
    const { user } = setup();
    await user.click(button("添加批注"));
    await user.type(screen.getByLabelText("批注内容"), "manual");
    expect(screen.getByText(/请核对页码/)).toBeVisible();
    expect(button("保存批注")).toBeEnabled();
  });

  it("refreshes a conflict without replaying the draft or replacing a newer selection", async () => {
    const changed = { ...annotation, selected_text: "new source", note: "new note" };
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ error: "conflict" }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ ...paper, revision: 4, annotations: [changed] }))
      .mockResolvedValueOnce(Response.json({ ...changed, note: "original!" }))
      .mockResolvedValueOnce(Response.json({ ...paper, revision: 5, annotations: [{ ...changed, note: "original!" }] }));
    const { user } = setup();
    await user.click(button("编辑批注 1"));
    await user.type(screen.getByLabelText("批注内容"), "!");
    await user.click(button("保存批注"));
    expect(await screen.findByText("new note")).toBeInTheDocument();
    expect(screen.getByLabelText("批注内容")).toHaveValue("original!");
    expect(fetch).toHaveBeenCalledTimes(2);
    await user.click(button("已核对，继续编辑"));
    await user.click(button("保存批注"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(fetch.mock.calls[2][0]).toBe(path + "/annotations/a1?revision=4");
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toMatchObject({ selected_text: "new source", note: "original!" });
  });

  it("prevents writes without revision and handles missing pages", () => {
    setup({ id: "p2", annotations: [{ id: "a", note: "older" }] });
    expect(screen.getByText("older")).toBeInTheDocument();
    expect(button("添加批注")).toBeDisabled();
    expect(button("编辑批注 1")).toBeDisabled();
    expect(screen.queryByRole("button", { name: /第 .* 页/ })).not.toBeInTheDocument();
  });

  it("edits just a mark's color without replacing its source or quote", async () => {
    const changed = {...annotation, color: "#8dbde9"};
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(changed))
      .mockResolvedValueOnce(Response.json({...paper, revision: 4, annotations: [changed]}));
    const {user} = setup();
    await user.click(button("编辑批注 1"));
    expect(button("保存批注")).toBeDisabled();
    await user.click(button("蓝色"));
    await user.click(button("保存批注"));
    await screen.findByText("批注已保存");
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(changed);
  });

  it("requires confirmation again after a conflicting deletion and keeps text boxes nonempty", async () => {
    const mark = {...annotation, kind: "text" as const, selected_text: "", color: "#000000"};
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({}, {status: 409}))
      .mockResolvedValueOnce(Response.json({...paper, revision: 4, annotations: [mark]}))
      .mockResolvedValueOnce(new Response(null, {status: 204}))
      .mockResolvedValueOnce(Response.json({...paper, revision: 5, annotations: []}));
    const {user} = setup({...paper, annotations: [mark]});
    await user.click(button("编辑批注 1"));
    await user.clear(screen.getByLabelText("批注内容"));
    expect(button("保存批注")).toBeDisabled();
    await user.click(button("取消"));
    await user.click(button("删除批注 1"));
    expect(fetch).not.toHaveBeenCalled();
    await user.click(button("确认删除"));
    expect(await screen.findByRole("alert")).toHaveTextContent("核对批注");
    await user.click(button("删除批注 1"));
    expect(fetch).toHaveBeenCalledTimes(2);
    await user.click(button("确认删除"));
    await waitFor(() => expect(screen.queryByText("original")).toBeNull());
    expect(fetch.mock.calls[2][0]).toBe(path + "/annotations/a1?revision=4");
  });
});
