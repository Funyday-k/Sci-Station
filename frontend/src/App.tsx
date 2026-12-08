import { SettingsPage } from "@/pages/settings/SettingsPage";
import { ModernUiKitPage } from "@/pages/ui-kit/ModernUiKitPage";

export function App() {
  const pathname = typeof window !== "undefined" ? window.location.pathname : "";
  if (pathname === "/settings" || pathname === "/app/settings") {
    return <SettingsPage />;
  }
  return <ModernUiKitPage />;
}
