import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installShellMenuCommands } from "@/bridge/router";
import { WorkspaceCommands } from "@/components/layout/WorkspaceCommands";
import { DiscardSettingsDialog, useSettingsLeaveGuard } from "@/components/settings/SettingsLeaveGuard";

let uninstall: () => void;
beforeEach(() => {
  document.documentElement.lang = "en";
  window.history.replaceState({}, "", "/settings?project=p1&section=models&ui=modern");
  uninstall = installShellMenuCommands();
});
afterEach(() => {
  uninstall();
  window.history.replaceState({}, "", "/");
  document.documentElement.lang = "";
  vi.restoreAllMocks();
});

function command(id: string) {
  act(() => window.SciStationNav?.command?.(id));
}

function Draft() {
  const [dirty, setDirty] = useState(true);
  const { confirmLeave, cancelLeave } = useSettingsLeaveGuard(dirty, false);
  return <DiscardSettingsDialog isEn open={confirmLeave} description="Draft settings" onCancel={cancelLeave} onDiscard={() => setDirty(false)} />;
}

it("guards workspace switches, keeps the current draft on cancel and resumes a confirmed ⌘O exactly once", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ choosing: true }));
  const user = userEvent.setup();
  render(<><Draft /><WorkspaceCommands /></>);
  await act(async () => window.SciStationNav?.command?.("revealWorkspace"));
  expect(fetch).toHaveBeenCalledWith("/api/workspace/reveal", expect.objectContaining({ method: "POST" }));
  for (const id of ["createWorkspace", "renameWorkspace", "openWorkspace"]) {
    command(id);
    expect(await screen.findByText("Draft settings")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(fetch).toHaveBeenCalledTimes(1);
  }
  fireEvent.keyDown(window, { key: "o", metaKey: true });
  await user.click(screen.getByRole("button", { name: "Discard and leave" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  const [url, init] = fetch.mock.calls[1];
  expect(url).toBe("/api/workspace/open");
  expect(init).toMatchObject({ method: "POST", body: "{}" });
  expect(new Headers(init?.headers).get("X-Sci-Station")).toBe("1");
  expect(window.location.pathname).toBe("/settings");
});

it("creates from an available template only after acknowledgement and keeps the draft when the chooser is cancelled", async () => {
  const user = userEvent.setup();
  let opened = false;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
    if (url === "/api/workspace/templates") return Response.json([
      { id: "minimal", title: "Minimal", available: true, modules: [{ title: "Projects" }] },
      { id: "literature-review", title: "Review", available: true, modules: [{ title: "Library" }] },
      { id: "future", title: "Soon", available: false },
    ]);
    return Response.json({ opened });
  });
  render(<WorkspaceCommands />);
  command("createWorkspace");
  expect(await screen.findByText("Library")).toBeVisible();
  expect(screen.getByRole("option", { name: "Soon" })).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox"), "minimal");
  expect(screen.getByText("Projects")).toBeVisible();
  await user.click(screen.getByLabelText("Use an existing empty folder"));
  await user.click(screen.getByLabelText(/Include a sample/));
  await user.clear(screen.getByRole("textbox"));
  const submit = screen.getByRole("button", { name: "Select empty folder and create…" });
  expect(submit).toBeDisabled();
  await user.click(screen.getByLabelText(/I understand/));
  await user.click(submit);
  const [url, init] = fetch.mock.calls[1];
  expect(url).toBe("/api/workspace/setup");
  expect(JSON.parse(String(init?.body))).toEqual({ name: "", useEmptyFolder: true, template: "minimal", sample: true, acknowledged: true });
  expect(screen.getByRole("dialog")).toBeVisible();
  opened = true;
  await user.click(submit);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("renames the workspace folder, retains errors, and confirms forgetting the recent workspace", async () => {
  const user = userEvent.setup();
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ name: "Display", folder: "Folder" }))
    .mockResolvedValueOnce(Response.json({ error: "Name taken" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ renaming: true }))
    .mockResolvedValueOnce(Response.json({ forgotten: true }));
  render(<WorkspaceCommands />);
  command("renameWorkspace");
  const input = await screen.findByDisplayValue("Folder");
  fireEvent.change(input, { target: { value: " New name " } });
  await user.click(screen.getByRole("button", { name: "Rename" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Name taken");
  expect(fetch).toHaveBeenCalledWith("/api/workspace/rename", expect.objectContaining({ body: '{"name":"New name"}' }));
  await user.click(screen.getByRole("button", { name: "Rename" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  command("forgetWorkspace");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(fetch).toHaveBeenCalledTimes(3);
  command("forgetWorkspace");
  await user.click(screen.getByRole("button", { name: "Forget" }));
  expect(fetch).toHaveBeenLastCalledWith("/api/workspace/forget", expect.objectContaining({ method: "POST" }));
});

it.each(["importPDF", "importIdentifier", "find"])("preserves the project when %s needs the library", id => {
  command(id);
  expect(window.location.pathname).toBe("/research");
  expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({ view: "library", project: "p1", command: id, ui: "modern" });
});

it("lets cancelable native events intercept shortcuts without overriding text editing", () => {
  const received: string[] = [];
  function capture(event: Event) {
    received.push((event as CustomEvent).detail);
    event.preventDefault();
  }
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected"));
  window.addEventListener("scistation:command", capture, true);
  try {
    render(<><WorkspaceCommands /><input aria-label="editor" /></>);
    for (const key of ["o", "n", "f", "g", "i", "Backspace"]) fireEvent.keyDown(window, { key, ctrlKey: true });
    fireEvent.keyDown(window, { key: "G", code: "KeyG", metaKey: true, shiftKey: true });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Backspace", metaKey: true });
    fireEvent.keyDown(window, { key: "o", metaKey: true, repeat: true });
    fireEvent.keyDown(window, { key: "o", metaKey: true, isComposing: true });
    expect(received).toEqual(["openWorkspace", "newProject", "find", "findNext", "inspector", "deletePaper", "findPrevious"]);
    expect(window.location.pathname).toBe("/settings");
    expect(fetch).not.toHaveBeenCalled();
    uninstall();
    fireEvent.keyDown(window, { key: "o", metaKey: true });
    expect(received).toHaveLength(7);
  } finally {
    window.removeEventListener("scistation:command", capture, true);
  }
});
