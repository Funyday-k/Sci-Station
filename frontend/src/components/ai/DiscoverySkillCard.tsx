import { useEffect, useState } from "react";
import { discoverPapers, importDiscoveryPaper, type DiscoveryCandidate, type DiscoveryResult } from "@/bridge/lab-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const inputClass = "w-full min-w-0 rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink-strong";

function Candidate({ paper, rank, scope, projects, en }: {
  paper: DiscoveryCandidate; rank: number; scope: string; projects: ResearchProject[]; en: boolean;
}) {
  const [project, setProject] = useState(scope);
  const [imports, setImports] = useState<Record<string, string>>({});
  const [fallbacks, setFallbacks] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const imported = imports[project];
  const source = paper.arxiv ? `https://arxiv.org/abs/${paper.arxiv}` : paper.doi ? `https://doi.org/${paper.doi}` :
    /^https?:\/\//i.test(paper.url || "") ? paper.url : undefined;

  async function add() {
    setError("");
    setPending(true);
    try {
      const saved = await importDiscoveryPaper(paper, project);
      setImports(prev => ({ ...prev, [project]: saved.id }));
      setFallbacks(prev => ({ ...prev, [project]: !!saved.citekey_fallback }));
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setPending(false); }
  }
  return <li className="space-y-2 border-t border-line py-4 first:pt-3 last:pb-0">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-accent">#{rank} {en ? "Recommended" : "推荐"}</span>
      {(paper.arxiv || paper.doi) && <Badge variant="neutral">{paper.arxiv ? `arXiv · ${paper.arxiv}` : `DOI · ${paper.doi}`}</Badge>}
    </div>
    <h3 className="font-reading text-base font-semibold break-words text-ink-strong">{paper.title}</h3>
    {imported && fallbacks[project] && <p role="status" className="text-xs text-ink-muted">
      {en ? "No website key available. Generated a citation key from the metadata." : "来源未提供引用键，已根据元数据生成。"}
    </p>}
    {paper.authors?.length ? <p className="text-xs text-ink-muted">{paper.authors.join(", ")}</p> : null}
    {paper.abstract && <p className="line-clamp-3 text-sm leading-relaxed text-ink">{paper.abstract}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <select className="max-w-full rounded-md border border-line bg-surface p-1.5 text-xs" value={project}
        disabled={pending} aria-label={en ? "Target project" : "目标项目"} onChange={e => setProject(e.target.value)}>
        <option value="">{en ? "Global library" : "全局文献库"}</option>
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <Button size="sm" disabled={pending || !!imported} onClick={() => void add()}>
        {imported ? (en ? "Added" : "已加入") : pending ? (en ? "Adding…" : "正在加入…") : (en ? "Add to library" : "加入文献库")}
      </Button>
      {imported ? <a className="text-xs text-accent" href={`/reader?${new URLSearchParams({ paper: imported, ...(project ? { project } : {}) })}`}>
        {en ? "Open in Reader" : "在阅读器打开"}</a> : source &&
        <a className="text-xs text-accent" href={source} target="_blank" rel="noreferrer">{en ? "View source" : "查看来源"}</a>}
    </div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
  </li>;
}

export function DiscoverySkillCard({ initialQuery, scope, projects, locale }: {
  initialQuery: string; scope: string; projects: ResearchProject[]; locale: "en" | "zh-CN";
}) {
  const en = locale === "en";
  const [query, setQuery] = useState(initialQuery);
  const [categories, setCategories] = useState("");
  const [result, setResult] = useState<DiscoveryResult | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const latest = await discoverPapers(scope, undefined, signal);
        if (signal.aborted) return;
        const filters = (initialQuery ? latest.defaults?.categories : latest.categories || latest.defaults?.categories) || [];
        setCategories(filters.join(", "));
        if (initialQuery) {
          const fresh = await discoverPapers(scope, { query: initialQuery, categories: filters }, signal);
          if (!signal.aborted) setResult(fresh);
        } else {
          setQuery(latest.query || "");
          setResult(latest);
        }
      } catch (err) { if (!signal.aborted) setError(err instanceof Error ? err.message : String(err)); }
      finally { if (!signal.aborted) setBusy(false); }
    }
    void load();
    return () => controller.abort();
  }, [scope, initialQuery]);

  async function search(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      setResult(await discoverPapers(scope, { query: query.trim(), categories: categories.split(/[,\s]+/).filter(Boolean) }));
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }
  return <article aria-label={en ? "Paper discovery" : "论文发现"} className="my-4 space-y-3 rounded-xl border border-line bg-elevated p-4">
    <h2 className="text-sm font-semibold text-ink-strong">{en ? "Discover papers" : "发现论文"}</h2>
    <form className="flex flex-wrap items-end gap-2" onSubmit={search}>
      <label className="min-w-32 flex-1 text-xs text-ink-muted">{en ? "Topic" : "检索主题"}
        <input className={inputClass} value={query} maxLength={350} disabled={busy} onChange={e => setQuery(e.target.value)} /></label>
      <label className="w-36 max-w-full text-xs text-ink-muted">{en ? "arXiv categories" : "arXiv 分类"}
        <input className={inputClass} placeholder="astro-ph.HE" value={categories} disabled={busy} onChange={e => setCategories(e.target.value)} /></label>
      <Button type="submit" size="sm" disabled={busy || (!query.trim() && !categories.trim())}>
        {busy ? (en ? "Searching…" : "检索中…") : (en ? "Search again" : "重新检索")}
      </Button>
    </form>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {result?.id && !result.items?.length && <p className="text-sm text-ink-muted">{en ? "No candidates found." : "未找到候选论文。"}</p>}
    <ol>{result?.items?.map((paper, i) => <Candidate key={paper.arxiv || paper.doi || paper.paper_id || paper.title}
      rank={i + 1} paper={paper} scope={scope} projects={projects} en={en} />)}</ol>
  </article>;
}
