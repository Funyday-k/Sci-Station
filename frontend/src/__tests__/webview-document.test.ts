import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { installSpaLinkInterceptor, navigate, useSpaLeaveGuard } from "@/bridge/router";

const nativeDocument = document as Document & { sciStationWebView?: { challenge: string } };
const native = window as Window & {
  sciStationCredentialSession?: string;
  sciStationCLIEditSession?: string;
  sciStationConnectorSession?: string;
  sciStationConnectorReview?: string;
};
const ready = "scistation:window-ready";
let uninstall: (() => void) | undefined;

function start(path: string, chrome: object) {
  const meta = document.createElement("meta");
  meta.name = "sci-station-runtime";
  meta.content = "Windows · amd64 · WebView2";
  document.head.append(meta);
  vi.stubGlobal("chrome", chrome);
  window.history.replaceState({}, "", path);
  uninstall = installSpaLinkInterceptor();
  window.dispatchEvent(new Event("pageshow"));
}

afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  document.querySelector('meta[name="sci-station-runtime"]')?.remove();
  delete native.sciStationCredentialSession;
  delete native.sciStationCLIEditSession;
  delete native.sciStationConnectorSession;
  delete native.sciStationConnectorReview;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

describe("Windows WebView2 document binding", () => {
  it("does not announce a desktop window in a browser without WebView2", () => {
    const binding = nativeDocument.sciStationWebView;
    const postMessage = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    start("/research", { postMessage });
    navigate("/lab");
    expect(postMessage).not.toHaveBeenCalled();
    expect(nativeDocument.sciStationWebView).toBe(binding);
  });

  it("ignores a webview-shaped global outside the packaged desktop shell", () => {
    const postMessage = vi.fn();
    vi.stubGlobal("chrome", { webview: { postMessage } });
    uninstall = installSpaLinkInterceptor();
    window.dispatchEvent(new Event("pageshow"));
    navigate("/lab");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("handles a late effect and reinstallation without replacing the document binding", () => {
    vi.spyOn(document, "readyState", "get").mockReturnValue("complete");
    const postMessage = vi.fn();
    start("/lab", { webview: { postMessage } });
    expect(postMessage.mock.calls).toEqual([[ready]]);
    const binding = nativeDocument.sciStationWebView!;
    binding.challenge = "first";
    native.sciStationConnectorSession = "fixture-connector";
    uninstall?.();
    expect(native.sciStationConnectorSession).toBeUndefined();
    expect(binding.challenge).toBe("");
    uninstall = installSpaLinkInterceptor();
    expect(nativeDocument.sciStationWebView).toBe(binding);
    expect(postMessage.mock.calls).toEqual([[ready], [ready]]);
  });

  it("keeps the current document permissions when the editor vetoes a traversal", () => {
    const postMessage = vi.fn();
    start("/studio", { webview: { postMessage } });
    nativeDocument.sciStationWebView!.challenge = "studio";
    native.sciStationCLIEditSession = "fixture-edit";
    const guard = renderHook(() => useSpaLeaveGuard(() => false));
    expect(navigate("/research")).toBe(false);
    window.history.replaceState({}, "", "/research");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(window.location.pathname).toBe("/studio");
    expect(nativeDocument.sciStationWebView!.challenge).toBe("studio");
    expect(native.sciStationCLIEditSession).toBe("fixture-edit");
    expect(postMessage.mock.calls).toEqual([[ready]]);
    guard.unmount();
    expect(navigate("/research", { replace: true })).toBe(true);
    expect(native.sciStationCLIEditSession).toBeUndefined();
    expect(postMessage.mock.calls).toEqual([[ready], [ready]]);
  });

  it("leaves the intervening path unbound while undoing a rejected Back", () => {
    const postMessage = vi.fn();
    start("/research", { webview: { postMessage } });
    const backState = window.history.state;
    navigate("/studio");
    const editorState = window.history.state;
    native.sciStationCredentialSession = "fixture-credential";
    const guard = renderHook(() => useSpaLeaveGuard(() => false));
    const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
    postMessage.mockClear();

    window.history.replaceState(backState, "", "/research");
    window.dispatchEvent(new PopStateEvent("popstate", { state: backState }));
    expect(go).toHaveBeenCalledWith(1);
    expect(native.sciStationCredentialSession).toBeUndefined();
    expect(postMessage).not.toHaveBeenCalled();
    window.history.replaceState(editorState, "", "/studio");
    window.dispatchEvent(new PopStateEvent("popstate", { state: editorState }));
    expect(postMessage.mock.calls).toEqual([[ready]]);
    guard.unmount();
  });

  it.each(["/studio", "/settings", "/tools"])("revokes %s permissions when its route is left", path => {
    start(path, { webview: { postMessage: vi.fn() } });
    native.sciStationCredentialSession = "fixture-credential";
    if (path === "/studio") native.sciStationCLIEditSession = "fixture-edit";
    navigate(path + (path === "/studio" ? "?session=fixture" : "?section=models"));
    expect(native.sciStationCredentialSession).toBe("fixture-credential");
    if (path === "/studio") expect(native.sciStationCLIEditSession).toBe("fixture-edit");
    navigate("/research");
    expect(native.sciStationCredentialSession).toBeUndefined();
    expect(native.sciStationCLIEditSession).toBeUndefined();
  });

  it("renews the native challenge on a new path, Back and page restoration", () => {
    const postMessage = vi.fn();
    start("/research", { webview: { postMessage } });
    expect(postMessage).toHaveBeenCalledWith(ready);
    const binding = nativeDocument.sciStationWebView!;
    binding.challenge = "fixture-home";
    postMessage.mockClear();
    navigate("/research?view=library");
    expect(binding.challenge).toBe("fixture-home");
    expect(postMessage).not.toHaveBeenCalled();

    navigate("/lab?tool=roundtable");
    expect(binding.challenge).toBe("");
    expect(postMessage.mock.calls).toEqual([[ready]]);
    binding.challenge = "fixture-lab";
    native.sciStationConnectorSession = "fixture-connector";
    window.history.replaceState({}, "", "/research?view=library");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(binding.challenge).toBe("");
    expect(native.sciStationConnectorSession).toBeUndefined();
    expect(postMessage.mock.calls).toEqual([[ready], [ready]]);

    binding.challenge = "fixture-restored";
    native.sciStationConnectorReview = "fixture-review";
    window.dispatchEvent(new Event("pagehide"));
    expect(binding.challenge).toBe("");
    expect(native.sciStationConnectorReview).toBeUndefined();
    postMessage.mockClear();
    navigate("/lab");
    expect(postMessage).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pageshow"));
    expect(postMessage.mock.calls).toEqual([[ready]]);
    uninstall?.();
    window.dispatchEvent(new Event("pageshow"));
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});
