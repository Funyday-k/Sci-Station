import { useEffect } from "react";
import { navigate } from "@/bridge/router";

export function StudioPage() {
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    query.set(query.get("session") ? "panel" : "tool", "roundtable");
    navigate(`/lab?${query}`, { replace: true });
  }, []);
  return null;
}
