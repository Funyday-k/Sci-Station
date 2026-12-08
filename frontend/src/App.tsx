import { lazy, Suspense } from "react";

const ResearchPage = lazy(() =>
  import("@/pages/research/ResearchPage").then((m) => ({ default: m.ResearchPage }))
);
const ReaderPage = lazy(() =>
  import("@/pages/reader/ReaderPage").then((m) => ({ default: m.ReaderPage }))
);
const LabPage = lazy(() =>
  import("@/pages/lab/LabPage").then((m) => ({ default: m.LabPage }))
);
const StudioPage = lazy(() =>
  import("@/pages/studio/StudioPage").then((m) => ({ default: m.StudioPage }))
);
const ToolsPage = lazy(() =>
  import("@/pages/tools/ToolsPage").then((m) => ({ default: m.ToolsPage }))
);
const SettingsPage = lazy(() =>
  import("@/pages/settings/SettingsPage").then((m) => ({ default: m.SettingsPage }))
);
const ModernUiKitPage = lazy(() =>
  import("@/pages/ui-kit/ModernUiKitPage").then((m) => ({ default: m.ModernUiKitPage }))
);

export function App() {
  const pathname = typeof window !== "undefined" ? window.location.pathname : "";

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
    default:
      page = <ModernUiKitPage />;
      break;
  }

  return (
    <Suspense
      fallback={
        <div className="grid h-screen place-items-center bg-canvas text-[13px] text-ink-muted">
          Sci-Station…
        </div>
      }
    >
      {page}
    </Suspense>
  );
}
