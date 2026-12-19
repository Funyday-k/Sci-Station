import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ResearchPaper } from "@/bridge/research-api";
import { installSpaLinkInterceptor, navigate } from "@/bridge/router";
import { PaperMetadataDialog } from "@/components/research/PaperMetadataDialog";
import { paperDate } from "@/components/research/paperDates";
import { metadataChanges, projectChoice } from "@/components/research/paperMetadataFields";

afterEach(() => vi.restoreAllMocks());

const paper: ResearchPaper = {
  id: "fixture", revision: 2, title: "My title", authors: ["Jones, Jane", "Li"], arxiv: "2401.00001v1",
  pdf_arxiv: "2401.00001v1", has_pdf: true, file_sha256: "sample", year: 2024, source_updated_date: "2024-01-02",
  notes: "Research notes", references: ["same", "same"], project_ids: ["current", "archived"],
  core_project_ids: ["current", "archived"], project_links: {current:{ is_pinned:true, folder_path:"Solar" }},
};
const preview = {
  source: "arXiv", source_update: "arxiv:2401.00001", source_preview: "review-token", required: ["arxiv", "source_updated_date"],
  fields: { title:"Provider title", arxiv:"2401.00001v3", source_updated_date:"2026-04-02", abstract:"A new result." },
};
const projects = [{id:"current",name:"Solar"}];
const latest = { ...paper, revision: 3, title: "External change", notes: "Newer notes" };

function setup(source = false, en = true, input = paper) {
  const onChange = vi.fn();
  const onClose = vi.fn();
  const patches: Record<string, unknown>[] = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).endsWith("/organization")) return Response.json({collections:{ c1:{name:"Work"} }});
    if (String(url).includes("/preview?")) return Response.json(preview);
    if (init?.method === "PATCH") {
      const patch = JSON.parse(String(init.body));
      patches.push(patch);
      return Response.json({...paper, ...patch, revision:3});
    }
    return Response.json(latest);
  });
  render(<PaperMetadataDialog paper={input} projects={projects} en={en}
    action={source ? "updateSource" : "editMetadata"} onClose={onClose} onChange={onChange}/>);
  return { onChange, onClose, patches, fetch, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole("button", { name });

describe("Editing all paper metadata", () => {
  it("submits only changed keys and preserves commas, repeated references and unavailable memberships", async () => {
    const { user, patches, onChange, onClose } = setup();
    expect(await screen.findByRole("dialog", {name:"Edit all metadata"})).toBeInTheDocument();
    expect(screen.getByLabelText(/Authors/)).toHaveValue("Jones, Jane\nLi");
    fireEvent.change(screen.getByLabelText("Publication date"), {target:{value:"2025-02-29"}});
    await user.click(button("Save changes"));
    expect(screen.getByRole("alert")).toHaveTextContent("valid");
    expect(patches).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Publication date"), {target:{value:"2025-02"}});
    await user.click(screen.getByText("Publication, identifiers and references"));
    fireEvent.change(screen.getByLabelText("Source BibTeX"), {target:{value:"@misc{source}"}});
    expect(screen.getByText(/Original BibTeX shows the source text/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("INSPIRE ID"), { target: { value: "7123" } });
    fireEvent.change(screen.getByLabelText(/References/), {target:{value:"A, B\nA, B"}});
    await user.click(screen.getByText("Reading, tags and projects"));
    await user.click(screen.getByRole("switch", {name:"Solar"}));
    expect(screen.getByText(/Project settings removed/)).toHaveTextContent("Core paper marks × 1 · Project folder assignments × 1 · Pins × 1");
    await user.selectOptions(screen.getByLabelText("Collection"), "c1");
    await user.click(button("Save changes"));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(patches).toEqual([{ revision:2, published_date:"2025-02", inspire_id:"7123", collection_id:"c1",
      references:["A, B", "A, B"], bibtex:"@misc{source}", project_ids:["archived"], core_project_ids:["archived"] }]);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({revision:3, notes:"Research notes"}));
  });

  it("does not write changes until approval and preserves the draft on a stale revision", async () => {
    const { user, onClose, fetch, patches } = setup(false, false);
    await screen.findByText("Work");
    fireEvent.change(screen.getByLabelText("标题"), { target:{ value:"草稿" } });
    await user.click(button("取消"));
    expect(onClose).not.toHaveBeenCalled();
    await user.click(button("继续编辑"));
    fetch.mockResolvedValueOnce(Response.json({error:"Conflict"}, {status:409}));
    await user.click(button("保存修改"));
    expect(await screen.findByText("External change")).toBeInTheDocument();
    expect(screen.getByLabelText("标题")).toHaveValue("草稿");
    await user.click(button("保留草稿，核对最新记录"));
    await user.click(button("保存修改"));
    expect(patches).toEqual([{revision:3,title:"草稿"}]);
  });

  it("patches changed project link fields only", () => {
    const next = { ...projectChoice(paper, "current"), order:"3", purposes:"one, two\nthree" };
    expect(metadataChanges(paper, {}, {current:next})).toEqual({ project_links:{
      current:{sort_order:3, use_for:["one, two", "three"]},
    } });
  });

  it("restores the original history entry until the metadata draft is discarded", async () => {
    window.history.replaceState({}, "", "/lab");
    const stop = installSpaLinkInterceptor();
    try {
      navigate("/research?view=library");
      const {user, onClose} = setup();
      fireEvent.change(screen.getByLabelText("Title"), {target:{value:"draft"}});
      window.history.back();
      expect(await screen.findByText("Discard unsaved changes?")).toBeVisible();
      await waitFor(() => expect(location.pathname).toBe("/research"));
      await user.click(button("Keep editing"));
      expect(screen.getByLabelText("Title")).toHaveValue("draft");
      expect(onClose).not.toHaveBeenCalled();
      window.history.back();
      await user.click(await screen.findByRole("button", {name:"Discard"}));
      await waitFor(() => expect(location.pathname).toBe("/lab"));
      expect(onClose).toHaveBeenCalledOnce();
    } finally { stop(); }
  });

  it("blocks navigation during a metadata write without offering discard", async () => {
    window.history.replaceState({}, "", "/research?view=library");
    const {user, fetch, onClose} = setup();
    let resolve!: (response: Response) => void;
    await screen.findByText("Work");
    fetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    fireEvent.change(screen.getByLabelText("Title"), {target:{value:"saving draft"}});
    await user.click(button("Save changes"));
    expect(await screen.findByText("Saving…")).toBeVisible();
    act(() => { expect(navigate("/lab")).toBe(false); });
    expect(screen.queryByRole("button", {name:"Discard"})).toBeNull();
    expect(location.pathname).toBe("/research");
    await act(async () => resolve(Response.json({...paper, title:"saving draft", revision:3})));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps the edited folder while using newer sorting and pin settings after a conflict", async () => {
    const { user, fetch, patches } = setup();
    await screen.findByText("Work");
    await user.click(screen.getByText("Reading, tags and projects"));
    fireEvent.change(screen.getByLabelText("Paper folder"), { target:{ value:"Later reading" } });
    fetch.mockResolvedValueOnce(Response.json({error:"Conflict"}, {status:409}))
      .mockResolvedValueOnce(Response.json({ ...latest, project_links:{current:{ is_pinned:false, sort_order:5, folder_path:"Solar" }} }));
    await user.click(button("Save changes"));
    await user.click(await screen.findByRole("button", {name:"Keep edits and review latest"}));
    expect(screen.getByLabelText("Sort order")).toHaveValue(5);
    expect(screen.getByLabelText("Paper folder")).toHaveValue("Later reading");
    await user.click(button("Save changes"));
    expect(patches).toEqual([{revision:3, project_links:{ current:{folder_path:"Later reading"} }}]);
  });
});

describe("Source update", () => {
  it("reviews a publication transition as a unit and never defaults to a mix of preprint and publication fields", async () => {
    const { user, fetch, patches } = setup(true, true, { ...paper, doi:"10.1000/example", year:2021, item_type:"preprint" });
    const fields = { published_date:"2024-05", year:2024, item_type:"journal-article", publication_title:"Journal", volume:"8" };
    fetch.mockResolvedValueOnce(Response.json({source:"Crossref",source_update:"doi:10.1000/example",source_preview:"group",
      fields,publication_group:Object.keys(fields)}));
    await user.click(button("Check Crossref"));
    const date = screen.getByRole("checkbox", {name:"Publication date"});
    expect(date).not.toBeChecked();
    expect(button("Apply selected updates")).toBeDisabled();
    await user.click(date);
    for (const checkbox of screen.getAllByRole("checkbox")) expect(checkbox).toBeChecked();
    await user.click(screen.getByRole("checkbox", {name:"Year"}));
    for (const checkbox of screen.getAllByRole("checkbox")) expect(checkbox).not.toBeChecked();
    await user.click(date);
    await user.click(button("Apply selected updates"));
    expect(patches).toEqual([{revision:2,source_update:"doi:10.1000/example",source_preview:"group",...fields}]);
  });

  it("shows and submits explicit removals of a previous revision's date and exact DOI alias", async () => {
    const {user,fetch,patches} = setup(true, true, { ...paper, doi:"10.48550/arXiv.2401.00001v1" });
    const fields = {arxiv:"2401.00001v3", doi:"", source_updated_date:""};
    fetch.mockResolvedValueOnce(Response.json({ ...preview, fields, required:Object.keys(fields) }));
    await user.click(button("Check arXiv"));
    expect(screen.getAllByText(/Clear previous value/)).toHaveLength(2);
    await user.click(button("Apply selected updates"));
    expect(patches).toEqual([{revision:2, source_update:preview.source_update, source_preview:preview.source_preview, ...fields}]);
  });
  it("queries a bare public identifier and applies only linked fields and chosen differences", async () => {
    const { user, patches, fetch } = setup(true);
    expect(fetch).not.toHaveBeenCalled();
    await user.click(button("Check arXiv"));
    expect(fetch).toHaveBeenCalledWith("/api/research/papers/preview?paper=fixture&revision=2",
      expect.objectContaining({method:"POST", body: JSON.stringify({identifier:"arxiv:2401.00001"})}));
    expect(screen.getByRole("checkbox", {name:"Title"})).not.toBeChecked();
    expect(screen.getByRole("checkbox", {name:"arXiv ID"})).toBeDisabled();
    expect(screen.getByRole("checkbox", {name:"Source updated"})).toBeChecked();
    expect(screen.getByText(/Only metadata changes/)).toHaveTextContent("2401.00001v1");
    await user.click(screen.getByRole("checkbox", {name:"Abstract"}));
    expect(patches).toHaveLength(0);
    await user.click(button("Apply selected updates"));
    expect(patches).toEqual([{revision:2, source_update:"arxiv:2401.00001",source_preview:"review-token",
      arxiv:"2401.00001v3", source_updated_date:"2026-04-02"}]);
  });

  it("requires a fresh lookup after expiry or an offline lookup", async () => {
    const { user, fetch, onClose, onChange } = setup(true);
    fetch.mockResolvedValueOnce(Response.json({error:"offline"},{status:502}));
    await user.click(button("Check arXiv"));
    expect(screen.getByRole("alert")).toHaveTextContent("retry");
    expect(button("Apply selected updates")).toBeDisabled();
    await user.click(button("Check arXiv"));
    fetch.mockResolvedValueOnce(Response.json({code:"source_preview_expired"},{status:409}));
    await user.click(button("Apply selected updates"));
    expect(screen.getByRole("alert")).toHaveTextContent("expired");
    expect(button("Apply selected updates")).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("gives an offline paper a route to manual correction without a request", () => {
    const { fetch } = setup(true, false, {id:"local",title:"无来源",revision:1});
    expect(screen.getByText(/请先在元数据中填写/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});

it("shows one genuine source date without local timestamps or invented precision", () => {
  expect(paperDate({...paper, published_date:"2025-02"})).toEqual({kind:"published",value:"2025-02"});
  expect(paperDate({...paper, published_date:"2025-02-29", updated_at:"2026-12-18"})).toEqual({kind:"updated",value:"2024-01-02"});
  expect(paperDate({...paper, published_date:"2024-02-29"}).value).toBe("2024-02-29");
  expect(paperDate({...paper, item_type:"preprint", source_updated_date:undefined, updated_at:"2026-12-18"}).value).toBe("");
  expect(paperDate({...paper, item_type:"journal-article", source_updated_date:undefined})).toEqual({kind:"published",value:"2024"});
});
