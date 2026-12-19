import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PaperOrganizationDialog } from "@/components/research/PaperOrganizationDialog";
import { organizePaper } from "@/bridge/paper-organization-api";
import type { ResearchPaper } from "@/bridge/research-api";
import { navigate } from "@/bridge/router";
import { ResearchPage } from "@/pages/research/ResearchPage";

const first: ResearchPaper = { id: "a", title: "First", revision: 3, project_ids: ["p", "q"], core_project_ids: ["p", "q"], tags: ["Sky", "Solar"] };
const second: ResearchPaper = { id: "b", title: "Second", revision: 7, project_ids: ["q"], tags: ["Solar"] };
const props = {
  en: true, papers: [first, second], allTags: ["Sky", "Solar"],
  projects: [{ id: "p", name: "Primary" }, { id: "q", name: "Shared" }],
  busy: false,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

describe("Paper organization", () => {
  it("applies a differential project change and preserves unedited mixed membership", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockResolvedValue(new Set());
    const onOpenChange = vi.fn();
    render(<PaperOrganizationDialog {...props} mode="projects" onOpenChange={onOpenChange} onApply={onApply} />);
    expect(screen.getByRole("checkbox", { name: /^Primary/ })).toBePartiallyChecked();
    await user.click(screen.getByRole("checkbox", { name: /^Shared/ }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledWith({ add: [], remove: ["q"] }, [first, second]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("intersects the chooser with existing membership and lets users cancel without writes", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const onOpenChange = vi.fn();
    render(<PaperOrganizationDialog {...props} mode="projects" intent="add" onOpenChange={onOpenChange} onApply={onApply} />);
    expect(screen.queryByRole("checkbox", { name: /^Shared/ })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: /^Primary/ }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onApply).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("blocks renaming to a tag on any library paper", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json([first, second]));
    const onApply = vi.fn();
    render(<PaperOrganizationDialog {...props} mode="tags" intent="manage" onOpenChange={vi.fn()} onApply={onApply} />);
    await user.selectOptions(await screen.findByLabelText("Library tag"), "Sky");
    const name = screen.getByLabelText("New tag name");
    await user.type(name, " Solar ");
    expect(screen.getByRole("alert")).toHaveTextContent("This tag name is already in use");
    expect(screen.getByRole("button", { name: "Rename tag" })).toBeDisabled();
    expect(onApply).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("checks for duplicate destinations again before submitting a rename", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json([first, second]))
      .mockResolvedValueOnce(Response.json([first, { ...second, tags: ["Solar", "Moon"] }]));
    const onApply = vi.fn();
    render(<PaperOrganizationDialog {...props} mode="tags" intent="manage" onOpenChange={vi.fn()} onApply={onApply} />);
    await user.selectOptions(await screen.findByLabelText("Library tag"), "Sky");
    await user.type(screen.getByLabelText("New tag name"), "Moon");
    await user.click(screen.getByRole("button", { name: "Rename tag" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already in use");
    expect(onApply).not.toHaveBeenCalled();
  });

  it.each([true, false])("reports remaining old tags without changing unaudited papers (verified %s)", async verified => {
    const user = userEvent.setup();
    const newer: ResearchPaper = { id: "c", title: "New use", revision: 1, tags: ["Sky"] };
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json([first, second]))
      .mockResolvedValueOnce(Response.json([first, second, newer]));
    if (verified) fetch.mockResolvedValueOnce(Response.json([{ ...first, tags: ["Moon", "Solar"] }, second, newer]));
    else fetch.mockRejectedValueOnce(new Error("Unavailable"));
    const onRenameComplete = vi.fn();
    const onApply = vi.fn().mockResolvedValue(new Set());
    const onOpenChange = vi.fn();
    render(<PaperOrganizationDialog {...props} mode="tags" intent="manage"
      onOpenChange={onOpenChange} onApply={onApply} onRenameComplete={onRenameComplete} />);
    await user.selectOptions(await screen.findByLabelText("Library tag"), "Sky");
    await user.type(screen.getByLabelText("New tag name"), "Moon");
    await user.click(screen.getByRole("button", { name: "Rename tag" }));
    expect(await screen.findByRole("status")).toHaveTextContent(verified ? "1 paper still uses “Sky”" : "Could not check");
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ add: [], remove: [], rename: { from: "Sky", to: "Moon" } }, [first]);
    if (verified) expect(onRenameComplete).toHaveBeenCalledExactlyOnceWith({ from: "Sky", to: "Moon" }, true);
    else expect(onRenameComplete).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("describes actual project settings lost and rechecks changes before retrying", async () => {
    const user = userEvent.setup();
    const original: ResearchPaper = { ...first, project_links: {
      p: { is_pinned: true, folder_path: "papers", sort_order: 0, use_for: ["Methods"] },
      q: { is_pinned: true, sort_order: 0 },
    }};
    const fresh: ResearchPaper = { ...original, revision: 4, project_links: { ...original.project_links, p: { folder_path: "new" } } };
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(fresh));
    const onApply = vi.fn().mockResolvedValueOnce(new Set(["a"])).mockResolvedValueOnce(new Set());
    render(<PaperOrganizationDialog {...props} papers={[original, second]} mode="projects" intent="remove"
      onOpenChange={vi.fn()} onApply={onApply} />);
    await user.click(screen.getByRole("checkbox", { name: /^Primary/ }));
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Remove 1 paper from “Primary”");
    for (const name of ["Core paper marks", "Project folder assignments", "Pins", "Custom order settings", "Use-for settings"]) {
      expect(notice).toHaveTextContent(`${name} × 1`);
    }
    expect(notice).not.toHaveTextContent("Shared");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Review the updated impact"));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(notice).not.toHaveTextContent("Pins");
    expect(notice).toHaveTextContent("Project folder assignments × 1");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onApply).toHaveBeenNthCalledWith(2, { add: [], remove: ["p"] }, [fresh]);
  });

  it("reviews whole-library removal and retries only a failed paper with a fresh revision", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json([first, second]))
      .mockResolvedValueOnce(Response.json({ ...second, revision: 8, tags: ["Solar", "New"] }));
    const onApply = vi.fn().mockResolvedValueOnce(new Set(["b"])).mockResolvedValueOnce(new Set());
    const onOpenChange = vi.fn();
    render(<PaperOrganizationDialog {...props} papers={[first]} mode="tags" intent="manage"
      onOpenChange={onOpenChange} onApply={onApply} />);
    await user.selectOptions(await screen.findByLabelText("Library tag"), "Solar");
    await user.selectOptions(screen.getByLabelText("Action"), "remove");
    await user.click(screen.getByRole("button", { name: "Review removal" }));
    expect(screen.getByText("Remove “Solar” from 2 papers across the library.")).toBeVisible();
    expect(onApply).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remove tag from library" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Second");
    expect(onApply).toHaveBeenNthCalledWith(1, { add: [], remove: ["Solar"] }, [first, second]);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/research/papers", "/api/research/papers/b"]);
    expect(onApply).toHaveBeenNthCalledWith(2, { add: [], remove: ["Solar"] },
      [{ ...second, revision: 8, tags: ["Solar", "New"] }]);
  });

  it("removes only the selected project and its associated core membership", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
      ...first, revision: 4, project_ids: ["q", "r"], core_project_ids: ["q"],
    }));
    await organizePaper(first, "projects", { add: ["r"], remove: ["p"] });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      revision: 3, project_ids: ["q", "r"], core_project_ids: ["q"],
    });
    expect(await organizePaper(second, "projects", { add: [], remove: ["p"] })).toBe(second);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps an acknowledged project removal out of a concurrent project list", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("innerWidth", 1380);
    window.history.replaceState({}, "", "/research?view=library");
    const original = {
      ...first, id: "scope-paper", title: "Scope test paper", project_ids: ["org-race", "org-other"], core_project_ids: ["org-race"],
    };
    const updated = { ...original, project_ids: ["org-other"], core_project_ids: [], revision: 4 };
    let acknowledge!: (response: Response) => void;
    let finishRead!: (response: Response) => void;
    const write = new Promise<Response>(resolve => { acknowledge = resolve; });
    const read = new Promise<Response>(resolve => { finishRead = resolve; });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (input === "/api/research/projects") return Response.json([{ id: "org-race", name: "Scope" }, { id: "org-other", name: "Other" }]);
      if (input === "/api/research/papers") return Response.json([original]);
      if (input === "/api/research/papers?project=org-race") return read;
      if (input === "/api/research/papers?project=org-other") return Response.json([updated]);
      if (input === "/api/research/papers/scope-paper" && init?.method === "PATCH") return write;
      return Response.json([]);
    });
    render(<ResearchPage />);
    fireEvent.contextMenu(await screen.findByRole("cell", { name: "Scope test paper" }), { button: 2 });
    await user.click(await screen.findByRole("menuitem", { name: "移出项目…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "移出项目" }));
    await user.click(dialog.getByRole("checkbox", { name: /Scope/ }));
    await user.click(dialog.getByRole("button", { name: "应用" }));
    const patch = fetch.mock.calls.find(([url, init]) => url === "/api/research/papers/scope-paper" && init?.method === "PATCH");
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ revision: 3, project_ids: ["org-other"], core_project_ids: [] });
    await act(async () => navigate("/research?view=library&project=org-race"));
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => url === "/api/research/papers?project=org-race")).toBe(true));
    await act(async () => acknowledge(Response.json(updated)));
    await act(async () => finishRead(Response.json([original])));
    expect(screen.queryByRole("cell", { name: "Scope test paper" })).toBeNull();
    await act(async () => navigate("/research?view=library&project=org-other"));
    expect(await screen.findByRole("cell", { name: "Scope test paper" })).toBeVisible();
  });

  it("renames a tag in place and rejects a destination already attached", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
      ...first, revision: 4, tags: ["Moon", "Solar"],
    }));
    await organizePaper(first, "tags", { add: [], remove: [], rename: { from: "Sky", to: "Moon" } });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ revision: 3, tags: ["Moon", "Solar"] });
    await expect(organizePaper(first, "tags", { add: [], remove: [], rename: { from: "Sky", to: "Solar" } }))
      .rejects.toThrow("destination tag is already attached");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
