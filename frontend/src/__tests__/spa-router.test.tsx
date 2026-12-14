import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  canHandleSpaUrl,
  installSpaLinkInterceptor,
  navigate,
  useAppLocation,
  withModernQuery,
} from "@/bridge/router";

function LocationProbe() {
  const { pathname, search } = useAppLocation();
  return (
    <div>
      <div data-testid="loc">
        {pathname}
        {search}
      </div>
      <a href="/lab">AI Lab</a>
      <a href="/settings?section=models">Models</a>
      <a href="/settings?ui=classic">Classic</a>
      <a href="/api-docs">API Docs</a>
    </div>
  );
}

describe("SPA client-side router", () => {
  afterEach(() => {
    window.history.replaceState({}, "", "/");
    delete (window as unknown as { sciStationCredentialSession?: string })
      .sciStationCredentialSession;
  });

  it("classifies modern SPA routes and respects desktop credential boundaries", () => {
    expect(canHandleSpaUrl(new URL("/research", window.location.origin))).toBe(true);
    expect(canHandleSpaUrl(new URL("/lab?project=p1", window.location.origin))).toBe(true);
    // Without a credential session, entering /settings from / allows a real document load so Wails injects the proof.
    expect(canHandleSpaUrl(new URL("/settings?section=models", window.location.origin))).toBe(false);
    (window as unknown as { sciStationCredentialSession?: string }).sciStationCredentialSession =
      "proof-1";
    expect(canHandleSpaUrl(new URL("/settings?section=models", window.location.origin))).toBe(true);
    expect(canHandleSpaUrl(new URL("/settings?ui=classic", window.location.origin))).toBe(false);
    expect(canHandleSpaUrl(new URL("/api-docs", window.location.origin))).toBe(false);
    expect(canHandleSpaUrl(new URL("https://example.com/lab"))).toBe(false);
  });

  it("preserves ?ui=modern on internal routes without overriding ?ui=classic", () => {
    window.history.replaceState({}, "", "/research?ui=modern");
    expect(withModernQuery("/lab")).toBe("/lab?ui=modern");
    expect(withModernQuery("/settings?section=models")).toBe("/settings?section=models&ui=modern");
    expect(withModernQuery("/settings?ui=classic")).toBe("/settings?ui=classic");
  });

  it("intercepts internal link clicks without full reload and supports popstate", () => {
    window.history.replaceState({}, "", "/research");
    (window as unknown as { sciStationCredentialSession?: string }).sciStationCredentialSession =
      "proof-1";
    const uninstall = installSpaLinkInterceptor();
    try {
      render(<LocationProbe />);
      expect(screen.getByTestId("loc").textContent).toBe("/research");

      const labLink = screen.getByRole("link", { name: "AI Lab" });
      const labClick = new MouseEvent("click", { bubbles: true, cancelable: true });
      act(() => {
        labLink.dispatchEvent(labClick);
      });
      expect(labClick.defaultPrevented).toBe(true);
      expect(window.location.pathname).toBe("/lab");
      expect(screen.getByTestId("loc").textContent).toBe("/lab");

      act(() => {
        fireEvent.click(screen.getByRole("link", { name: "Models" }));
      });
      expect(screen.getByTestId("loc").textContent).toBe("/settings?section=models");

      act(() => {
        navigate("/studio");
      });
      expect(screen.getByTestId("loc").textContent).toBe("/studio");

      // Classic & API links must not be intercepted as SPA transitions.
      // Attach a bubble-phase guard after our interceptor to keep jsdom silent.
      const observed: boolean[] = [];
      const stopJsdomNavigation = (e: MouseEvent) => {
        observed.push(e.defaultPrevented);
        e.preventDefault();
      };
      document.addEventListener("click", stopJsdomNavigation);
      try {
        const classicLink = screen.getByRole("link", { name: "Classic" });
        classicLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

        const apiDocsLink = screen.getByRole("link", { name: "API Docs" });
        apiDocsLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      } finally {
        document.removeEventListener("click", stopJsdomNavigation);
      }
      expect(observed).toEqual([false, false]);

      // Browser Back / popstate syncs location reactively.
      act(() => {
        window.history.replaceState({}, "", "/reader?paper=p1");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      expect(screen.getByTestId("loc").textContent).toBe("/reader?paper=p1");
    } finally {
      uninstall();
    }
  });
});
