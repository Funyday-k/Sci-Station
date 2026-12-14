import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { fetchCliHealth, fetchCliInventory, type CliClient } from "@/bridge/studio-api";
import { CliLogo } from "@/components/shared/CliLogo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";

export function CliHealthPanel({ isEn }: { isEn: boolean }) {
  const [refresh, setRefresh] = useState(0);
  const [inventory, setInventory] = useState<CliClient[]>([]);
  const [health, setHealth] = useState<CliClient[]>([]);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setChecking(true);
    setError("");
    setHealth([]);
    // Inventory is read-only and fast. Version checks cover verified entries only.
    // Show the other candidates without implying they were launched or are ready.
    void Promise.allSettled([
      fetchCliInventory(signal).then(data => {
        if (!signal.aborted) setInventory(data.clients ?? []);
      }).catch(err => {
        if (!signal.aborted) setInventory([]);
        throw err;
      }),
      fetchCliHealth(signal).then(data => {
        if (!signal.aborted) setHealth(data.clients ?? []);
      }),
    ]).then(results => {
      if (signal.aborted) return;
      const failure = results.find(r => r.status === "rejected");
      if (failure) setError(failure.reason?.message || String(failure.reason));
      setChecking(false);
    });
    return () => controller.abort();
  }, [refresh]);

  const clients = new Map(inventory.map(c => [c.id, c]));
  for (const client of health) clients.set(client.id, client);
  const rows = Array.from(clients.values());
  const detected = rows.filter(c => c.state !== "not_found");
  const missing = rows.filter(c => c.state === "not_found");
  const labels = isEn
    ? { ready: "Ready", check_failed: "Check failed", unverified: "Unverified", installed: checking ? "Checking…" : "Version unchecked", not_found: "Not found" }
    : { ready: "可用", check_failed: "检查失败", unverified: "未核实", installed: checking ? "检查中…" : "未检查版本", not_found: "未检测到" };

  function row(client: CliClient) {
    const info = [client.version, client.path].filter(Boolean).join(" · ");
    return (
      <div key={client.id} className="flex min-w-0 items-center gap-3 py-2.5">
        <CliLogo name={client.id} />
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium text-ink-strong">{client.name}</div>
          {info && <div className="truncate font-mono text-[11.5px] text-ink-muted" title={info}>{info}</div>}
        </div>
        <Badge variant={client.state === "ready" ? "success" : client.state === "check_failed" ? "warning" : "neutral"}>
          {labels[client.state]}
        </Badge>
      </div>
    );
  }

  return (
    <Card aria-busy={checking}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>{isEn ? "Detected CLIs" : "已检测的 CLI 工具"}</CardTitle>
        <Button size="sm" disabled={checking} onClick={() => setRefresh(r => r + 1)}>
          <RefreshCw size={14} aria-hidden="true" />
          {checking ? (isEn ? "Checking…" : "检测中…") : (isEn ? "Refresh" : "刷新")}
        </Button>
      </div>
      <CardDescription>{isEn
        ? "Only verified installations are checked for a version. Account access is not tested."
        : "仅对已核实的安装路径检查版本，不检查账号登录状态。"}</CardDescription>
      {error && <p className="mt-3 text-sm text-danger" role="alert">{error}</p>}
      {!checking && !error && !detected.length && <p className="mt-3 text-sm text-ink-muted" role="status">
        {isEn ? "No local CLIs found." : "暂未检测到本地 CLI。"}
      </p>}
      <div className="mt-2 divide-y divide-line">{detected.map(row)}</div>
      {missing.length > 0 && <details className="mt-2 border-t border-line pt-3">
        <summary className="cursor-pointer text-sm text-ink-muted">{labels.not_found} ({missing.length})</summary>
        <div className="divide-y divide-line">{missing.map(row)}</div>
      </details>}
    </Card>
  );
}
