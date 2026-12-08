export interface SciStationNavGlobal {
  command?: (id: string, payload?: unknown) => void;
}

declare global {
  interface Window {
    SciStationNav?: SciStationNavGlobal;
  }
}

export function dispatchNativeCommand(id: string, payload?: unknown): boolean {
  const fn = window.SciStationNav?.command;
  if (typeof fn !== "function") return false;
  fn(id, payload);
  return true;
}
