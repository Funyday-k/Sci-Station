import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareChatAttachment, roundFileNames, MAX_MATERIAL_BYTES } from "@/bridge/lab-api";
import { prepareRoundtableMaterials } from "@/bridge/roundtable-api";
import { navigate } from "@/bridge/router";
import { LabPage } from "@/pages/lab/LabPage";

const materials = "/api/studio/materials";
const check = materials + "/transfer-check";
const sessions = "/api/studio/sessions";
const run = sessions + "/chat/run";
const projects = "/api/research/projects";
const preview = "/api/research/lab/sources/preview";
const prepare = "/api/research/lab/sources/prepare";
const room = { id: "chat", project_id: "p", topic: "Question", seats: ["m"], status: "ready" };
const sample = (name: string) => new File(["fixture text"], name, { type: "text/plain" });

function setup(intercept?: (url: string, init: RequestInit) => Response | Promise<Response> | undefined) {
  window.history.replaceState({}, "", "/lab?project=p");
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init = {}) => {
    const url = String(input);
    const result = intercept?.(url, init);
    if (result) return result;
    if (url === projects) return Response.json([{ id: "p", name: "Primary" }, { id: "q", name: "Other" }]);
    if (url === "/api/studio/models") return Response.json({ models: [{ id: "m" }] });
    if (url === check) return Response.json({ materials: [] });
    if (url === materials) return Response.json({ id: "local", mime: "text/plain", read_status: "text" });
    if (url === run || (url === sessions && init.method === "POST")) return Response.json(room);
    return Response.json([]);
  });
  const writes = (path: string) => fetch.mock.calls.flatMap(([url, init]) =>
    url === path && init?.method === "POST" ? [init] : []);
  const user = userEvent.setup();
  const view = render(<LabPage />);
  const input = screen.getByLabelText("向 AI 提问");
  async function menu(name: string) {
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    const menu = await screen.findByRole("menu", { name: "添加附件" });
    await user.click(within(menu).getByRole("menuitem", { name }));
  }
  async function upload(...files: File[]) {
    await menu("上传外部文件");
    await user.upload(screen.getByLabelText("选择外部文件"), files);
  }
  async function picker() {
    await menu("从项目中选择");
    return within(await screen.findByRole("dialog", { name: "从项目中选择" }));
  }
  return { user, upload, picker, writes, input, view };
}

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
});

describe("Chat attachment delivery", () => {
  it("shows only sent filenames from that message, including older conversations", () => {
    const files = [
      {id:"a", name:"/private/example.txt", added_round:1, excerpt:"private text"},
      {id:"b", name:"paper.txt", added_round:1, excerpt:"Sci-Station · 论文原文摘录 v1\n{}\n\nexcerpt"},
      {id:"c", name:"folder\\group.csv", added_round:2},
    ];
    expect(roundFileNames({number:1},files)).toEqual(["example.txt"]);
    expect(roundFileNames({number:2,material_ids:["b", "c"]},files)).toEqual(["group.csv"]);
    expect(roundFileNames({number:1,material_ids:[]},files)).toEqual([]);
    expect(roundFileNames({number:2,material_ids:["a"]},files)).toEqual(["example.txt"]);
  });

  it("disables an empty first selection and allows clearing a prior selection", async () => {
    const {user,picker} = setup(url => url === "/api/research/papers?project=p"
      ? Response.json([{id:"solar",title:"Solar log",project_ids:["p"],has_pdf:true}]) : undefined);
    let dialog = await picker();
    expect(dialog.getByRole("button", {name:"确认添加"})).toBeDisabled();
    await user.click(await dialog.findByRole("checkbox", {name:"Solar log"}));
    await user.click(dialog.getByRole("button", {name:"确认添加"}));
    expect(await screen.findByRole("button", {name:"移除 Solar log"})).toBeVisible();
    dialog = await picker();
    await user.click(await dialog.findByRole("checkbox", {name:"Solar log"}));
    await user.click(dialog.getByRole("button", {name:"清空所选"}));
    expect(screen.queryByRole("button", {name:"移除 Solar log"})).toBeNull();
  });

  it("retains distinct files with identical browser metadata", async () => {
    const { user, upload, writes, input } = setup();
    const files = ["one", "two"].map(text => new File([text], "same.txt", { lastModified: 123 }));
    await upload(...files);
    expect(screen.getAllByLabelText("移除 same.txt")).toHaveLength(2);
    await user.click(screen.getAllByLabelText("移除 same.txt")[0]);
    await user.type(input, "Question{Enter}");
    await waitFor(() => expect(writes(run)).toHaveLength(1));
    expect(writes(materials)).toHaveLength(1);
    expect((writes(materials)[0].body as FormData).get("file")).toBe(files[1]);
  });
  it("binds the selected text document and actual local File only on Send, without a removed file", async () => {
    const { user, upload, picker, writes, input } = setup(url => {
      if (url === projects + "/p/materials") {
        const item = { id: "d", projectId: "p", name: "dataset.txt", mediaType: "text/plain", size: 42 };
        return Response.json([item, { ...item, projectId: "q", name: "other.txt" },
          { ...item, id: "e", name: "binary.dat", mediaType: "application/octet-stream" }]);
      }
      if (url === preview) return Response.json({ id: "d", kind: "material", hash: "verified", text: "Fitted values" });
      if (url === prepare) return Response.json([{ id: "project" }]);
    });
    const keep = sample("table.csv");
    await upload(keep, sample("ignored.txt"), keep);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "移除 ignored.txt" }));
    expect(screen.getByRole("button", { name: "移除 table.csv" })).toHaveFocus();
    const dialog = await picker();
    await user.click(dialog.getByRole("button", { name: "项目文档" }));
    await user.click(await dialog.findByRole("checkbox", { name: "dataset.txt" }));
    expect(dialog.getAllByRole("checkbox")).toHaveLength(1);
    expect(dialog.getByText("已选 1 项")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "确认添加" }));
    expect(writes(materials)).toHaveLength(0);
    expect(writes(preview)).toHaveLength(0);
    await user.type(input, "Question{Enter}");
    await waitFor(() => expect(writes(run)).toHaveLength(1));
    expect(writes(materials)).toHaveLength(1);
    expect((writes(materials)[0].body as FormData).get("file")).toBe(keep);
    expect((writes(materials)[0].headers as Headers).get("X-Sci-Station")).toBe("1");
    expect(JSON.parse(String(writes(prepare)[0].body))).toMatchObject({
      projectId: "p", citations: [{ id: "d", kind: "material", hash: "verified", quote: "Fitted values" }],
    });
    expect(JSON.parse(String(writes(run)[0].body))).toMatchObject({ material_ids: ["project", "local"] });
    expect(screen.queryByRole("list", { name: "已添加的附件" })).toBeNull();
  });

  it("aborts the first upload and never starts the next one after Stop, even if the server responds late", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    let uploads = 0;
    const { user, upload, input, writes } = setup(url => {
      if (url === materials && ++uploads === 1) return delayed;
    });
    await upload(sample("first.txt"), sample("second.txt"));
    await user.type(input, "  Question  {Enter}");
    await waitFor(() => expect(writes(materials)).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "停止生成" }));
    expect(writes(materials)[0].signal?.aborted).toBe(true);
    expect(input).toHaveValue("  Question  ");
    await act(async () => { finish(Response.json({ id: "stale" })); });
    expect(writes(materials)).toHaveLength(1);
    expect(writes(sessions)).toHaveLength(0);
    expect(writes(run)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "移除 second.txt" }));
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(writes(run)).toHaveLength(1));
    expect(JSON.parse(String(writes(run)[0].body)).material_ids).toEqual(["local"]);
  });

  it("preserves an unsent draft and its files if the user cancels leaving for settings", async () => {
    const {user, upload, input, writes} = setup();
    await upload(sample("draft.txt"));
    await user.type(input, "Keep this private");
    act(() => { navigate("/settings?project=p"); });
    expect(location.pathname).toBe("/lab");
    await user.click(await screen.findByRole("button", {name: "继续编辑"}));
    expect(input).toHaveValue("Keep this private");
    expect(screen.getByLabelText("移除 draft.txt")).toBeVisible();
    act(() => { navigate("/research?project=p"); });
    await user.click(await screen.findByRole("button", {name: "放弃修改并离开"}));
    await waitFor(() => expect(location.pathname).toBe("/research"));
    expect(writes(materials)).toHaveLength(0);
    expect(writes(sessions)).toHaveLength(0);
  });

  it("drops a pending file, its draft and its response on a new chat project or unmount", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    const { user, upload, writes, input, view } = setup(url => url === materials ? delayed : undefined);
    await upload(sample("private.txt"));
    await user.type(input, "private{Enter}");
    await waitFor(() => expect(writes(materials)).toHaveLength(1));
    act(() => { navigate("/lab?project=q"); });
    await waitFor(() => expect(writes(materials)[0].signal?.aborted).toBe(true));
    expect(input).toHaveValue("");
    expect(screen.queryByLabelText("移除 private.txt")).toBeNull();
    await upload(sample("second.txt"));
    await user.type(input, "other{Enter}");
    await waitFor(() => expect(writes(materials)).toHaveLength(2));
    view.unmount();
    expect(writes(materials)[1].signal?.aborted).toBe(true);
    await act(async () => { finish(Response.json({ id: "stale" })); });
    expect(writes(sessions)).toHaveLength(0);
    expect(writes(run)).toHaveLength(0);
  });

  it("rejects empty, oversized, excessive and unreadable inputs before starting a conversation", async () => {
    const { user, upload, writes, input } = setup(url =>
      url === materials ? Response.json({ id: "bad", read_status: "original_only", mime: "application/octet-stream" }) : undefined);
    const big = sample("large.txt");
    Object.defineProperty(big, "size", { value: MAX_MATERIAL_BYTES + 1 });
    await upload(new File([], "empty.txt"));
    expect(screen.getByRole("alert")).toHaveTextContent("empty.txt");
    await upload(big);
    expect(screen.getByRole("alert")).toHaveTextContent("12 MiB");
    await upload(...Array.from({ length: 13 }, (_, i) => sample(i + ".txt")));
    expect(screen.getByRole("alert")).toHaveTextContent("最多添加 12 项");
    expect(writes(materials)).toHaveLength(0);
    await upload(sample("unreadable.dat"));
    await user.type(input, "Question{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("未提取到可读内容");
    expect(input).toHaveValue("Question");
    expect(screen.getByLabelText("移除 unreadable.dat")).toBeVisible();
    expect(writes(sessions)).toHaveLength(0);
  });
});

describe("Roundtable attachment selection", () => {
  const plan = { question: "Question", method: "Compare", expected_result: "Summary", roles: ["a", "b", "c"] };
  const files = Array.from({ length: 13 }, (_, i) => sample(i + ".txt"));
  it("counts implicit background before any project request or upload", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected upload"));
    const { signal } = new AbortController();
    await expect(prepareRoundtableMaterials("p", [], files, "", signal, "en")).rejects.toThrow(/12 materials/);
    await expect(prepareRoundtableMaterials("p", [], files.slice(1), "context", signal, "en")).rejects.toThrow(/12 materials/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the last source independent of long background and document excerpts", async () => {
    const staged: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === check) return Response.json({ materials: [] });
      if (url === projects + "/q/files?path=a.txt") return Response.json({ text: "FIRST" + "x".repeat(4000) });
      if (url === projects + "/q/files?path=b.txt") return Response.json({ text: "LAST" });
      if (url !== materials) throw new Error(String(url));
      const file = (init?.body as FormData).get("file") as File;
      const body = await new Promise<string>(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(file);
      });
      staged.push(body);
      return Response.json({ id: "material-" + staged.length, read_status: "text" });
    });
    const sources = ["a.txt", "b.txt"].map(id => ({ id, title: id, projectId: "q", kind: "file" as const }));
    const ids = await prepareRoundtableMaterials("p", sources, [], "BACKGROUND" + "a".repeat(2100), new AbortController().signal, "en");
    expect(ids).toEqual(["material-1", "material-2", "material-3"]);
    expect(staged.map(item => item.slice(0, 1600))).toEqual([
      expect.stringContaining("BACKGROUND"), expect.stringContaining("FIRST"), expect.stringContaining("LAST"),
    ]);
  });

  it("keeps project selections that were removed from the roundtable card in the original chat", async () => {
    const group = { ...room, id: "group", conversation_mode: "roundtable", parent_session_id: room.id, parent_round: 0 };
    const { user, picker, input, writes } = setup((url, init) => {
      if (url === projects + "/p/notes") return Response.json([{ id: "keep", title: "Private" }, { id: "send", title: "Shared" }]);
      if (url === preview) return Response.json({ id: "send", text: "Shared text", hash: "hash" });
      if (url === prepare) return Response.json([{ id: "shared" }]);
      if (url === "/api/studio/roundtable-plan") return Response.json(plan);
      if (url === sessions && init.method === "POST" && JSON.parse(String(init.body)).conversation_mode === "roundtable") return Response.json(group);
      if (url === sessions + "/group/run") return Response.json(group);
    });
    const dialog = await picker();
    await user.click(dialog.getByRole("button", { name: "笔记" }));
    await user.click(await dialog.findByLabelText("Private"));
    await user.click(dialog.getByLabelText("Shared"));
    await user.click(dialog.getByRole("button", { name: "确认添加" }));
    await user.type(input, "/roundtable Question{Enter}");
    const card = within(await screen.findByRole("region", { name: "圆桌讨论工具配置卡片" }));
    await user.click(card.getByLabelText("移除 Private"));
    const start = card.getByRole("button", { name: "确认并开始" });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    await waitFor(() => expect(writes(sessions + "/group/run")).toHaveLength(1));
    expect(screen.getByLabelText("移除 Private")).toBeVisible();
    expect(screen.queryByLabelText("移除 Shared")).toBeNull();
    expect(writes(preview)).toHaveLength(1);
    expect(JSON.parse(String(writes(preview)[0].body)).location.id).toBe("send");
  });

  it("prevents excess file selection and aborts the upload batch when switching projects", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    const { user, input, writes } = setup(url => {
      if (url === materials) return delayed;
      if (url === "/api/studio/roundtable-plan") return Response.json(plan);
    });
    await user.type(input, "/roundtable Question{Enter}");
    await user.click(await screen.findByRole("button", { name: "添加讨论材料" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.upload(dialog.getByLabelText("本地文件"), files);
    expect(dialog.getByRole("button", { name: "添加" })).toBeDisabled();
    expect(dialog.getByRole("alert")).toHaveTextContent("12");
    await user.click(dialog.getByLabelText("移除 0.txt"));
    await user.click(dialog.getByRole("button", { name: "添加" }));
    const start = screen.getByRole("button", { name: "确认并开始" });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    await waitFor(() => expect(writes(materials)).toHaveLength(1));
    act(() => { navigate("/lab?project=q"); });
    expect(writes(materials)[0].signal?.aborted).toBe(true);
    await act(async () => { finish(Response.json({ id: "stale" })); });
    expect(writes(materials)).toHaveLength(1);
    expect(writes(sessions)).toHaveLength(0);
  });
});

describe("Project source boundaries", () => {
  it("ignores late results, cancels draft selections and shares only an explicit cross-project quotation", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    let signal: AbortSignal | null | undefined;
    const { picker, user, input, writes } = setup((url, init) => {
      if (url === "/api/research/papers?project=p") { signal = init.signal; return delayed; }
      if (url === projects + "/q/notes") return Response.json([
        { id: "chosen", title: "Context", projectId: "q" },
        { id: "untouched", title: "Other note", projectId: "q" },
        { id: "unrelated", title: "Wrong owner", projectId: "p" },
      ]);
      if (url === preview) return Response.json({ id: "chosen", kind: "note", hash: "verified", text: "Selected excerpt" });
    });
    const dialog = await picker();
    await user.type(dialog.getByLabelText("搜索资料"), "filtered");
    await user.selectOptions(dialog.getByLabelText("项目"), "q");
    expect(signal?.aborted).toBe(true);
    expect(dialog.getByLabelText("搜索资料")).toHaveValue("");
    await user.click(dialog.getByRole("button", { name: "笔记" }));
    await user.click(await dialog.findByLabelText("Context"));
    await act(async () => { finish(Response.json([{ id: "stale", title: "Old paper" }])); });
    expect(dialog.queryByText("Old paper")).toBeNull();
    expect(dialog.queryByText("Wrong owner")).toBeNull();
    expect(dialog.getByText(/仅分享所选资料的摘录/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "确认添加" }));
    expect(screen.getByText("Other · Context")).toBeVisible();
    expect(screen.getByLabelText("对话范围")).toHaveValue("p");
    const again = await picker();
    await user.selectOptions(again.getByLabelText("项目"), "q");
    await user.click(again.getByRole("button", { name: "笔记" }));
    await user.click(await again.findByLabelText("Other note"));
    await user.click(again.getByRole("button", { name: "取消" }));
    await user.type(input, "Question{Enter}");
    await waitFor(() => expect(writes(run)).toHaveLength(1));
    expect(writes(preview).map(init => JSON.parse(String(init.body)))).toEqual([
      { projectId: "q", location: { kind: "note", id: "chosen" } },
    ]);
    expect(writes(prepare)).toHaveLength(0);
    expect(writes(materials)).toHaveLength(0);
    expect(JSON.parse(String(writes(run)[0].body)).material_ids).toBeUndefined();
    expect(JSON.parse(String(writes(run)[0].body)).note).toContain("Context [q]\nSelected excerpt");
  });

  it("does not continue after a source project grant is revoked", async () => {
    const { picker, user, upload, input, writes } = setup((url, init) => {
      if (url === check && JSON.parse(String(init.body)).projectId === "q") {
        return Response.json({ error: "Grant revoked" }, { status: 403 });
      }
      if (url === projects + "/q/files") return Response.json(["data.txt"]);
    });
    await upload(sample("unsent.csv"));
    const dialog = await picker();
    await user.selectOptions(dialog.getByLabelText("项目"), "q");
    await user.click(dialog.getByRole("button", { name: "项目文档" }));
    await user.click(await dialog.findByLabelText("data.txt"));
    await user.click(dialog.getByRole("button", { name: "确认添加" }));
    await user.type(input, "Question{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Grant revoked");
    expect(input).toHaveValue("Question");
    expect(writes(materials)).toHaveLength(0);
    expect(writes(sessions)).toHaveLength(0);
    expect(writes(run)).toHaveLength(0);
  });

  it("never prepares a citation after Stop even if the preview resolves", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    const { picker, user, input, writes } = setup(url => {
      if (url === projects + "/p/notes") return Response.json([{ projectId: "p", id: "n", title: "Selected" }]);
      if (url === preview) return delayed;
    });
    const dialog = await picker();
    await user.click(dialog.getByRole("button", { name: "笔记" }));
    await user.click(await dialog.findByRole("checkbox", { name: "Selected" }));
    await user.click(dialog.getByRole("button", { name: "确认添加" }));
    await user.type(input, "Question{Enter}");
    await waitFor(() => expect(writes(preview)).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "停止生成" }));
    expect(writes(preview)[0].signal?.aborted).toBe(true);
    await act(async () => { finish(Response.json({ id: "n", kind: "note", text: "Late", hash: "v1" })); });
    expect(writes(prepare)).toHaveLength(0);
    expect(writes(sessions)).toHaveLength(0);
  });

  it("rejects unscoped documents, unsafe paths and removed paper membership", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "n", project_ids: ["q"] }));
    const file = { kind: "file", title: "Example", projectId: "p", id: "safe.txt" } as const;
    await expect(prepareChatAttachment({ ...file, projectId: "" }, "p")).rejects.toThrow();
    for (const id of ["../outside.txt", "path/../../data.csv", "/absolute.md", "C:\\folder\\file.txt", ".env"]) {
      await expect(prepareChatAttachment({ ...file, id }, "p")).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
    await expect(prepareChatAttachment({ ...file, id: "n", kind: "paper" }, "p")).rejects.toThrow(/no longer/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
