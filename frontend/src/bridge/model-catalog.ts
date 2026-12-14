import { useCallback, useEffect, useState } from "react";
import { fetchModelCatalog, type ModelCatalogResponse } from "@/bridge/studio-api";

// A provider can remain usable when only the external Magpie request fails.
// Keep its models available and display the partial failure alongside them.
export function useModelCatalog() {
  const [catalog, setCatalog] = useState<ModelCatalogResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError("");
    void fetchModelCatalog(signal).then(next => {
      if (signal.aborted) return;
      setCatalog(next);
      setError(next.magpie_error || "");
    }).catch(err => {
      if (signal.aborted) return;
      setCatalog(null);
      setError(err instanceof Error ? err.message : String(err));
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [revision]);

  return { catalog, error, loading, refresh };
}
