import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResearchPage } from "@/pages/research/ResearchPage";

const endpoint = "/api/research/projects";

describe("Project management", () => {
  beforeEach(() => {
    // Use fresh browser storage on each test, including Node versions that
    // expose a different global localStorage implementation from jsdom.
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("loads tasks without visiting each project and updates every copy of a shared task", async () => {
    window.history.replaceState({}, "", "/research?view=projects");
    const shared = {id: "t1", title: "检查观测时间", status: "open", revision: 3};
    const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === endpoint) return Response.json([{id: "a", name: "观测数据"}, {id: "b", name: "时间序列"}]);
      if (url === endpoint + "/a/tasks") return Response.json([
        {id: "done", title: "已完成任务", status: "done"},
        {id: "cancel", title: "已取消任务", status: "cancelled"},
        shared,
        {id: "pending", title: "拟合本底", status: "inProgress", revision: 2},
        {id: "third", title: "统一图例", status: "open", revision: 1},
      ]);
      if (url === endpoint + "/b/tasks") return Response.json([shared]);
      if (url === endpoint + "/a/tasks/t1" && init?.method === "PATCH") return Response.json({...shared, status: "done", revision: 4});
      return Response.json([]);
    });
    render(<ResearchPage />);
    const first = within(await screen.findByRole("region", {name: "观测数据"}));
    const second = within(screen.getByRole("region", {name: "时间序列"}));
    expect(await first.findByRole("link", {name: "3 项待办"})).toHaveAttribute("href", "/research?project=a&view=tasks");
    expect(first.getByText("拟合本底")).toBeVisible();
    expect(first.queryByText("统一图例")).toBeNull();
    expect(first.queryByText(/已完成任务|已取消任务/)).toBeNull();
    await userEvent.setup().click(first.getByRole("checkbox", {name: shared.title}));
    expect(calls).toHaveBeenCalledWith(endpoint + "/a/tasks/t1", expect.objectContaining({
      method: "PATCH", body: JSON.stringify({status: "done", revision: 3}),
    }));
    expect(await first.findByText("2 项待办")).toBeVisible();
    expect(first.getByText("统一图例")).toBeVisible();
    expect(second.getByText("0 项待办")).toBeVisible();
    expect(second.queryByText("暂无待办事项。")).toBeNull();
  });

  it("distinguishes failed reads from an empty task list, and supports retry in English", async () => {
    window.history.replaceState({}, "", "/research?view=projects");
    let fail = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      if (input === "/api/research/interface") return Response.json({language: "en"});
      if (input === endpoint) return Response.json([{id: "a", name: "Sky"}]);
      if (input === endpoint + "/a/tasks" && fail) return Response.json({error: "offline"}, {status: 503});
      return Response.json([]);
    });
    render(<ResearchPage />);
    const retry = await screen.findByRole("button", {name: "Retry"});
    expect(screen.getByText("— open tasks")).toBeVisible();
    expect(screen.queryByText("0 open tasks")).toBeNull();
    fail = false;
    await userEvent.setup().click(retry);
    expect(await screen.findByText("0 open tasks")).toBeVisible();
  });

  it("refreshes after an edit conflict without replacing the draft or replaying it", async () => {
    window.history.replaceState({}, "", "/research?view=projects");
    const user = userEvent.setup();
    let writes = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (input === endpoint) return Response.json([{id: "atlas", name: writes ? "Updated" : "Original", revision: writes ? 2 : 1}]);
      if (input === endpoint + "/atlas" && init?.method === "PATCH") {
        writes++;
        return Response.json({error: "内容已改变"}, {status: 409});
      }
      return Response.json([]);
    });
    render(<ResearchPage />);
    fireEvent.contextMenu(await screen.findByRole("region", {name: "Original"}));
    await user.click(await screen.findByRole("menuitem", {name: "编辑"}));
    const dialog = within(await screen.findByRole("dialog", {name: "编辑项目"}));
    await user.type(dialog.getByLabelText("项目名称"), " draft");
    await user.click(dialog.getByRole("button", {name: "保存更改"}));
    expect(await dialog.findByRole("alert")).toHaveTextContent("草稿仍保留");
    expect(dialog.getByLabelText("项目名称")).toHaveValue("Original draft");
    expect(dialog.getByRole("button", {name: "保存更改"})).toBeDisabled();
    await user.click(dialog.getByRole("button", {name: "取消"}));
    fireEvent.contextMenu(await screen.findByRole("region", {name: "Updated"}));
    await user.click(await screen.findByRole("menuitem", {name: "编辑"}));
    expect(await screen.findByLabelText("项目名称")).toHaveValue("Updated");
    expect(writes).toBe(1);
  });

  it.each(["archive", "restore"])("refreshes %s conflicts and requires a new decision", async action => {
    window.history.replaceState({}, "", "/research?view=projects");
    const user = userEvent.setup();
    let writes = 0;
    const archive = action === "archive";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (input === (archive ? endpoint : endpoint + "?archived=1")) {
        return Response.json([{id: "atlas", name: writes ? "Updated" : "Original", revision: writes ? 2 : 1}]);
      }
      if (init?.method === (archive ? "DELETE" : "POST") && String(input).startsWith(endpoint + "/atlas")) {
        writes++;
        return Response.json({error: "内容已改变"}, {status: 409});
      }
      return Response.json([]);
    });
    render(<ResearchPage />);
    if (archive) {
      fireEvent.contextMenu(await screen.findByRole("region", {name: "Original"}));
      await user.click(await screen.findByRole("menuitem", {name: "归档"}));
      await user.click(await screen.findByRole("button", {name: "归档"}));
    } else {
      await user.click(await screen.findByText(/已归档项目/));
      await user.click(screen.getByRole("button", {name: "恢复项目"}));
    }
    expect(await screen.findByRole("alert")).toHaveTextContent("核对最新项目信息");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await within(screen.getByRole("main")).findByText("Updated")).toBeVisible();
    expect(writes).toBe(1);
  });

  it("edits metadata without touching grants and requires confirmation to archive, then restores", async () => {
    window.history.replaceState({}, "", "/research?view=projects");
    let project = {id: "atlas", name: "Atlas", description: "原说明", revision: 3, badgeShape: "hex", colorHex: "#123456"};
    let archived = false;
    const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (input === endpoint) return Response.json(archived ? [] : [project]);
      if (input === endpoint + "?archived=1") return Response.json(archived ? [project] : []);
      if (input === endpoint + "/atlas" && init?.method === "PATCH") {
        project = {...project, ...JSON.parse(String(init.body)), revision: 4};
        return Response.json(project);
      }
      if (input === endpoint + "/atlas?revision=4" && init?.method === "DELETE") {
        archived = true;
        project.revision = 5;
        return new Response(null, {status: 204});
      }
      if (input === endpoint + "/atlas/restore" && init?.method === "POST") {
        archived = false;
        project.revision = 6;
        return Response.json(project);
      }
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<ResearchPage />);
    fireEvent.contextMenu(await screen.findByRole("region", {name: "Atlas"}));
    await user.click(await screen.findByRole("menuitem", {name: "编辑"}));
    const dialog = within(await screen.findByRole("dialog", {name: "编辑项目"}));
    expect(dialog.getByLabelText("项目名称")).toHaveValue("Atlas");
    expect(dialog.queryByText("项目文件夹")).toBeNull();
    await user.type(dialog.getByLabelText("项目名称"), " II");
    await user.click(dialog.getByRole("button", {name: "保存更改"}));
    const saveRequest = calls.mock.calls.find(([url]) => url === endpoint + "/atlas")?.[1];
    expect(JSON.parse(String(saveRequest?.body))).toEqual({
      name: "Atlas II", description: "原说明", colorHex: "#123456", revision: 3, badgeShape: "hex", badgeLabel: "",
    });
    fireEvent.contextMenu(await screen.findByRole("region", {name: "Atlas II"}));
    await user.click(await screen.findByRole("menuitem", {name: "归档"}));
    const confirm = within(await screen.findByRole("dialog", {name: "归档项目"}));
    expect(archived).toBe(false);
    await user.click(confirm.getByRole("button", {name: "归档"}));
    await user.click(await screen.findByText(/已归档项目/));
    expect(screen.queryByRole("region", {name: "Atlas II"})).toBeNull();
    await user.click(screen.getByRole("button", {name: "恢复项目"}));
    await waitFor(() => expect(screen.getByRole("region", {name: "Atlas II"})).toBeVisible());
    expect(calls).toHaveBeenCalledWith(endpoint + "/atlas/restore", expect.objectContaining({
      method: "POST", body: JSON.stringify({revision: 5}),
    }));
  });

  it("opens the card directly and trashes only after a revision-checked review", async () => {
    window.history.replaceState({}, "", "/research?view=projects");
    let trashed = false;
    const record = { id: "card", name: "Solar", revision: 3 };
    const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === endpoint) return Response.json(trashed ? [] : [record]);
      if (url === endpoint + "?trashed=1") return Response.json(trashed ? [{...record, revision: 4}] : []);
      if (url === endpoint + "/card/trash" && init?.method === "POST") {
        trashed = true;
        return new Response(null, {status: 204});
      }
      if (url === endpoint + "/card/restore") {
        trashed = false;
        return Response.json({...record, revision: 5});
      }
      return Response.json([]);
    });
    const user = userEvent.setup();
    render(<ResearchPage />);
    const card = await screen.findByRole("region", {name:"Solar"});
    expect(card.querySelector("footer")).toBeNull();
    const title = within(card).getByRole("link", {name:"Solar"});
    title.focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.click(await screen.findByRole("menuitem", {name:"删除"}));
    await user.click(await screen.findByRole("button", {name:"取消"}));
    expect(trashed).toBe(false);
    fireEvent.contextMenu(card);
    await user.click(await screen.findByRole("menuitem", {name:"删除"}));
    await user.click(await screen.findByRole("button", {name:"移入回收站"}));
    await user.click(await screen.findByText(/项目回收站/));
    expect(calls).toHaveBeenCalledWith(endpoint+"/card/trash", expect.objectContaining({method:"POST",body:'{"revision":3}'}));
    await user.click(screen.getByRole("button", {name:"恢复项目"}));
    await user.click(await screen.findByRole("region", {name:"Solar"}));
    expect(new URLSearchParams(location.search).get("project")).toBe("card");
  });
});
