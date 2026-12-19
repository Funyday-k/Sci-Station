import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { navigate, useAppLocation, useSpaLeaveGuard } from "@/bridge/router";
import { ReaderPage } from "@/pages/reader/ReaderPage";
import { PaperTabs } from "@/components/research/PaperTabs";

function Navigator() {
  const {pathname}=useAppLocation();
  return pathname === "/reader" ? <ReaderPage /> : <PaperTabs en={false} />;
}

describe("Open papers",()=>{
  afterEach(()=>{
    vi.restoreAllMocks();
    window.history.replaceState({},"","/");
  });
  it("retains tabs during library visits, closes a loading tab immediately and ignores a late reply",async()=>{
    const user=userEvent.setup();
    window.history.replaceState({},"","/reader?paper=one&project=p");
    const first={id:"one",title:"First paper",has_pdf:true,project_ids:["p"]};
    const second={id:"two",title:"Second paper",has_pdf:true};
    let release!: (r:Response)=>void;
    let wait=false;
    vi.spyOn(globalThis,"fetch").mockImplementation(async url=>{
      if(url==="/api/research/projects") return Response.json([{id:"p",name:"Space"}]);
      if(String(url).endsWith("/papers/one"))return Response.json(first);
      if(String(url).endsWith("/papers/two"))return wait
        ? new Promise<Response>(resolve=>{release=resolve;}) : Response.json(second);
      return Response.json([]);
    });
    render(<Navigator/>);
    await screen.findByRole("button",{name:first.title});
    expect(screen.getByRole("link",{name:"返回文献库"})).toHaveAttribute("href","/research?view=library&project=p");
    act(()=>navigate("/research?view=library"));
    expect(await screen.findByRole("button",{name:first.title})).toBeVisible();
    act(()=>navigate("/reader?paper=two"));
    await screen.findByRole("button",{name:second.title});
    const list=()=>within(screen.getByRole("navigation",{name:"已打开的论文"}));
    await user.click(list().getByRole("button",{name:first.title}));
    await waitFor(()=>expect(list().getByRole("button",{name:first.title})).toHaveAttribute("aria-current","page"));
    wait=true;
    await user.click(list().getByRole("button",{name:second.title}));
    await waitFor(()=>expect(release).toBeTypeOf("function"));
    await user.click(list().getByRole("button",{name:"关闭标签 · Second paper"}));
    expect(new URLSearchParams(location.search).get("paper")).toBe(first.id);
    await act(async()=>release(Response.json(second)));
    await waitFor(()=>expect(list().queryByRole("button",{name:second.title})).toBeNull());
    expect(list().getAllByRole("button",{name:first.title})).toHaveLength(1);
    await user.click(list().getByRole("button",{name:"关闭标签 · First paper"}));
    expect(location.pathname+location.search).toBe("/research?view=library&project=p");
    expect(await screen.queryByRole("button",{name:first.title})).toBeNull();
  });

  it("removes a tab only after a pending navigation is actually accepted", async()=>{
    let resume: (()=>void) | undefined;
    let dirty=true;
    function WithDraft(){
      useSpaLeaveGuard(retry=>{if(!dirty)return true;resume=retry;return false;});
      const {pathname}=useAppLocation();
      return <PaperTabs en reader={pathname==="/reader"} active={pathname==="/reader"?{id:"third",title:"Draft"}:null}/>;
    }
    window.history.replaceState({},"","/reader?paper=third");
    const user=userEvent.setup();
    render(<WithDraft/>);
    await user.click(screen.getByRole("button",{name:"Close tab · Draft"}));
    expect(screen.getByRole("button",{name:"Draft"})).toBeVisible();
    expect(location.pathname).toBe("/reader");
    dirty=false;
    act(()=>resume?.());
    await waitFor(()=>expect(screen.queryByRole("button",{name:"Draft"})).toBeNull());
    expect(location.pathname).toBe("/research");
  });

  it("drops stale project context for papers removed from a project",async()=>{
    window.history.replaceState({},"","/reader?paper=left&project=previous");
    vi.spyOn(globalThis,"fetch").mockImplementation(async url=>Response.json(
      String(url).endsWith("/papers/left")?{id:"left",title:"Moved paper",project_ids:["current"],has_pdf:true}:
        url==="/api/research/projects"?[{id:"previous",name:"Former"}]:[]));
    render(<ReaderPage/>);
    await screen.findByRole("button",{name:"Moved paper"});
    expect(screen.getByRole("link",{name:"返回文献库"})).toHaveAttribute("href","/research?view=library");
    await userEvent.setup().click(screen.getByRole("button",{name:"更多文献操作"}));
    expect(screen.getByRole("link",{name:"在 AI 助手中追问"})).toHaveAttribute("href","/lab?paper=left");
  });
});
