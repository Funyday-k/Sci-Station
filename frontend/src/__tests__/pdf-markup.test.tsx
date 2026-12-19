import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaperAnnotation, ResearchPaper } from "@/bridge/research-api";
import { createAnnotationStore } from "@/components/research/annotationDrafts";
import { PaperDetailsPane } from "@/components/research/PaperDetailsPane";
import { paperFields } from "@/components/research/libraryDisplay";
import { PdfMarkupLayer, PdfMarkupProvider, PdfMarkupTools, type PdfPageData } from "@/pages/reader/PdfMarkup";

const box = {x: .1, y: .2, width: .1, height: .03};
const pages: PdfPageData[] = [
  {page: 1, text: "🔎A  beta\nleft right", words: [
    {text: "🔎A", start: 0, end: 3, box}, {text: "beta", start: 5, end: 9, box: {...box, x: .21}},
    {text: "left", start: 10, end: 14, box: {...box, y: .3}},
    {text: "right", start: 15, end: 20, box: {...box, x: .65, y: .3}},
  ]},
  {page: 2, text: "gamma", ocr: true, words: [{text: "gamma", start: 0, end: 5, box}]},
];
const existing: PaperAnnotation = {id: "a", page: 1, kind: "underline", rects: [box], color: "#123456",
  note: "Original", selected_text: "🔎A", selectionStart: 0, selectionEnd: 3};
const paper: ResearchPaper = {id: "p1", file_sha256: "origin", has_pdf: true, revision: 3, annotations: []};
const api = "/api/research/papers/p1";
const btn = (name: string) => screen.getByRole("button", {name});
const firstPage = () => document.querySelectorAll<HTMLElement>("[data-pdf-words]")[0];

function mount(initial = paper, data = pages, drafts = createAnnotationStore()) {
  const open = vi.fn();
  const onPage = vi.fn();
  function Host({width}: {width: number}) {
    const [record, update] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [show, setShow] = useState(0);
    const props = {en: true, paper: record, drafts, busy, onBusy: setBusy, onChange: update};
    const pane = {en: true, width: 320, annotationRequest: show, onClose: () => setShow(0)};
    return <><PdfMarkupProvider {...props} onShowAnnotations={() => {open(); setShow(n => n + 1);}}>
      <PdfMarkupTools />
      <div data-pdf-viewport="" data-pdf-page-count={data.length}>
        {data.map(page => <div data-pdf-page={page.page} key={page.page}>
          <PdfMarkupLayer width={width} height={width * 1.5} page={page.page!} data={page} />
        </div>)}
      </div>
    </PdfMarkupProvider>
    {show > 0 && <PaperDetailsPane {...pane} record={{...props, onPage, allTags: [],
      row: {paper: record, values: paperFields(record, new Map(), true)}}} />}
    </>;
  }
  const view = render(<Host width={600} />);
  return {drafts, open, onPage, user: userEvent.setup(), unmount: view.unmount, resize: (width: number) => view.rerender(<Host width={width} />)};
}

function drag(startWord: number, start: number, endWord: number, end: number) {
  const words = document.querySelectorAll("[data-word]");
  fireEvent.pointerDown(words[startWord], {button: 0, clientX: 45, clientY: 15});
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(words[startWord].firstChild!, start);
  range.setEnd(words[endWord].firstChild!, end);
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.pointerUp(words[endWord], {clientX: 185, clientY: 75});
}

function stubApi(...results: Response[]) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    const response = results.shift();
    if (!response) throw new Error("unexpected fetch");
    return response;
  });
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, this.closest("[data-pdf-page]")?.getAttribute("data-pdf-page") === "2" ? 450 : 0, 600, 900);
  });
});
afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

describe("PDF markup", () => {
  it.each([false, true])("anchors a drag from word spacing on a scrolled page, backwards=%s", async reverse => {
    const saved = stubApi(Response.json(existing), Response.json({...paper, revision: 4, annotations: [existing]}));
    const {user} = mount(paper, [{page:1, text:"Heading\nEntry 5. The first ledger", words:[
      {text:"Heading", start:0, box:{...box, y:.04}},
      {text:"Entry", start:8, box},
      {text:"5.", start:14, box:{...box, x:.21, width:.03}},
      {text:"The", start:17, box:{...box, x:.25, width:.06}},
      {text:"first", start:21, box:{...box, x:.32}},
      {text:"ledger", start:27, box:{...box, x:.43}},
    ]}]);
    const layer = firstPage().firstElementChild!;
    vi.spyOn(layer, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -135, 600, 900));
    const startX = reverse ? 318 : 149;
    const endX = reverse ? 149 : 318;
    const start = {clientX:startX, clientY:57, button:0};
    fireEvent.pointerDown(layer, start);
    fireEvent.mouseDown(layer, {...start, detail:1});
    // Reproduce WebKit selecting everything from the start of the layer.
    window.getSelection()!.setBaseAndExtent(layer, 0, layer.lastElementChild!.firstChild!, 6);
    fireEvent.pointerMove(layer, {clientX:endX, clientY:57});
    fireEvent.pointerUp(layer, {clientX:endX, clientY:57});
    const setData = vi.fn();
    fireEvent.copy(document, {clipboardData:{setData}});
    expect(setData).toHaveBeenCalledWith("text/plain", "The first ledger");
    await user.click(btn("Mark selection"));
    await user.click(btn("Apply"));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
    const payload = JSON.parse(String(saved.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({selectionStart:17, selectionEnd:33, selected_text:"The first ledger"});
    expect(payload.rects).toHaveLength(1);
    expect(payload.rects[0].x).toBeCloseTo(.25);
    expect(payload.rects[0].width).toBeCloseTo(.28);
  });

  it("does not attach unlocated text to a quote or split a surrogate pair", async () => {
    const {user,drafts} = mount(paper, [{page:1, text:"🔎 missing B", words:[
      {text:"🔎", start:0, box}, {text:"B", start:11, box:{...box,x:.35}},
    ]}]);
    drag(0, 0, 1, 1);
    expect(screen.queryByRole("button", {name:"Mark selection"})).toBeNull();
    drag(0, 0, 0, 1);
    await user.click(btn("Annotate selection"));
    expect(drafts.read(paper.id).markup!.marks[0]).toMatchObject({selected_text:"🔎", selectionStart:0, selectionEnd:2});
  });

  it.each([
    {rotation: 0, text: "Wi", first: [.1, .2, .08, .03], second: [.18, .2, .02, .03]},
    {rotation: 90, text: "Wi", first: [.4, .1, .03, .08], second: [.4, .18, .03, .02]},
    {rotation: 0, text: "אב", first: [.18, .2, .02, .03], second: [.1, .2, .08, .03]},
  ])("uses PDFKit per-glyph positions for $text at $rotation degrees", async ({rotation, text, first, second}) => {
    const page: PdfPageData = {page: 1, rotation, text, words: [{text, start: 0, end: 2,
      box: rotation === 90 ? {x: .4, y: .1, width: .03, height: .1} : box, glyphs: [
        [1, first[0], first[1], first[2], first[3]], [2, second[0], second[1], second[2], second[3]],
      ]}]};
    const {user, drafts} = mount(paper, [page]);
    drag(1, 0, 1, 1);
    await user.click(btn("Annotate selection"));
    const mark = drafts.read(paper.id).markup!.marks[0];
    expect(mark.selected_text).toBe(text[1]);
    expect(mark.selectionStart).toBe(1);
    const rect = mark.rects![0];
    for (const [i, value] of [rect.x, rect.y, rect.width, rect.height].entries()) expect(value).toBeCloseTo(second[i]);
  });

  it("marks a partial UTF-16 selection with source whitespace, preserving column gaps", async () => {
    const fetch = stubApi(Response.json({...existing}), Response.json({...paper, revision: 4, annotations: [existing]}));
    const {user, drafts} = mount();
    drag(0, 2, 3, 3);
    await user.click(btn("Mark selection"));
    await user.click(btn("Strikethrough"));
    await user.click(btn("Pink"));
    expect(fetch).not.toHaveBeenCalled();
    await user.click(btn("Apply"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const [path, init] = fetch.mock.calls[0];
    expect(path).toBe(api + "/annotations?revision=3");
    expect(init?.method).toBe("POST");
    const payload = JSON.parse(String(init?.body));
    expect(payload).toMatchObject({page: 1, kind: "strikeout", color: "#e4a5ba", selected_text: "A  beta\nleft rig", selectionStart: 2, selectionEnd: 18});
    expect(payload.rects).toHaveLength(3);
    expect(payload.rects[0].x).toBeCloseTo(.1 + .1 * 2 / 3);
    expect(payload.rects[2].width).toBeCloseTo(.06);
    expect(drafts.isDirty()).toBe(false);
  });

  it("arms a tool before selection, preserves OCR, and retries only unwritten pages", async () => {
    const second = {...existing, page: 2, id: "b", selected_text: "gamma"};
    const fetch = stubApi(Response.json(existing), Response.json({}, {status: 500}),
      Response.json({...paper, revision: 4, annotations: [existing]}), Response.json(second),
      Response.json({...paper, revision: 5, annotations: [existing, second]}));
    const {user, drafts} = mount();
    await user.click(btn("Text markup"));
    await user.click(btn("Green"));
    await user.click(btn("Underline"));
    drag(2, 0, 4, 5);
    expect(await screen.findByRole("alert")).toHaveTextContent("Only unsaved pages");
    expect(drafts.isDirty()).toBe(true);
    expect(drafts.read("p1").markup?.marks).toHaveLength(1);
    expect(drafts.read("p1").markup?.marks[0]).toMatchObject({page: 2, selectionStart: 0, selectionEnd: 5,
      kind: "underline", color: "#8dc8a3", ocr: true, selected_text: "gamma"});
    await user.click(btn("Retry"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([api + "/annotations?revision=3",
      api + "/annotations?revision=4", api, api + "/annotations?revision=4", api]);
    const operation = (index: number) => new Headers(fetch.mock.calls[index][1]?.headers).get("Idempotency-Key");
    expect(operation(0)).toMatch(/^[0-9a-f]{32}$/);
    expect(operation(0)).not.toBe(operation(1));
    expect(operation(3)).toBe(operation(1));
    expect(drafts.isDirty()).toBe(false);
  });

  it("keeps one operation ID through a lost POST response, without replaying a changed request", async () => {
    const writes: string[] = [];
    let saved: PaperAnnotation;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      if (init?.method === "GET") return Response.json({...paper, revision: 4, annotations: [saved]});
      const key = new Headers(init?.headers).get("Idempotency-Key")!;
      writes.push(key);
      const next = {...JSON.parse(String(init?.body)), id: key};
      if (writes.length === 1) {
        saved = next;
        throw new TypeError("response lost after commit");
      }
      if (JSON.stringify(next) !== JSON.stringify(saved)) return Response.json({}, {status: 409});
      return Response.json(saved);
    });
    const {user, drafts} = mount();
    await user.click(btn("Text markup"));
    await user.click(btn("Highlight"));
    drag(1, 0, 1, 4);
    await user.click(await screen.findByRole("button", {name: "Retry"}));
    await waitFor(() => expect(drafts.isDirty()).toBe(false));
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(writes[1]).toBe(writes[0]);
    expect(screen.getAllByRole("button", {name: "beta"})).toHaveLength(1);
  });

  it("rejects a selection with an unloaded middle page instead of saving a truncated quote", async () => {
    const fetch = stubApi();
    const {user} = mount(paper, [pages[0], {...pages[1], page: 3}]);
    await user.click(btn("Text markup"));
    await user.click(btn("Highlight"));
    drag(3, 1, 4, 2);
    expect(screen.getByRole("status")).toHaveTextContent("fully loaded pages");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("recovers a committed comment as an edit if the receipt was lost and the user kept typing", async () => {
    let saved: PaperAnnotation | undefined;
    const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      if (init?.method === "GET") return Response.json({...paper, revision: saved?.note === "first" ? 4 : 5, annotations: [saved]});
      const body = JSON.parse(String(init?.body));
      if (init?.method === "PUT") {
        saved = body;
        return Response.json(saved);
      }
      const id = new Headers(init?.headers).get("Idempotency-Key")!;
      if (saved) return Response.json({}, {status: 409});
      saved = {...body, id};
      throw new TypeError("response lost after commit");
    });
    const {user, drafts} = mount();
    drag(1, 0, 1, 4);
    await user.click(btn("Annotate selection"));
    await user.type(screen.getByLabelText("Annotation text"), "first");
    await user.click(btn("Save"));
    const operation = drafts.read("p1").markup?.operations[0];
    await user.type(screen.getByLabelText("Annotation text"), " revision");
    await user.click(btn("Save"));
    await user.click(await screen.findByRole("button", {name: "Continue after review"}));
    expect(screen.getByLabelText("Annotation text")).toHaveValue("first revision");
    await user.click(btn("Save"));
    await waitFor(() => expect(drafts.isDirty()).toBe(false));
    expect(calls.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "POST", "GET", "PUT", "GET"]);
    expect(calls.mock.calls[3][0]).toBe(api + "/annotations/" + operation + "?revision=4");
    expect(saved).toMatchObject({note: "first revision", id: operation});
  });

  it("keeps an existing text box editable after leaving and returning to the PDF surface", async () => {
    const mark: PaperAnnotation = {id: "s", kind: "text", note: "Label", page: 1, color: "#000000", rects: [box]};
    const withBox = {...paper, annotations: [mark]};
    const {user, drafts, unmount} = mount(withBox);
    await user.click(btn("Page text box: Label"));
    await user.click(btn("Edit text box"));
    await user.type(screen.getByRole("textbox", {name: "Page text box"}), " 2");
    unmount();
    mount(withBox, pages, drafts);
    expect(screen.getByRole("textbox", {name: "Page text box"})).toHaveValue("Label 2");
    expect(btn("Save")).toBeEnabled();
    await user.click(btn("Cancel"));
    expect(btn("Page text box: Label")).toBeVisible();
    expect(drafts.isDirty()).toBe(false);
  });

  it("copies original whitespace and allows keyboard selection and escape", () => {
    mount();
    drag(0, 0, 3, 5);
    const setData = vi.fn();
    fireEvent.copy(document, {clipboardData: {setData}});
    expect(setData).toHaveBeenCalledWith("text/plain", pages[0].text);
    fireEvent.scroll(document.querySelector("[data-pdf-viewport]")!);
    expect(screen.queryByRole("group", {name: "Selection actions"})).toBeNull();
    fireEvent.keyUp(firstPage(), {key: "ArrowLeft", shiftKey: true});
    expect(btn("Mark selection")).toBeVisible();
    fireEvent.keyDown(firstPage(), {key: "Escape"});
    expect(window.getSelection()?.isCollapsed).toBe(true);
  });

  it("keeps the selected range visible during a new comment without persisting a cancelled mark", async () => {
    const {user, drafts} = mount();
    drag(1, 0, 1, 4);
    await user.click(btn("Annotate selection"));
    const preview = () => document.querySelector<HTMLElement>("[data-pdf-comment-preview]");
    expect(preview()).toBeVisible();
    await user.click(btn("Pink"));
    expect(preview()?.style.backgroundColor).toBe("rgb(228, 165, 186)");
    await user.click(btn("Close annotation"));
    expect(preview()).toBeNull();
    expect(drafts.isDirty()).toBe(false);
  });

  it("keeps comments in a nonmodal editor across conflict and does not replay writes after refresh errors", async () => {
    const fetch = stubApi(Response.json({}, {status: 409}), Response.json({...paper, revision: 4}),
      Response.json(existing), Response.json({}, {status: 500}), Response.json({...paper, revision: 5, annotations: [existing]}));
    const {user, drafts} = mount();
    drag(1, 0, 1, 4);
    await user.click(btn("Annotate selection"));
    expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-modal", "true");
    await user.type(screen.getByLabelText("Annotation text"), "My notes");
    expect(drafts.isDirty("p1")).toBe(true);
    expect(drafts.isDirty("p2")).toBe(false);
    await user.click(btn("Save"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Review");
    expect(screen.getByLabelText("Annotation text")).toHaveValue("My notes");
    await user.click(btn("Continue after review"));
    await user.click(btn("Save"));
    await user.click(await screen.findByRole("button", {name: "Reload"}));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
    expect(fetch.mock.calls.map(([,init]) => init?.method)).toEqual(["POST", "GET", "POST", "GET", "GET"]);
    expect(drafts.isDirty()).toBe(false);
  });

  it("scales the mark with the page, selects on click and opens focused details only on double click", async () => {
    const {open, resize, onPage, user} = mount({...paper, annotations: [existing]});
    expect(btn("Original")).toHaveStyle({left: "60px", top: "180px"});
    resize(1200);
    expect(btn("Original")).toHaveStyle({left: "120px", top: "360px"});
    fireEvent.click(firstPage(), {clientX: 75, clientY: 190});
    expect(btn("Edit mark")).toBeVisible();
    expect(open).not.toHaveBeenCalled();
    fireEvent.doubleClick(firstPage(), {clientX: 75, clientY: 190});
    expect(open).toHaveBeenCalledOnce();
    const jump = within(screen.getByRole("complementary")).getByRole("button", {name: "p. 1"});
    expect(jump).toHaveFocus();
    btn("Text markup").focus();
    fireEvent.doubleClick(firstPage(), {clientX: 75, clientY: 190});
    expect(open).toHaveBeenCalledTimes(2);
    expect(jump).toHaveFocus();
    await user.click(jump);
    expect(onPage).toHaveBeenCalledWith(1, existing);
  });

  it("confirms deletion against the selected revision and reloads that paper", async () => {
    const fetch = stubApi(new Response(null, {status: 204}), Response.json({...paper, revision: 4}));
    const {user} = mount({...paper, annotations: [existing]});
    fireEvent.click(firstPage(), {clientX: 75, clientY: 190});
    await user.click(btn("Delete mark"));
    expect(fetch).not.toHaveBeenCalled();
    await user.click(btn("Confirm deletion"));
    await waitFor(() => expect(screen.queryByRole("button", {name: "Original"})).toBeNull());
    expect(fetch.mock.calls[0][0]).toBe(api + "/annotations/a?revision=3");
    expect(fetch.mock.calls[0][1]?.method).toBe("DELETE");
  });

  it("targets the topmost mark at an overlapping point", async () => {
    const top = {...existing, id: "top", note: "Top", kind: "strikeout" as const};
    const {drafts} = mount({...paper, annotations: [existing, top]});
    fireEvent.click(firstPage(), {clientX: 75, clientY: 190});
    expect(drafts.read(paper.id).selected).toBe("top");
    await act(async () => { fireEvent.doubleClick(firstPage(), {clientX: 75, clientY: 190}); });
    expect(document.activeElement?.closest("article")).toHaveAttribute("data-annotation-id", "top");
  });

  it("places, colors and saves a free text box on a scanned page", async () => {
    const saved: PaperAnnotation = {id: "added", kind: "text", page: 1, note: "Free text", color: "#164a8d",
      rects: [{x: .5, y: .5, width: .25, height: .055}]};
    const fetch = stubApi(Response.json(saved), Response.json({...paper, revision: 4, annotations: [saved]}));
    const {user} = mount(paper, [{page: 1, words: []}]);
    await user.click(btn("Add PDF annotation"));
    fireEvent.click(firstPage(), {clientX: 300, clientY: 450});
    const editor = screen.getByRole("textbox", {name: "Page text box"});
    expect(editor).toHaveStyle({color: "#000000"});
    await user.type(editor, "Free text");
    await user.click(btn("Text color"));
    await user.click(await screen.findByRole("button", {name: "Blue"}));
    await user.click(btn("Save"));
    expect(await screen.findByRole("button", {name: "Page text box: Free text"})).toHaveFocus();
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({...saved, id: undefined});
  });

  it("retains active saved boxes through portalled color and deletion actions", async () => {
    const mark: PaperAnnotation = {id: "s", kind: "text", note: "Label", page: 1, color: "#000000", rects: [box]};
    const saved = {...mark, color: "#9c2635"};
    const fetch = stubApi(Response.json(saved), Response.json({...paper, revision: 4, annotations: [saved]}),
      new Response(null, {status: 204}), Response.json({...paper, revision: 5, annotations: []}));
    const {user} = mount({...paper, annotations: [mark]});
    await user.click(btn("Page text box: Label"));
    await user.click(btn("Text color"));
    await user.click(await screen.findByRole("button", {name: "Red"}));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(saved);
    await user.click(btn("Delete text box"));
    await user.click(await screen.findByRole("button", {name: "Delete"}));
    await waitFor(() => expect(screen.queryByRole("button", {name: "Page text box: Label"})).toBeNull());
    expect(fetch.mock.calls[2][0]).toBe(api + "/annotations/s?revision=4");
  });

  it("reviews a text edit without reverting a concurrent move and recoloring", async () => {
    const old: PaperAnnotation = {id: "s", kind: "text", note: "Before", page: 1, color: "#000000", rects: [box]};
    const moved = {...old, page: 2, rects: [{...box, x: .3}], color: "#9c2635"};
    const saved = {...moved, note: "After"};
    const fetch = stubApi(Response.json({}, {status: 409}), Response.json({...paper, revision: 4, annotations: [moved]}),
      Response.json(saved), Response.json({...paper, revision: 5, annotations: [saved]}));
    const {user} = mount({...paper, annotations: [old]});
    await user.click(btn("Page text box: Before"));
    await user.click(btn("Edit text box"));
    fireEvent.change(screen.getByLabelText("Page text box"), {target: {value: "After"}});
    await user.click(btn("Save"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Latest · p. 2");
    await user.click(btn("Continue after review"));
    await user.click(btn("Save reviewed changes"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toEqual(saved);
  });
});
