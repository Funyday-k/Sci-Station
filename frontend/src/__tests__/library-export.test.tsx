import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LibraryToolbar } from "@/components/research/LibraryToolbar";
import { PaperRowMenu } from "@/components/research/PaperRowMenu";
import { paperFields } from "@/components/research/libraryDisplay";

const base = "/api/research/papers/bibtex";
function toolbar(projectId = "", exportIds?: string[], selected?: string[]) {
  render(<LibraryToolbar en projectId={projectId} projects={[]} count={exportIds?.length ?? 3}
    total={3} busy={false} batch={!!selected} selected={selected ?? []} infoOpen
    toggleInfo={vi.fn()} onGraph={vi.fn()} onSearch={vi.fn()} onImport={vi.fn()}
    onBatch={vi.fn()} onApply={vi.fn()} exportIds={exportIds} />);
}

describe("Library BibTeX save panel", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["All BibTeX", "", undefined, ""],
    ["Project BibTeX", "atlas", undefined, "?project=atlas"],
    ["Filtered BibTeX", "atlas", ["b", "a"], "?project=atlas&paper=b&paper=a"],
  ] as const)("opens the native picker for %s with exactly the visible scope", async (label, project, ids, query) => {
    const user = userEvent.setup();
    const post = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ saved: true }));
    toolbar(project, ids && [...ids]);
    await user.click(screen.getByRole("button", { name: "More paper actions" }));
    await user.click(await screen.findByRole("link", { name: label }));
    expect(await screen.findByRole("status")).toHaveTextContent("BibTeX saved");
    expect(post).toHaveBeenCalledExactlyOnceWith(base + "/save" + query,
      expect.objectContaining({ method: "POST", body: "{}" }));
    expect(new Headers(post.mock.calls[0][1]?.headers).get("X-Sci-Station")).toBe("1");
  });

  it("keeps the right-clicked paper scope when the menu closes and the browser must download", async () => {
    const user = userEvent.setup();
    const post = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ browser_download: true }));
    const downloads = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const rows = ["a", "b"].map(id => {
      const paper = { id, title: id };
      return { paper, values: paperFields(paper, new Map(), true) };
    });
    render(<table><PaperRowMenu en rows={rows} disabled={false} onOpen={vi.fn()}>
      {rows.map(({paper}) => <tr key={paper.id} data-paper-id={paper.id}><td>{paper.title}</td></tr>)}
    </PaperRowMenu></table>);
    fireEvent.contextMenu(screen.getByText("b"), {button: 2});
    await user.click(await screen.findByRole("menuitem", { name: "Export BibTeX" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(post).toHaveBeenCalledExactlyOnceWith(base + "/save?paper=b", expect.anything());
    expect(downloads).toHaveBeenCalledTimes(1);
    const link = downloads.mock.instances[0];
    expect(link).toHaveAttribute("href", base + "?paper=b");
    expect(link).toHaveAttribute("download", "paper.bib");
  });

  it("prevents duplicate picker requests, never downloads on cancel or failure, and allows retry", async () => {
    let release!: (response: Response) => void;
    const post = vi.spyOn(globalThis, "fetch")
      .mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve; }))
      .mockResolvedValueOnce(Response.json({ error: "offline" }, { status: 503 }));
    const downloads = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    toolbar("atlas", undefined, ["a", "b"]);
    const link = screen.getByRole("link", { name: "Export selected BibTeX" });
    expect(fireEvent.click(link)).toBe(false);
    expect(fireEvent.click(link)).toBe(false);
    expect(post).toHaveBeenCalledExactlyOnceWith(base + "/save?project=atlas&paper=a&paper=b", expect.anything());
    await act(async () => release(Response.json({ saved: false })));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(link);
    expect(await screen.findByRole("status")).toHaveTextContent("Could not export BibTeX");
    expect(post).toHaveBeenCalledTimes(2);
    expect(downloads).not.toHaveBeenCalled();
  });
});
