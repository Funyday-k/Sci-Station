import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { PaperAnnotation } from "@/bridge/research-api";
import { PdfTextBox } from "@/pages/reader/PdfTextBox";

const saved = { id: "text-1", page: 1, note: "Baseline",
  rects: [{ x: .1, y: .1, width: .25, height: .055 }] };

function renderBox({initial = saved, width = 600, height = 800, onSave = vi.fn(async (_: PaperAnnotation) => true)} = {}) {
  const onOpen = vi.fn();
  const onSelect = vi.fn();
  const onCancel = vi.fn();
  const onDelete = vi.fn();
  const readerKey = vi.fn();
  function Fixture() {
    const [active, setActive] = useState(false);
    const [original, setOriginal] = useState<PaperAnnotation>(initial);
    const [mark, setMark] = useState<PaperAnnotation>(initial);
    return <div data-pdf-viewport="" data-pdf-page-count={2} onKeyDown={readerKey}>
      {[1, 2].map(page => <div key={page} data-pdf-page={page}>
        {page === (mark.page ?? 1) && <PdfTextBox {...{mark, width, height, onOpen}} en
          active={active} disabled={false}
          onSelect={() => { onSelect(); setActive(true); }}
          onChange={setMark}
          onSave={async next => {
            const ok = await onSave(next);
            if (ok) {
              const saved = { ...next, id: next.id || "added" };
              setOriginal(saved);
              setMark(saved);
            }
            return ok;
          }}
          onCancel={() => { onCancel(); setMark(original); }} onDelete={onDelete} />}
      </div>)}
      <button type="button">Outside</button>
    </div>;
  }
  const view = render(<Fixture />);
  return { ...view, onOpen, onSelect, onCancel, onDelete, onSave, readerKey };
}

function pointer(target: HTMLElement, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", {value: 7});
  fireEvent(target, event);
}

describe("PDF text boxes", () => {
  it("renders the saved box in black at normalized coordinates and separates single and double clicks", async () => {
    const user = userEvent.setup();
    const { container, onOpen, onSelect } = renderBox({width: 1200, height: 1600});
    const box = container.querySelector<HTMLElement>("[data-pdf-textbox]");
    expect(box).toHaveStyle({ left: "120px", top: "160px", width: "300px", height: "88px" });
    const button = screen.getByRole("button", { name: "Page text box: Baseline" });
    expect(button).toHaveStyle({ color: "#000000" });
    expect(button).not.toHaveFocus();
    await user.click(button);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
    await user.dblClick(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("autofocuses a new box, retains a failed save, and reopens the saved text", async () => {
    const user = userEvent.setup();
    const write = vi.fn<(mark: PaperAnnotation) => Promise<boolean>>()
      .mockResolvedValueOnce(false).mockResolvedValue(true);
    const { onCancel, readerKey } = renderBox({initial: {...saved, id: "", note: ""}, onSave: write});
    const field = screen.getByRole("textbox", { name: "Page text box" });
    expect(field).toHaveFocus();
    await user.type(field, "Review the calibration.");
    await user.keyboard("{ArrowLeft}{Delete}");
    expect(readerKey.mock.calls.some(([event]) => ["ArrowLeft", "Delete"].includes(event.key))).toBe(false);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue("Review the calibration");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const content = await screen.findByRole("button", { name: "Page text box: Review the calibration" });
    expect(content).toHaveFocus();
    await user.click(content);
    await user.click(screen.getByRole("button", { name: "Edit text box" }));
    const reopened = screen.getByRole("textbox", { name: "Page text box" });
    expect(reopened).toHaveValue("Review the calibration");
    await user.type(reopened, " unsaved");
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(content).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Page text box: Review the calibration" })).toHaveFocus();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("cancels an empty placement on blur without an annotation write or delete", async () => {
    const user = userEvent.setup();
    const { onCancel, onSave, onDelete } = renderBox({initial: {...saved, id: "", note: ""}});
    await user.click(screen.getByRole("button", { name: "Outside" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("drags across pages, clamps both axes, and does not persist a canceled drag", async () => {
    const user = userEvent.setup();
    const { container, onSave } = renderBox({width: 500, height: 500});
    await user.click(screen.getByRole("button", { name: "Page text box: Baseline" }));
    const viewport = container.querySelector<HTMLElement>("[data-pdf-viewport]")!;
    const source = viewport.querySelector<HTMLElement>("[data-pdf-page='1']")!;
    const target = viewport.querySelector<HTMLElement>("[data-pdf-page='2']")!;
    const grip = screen.getByRole("button", { name: "Move text box" });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 1000));
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 500));
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 520, 400, 260));
    Object.defineProperty(grip, "setPointerCapture", { value: vi.fn() });
    const previous = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [target] });
    try {
      pointer(grip, "pointerdown", 65, 39);
      pointer(grip, "pointermove", 390, 777);
      pointer(grip, "pointercancel", 390, 777);
      expect(onSave).not.toHaveBeenCalled();

      pointer(grip, "pointerdown", 65, 39);
      pointer(grip, "pointermove", 390, 777);
      pointer(grip, "pointerup", 390, 777);
      expect(onSave).toHaveBeenCalledWith({
        ...saved, page: 2, rects: [{ x: .75, y: .945, width: .25, height: .055 }],
      });
      await waitFor(() => expect(target.querySelector("[data-pdf-textbox]")).toBeInTheDocument());
    } finally {
      if (previous) Object.defineProperty(document, "elementsFromPoint", previous);
      else Reflect.deleteProperty(document, "elementsFromPoint");
    }
  });

  it("offers reversible keyboard moves and requires an explicit deletion confirmation", async () => {
    const user = userEvent.setup();
    const { onSave, onDelete } = renderBox();
    await user.click(screen.getByRole("button", { name: "Page text box: Baseline" }));
    const grip = screen.getByRole("button", { name: "Move text box" });
    grip.focus();
    await user.keyboard("{ArrowRight}{PageDown}{Escape}");
    expect(onSave).not.toHaveBeenCalled();
    await user.keyboard("{ArrowRight}{PageDown}{Enter}");
    expect(onSave).toHaveBeenCalledWith({
      ...saved, page: 2, rects: [{ x: .112, y: .1, width: .25, height: .055 }],
    });
    const remove = await screen.findByRole("button", { name: "Delete text box" });
    await user.click(remove);
    expect(onDelete).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onDelete).not.toHaveBeenCalled();
    await user.click(remove);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("writes a new text color only after choosing a swatch", async () => {
    const user = userEvent.setup();
    const { onSave } = renderBox();
    await user.click(screen.getByRole("button", { name: "Page text box: Baseline" }));
    await user.click(screen.getByRole("button", { name: "Text color" }));
    expect(screen.getByRole("button", { name: "Black" })).toHaveAttribute("aria-pressed", "true");
    expect(onSave).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Blue" }));
    expect(onSave).toHaveBeenCalledWith({ ...saved, color: "#164a8d" });
    expect(screen.getByRole("button", { name: "Page text box: Baseline" })).toHaveStyle({color: "#164a8d"});
  });
});
