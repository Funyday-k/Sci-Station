import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaperTag, saveTagColor, TagColors } from "@/components/research/PaperTag";

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

function Palette() {
  const [color, setColor] = useState<number | string>(0);
  return <TagColors en={false} color={color} onSelect={setColor} />;
}

describe("Library tag palette", () => {
  it("offers six presets and a final native color picker with a legible preview", () => {
    render(<Palette />);
    const group = screen.getByRole("group", { name: "标签颜色" });
    const picker = screen.getByLabelText("自定义颜色");
    expect(group.querySelectorAll("button")).toHaveLength(6);
    expect(group.lastElementChild).toContainElement(picker);
    expect(picker).toHaveAttribute("type", "color");
    expect(group.lastElementChild?.querySelector("svg")).toBeTruthy();
    fireEvent.change(picker, { target: { value: "#ffffff" } });
    expect(group.lastElementChild).toHaveStyle({ backgroundColor: "#ffffff", color: "#000000" });
    expect(screen.queryByRole("button", { pressed: true })).toBeNull();
    fireEvent.change(picker, { target: { value: "#000000" } });
    expect(group.lastElementChild).toHaveStyle({ backgroundColor: "#000000", color: "#ffffff" });
    fireEvent.click(screen.getByRole("button", { name: "靛蓝" }));
    expect(screen.getByRole("button", { pressed: true })).toHaveAccessibleName("靛蓝");
    expect(storage.size).toBe(0);
  });

  it("applies custom colors to every same-name chip and reads existing numeric presets on storage changes", () => {
    const { container } = render(<><PaperTag name="Atmosphere" /><PaperTag name="Atmosphere" /></>);
    const chips = container.querySelectorAll<HTMLElement>(".paper-tag-chip");
    act(() => { saveTagColor("Atmosphere", "#A3f5d0"); });
    const [key] = storage.keys();
    expect(storage.get(key)).toBe("#a3f5d0");
    for (const chip of chips) expect(chip.style.getPropertyValue("--tag-custom")).toBe("#a3f5d0");

    function load(value: string) {
      storage.set(key, value);
      act(() => window.dispatchEvent(new StorageEvent("storage", { key })));
    }
    load("3");
    for (const chip of chips) {
      expect(chip).toHaveAttribute("data-tag-tone", "3");
      expect(chip.style.getPropertyValue("--tag-custom")).toBe("");
    }
    load("#FEDCBA");
    for (const chip of chips) expect(chip.style.getPropertyValue("--tag-custom")).toBe("#fedcba");
    load("#123456; color: blue");
    for (const chip of chips) expect(chip.style.getPropertyValue("--tag-custom")).toBe("");
  });

  it("rejects invalid custom values before changing a chip or its stored appearance", () => {
    for (const color of ["white", "0", "#fff", "#12345678", "url(a)", -1, 6]) {
      expect(saveTagColor("Cloud", color)).toBe(false);
    }
    expect(storage.size).toBe(0);
  });
});
