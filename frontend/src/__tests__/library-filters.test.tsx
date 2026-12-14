import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ResearchPaper } from "@/bridge/research-api";
import {
  emptyLibraryFilter, filterPapers, hasLibraryFilter, LibraryFilters, normalizeLibraryFilter, type LibraryFilter,
} from "@/components/research/LibraryFilters";
import { paperFields } from "@/components/research/libraryDisplay";

const papers: ResearchPaper[] = [
  { id: "a", title: "Evaporation", tags: ["蒸发", "轨道"], year: 2025, venue: "ApJ", status: "read", doi: "10.1/A" },
  { id: "b", title: "Particle paths", tags: ["轨道", "轨道"], year: "2025", authors: ["J. Chen"], venue: "JCAP" },
  { id: "c", title: "Transport", tags: ["热化"], year: "2026", status: "reading" },
  { id: "d", title: "No labels" },
];
const rows = papers.map(paper => ({ paper, values: paperFields(paper, new Map(), false) }));
const filtered = (filters: Partial<LibraryFilter>) => filterPapers(rows, { ...emptyLibraryFilter(), ...filters }).map(row => row.paper.id);

function Preview({ en = false, compact = false, disabled = false }) {
  const [value, onChange] = useState(emptyLibraryFilter);
  return <LibraryFilters {...{ en, compact, disabled, value, onChange, papers }} count={filterPapers(rows, value).length} />;
}

describe("paper filters", () => {
  it("combines tags without duplicating rows and leaves empty tag selections unrestricted", () => {
    const tags = ["蒸发", "轨道"];
    expect(filtered({ mode: "any", tags })).toEqual(["a", "b"]);
    expect(filtered({ mode: "all", tags })).toEqual(["a"]);
    expect(filtered({ mode: "exclude", tags })).toEqual(["c", "d"]);
    expect(filtered({ mode: "none" })).toEqual(["d"]);
    expect(filtered({ mode: "any" })).toHaveLength(4);
    expect(filtered({ mode: "exclude" })).toHaveLength(4);
    expect(filtered({ tags: ["轨道"], status: "unread", year: "2025", venue: "JCAP", query: " CHEN " })).toEqual(["b"]);
    expect(filtered({ query: "10.1/a" })).toEqual(["a"]);
  });

  it("only drops obsolete facets when the underlying papers change", () => {
    const filters: LibraryFilter = { ...emptyLibraryFilter(), mode: "all", tags: ["蒸发", "热化"], year: "2025", venue: "ApJ" };
    expect(filtered(filters)).toEqual([]);
    expect(normalizeLibraryFilter(filters, papers)).toBe(filters);
    expect(normalizeLibraryFilter(filters, papers.slice(1))).toEqual({ ...filters, tags: ["热化"], venue: "" });
    const cleared = normalizeLibraryFilter({ ...emptyLibraryFilter(), tags: ["蒸发"] }, papers.slice(1));
    expect(hasLibraryFilter(cleared)).toBe(false);
  });

  it("shows project counts, toggles a single tag and previews multiple matching conditions", async () => {
    const user = userEvent.setup();
    render(<Preview />);
    const orbit = screen.getByRole("button", { name: "轨道，2 篇" });
    await user.click(orbit);
    expect(orbit).toHaveAttribute("aria-pressed", "true");
    await user.click(orbit);
    expect(orbit).toHaveAttribute("aria-pressed", "false");
    await user.click(orbit);
    const funnel = screen.getByRole("button", { name: "筛选文献" });
    await user.click(funnel);
    const panel = within(await screen.findByRole("dialog", { name: "筛选文献" }));
    await user.selectOptions(panel.getByLabelText("标签匹配"), "all");
    await user.click(panel.getByRole("button", { name: "蒸发，1 篇" }));
    expect(panel.getByText("查看 1 篇")).toBeVisible();
    await user.selectOptions(panel.getByLabelText("阅读状态"), "unread");
    await user.click(panel.getByText("查看 0 篇"));
    await user.click(screen.getByText("包含全部标签 · 未读"));
    await user.click(await screen.findByText("清除筛选"));
    expect(funnel).toHaveFocus();
    expect(orbit).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "显示全部文献" })).toBeNull();
  });

  it("keeps search and filters available from the compact icon, and locks them during bulk operations", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Preview compact en />);
    const icon = screen.getByRole("button", { name: "Tags and filters" });
    await user.click(icon);
    const search = await screen.findByRole("searchbox", { name: "Search papers" });
    await user.type(search, "Chen");
    await user.selectOptions(screen.getByLabelText("Year"), "2025");
    await user.selectOptions(screen.getByLabelText("Journal / Venue"), "JCAP");
    expect(screen.getByText("View 1 paper")).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Match tags"), "none");
    expect(screen.getByText("View 0 papers")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(icon).toHaveFocus();
    rerender(<Preview compact en disabled />);
    expect(icon).toBeDisabled();
    rerender(<Preview disabled />);
    expect(screen.getByRole("button", { name: "筛选文献" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "轨道，2 篇" })).toBeDisabled();
  });
});
