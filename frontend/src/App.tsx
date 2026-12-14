import { lazy, Suspense, useEffect } from "react";
import { defaultShortcuts, useShortcuts } from "@/bridge/shortcuts";
import { requestJSON } from "@/bridge/api-client";
import { WorkspaceCommands } from "@/components/layout/WorkspaceCommands";
import { installShellMenuCommands, installSpaLinkInterceptor, useAppLocation } from "@/bridge/router";

const loadResearchPage = () => import("@/pages/research/ResearchPage");
const loadReaderPage = () => import("@/pages/reader/ReaderPage");
const loadLabPage = () => import("@/pages/lab/LabPage");
const loadStudioPage = () => import("@/pages/studio/StudioPage");
const loadToolsPage = () => import("@/pages/tools/ToolsPage");
const loadSettingsPage = () => import("@/pages/settings/SettingsPage");
const loadApiDocsPage = () => import("@/pages/api-docs/ApiDocsPage");
const loadPromptsPage = () => import("@/pages/prompts/PromptsPage");
const loadModernUiKitPage = () => import("@/pages/ui-kit/ModernUiKitPage");

const ResearchPage = lazy(() => loadResearchPage().then((m) => ({ default: m.ResearchPage })));
const ReaderPage = lazy(() => loadReaderPage().then((m) => ({ default: m.ReaderPage })));
const LabPage = lazy(() => loadLabPage().then((m) => ({ default: m.LabPage })));
const StudioPage = lazy(() => loadStudioPage().then((m) => ({ default: m.StudioPage })));
const ToolsPage = lazy(() => loadToolsPage().then((m) => ({ default: m.ToolsPage })));
const SettingsPage = lazy(() => loadSettingsPage().then((m) => ({ default: m.SettingsPage })));
const ApiDocsPage = lazy(() => loadApiDocsPage().then((m) => ({ default: m.ApiDocsPage })));
const PromptsPage = lazy(() => loadPromptsPage().then((m) => ({ default: m.PromptsPage })));
const ModernUiKitPage = lazy(() =>
  loadModernUiKitPage().then((m) => ({ default: m.ModernUiKitPage }))
);

let preloaded = false;

function preloadAllRouteChunks() {
  if (preloaded) return;
  preloaded = true;
  void Promise.allSettled([
    loadResearchPage(),
    loadLabPage(),
    loadStudioPage(),
    loadReaderPage(),
    loadToolsPage(),
    loadSettingsPage(),
    loadPromptsPage(),
  ]);
}

export function App() {
  const { pathname, search, hash } = useAppLocation();
  const customSettingsShortcut = useShortcuts().settings !== defaultShortcuts.settings;

  useEffect(() => {
    if (pathname.startsWith("/dev/")) return;
    void requestJSON("/api/workspace/navigation", {
      body: { route: pathname + search + hash, event: performance.timeOrigin + performance.now(), customSettingsShortcut },
    }).catch(() => {});
  }, [pathname, search, hash, customSettingsShortcut]);

  useEffect(() => {
    const uninstall = installSpaLinkInterceptor();
    const uninstallMenu = installShellMenuCommands();
    const timer = window.setTimeout(preloadAllRouteChunks, 120);
    return () => {
      window.clearTimeout(timer);
      uninstallMenu();
      uninstall();
    };
  }, []);

  let page;
  switch (pathname) {
    case "/":
    case "/research":
    case "/app/research":
      page = <ResearchPage />;
      break;
    case "/reader":
    case "/app/reader":
      page = <ReaderPage />;
      break;
    case "/lab":
    case "/app/lab":
      page = <LabPage />;
      break;
    case "/studio":
    case "/app/studio":
      page = <StudioPage />;
      break;
    case "/tools":
    case "/app/tools":
      page = <ToolsPage />;
      break;
    case "/settings":
    case "/app/settings":
      page = <SettingsPage />;
      break;
    case "/api-docs":
    case "/app/api-docs":
      page = <ApiDocsPage />;
      break;
    case "/prompts":
    case "/app/prompts":
      page = <PromptsPage />;
      break;
    default:
      page = <ModernUiKitPage />;
      break;
  }

  return (
    <>
      <WorkspaceCommands />
      <Suspense
        fallback={
          <div className="grid h-screen place-items-center bg-canvas text-[13px] text-ink-muted">
            Sci-Station…
          </div>
        }
      >
        {page}
      </Suspense>
    </>
  );
}
