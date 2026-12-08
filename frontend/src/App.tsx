import { lazy, Suspense } from "react";

const LabPage = lazy(() =>
  import("@/pages/lab/LabPage").then((m) => ({ default: m.LabPage }))
);
const SettingsPage = lazy(() =>
  import("@/pages/settings/SettingsPage").then((m) => ({ default: m.SettingsPage }))
);
const ModernUiKitPage = lazy(() =>
  import("@/pages/ui-kit/ModernUiKitPage").then((m) => ({ default: m.ModernUiKitPage }))
);

export function App() {
  const pathname = typeof window !== "undefined" ? window.location.pathname : "";
  const page =
    pathname === "/settings" || pathname === "/app/settings" ? (
      <SettingsPage />
    ) : pathname === "/lab" || pathname === "/app/lab" ? (
      <LabPage />
    ) : (
      <ModernUiKitPage />
    );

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
