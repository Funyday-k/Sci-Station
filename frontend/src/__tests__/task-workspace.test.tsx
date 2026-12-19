import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResearchTask } from "@/bridge/research-api";
import { navigate } from "@/bridge/router";
import { TaskWorkspace } from "@/components/tasks/TaskWorkspace";
import { monthGrid, suggestions } from "@/components/tasks/taskModel";
import { ResearchPage } from "@/pages/research/ResearchPage";

const read = { id: "scopeRead", title: "精读", status: "open", revision: 7, projectIds: ["p", "q"],
  kind: "reading", startDate: "2026-12-17", dueDate: "2026-12-20", dueTime: "13:55", priority: "high",
  relatedPaperIds: ["alpha"], tags: ["信号"], appleReminderId: "mirror" };
const project = { id: "p", name: "物理" };
const projects = [project, {id: "q", name: "分析"}];
const papers = [{ id: "alpha", title: "Signal paper", project_ids: ["p"] },
  { id: "other", title: "Other paper", project_ids: ["q"] }];
const tags = { revision: 2, tags: [
  { name: "信号", definition: {color: "#2244FF", textColor: "#ffffff"} }, { name: "图表" }, { name: "观测" }
] };
const apple = () => {
  const meta = document.createElement("meta");
  meta.name = "sci-station-runtime";
  meta.dataset.apple = "true";
  document.head.append(meta);
};
type Call = {url: string; method: string; body: Record<string, unknown>};
function server(rows: ResearchTask[], respond?: (call: Call) => Response | undefined) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method || "GET";
    const body = JSON.parse(String(init?.body || "{}"));
    const call = {url, method, body};
    calls.push(call);
    const reply = respond?.(call);
    if (reply) return reply;
    if (url.endsWith("/projects")) return Response.json(projects);
    if (url.endsWith("/task-tags")) return Response.json(tags);
    if (url.endsWith("/tasks")) return Response.json(method === "POST" ? { ...body, id: "new", revision: 1 } : rows);
    if (url.startsWith("/api/research/papers")) return Response.json(papers);
    if (method === "DELETE") return new Response(null, {status:204});
    if (url.endsWith("/tools/schedule")) return Response.json({items: []});
    if (url.endsWith("/tools/reminder-sync")) return Response.json({updated: 1, conflicts: 0});
    return Response.json({...rows[0], ...body, revision: 8});
  });
  return calls;
}

function mount(tasks: ResearchTask[], options = {}) {
  const update = vi.fn(), reload = vi.fn();
  const view = render(<TaskWorkspace projectId="p" en={false} projects={projects} papers={papers} tasks={tasks}
    busy={false} update={update} reload={reload} {...options} />);
  return {update, reload, unmount: view.unmount};
}

describe("Task calendar", () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(new Date(2026,11,18,12));
    window.history.replaceState({}, "", "/research?project=p&view=tasks");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.head.querySelector('meta[name="sci-station-runtime"]')?.remove();
    window.history.replaceState({}, "", "/");
  });

  it("uses local dates for leap years, Monday-start grids and weekend shortcuts", () => {
    expect(monthGrid("2024-02-14")).toContain("2024-02-29");
    expect(monthGrid("2026-12-18")[0]).toBe("2026-11-30");
    expect(suggestions("2026-12-20", false).map(x => x.date)).toEqual([
      "2026-12-20", "2026-12-21", "2026-12-26", "2026-12-21", "",
    ]);
  });

  it("restores a selected day and the daily filter on return without creating a history step for every date", async () => {
    server([read]);
    const user = userEvent.setup();
    const {unmount} = mount([read]);
    const length = history.length;
    await user.click(screen.getByRole("button",{name:/2026-12-24/}));
    await waitFor(() => expect(new URLSearchParams(location.search).get("date")).toBe("2026-12-24"));
    expect(history.length).toBe(length);
    unmount();
    mount([read]);
    expect(screen.getByRole("button",{name:"显示全部日期"})).toBeVisible();
    expect(screen.queryByText("精读", {selector:"button"})).toBeNull();
    await user.click(screen.getByRole("button",{name:"显示全部日期"}));
    expect(new URLSearchParams(location.search).has("date")).toBe(false);
    expect(screen.getByText("精读", {selector:"button"})).toBeVisible();
  });

  it("creates one dated reading task across projects, then reuses its operation ID after a lost response", async () => {
    let first = true;
    const calls = server([], ({method}) => {
      if (method === "POST" && first) { first = false; return Response.json({error:"网络中断"}, {status:503}); }
    });
    const {update} = mount([]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button",{name:/2026-12-20/}));
    await user.click(screen.getByRole("button",{name:"当天添加任务"}));
    const editor = within(await screen.findByRole("dialog"));
    expect(editor.getByLabelText("截止日期")).toHaveValue("2026-12-20");
    await user.type(editor.getByLabelText("任务标题"),"核对谱线");
    await user.selectOptions(editor.getByLabelText(/^类型/),"reading");
    await user.selectOptions(editor.getByLabelText(/^优先级/),"high");
    await user.click(editor.getByLabelText("分析"));
    await user.click(await editor.findByLabelText("Signal paper"));
    await user.type(editor.getByRole("textbox",{name:"标签"}),"曝光,谱线,曝光");
    fireEvent.change(editor.getByLabelText("截止时间"),{target:{value:"16:30"}});
    await user.click(editor.getByRole("button",{name:"添加"}));
    expect(await editor.findByRole("alert")).toHaveTextContent("网络中断");
    await user.click(editor.getByLabelText("物理"));
    await user.click(editor.getByRole("button",{name:"添加"}));
    await waitFor(()=>expect(update).toHaveBeenCalledOnce());
    const writes = calls.filter(c=>c.method==="POST");
    expect(writes[0].body).toMatchObject({projectIds:["p","q"],kind:"reading",priority:"high",
      title:"核对谱线", tags:["曝光","谱线"], relatedPaperIds:["alpha"],dueTime:"16:30",dueDate:"2026-12-20"});
    expect(writes[1].url).toBe(writes[0].url);
    expect(writes[1].body.idempotencyKey).toEqual(writes[0].body.idempotencyKey);
    expect(writes[1].body.idempotencyKey).toBeTruthy();
  });

  it("does not silently replace a start-only date or remove associations while editing the title", async () => {
    const single = {...read, dueDate:"",dueTime:""};
    const calls = server([single]);
    mount([single],{requestedTask:read.id});
    const user = userEvent.setup();
    const editor = within(await screen.findByRole("dialog"));
    expect(editor.getByLabelText("开始日期")).toHaveValue("2026-12-17");
    fireEvent.change(editor.getByLabelText("截止时间"),{target:{value:"16:30"}});
    await user.click(editor.getByRole("button",{name:"保存"}));
    expect(await editor.findByRole("alert")).toHaveTextContent("请先选择截止日期");
    fireEvent.change(editor.getByLabelText("截止时间"),{target:{value:""}});
    await user.type(editor.getByLabelText("任务标题"),"正文");
    await user.click(editor.getByRole("button",{name:"保存"}));
    await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter(c=>c.method==="PATCH").map(c=>c.body)).toEqual([{title:"精读正文",revision:7}]);
  });

  it("preserves tag text colors and selects the union of multiple tags in both list and card views", async () => {
    const rows = [read, {...read,id:"t2",title:"成图",tags:["图表"]}, {...read,id:"t3",title:"曝光",tags:["观测"]}];
    const calls = server(rows);
    mount(rows);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button",{name:"筛选"}));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByLabelText("信号"));
    await user.click(dialog.getByLabelText("图表"));
    await user.click(dialog.getByText("管理任务标签"));
    await user.click(dialog.getByRole("button",{name:"信号"}));
    fireEvent.change(dialog.getByLabelText("背景色"),{target:{value:"#114477"}});
    await user.click(dialog.getByRole("button",{name:"保存标签"}));
    await waitFor(()=>expect(calls.find(c=>c.method==="PATCH")?.body).toMatchObject({
      name:"信号",operation:"set",revision:2,color:"#114477",textColor:"#ffffff",
    }));
    await user.click(dialog.getByRole("button",{name:"应用"}));
    await user.click(screen.getByRole("button",{name:"卡片视图"}));
    expect(screen.getByRole("button",{name:"完成 · 精读"})).toBeVisible();
    expect(screen.getByRole("button",{name:"完成 · 成图"})).toBeVisible();
    expect(screen.queryByRole("button",{name:"完成 · 曝光"})).toBeNull();
  });

  it("keeps all-day events and overlapping tasks, deduplicates linked reminders and never prompts on a read", async () => {
    apple();
    const calls = server([read],({url})=>url.endsWith("/schedule") ? Response.json({items:[
      {kind:"event",start:"2026-12-17T21:00:00",end:"2026-12-18T05:00:00",title:"跨夜观测",calendar:"天文台"},
      {kind:"event",start:"2026-12-18T00:00:00",end:"2026-12-19T00:00:00",allDay:true,title:"研讨会",calendar:"会议"},
      {kind:"reminder",start:"2026-12-18T00:00:00",title:"不该重复",id:"mirror"},
    ]}) : undefined);
    mount([read]);
    const user = userEvent.setup();
    const agenda=within(screen.getByLabelText("任务日历"));
    expect(await agenda.findByText("跨夜观测")).toBeVisible();
    expect(agenda.getByText("延续")).toBeVisible();
    expect(agenda.getByText("研讨会").closest("li")).toHaveTextContent("全天");
    expect(agenda.queryByText("不该重复")).toBeNull();
    expect(agenda.getByText("精读").closest("li")).not.toHaveTextContent("13:55");
    expect(calls.find(c=>c.url.endsWith("/schedule"))?.body.prompt).toBe(false);
    await user.click(agenda.getByRole("button",{name:"刷新日程"}));
    expect(calls.some(c=>c.url.endsWith("/reminder-sync"))).toBe(false);
    await user.click(agenda.getByRole("button",{name:/从 Apple 提醒事项更新/}));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button",{name:"更新"}));
    expect(await agenda.findByRole("status")).toHaveTextContent("已更新 1 项");
    expect(calls.find(c=>c.url.endsWith("/reminder-sync"))?.body).toMatchObject({project:"p",prompt:false});
  });

  it("reauthorizes the scope and respects a task locator when navigating directly between projects", async () => {
    const next={...read,id:"other",projectIds:["q"],status:"done",title:"复查"};
    const calls = server([],({url,method})=>{
      if(method==="GET" && url.endsWith("/p/tasks"))return Response.json([read]);
      if(method==="GET" && url.endsWith("/q/tasks"))return Response.json([next]);
      if(method==="PATCH")return Response.json({...next,status:"open",revision:8});
    });
    const user = userEvent.setup();
    render(<ResearchPage />);
    await screen.findByRole("button",{name:"完成 · 精读"});
    act(()=>navigate("/research?project=q&view=tasks&task=other"));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByLabelText("任务标题")).toHaveValue("复查");
    await user.click(dialog.getByRole("button",{name:"取消"}));
    await user.click(await screen.findByRole("button",{name:"重新打开 · 复查"}));
    expect(calls.find(c=>c.method==="PATCH")?.url).toBe("/api/research/projects/q/tasks/other");
    expect(new URLSearchParams(location.search).has("task")).toBe(false);
    act(()=>navigate("/research?project=q&view=tasks&task=outside"));
    expect(await screen.findByRole("alert")).toHaveTextContent("当前范围内找不到该任务");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a modified task on Escape and lets the user reject leaving an unfinished edit", async () => {
    server([read]);
    mount([read]);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button",{name:"精读"})[0]);
    await user.type(await screen.findByLabelText("任务标题"),"草稿");
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button",{name:"继续编辑"}));
    expect(await screen.findByLabelText("任务标题")).toHaveValue("精读草稿");
    act(()=>{navigate("/lab");});
    expect(location.pathname).toBe("/research");
    await user.click(await screen.findByRole("button",{name:"放弃修改"}));
    expect(location.pathname).toBe("/lab");
  });

  it("does not confuse a reminder authorization failure with a task revision conflict", async()=>{
    apple();
    const calls = server([read],({url}) => url.endsWith("/tools/reminder")
      ? Response.json({error:"请授权提醒事项"},{status:409}) : undefined);
    const user = userEvent.setup();
    mount([read],{requestedTask:read.id});
    await user.click(await screen.findByRole("button",{name:"更新 Apple 提醒事项"}));
    expect(calls.some(c=>c.url.endsWith("/tools/reminder"))).toBe(false);
    await user.click(screen.getByRole("button",{name:"发布"}));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByRole("alert")).toHaveTextContent("请授权提醒事项");
    expect(calls.find(c=>c.url.endsWith("/tools/reminder"))?.body).toEqual({project:"p",task:read.id,revision:7});
    await user.click(dialog.getByRole("button",{name:"返回"}));
    expect(screen.getByRole("button",{name:"保存"})).toBeEnabled();
    expect(screen.queryByText(/草稿仍保留/)).toBeNull();
  });

  it("shows an unassigned task once on Home and uses the workspace endpoint to complete it", async()=>{
    const only={id:"unassigned",projectIds:[],status:"open",revision:6,title:"核对未分配记录"};
    const calls = server([],({url,method})=>{
      if (url === "/api/research/tasks") return Response.json([only]);
      if (method==="PATCH") return Response.json({...only,status:"done",revision:7});
    });
    window.history.replaceState({}, "", "/research");
    const user = userEvent.setup();
    render(<ResearchPage/>);
    const checkbox = await screen.findByRole("checkbox",{name:only.title});
    await user.click(checkbox);
    await waitFor(()=>expect(screen.queryByRole("checkbox",{name:only.title})).toBeNull());
    expect(calls.find(c=>c.method==="PATCH")?.url).toBe("/api/research/tasks/unassigned");
    expect(screen.getByText("0 项待办")).toBeVisible();
  });

  it("keeps a revision conflict open and requires confirmation before deleting from all memberships", async () => {
    const calls = server([read],({method})=>method==="PATCH" ? Response.json({error:"任务已更改"},{status:409}):undefined);
    const {update} = mount([read]);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button",{name:"精读"})[0]);
    const editor = within(await screen.findByRole("dialog"));
    await user.type(editor.getByLabelText("任务标题"),"正文");
    await user.click(editor.getByRole("button",{name:"保存"}));
    expect(await editor.findByRole("alert")).toHaveTextContent("草稿仍保留");
    expect(editor.getByLabelText("任务标题")).toHaveValue("精读正文");
    expect(editor.getByRole("button",{name:"保存"})).toBeDisabled();
    await user.click(editor.getByRole("button",{name:"取消"}));
    await user.click(screen.getAllByRole("button",{name:"精读"})[0]);
    await user.click(screen.getByRole("button",{name:"删除任务"}));
    expect(calls.some(c=>c.method==="DELETE")).toBe(false);
    await user.click(screen.getByRole("button",{name:"确认删除"}));
    expect(calls.find(c=>c.method==="DELETE")?.url).toBe("/api/research/projects/p/tasks/scopeRead?revision=7");
    await waitFor(()=>expect(update).toHaveBeenCalledWith("p",read,true));
  });
});
