import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StudioPage } from "@/pages/studio/StudioPage";

describe("StudioPage", () => {
  afterEach(() => window.history.replaceState({}, "", "/"));
  it.each([
    ["/studio", "/lab?tool=roundtable"],
    ["/studio?session=group", "/lab?session=group&panel=roundtable"],
  ])("replaces %s with %s", (from, to) => {
    window.history.replaceState({}, "", from);
    const length = window.history.length;
    const { container } = render(<StudioPage />);
    expect(container).toBeEmptyDOMElement();
    expect(location.pathname + location.search).toBe(to);
    expect(window.history.length).toBe(length);
  });
});
