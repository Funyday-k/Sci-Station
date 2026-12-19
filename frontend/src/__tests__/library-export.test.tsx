import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LibraryToolbar } from "@/components/research/LibraryToolbar";
import { useLibraryCommands } from "@/components/research/useLibraryCommands";
import { fetchPaperBibTeX } from "@/bridge/research-api";

const base = "/api/research/papers/bibtex";
function toolbar(projectId = "", exportIds?: string[]) {
  render(<LibraryToolbar en projectId={projectId} count={exportIds?.length ?? 3}
    total={3} busy={false} selectedCount={0} infoOpen
    toggleInfo={vi.fn()} onGraph={vi.fn()} onImport={vi.fn()} exportIds={exportIds} />);
}

function Commands() {
  const { status } = useLibraryCommands({
    en: true, busy: false, projectId: "atlas", papers: [{id: "a", revision: 2, arxiv: "2401.12345v2"}],
    onImport: vi.fn(), onFindStep: vi.fn(), onInspect: vi.fn(), onOpen: vi.fn(), onRemove: vi.fn(),
  });
  return status || null;
}

describe("Library BibTeX save panel", () => {
  afterEach(() => vi.restoreAllMocks());

  it("uses current metadata for native clipboard and save, single-paper reads and browser fallback", async () => {
    userEvent.setup();
    const current = "@misc{Key,eprint={2401.12345v2}}";
    const query = "?current=true&project=atlas&paper=a";
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      if (url === base + "/save" + query) return Response.json({ browser_download: true });
      if (url === base + query || url === "/api/research/papers/a/bibtex?current=true") return new Response(current);
      return new Response("@misc{Original,eprint={2401.12345v1}}");
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<Commands />);
    const command = (detail: string) => fireEvent(window, new CustomEvent("scistation:command", { detail, cancelable: true }));
    command("copyBibtex");
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(current));
    expect(await fetchPaperBibTeX("a")).toBe(current);
    command("bibtex");
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(click.mock.instances[0]).toHaveAttribute("href", base + query);
    expect(fetch).toHaveBeenCalledWith(base + "/save" + query, expect.objectContaining({method:"POST"}));
    fetch.mockResolvedValueOnce(Response.json({error:"stale"}, {status:409}));
    command("bibtex");
    expect(await screen.findByRole("status")).toHaveTextContent("Refresh the library");
    expect(click).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["All BibTeX", "", undefined, "?current=true"],
    ["Project BibTeX", "atlas", undefined, "?current=true&project=atlas"],
    ["Filtered BibTeX", "atlas", ["b", "a"], "?current=true&project=atlas&paper=b&paper=a"],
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

  it("uses the filtered scope when the browser must download", async () => {
    const user = userEvent.setup();
    const post = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ browser_download: true }));
    const downloads = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    toolbar("atlas", ["b"]);
    await user.click(screen.getByRole("button", { name: "More paper actions" }));
    await user.click(await screen.findByRole("link", { name: "Filtered BibTeX" }));
    expect(post).toHaveBeenCalledExactlyOnceWith(base + "/save?current=true&project=atlas&paper=b", expect.anything());
    expect(downloads).toHaveBeenCalledTimes(1);
    const link = downloads.mock.instances[0];
    expect(link).toHaveAttribute("href", base + "?current=true&project=atlas&paper=b");
    expect(link).toHaveAttribute("download", "project.bib");
  });

  it("prevents duplicate picker requests, never downloads on cancel or failure, and allows retry", async () => {
    const user = userEvent.setup();
    let release!: (response: Response) => void;
    const post = vi.spyOn(globalThis, "fetch")
      .mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve; }))
      .mockResolvedValueOnce(Response.json({ error: "offline" }, { status: 503 }));
    const downloads = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    toolbar("atlas", ["a", "b"]);
    await user.click(screen.getByRole("button", { name: "More paper actions" }));
    const link = await screen.findByRole("link", { name: "Filtered BibTeX" });
    expect(fireEvent.click(link)).toBe(false);
    expect(fireEvent.click(link)).toBe(false);
    expect(post).toHaveBeenCalledExactlyOnceWith(base + "/save?current=true&project=atlas&paper=a&paper=b", expect.anything());
    await act(async () => release(Response.json({ saved: false })));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(link);
    expect(await screen.findByRole("status")).toHaveTextContent("Could not export BibTeX");
    expect(post).toHaveBeenCalledTimes(2);
    expect(downloads).not.toHaveBeenCalled();
  });
});
