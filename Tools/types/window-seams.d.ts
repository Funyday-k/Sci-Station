// Ambient declarations for Sci-Station's documented browser-shell and cross-script seams (ADR-0006).
// Consumed only by opt-in `tsc --project jsconfig.json --noEmit`; never loaded at runtime.

interface Window {
  RoundtableIcons?: {
    icon?: (name: string) => string;
    iconNode?: (name: string) => SVGElement | null;
    sourceMark?: (source: string) => string;
  };
  RoundtableIdentity?: Record<string, any>;
  RoundtableRoomPanel?: Record<string, any>;
  RoundtableMaterials?: Record<string, any>;
  RoundtableContinuous?: Record<string, any>;
  SciShellMeeting?: () => Record<string, any> | null;
  SciShellReader?: () => Record<string, any> | null;
  SciResearch?: Record<string, any>;
  SciLabRun?: Record<string, any>;
  SciStationNav?: Record<string, any>;
  SciStationI18n?: {
    text: (zh: string, en: string) => string;
    message?: (key: string, ...args: any[]) => string;
  };
}
