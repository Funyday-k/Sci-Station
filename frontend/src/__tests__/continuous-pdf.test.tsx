import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReaderPage } from "@/pages/reader/ReaderPage";
import { flushPosition, type Position } from "@/pages/reader/readingPosition";

const click = (name: string) => screen.getByRole("button", { name });
const input = () => screen.getByLabelText("当前页码");
const viewport = () => screen.getByLabelText("连续阅读 PDF");
const image = (page: number) => screen.getByRole("img", { name: "Fixture，第 " + page + " 页" });
const localUrl = "/api/research/papers/";
const rect = { x: .3, y: .65, width: .2, height: .04 };
const find = () => screen.getByRole("searchbox", { name: "查找全文" });

async function fixture(id: string, options: {
  suffix?: string;
  noOutline?: boolean;
  search?: (url: string) => Promise<Response>;
  progress?: Partial<Position>;
} = {}) {
  window.history.replaceState({}, "", "/reader?paper=" + id + (options.suffix ?? ""));
  const writes: Position[] = [];
  const paper = {
    id, title: "Fixture", revision: 1, has_pdf: true, file_sha256: "hash-" + id,
    reading_position: { sourceHash: "hash-" + id, page: 2, zoom: 1, scroll: .4, ...options.progress },
    annotations: [{ id: "mark", page: 4, rects: [rect], kind: "highlight", selected_text: "Focus" }],
  };
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-pdf-viewport") ? 560 : 0;
  });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-pdf-viewport") ? 1176 : 0;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const path = String(url);
    if (path === localUrl + id) return Response.json(paper);
    if (path.endsWith("/pages")) return Response.json({ pages: 6, outline: options.noOutline ? [] : [{ title: "Results", page: 5, depth: 0 }] });
    if (path.endsWith("/reading-position")) {
      writes.push(JSON.parse(init?.body as string));
      return new Response(null, { status: 204 });
    }
    if (path.includes("/pages/search?") && options.search) return options.search(path);
    if (/\/pages\/\d+$/.test(path)) return Response.json({
      text: "🔬 Focus", words: [{ text: "Focus", start: 3, end: 8, box: rect }],
    });
    if (path.endsWith("/body")) return Response.json({ markdown: "Converted body" });
    return Response.json([]);
  });
  const user = userEvent.setup();
  const view = render(<ReaderPage />);
  await screen.findByRole("toolbar", { name: "PDF 阅读工具" });
  return { user, writes, view };
}

describe("Continuous PDF", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("preserves the page anchor through page measurements, scaling, original PDF and text", async () => {
    const { user, writes } = await fixture("anchor");
    const tools = within(screen.getByRole("toolbar", { name: "PDF 阅读工具" }));
    expect(tools.getByLabelText("当前页码")).toHaveValue("2");
    expect(tools.getByRole("button", { name: "缩放比例" })).toHaveTextContent("100%");
    expect(screen.queryByRole("button", { name: "适合宽度" })).toBeNull();
    expect(viewport().scrollTop).toBeCloseTo((940 * Math.SQRT2 + 16) * 1.4);
    const previous = image(1);
    Object.defineProperties(previous, { naturalWidth: {value: 1000}, naturalHeight: {value: 800} });
    fireEvent.load(previous);
    expect(viewport().scrollTop).toBeCloseTo(940 * .8 + 16 + (940 * Math.SQRT2 + 16) * .4);
    fireEvent.scroll(viewport());
    await flushPosition("anchor");
    expect(writes).toHaveLength(0);
    await user.click(click("缩放比例"));
    await user.click(await screen.findByRole("button", { name: "适合宽度" }));
    expect(click("缩放比例")).toHaveTextContent("120%");
    expect(image(2).parentElement).toHaveStyle({ width: "1128px" });
    await user.click(click("缩放比例"));
    await user.click(await screen.findByRole("button", { name: "125%" }));
    expect(image(2).parentElement).toHaveStyle({ width: "1175px" });
    const y = viewport().scrollTop + 70;
    fireEvent.scroll(viewport(), { target: { scrollTop: y } });
    await flushPosition("anchor");
    const saved = writes.at(-1)!;
    expect(saved).toMatchObject({ sourceHash: "hash-anchor", page: 2, zoom: 1.25 });
    expect(saved.scroll).toBeCloseTo(.4 + 70 / (1175 * Math.SQRT2 + 16));
    for (const [action, back] of [["查看 PDF 原件", "返回进度阅读"], ["查看转换正文", "打开 PDF"]]) {
      await user.click(click("更多文献操作"));
      await user.click(click(action));
      if (back === "返回进度阅读") {
        expect(document.querySelector("iframe")?.src).toContain("#page=2&zoom=page-width");
      } else {
        expect(await screen.findByText("Converted body")).toBeVisible();
        expect(screen.queryByText(/SHA-256/)).toBeNull();
      }
      await user.click(click("更多文献操作"));
      await user.click(click(back));
      await waitFor(() => expect(input()).toHaveValue("2"));
      expect(click("缩放比例")).toHaveTextContent("125%");
      expect(viewport().scrollTop).toBeCloseTo((1175 * Math.SQRT2 + 16) * (1 + saved.scroll));
      await flushPosition("anchor");
      expect(writes.at(-1)).toEqual(saved);
    }
  });

  it("consumes an annotation deep link once and restores later progress on a history return", async () => {
    const { user, writes, view } = await fixture("jump", { suffix: "&page=4&annotation=mark" });
    expect(input()).toHaveValue("4");
    expect(viewport().scrollTop).toBeGreaterThan((940 * Math.SQRT2 + 16) * 3.5);
    await user.click(click("下一页"));
    await flushPosition("jump");
    expect(writes.at(-1)).toMatchObject({ page: 5, scroll: 0 });
    await user.click(click("更多文献操作"));
    await user.click(click("查看转换正文"));
    await user.click(click("更多文献操作"));
    await user.click(click("打开 PDF"));
    await waitFor(() => expect(input()).toHaveValue("5"));
    view.unmount();
    // This second GET returns a later independent server snapshot at page 2.
    render(<ReaderPage />);
    expect(await screen.findByLabelText("当前页码")).toHaveValue("2");
    await flushPosition("jump");
    expect(writes.at(-1)).toMatchObject({ page: 5 });
  });

  it("keeps the current page when WebKit truncates a fractional page offset", async () => {
    const { user, writes } = await fixture("rounding", { progress: {page: 1, scroll: 0} });
    const first = image(1);
    Object.defineProperties(first, {naturalWidth: {value: 1000}, naturalHeight: {value: 570}});
    fireEvent.load(first);
    await user.click(click("下一页"));
    const y = viewport().scrollTop;
    expect(y - Math.trunc(y)).toBeGreaterThan(.5);
    viewport().scrollTop = Math.trunc(y);
    fireEvent.scroll(viewport());
    expect(input()).toHaveValue("2");
    await flushPosition("rounding");
    expect(writes.at(-1)).toMatchObject({page: 2, scroll: 0});
    viewport().scrollTop -= 3;
    fireEvent.scroll(viewport());
    expect(input()).toHaveValue("1");
  });

  it("uses a local outline and thumbnails, supports manual page entry and clamps to the last page", async () => {
    const { user } = await fixture("bookmarks");
    await user.click(click("页面导航"));
    const nav = within(screen.getByRole("complementary", { name: "页面导航" }));
    await user.click(nav.getByRole("button", { name: /Results/ }));
    expect(input()).toHaveValue("5");
    await user.click(nav.getByRole("button", { name: "缩略图" }));
    expect(nav.getByRole("button", { name: "第 3 页" }).querySelector("img")?.src).toContain("/pages/3/image?v=hash-bookmarks");
    await user.click(nav.getByRole("button", { name: "第 3 页" }));
    expect(input()).toHaveValue("3");
    expect(nav.queryByRole("button", {name:"关闭页面导航"})).toBeNull();
    await user.click(click("页面导航"));
    expect(click("页面导航")).toHaveFocus();
    await user.clear(input());
    await user.type(input(), "99{Enter}");
    expect(input()).toHaveValue("6");
    expect(click("下一页")).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("未找到第 99 页");
    await user.click(click("上一页"));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.keyDown(viewport(), { key: "ArrowRight" });
    expect(input()).toHaveValue("6");
  });

  it("shows the thumbnail list directly when a PDF has no outline", async () => {
    const { user } = await fixture("no-outline", {noOutline:true});
    await user.click(click("页面导航"));
    expect(screen.queryByRole("button", {name:"目录"})).toBeNull();
    expect(screen.queryByRole("button", {name:"缩略图"})).toBeNull();
    const thumbnail = click("第 2 页");
    expect(thumbnail).toBeVisible();
    fireEvent.keyDown(thumbnail, {key:"Escape"});
    expect(click("页面导航")).toHaveFocus();
    expect(screen.queryByRole("complementary", {name:"页面导航"})).toBeNull();
  });

  it("uses native find commands, ignores late responses and positions a UTF-16 match", async () => {
    let stale!: (value: Response) => void;
    const { user } = await fixture("find", { search: url => url.endsWith("old") ?
      new Promise(resolve => { stale = resolve; }) : Promise.resolve(Response.json({ limited: true, items: [
        { page: 4, start: 3, end: 8 }, { page: 6, start: 3, end: 8 },
      ] })) });
    const command = (detail: string) => act(() => {
      expect(window.dispatchEvent(new CustomEvent("scistation:command", { detail, cancelable: true }))).toBe(false);
    });
    command("find");
    expect(find()).toHaveFocus();
    await user.type(find(), "old{Enter}");
    await user.clear(find());
    await user.type(find(), "Focus{Enter}");
    expect(await screen.findByText("1/2+")).toBeVisible();
    await waitFor(() => expect(document.querySelector('[data-pdf-page="4"] [data-pdf-match]')).toBeInTheDocument());
    expect(viewport().scrollTop).toBeGreaterThan((940 * Math.SQRT2 + 16) * 3.5);
    await act(async () => stale(Response.json({ items: [{ page: 1, start: 3, end: 8 }] })));
    expect(input()).toHaveValue("4");
    command("findNext");
    expect(input()).toHaveValue("6");
    command("findPrevious");
    expect(input()).toHaveValue("4");
    await user.keyboard("{Escape}");
    expect(click("查找全文")).toHaveFocus();
    expect(document.querySelector("[data-pdf-match]")).toBeNull();
  });

  it("does not discard the tracked position when a nearby image or the current page fails", async () => {
    const { writes } = await fixture("failure");
    fireEvent.error(image(1));
    expect(input()).toHaveValue("2");
    await act(async () => { fireEvent.error(image(2)); });
    expect(document.querySelector("iframe")?.src).toContain("#page=2&zoom=page-width");
    expect(screen.getByText(/分页加载失败/)).toBeVisible();
    await flushPosition("failure");
    expect(writes).toHaveLength(0);
  });
});
