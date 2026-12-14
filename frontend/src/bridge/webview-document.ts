type NativeWindow = Window & {
  chrome?: { webview?: { postMessage(message: string): void } };
  sciStationCredentialSession?: string;
  sciStationCLIEditSession?: string;
  sciStationConnectorSession?: string;
  sciStationConnectorReview?: string;
};

// WebView2 verifies the sender and issues its own document challenge. Only
// announce readiness here. The host decides which capabilities a path gets.
export function installWebViewDocument(navigateEvent: string) {
  const native = window as NativeWindow;
  const webview = native.chrome?.webview;
  const runtime = document.querySelector<HTMLMetaElement>('meta[name="sci-station-runtime"]');
  if (window.top !== window || !runtime?.content.endsWith("WebView2") ||
      typeof webview?.postMessage !== "function") return;

  // The document can outlive the React effect that installed this bridge.
  const binding: { challenge: string } =
    Object.getOwnPropertyDescriptor(document, "sciStationWebView")?.value ?? { challenge: "" };
  Object.defineProperty(document, "sciStationWebView", { value: binding });

  let shown = false;
  let activePath: string | undefined;
  function revoke() {
    activePath = undefined;
    binding.challenge = "";
    delete native.sciStationCredentialSession;
    delete native.sciStationCLIEditSession;
    delete native.sciStationConnectorSession;
    delete native.sciStationConnectorReview;
  }

  const refresh = (restoring = false) => {
    if (!shown || activePath === window.location.pathname) return;
    revoke();
    // Back may be vetoed while the browser is temporarily on a different
    // path. Leave that path unbound until history.go restores the editor.
    if (restoring) return;
    activePath = window.location.pathname;
    webview.postMessage("scistation:window-ready");
  };
  const show = () => {
    shown = true;
    refresh();
  };
  const hide = () => {
    shown = false;
    revoke();
  };
  const routeChanged = () => refresh();

  window.addEventListener("pageshow", show);
  window.addEventListener("pagehide", hide);
  window.addEventListener(navigateEvent, routeChanged, true);
  if (document.readyState === "complete") show();

  return {
    refresh,
    dispose() {
      window.removeEventListener("pageshow", show);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener(navigateEvent, routeChanged, true);
      hide();
    },
  };
}
