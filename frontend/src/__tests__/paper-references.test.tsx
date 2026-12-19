import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { citationPreferenceKey, readCitationPreferences, validKeyRule } from "@/bridge/paper-citations";
import { importDiscoveryPaper } from "@/bridge/lab-api";
import type { ResearchPaper } from "@/bridge/research-api";
import { CitationSettingsButton, PaperReferences } from "@/components/research/PaperReferences";
import { CitationKeySettings } from "@/components/settings/CitationKeySettings";
import { ExportCitationsDialog } from "@/components/research/ExportCitationsDialog";
import { ImportPaperDialog } from "@/components/research/ImportPaperDialog";

const paper = { id: "fixture", revision: 3, citekey: "HandEdited", title: "Test", arxiv: "2401.12345v2", doi: "10.1000/test", inspire_id: "9" };
const preview = (source = "library", revision = 3) => ({
  revision, source, source_key: "FromSource", suggested_key: "Rule2025",
  formats: { bibtex: source + " BibTeX", apa: source + " APA", ris: source + " RIS", ...(source === "library" ? { original: "Retained source text" } : {}) },
  confirmations: { bibtex: "bib-proof", ris: "ris-proof", apa: "apa-proof", original: "original-proof" },
});

function Fixture({ expanded = true }: { expanded?: boolean }) {
  const [value, setValue] = useState<ResearchPaper>(paper);
  const [busy, setBusy] = useState(false);
  return <>
    <CitationSettingsButton en />
    <PaperReferences paper={value} en busy={busy} onBusy={setBusy} onChange={setValue} expanded={expanded} />
  </>;
}

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Paper citations", () => {
  it("suggests a key for a legacy paper without editing the record until explicitly confirmed", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ ...preview(), formats: { bibtex: "@misc{Rule2025, title={Test}}" } }))
      .mockResolvedValueOnce(Response.json({ ...paper, revision: 4, citekey: "Rule2025" }));
    render(<PaperReferences paper={{ ...paper, citekey: "" }} en busy={false} onChange={onChange} onBusy={vi.fn()} />);
    expect(await screen.findByDisplayValue("@misc{Rule2025, title={Test}}")).toBeVisible();
    expect(screen.getByText(/has not been saved/)).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Edit citation key" }));
    expect(screen.getByRole("textbox", { name: "Citation key" })).toHaveValue("Rule2025");
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Save citation key" }));
    expect(fetch.mock.calls[1][1]?.method).toBe("PATCH");
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({revision: 3, citekey: "Rule2025"});
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({revision:4,citekey:"Rule2025"}));
  });
  it("keeps hidden references idle, fetches only the chosen source, and saves exactly the copied preview", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) =>
      String(url).endsWith("/save") ? Response.json({ saved: true }) : Response.json(preview(JSON.parse(String(init?.body)).source)));
    const fixture = render(<Fixture expanded={false} />);
    expect(fetch).not.toHaveBeenCalled();
    fixture.rerender(<Fixture />);
    expect(await screen.findByDisplayValue("library BibTeX")).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Citation format"), "original");
    expect(screen.getByDisplayValue("Retained source text")).toBeVisible();
    expect(screen.getByText(/original key and metadata/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Citation source"), "inspire");
    await screen.findByDisplayValue("inspire BibTeX");
    expect(screen.queryByRole("option", { name: "Original BibTeX" })).toBeNull();
    await user.selectOptions(screen.getByLabelText("Citation format"), "ris");
    await user.click(screen.getByRole("button", { name: "Copy RIS" }));
    expect(await navigator.clipboard.readText()).toBe("inspire RIS");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ revision: 3, source: "inspire", citekey_mode: "source" });
    await user.click(screen.getByRole("button", { name: "Export" }));
    await screen.findByText("Reference saved");
    expect(fetch.mock.calls[2][0]).toBe("/api/research/papers/fixture/citation/save");
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toEqual({ revision: 3, format: "ris", text: "inspire RIS", confirmation: "ris-proof" });
  });

  it("never shows a late provider response or copies stale content when lookup fails", async () => {
    const user = userEvent.setup();
    let complete!: (r: Response) => void;
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(preview()))
      .mockReturnValueOnce(new Promise(resolve => { complete = resolve; }))
      .mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 502 }))
      .mockResolvedValueOnce(Response.json(preview("arxiv")));
    render(<Fixture />);
    await screen.findByDisplayValue("library BibTeX");
    await user.selectOptions(screen.getByLabelText("Citation source"), "crossref");
    await user.selectOptions(screen.getByLabelText("Citation source"), "arxiv");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify");
    await act(async () => complete(Response.json(preview("crossref"))));
    expect(screen.queryByLabelText("Citation preview")).toBeNull();
    expect(screen.getByRole("button", { name: "Copy BibTeX" })).toBeDisabled();
    expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByDisplayValue("arxiv BibTeX")).toBeVisible();
  });

  it("preserves the edited draft through duplicate and stale revisions until a deliberate retry", async () => {
    const user = userEvent.setup();
    const patches: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (String(url).endsWith("/citation")) return Response.json(preview("library", body.revision));
      if (init?.method === "PATCH") {
        patches.push(body);
        return patches.length < 3 ? Response.json({ error: "Conflict" }, { status: 409 })
          : Response.json({ ...paper, revision: 9, citekey: body.citekey });
      }
      return Response.json(patches.length === 1 ? paper : { ...paper, revision: 8, citekey: "Remote" });
    });
    render(<Fixture />);
    await screen.findByDisplayValue("library BibTeX");
    await user.click(screen.getByRole("button", { name: "Edit citation key" }));
    const input = screen.getByRole("textbox", { name: "Citation key" });
    const save = screen.getByRole("button", { name: "Save citation key" });
    fireEvent.change(input, { target: { value: "not valid" } });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Use default/ }));
    expect(input).toHaveValue("Rule2025");
    await user.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("already used");
    fireEvent.change(input, { target: { value: "Edited" } });
    await user.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("Review the saved key");
    expect(input).toHaveValue("Edited");
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Edited")).toBeVisible();
    expect(patches).toEqual([{ revision: 3, citekey: "Rule2025" }, { revision: 3, citekey: "Edited" }, { revision: 8, citekey: "Edited" }]);
  });

  it("shares settings across both entry points without rewriting a saved key", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(preview()));
    render(<Fixture />);
    await screen.findByDisplayValue("library BibTeX");
    await user.click(screen.getByRole("button", { name: "Citation settings" }));
    await user.selectOptions(screen.getByLabelText("Default citation key"), "rule");
    fireEvent.change(screen.getByLabelText("Naming rule"), { target: { value: "{title}-{shorttitle}" } });
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("each field once");
    expect(storage.size).toBe(0);
    fireEvent.change(screen.getByLabelText("Naming rule"), { target: { value: "{year}_{author}" } });
    await user.selectOptions(screen.getByLabelText("Default citation format"), "apa");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByDisplayValue("library APA")).toBeVisible();
    expect(screen.getByText("HandEdited")).toBeVisible();
    expect(readCitationPreferences()).toEqual({ sourceKey: false, rule: "{year}_{author}", format: "apa" });
    expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/citation"))).toBe(true);
    expect(validKeyRule("{author}{year}{shorttitle}")).toBe(true);
    expect(validKeyRule("{title}_()")).toBe(false);
  });

  it("reports failed preference storage instead of pretending it was saved", async () => {
    const user = userEvent.setup();
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("unavailable"); });
    render(<CitationKeySettings en={false} />);
    await user.click(screen.getByRole("button", { name: "保存引用设置" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法");
  });
});

describe("Current-metadata export and import rules", () => {
  it("explains why BibTeX with missing or duplicate keys cannot be exported, while allowing RIS", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: "keys" }, { status: 422 }))
      .mockResolvedValueOnce(Response.json({ saved: true }));
    render(<ExportCitationsDialog en open papers={[paper, { id: "legacy", revision: 1 }]} onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole("button", {name: "Export"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("missing or duplicate citation keys");
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText("Export format"), "ris");
    await user.click(screen.getByRole("button", {name:"Export"}));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
  it("preserves selection order, reports stale entries and keeps the dialog open on native cancellation", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ error: "stale" }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ saved: false }))
      .mockResolvedValueOnce(Response.json({ saved: true }));
    render(<ExportCitationsDialog open papers={[paper, { id: "next", revision: 7 }]} onOpenChange={onOpenChange} en />);
    const submit = screen.getByRole("button", { name: "Export" });
    await user.selectOptions(screen.getByLabelText("Export format"), "gb7714");
    await user.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("Refresh");
    expect(fetch.mock.calls[0][0]).toBe("/api/research/papers/citations/export");
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      papers: [{ id: "fixture", revision: 3 }, { id: "next", revision: 7 }], format: "gb7714",
    });
    await user.click(submit);
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.click(submit);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("uses the correct browser download type with the exact exported bytes", async () => {
    const user = userEvent.setup();
    const create = vi.fn(() => "blob:fixture");
    class BrowserURL extends URL {
      static createObjectURL = create;
      static revokeObjectURL = vi.fn();
    }
    vi.stubGlobal("URL", BrowserURL);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ browser_download: true, text: "TY  - JOUR\nER  -\n" }));
    render(<ExportCitationsDialog open papers={[paper]} onOpenChange={vi.fn()} en={false} />);
    await user.selectOptions(screen.getByLabelText("导出格式"), "ris");
    await user.click(screen.getByRole("button", { name: "导出" }));
    expect(click.mock.instances[0]).toHaveAttribute("download", "references.ris");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ size: "TY  - JOUR\nER  -\n".length }));
  });

  it("uses one saved rule for identifier, PDF and Lab discovery imports, including upstream dates", async () => {
    const user = userEvent.setup();
    const imported = vi.fn();
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(paper));
    localStorage.setItem(citationPreferenceKey, JSON.stringify({ sourceKey: false, rule: "{year}:{shorttitle}", format: "ris" }));
    render(<ImportPaperDialog open projectId="p" locale="en" onOpenChange={vi.fn()} onImported={imported} />);
    await user.type(screen.getByRole("textbox"), "2401.12345");
    await user.click(screen.getByRole("button", { name: "Import" }));
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({
      identifier: "2401.12345", citekey_mode: "{year}:{shorttitle}", project_ids: ["p"],
    });
    await user.click(screen.getByRole("button", { name: "Local PDF" }));
    await user.upload(screen.getByLabelText("Choose PDF file…"), new File(["fixture"], "fixture.pdf", { type: "application/pdf" }));
    await user.click(screen.getByRole("button", { name: "Import" }));
    const form = fetch.mock.calls[1][1]?.body as FormData;
    expect(JSON.parse(String(form.get("metadata")))).toMatchObject({ citekey_mode: "{year}:{shorttitle}", project_ids: ["p"] });
    expect(imported).toHaveBeenCalledTimes(2);
    await importDiscoveryPaper({ title: "Test", arxiv: paper.arxiv, published_date: "2024-01-01", source_updated_date: "2024-01-02", item_type: "preprint" }, "p");
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toMatchObject({
      citekey_mode: "{year}:{shorttitle}", published_date: "2024-01-01", source_updated_date: "2024-01-02", item_type: "preprint",
    });
  });
});
