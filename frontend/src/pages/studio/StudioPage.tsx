import { useEffect } from "react";
import { runtimeMeta } from "@/bridge/appearance";
import { navigate, useAppLocation } from "@/bridge/router";
import { ArchivedTranscript } from "./ArchivedTranscript";

export function StudioPage() {
  const { search, hash } = useAppLocation();
  const query = new URLSearchParams(search);
  const session = query.get("session");
  // A document may outlive its initial route during SPA navigation.
  const archive = session && session === runtimeMeta()?.dataset.archiveId &&
    !query.get("project") && query.get("scope") !== "global";

  useEffect(() => {
    if (archive) return;
    const params = new URLSearchParams(search);
    params.set(session ? "panel" : "tool", "roundtable");
    navigate(`/lab?${params}${hash}`, { replace: true });
  }, [archive, search, hash, session]);
  return archive ? <ArchivedTranscript key={session} id={session} hash={hash} /> : null;
}
