import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultShortcuts, saveShortcuts } from "@/bridge/shortcuts";
import { installShellMenuCommands } from "@/bridge/router";
import { FloatingComposer } from "@/components/ai/FloatingComposer";
import { AppShell } from "@/components/layout/AppShell";
import { ShortcutsPanel } from "@/components/settings/ShortcutsPanel";

function renderEditor() {
  return render(<AppShell title="Shortcuts" locale="en" theme="light" readingFont="serif"
    onToggleTheme={vi.fn()} onToggleReadingFont={vi.fn()} onSelectColorSuite={vi.fn()}>
    <ShortcutsPanel isEn />
  </AppShell>);
}

const edit = (label: string) => screen.getByRole("button", { name: "Edit shortcut for " + label });

describe("INV-10 editable shortcuts", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
  });

  it("updates the shell immediately, including the palette hotkey, close key and hints across remounts", async () => {
    const user = userEvent.setup();
    const editor = renderEditor();
    await user.click(edit("Search workspace"));
    await user.keyboard("{Control>}{Shift>}p{/Shift}{/Control}");
    expect(screen.getByRole("button", { name: "Search workspace" })).toHaveAttribute(
      "aria-keyshortcuts", "Meta+Shift+P Control+Shift+P");
    await user.click(edit("Close command palette"));
    await user.keyboard("{Control>}j{/Control}");
    await user.keyboard("{Control>}k{/Control}");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    await user.keyboard("{Meta>}{Shift>}p{/Shift}{/Meta}");
    expect(screen.getByRole("combobox")).toBeVisible();
    await user.keyboard("{Control>}j{/Control}");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();

    editor.unmount();
    renderEditor();
    expect(edit("Search workspace")).toHaveTextContent("P");
    await user.click(screen.getByRole("button", { name: "Reset Search workspace" }));
    expect(edit("Search workspace")).toHaveTextContent("K");
    expect(edit("Close command palette")).toHaveTextContent("J");
    await user.click(screen.getByRole("button", { name: "Reset all" }));
    expect(edit("Close command palette")).toHaveTextContent("Esc");
  });

  it("prevents active shortcuts, invalid keys, native accelerators and collisions during recording", async () => {
    const user = userEvent.setup();
    const uninstall = installShellMenuCommands();
    try {
      renderEditor();
      await user.click(edit("Toggle sidebar"));
      await user.keyboard("{Control>}k{/Control}");
      expect(screen.getByRole("alert")).toHaveTextContent("Search workspace");
      expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
      await user.keyboard("a");
      expect(screen.getByRole("alert")).toHaveTextContent("Ctrl");
      await user.keyboard("{Control>}n{/Control}");
      expect(screen.getByRole("alert")).toHaveTextContent("Reserved");
      act(() => window.SciStationNav?.command?.("settings"));
      expect(screen.getByRole("alert")).toHaveTextContent("Open settings");
      expect(location.pathname).toBe("/");
      await user.keyboard("{Escape}");
      expect(edit("Toggle sidebar")).toHaveTextContent("B");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      await user.click(edit("Toggle sidebar"));
      await user.keyboard("{Control>}j{/Control}");
      const toggle = () => screen.getByRole("button", { name: "Toggle navigation" });
      expect(toggle()).toHaveAttribute("aria-keyshortcuts", "Meta+J Control+J");
      await user.keyboard("{Control>}b{/Control}");
      expect(toggle()).toHaveAttribute("aria-expanded", "true");
      await user.keyboard("{Control>}j{/Control}");
      expect(toggle()).toHaveAttribute("aria-expanded", "false");
      await user.keyboard("{Control>}j{/Control}");
    } finally { uninstall(); }
  });

  it("uses the new settings chord and blocks a row reset when another command took its default", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture");
    const user = userEvent.setup();
    renderEditor();
    await user.click(edit("Open settings"));
    await user.keyboard("{Control>}e{/Control}");
    await user.keyboard("{Control>},{/Control}");
    expect(location.pathname).toBe("/");
    await user.keyboard("{Control>}e{/Control}");
    expect(location.pathname).toBe("/settings");
    await user.click(edit("Search workspace"));
    await user.keyboard("{Control>},{/Control}");
    await user.click(screen.getByRole("button", { name: "Reset Open settings" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Search workspace");
    expect(edit("Open settings")).toHaveTextContent("E");
  });

  it("retains the working bindings when storage is invalid or writes fail", async () => {
    localStorage.setItem("studio.shortcuts", '{"search":"Mod+B"}');
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    const user = userEvent.setup();
    render(<ShortcutsPanel isEn={false} />);
    const button = screen.getByRole("button", { name: "修改“搜索工作区”快捷键" });
    await user.click(button);
    await user.keyboard("{Control>}p{/Control}");
    expect(screen.getByRole("alert")).toHaveTextContent("无法在此设备保存");
    expect(button).toHaveTextContent("K");
  });

  it("honors composer remaps without submitting IME input or consuming the wrong key", async () => {
    const send = vi.fn();
    const user = userEvent.setup();
    function Composer() {
      const [value, setValue] = useState("start end");
      return <FloatingComposer value={value} onChange={setValue} onSubmit={send}
        onCancel={vi.fn()} running={false} disabled={false} models={[{ id: "model", label: "Model" }]}
        selectedModel="model" onSelectModel={vi.fn()} onCommand={vi.fn()} onAttach={vi.fn()}
        attachments={[]} onRemove={vi.fn()} locale="en" />;
    }
    render(<Composer />);
    act(() => { saveShortcuts({ ...defaultShortcuts, send: "Mod+Enter", newline: "Mod+J" }); });
    const text = screen.getByRole("textbox", { name: "Ask AI" }) as HTMLTextAreaElement;
    await user.click(text);
    text.setSelectionRange(5, 6);
    await user.keyboard("{Control>}j{/Control}");
    expect(text).toHaveValue("start\nend");
    expect(text.selectionStart).toBe(6);
    fireEvent.keyDown(text, { key: "Enter", isComposing: true, ctrlKey: true });
    fireEvent.keyDown(text, { key: "Enter", repeat: true, ctrlKey: true });
    await user.keyboard("{Enter}");
    expect(send).not.toHaveBeenCalled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(send).toHaveBeenCalledOnce();
  });
});
