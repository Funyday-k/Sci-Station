// Ambient declarations for the native desktop bridges (ADR-0006).
// Consumed only by opt-in `tsc --project jsconfig.json --noEmit`; never loaded at runtime.

interface Window {
  SciStationNav?: { command: (key: string) => boolean | void };
  sciStationCredentialSession?: string;
  sciStationConnectorSession?: string;
  sciStationConnectorReview?: string;
  sciStationCLIEditSession?: string;
  chrome?: { webview?: { postMessage: (message: string) => void } };
}

interface Document {
  readonly sciStationWebView?: { challenge: string };
}

// Markdown loads these vendored browser APIs on demand.
interface Window {
  marked?: { Marked: new (options: Record<string, unknown>) => { parse(source: string): string } };
  DOMPurify?: {
    sanitize(html: string, options: { RETURN_DOM_FRAGMENT: true; [name: string]: unknown }): DocumentFragment;
  };
  katex?: {
    render(expression: string, target: HTMLElement, options: Record<string, unknown>): void;
  };
}
