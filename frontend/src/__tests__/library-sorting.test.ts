import { afterEach, describe, expect, it, vi } from "vitest";
import { countFittingTags } from "@/components/research/FittedTags";
import { defaultDisplay, paperFields, readDisplay, setDirection, sortRows, sortRules, withRules } from "@/components/research/libraryDisplay";

afterEach(() => vi.unstubAllGlobals());

describe("Library tag layout", () => {
  it("fits complete chips and the remaining count, including the exact all-visible boundary", () => {
    const fit = (width: number) => countFittingTags(width, [42, 70, 36], 4, () => 18);
    expect([15, 70, 137, 138, 155, 156, 300].map(fit)).toEqual([0, 1, 1, 2, 2, 3, 3]);
    const many = (width: number) => countFittingTags(width, Array(12).fill(20), 4, n => n >= 10 ? 25 : 18);
    expect(many(72)).toBe(1);
    expect(many(73)).toBe(2);
    expect(many(90)).toBe(3);
  });
});

describe("Library sort rules", () => {
  it("keeps the default order stable under edits without losing project pins or custom ordering", () => {
    const rows = [
      {id:"manual", created_at:"2024-01-01", project_links:{p:{sort_order:0}}},
      {id:"old", created_at:"2021-01-01", updated_at:"2026-01-05"},
      {id:"new", created_at:"2026-01-03", updated_at:"2026-01-03"},
      {id:"pin", created_at:"2023-01-01", project_links:{p:{is_pinned:true}}},
    ].map(paper => ({paper, values:paperFields(paper,new Map(),true)}));
    const ids = (project = "") => sortRows(rows,defaultDisplay(),true,project).map(r=>r.paper.id);
    expect(ids()).toEqual(["new","manual","pin","old"]);
    expect(ids("p")).toEqual(["pin","manual","new","old"]);
    rows.reverse();
    expect(ids("p")).toEqual(["pin","manual","new","old"]);
    const explicit = withRules(defaultDisplay(),[{id:"updated",ascending:false}]);
    expect(sortRows(rows,explicit,true,"p")[0].paper.id).toBe("old");
  });

  it("resolves ties in priority order, keeps missing data last and preserves equal rows", () => {
    const rows = [
      {id:"a", published_date:"2025", authors:["Q"], title:"Run 2"},
      {id:"b", published_date:"2025", authors:["Q"], title:"Run 10"},
      {id:"c", published_date:"2024", authors:["B"], title:"One"},
      {id:"d", published_date:"2025", authors:["B"], title:"Two"},
      {id:"e", published_date:"2025", title:"Late"},
      {id:"f", title:"Unknown"},
      {id:"g", authors:["D"], title:"No year"},
      {id:"h", published_date:"2025", authors:["Q"], title:"Run 10"},
    ].map(paper => ({paper, values:paperFields(paper,new Map(),true)}));
    const display = withRules(defaultDisplay(), [
      {id:"year", ascending:false}, {id:"authors", ascending:true}, {id:"title", ascending:false},
    ]);
    expect(sortRows(rows,display,true).map(r=>r.paper.id)).toEqual(["d","b","h","a","e","c","g","f"]);
    expect(rows[0].paper.id).toBe("a");
    expect(setDirection(display,"venue",true)).toBe(display);
    const promoted = setDirection(display, "year", false);
    expect(promoted.sort).toBe("authors");
    expect(promoted.secondary).toEqual([{id:"title",ascending:false}]);
  });

  it("keeps legacy sorting, skips invalid, duplicate and hidden fields, and caps the list", () => {
    const stored = {...defaultDisplay(), sort:"year", ascending:false};
    const storage = {getItem:vi.fn(() => JSON.stringify(stored))};
    vi.stubGlobal("localStorage",storage);
    expect(readDisplay()).toEqual(stored);
    storage.getItem.mockReturnValue(JSON.stringify({...stored,secondary:[
      null, {id:"year",ascending:true}, {id:"notes",ascending:false}, {id:"venue",ascending:"x"},
      {id:"authors",ascending:true}, {id:"authors",ascending:false}, {id:"title",ascending:false}, {id:"tags",ascending:true}
    ]}));
    expect(sortRules(readDisplay())).toEqual([
      {id:"year",ascending:false}, {id:"authors",ascending:true}, {id:"title",ascending:false}
    ]);
  });
});
