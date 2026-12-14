import { useEffect, useState } from "react";
import {
  fetchKnowledgeRecords,
  fetchProjectGraph,
  summarizeSourceHealth,
  type KnowledgeRecordSummary,
  type ProjectGraph,
  type ResearchPaper,
} from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

function claimHealth(value: string, en: boolean) {
  switch (value.toLowerCase()) {
    case "healthy": case "ok": case "fresh":
      return { variant: "success", label: en ? "Source verified" : "来源已核验" } as const;
    case "stale": case "changed":
      return { variant: "warning", label: en ? "Source changed" : "来源已变更" } as const;
    case "invalidlocator":
      return { variant: "warning", label: en ? "Invalid locator" : "来源定位无效" } as const;
    case "unreadable": case "missing": case "broken":
      return { variant: "danger", label: en ? "Source unavailable" : "来源不可用" } as const;
    default:
      return { variant: "neutral", label: en ? "Unverified" : "待核验" } as const;
  }
}

export function ClaimHealthBadge({ value, en }: { value?: string; en: boolean }) {
  const health = claimHealth(value ?? "", en);
  return <Badge variant={health.variant}>{health.label}</Badge>;
}

const emptyRow = "empty-row rounded-[8px] border border-dashed border-line px-4 py-3 text-sm text-ink-muted";

interface GraphPanelProps {
  projects: ResearchProject[];
  projectId: string;
  onProjectChange: (id: string) => void;
  papers: ResearchPaper[];
  projectRecords?: KnowledgeRecordSummary[];
  en: boolean;
}

export function LibraryGraphPanel({ projects, projectId, onProjectChange, papers, projectRecords, en }: GraphPanelProps) {
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-ink-muted">{en ? "View by project:" : "按项目查看："}</span>
      {projects.map(project => <Button key={project.id} size="sm"
        variant={project.id === projectId ? "secondary" : "ghost"} aria-pressed={project.id === projectId}
        onClick={() => onProjectChange(project.id)}>{project.name}</Button>)}
    </div>
    {projectId
      ? <ProjectGraphView key={projectId} projectId={projectId} papers={papers} projectRecords={projectRecords} en={en} />
      : <p className={emptyRow}>{en ? "Create a project to view its graph." : "创建项目后即可查看项目图谱。"}</p>}
  </section>;
}

function ProjectGraphView({ projectId, papers, projectRecords, en }: Omit<GraphPanelProps, "projects" | "onProjectChange">) {
  const [graph, setGraph] = useState<ProjectGraph | null>(null);
  const [records, setRecords] = useState<KnowledgeRecordSummary[]>([]);
  const [failed, setFailed] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  useEffect(() => {
    let active = true;
    void fetchProjectGraph(projectId).then(result => { if (active) setGraph(result); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    if (projectRecords) return;
    let active = true;
    void fetchKnowledgeRecords(projectId).then(result => { if (active) setRecords(result); })
      .catch(() => { /* The graph response also carries reviewed claim bodies and sources. */ });
    return () => { active = false; };
  }, [projectId, projectRecords]);

  if (failed) return <p className={emptyRow} role="alert">{en ? "Could not load the project graph." : "无法读取项目图谱。"}</p>;
  if (!graph) return <p className={emptyRow} aria-busy="true">{en ? "Loading graph…" : "正在加载图谱…"}</p>;
  if (!graph.nodes.length) return <p className={emptyRow}>{en ? "This project has no graph nodes yet." : "该项目暂无可展示的图谱节点。"}</p>;

  const columns = Math.min(3, graph.nodes.length);
  const width = columns * 156;
  const height = Math.ceil(graph.nodes.length / columns) * 78;
  const points = graph.nodes.map((node, index) => ({
    ...node, x: (index % columns + 0.5) * 156, y: Math.floor(index / columns) * 78 + 27,
  }));
  const byId = new Map(points.map(point => [point.id, point]));
  const selected = byId.get(selectedId) ?? points[0];
  const record = (projectRecords ?? records).find(item => item.id.toLowerCase() === selected.id.toLowerCase());
  const connected = graph.edges.filter(edge => edge.source === selected.id || edge.target === selected.id);
  const paperIds = new Set<string>();
  if (selected.kind === "paper") paperIds.add(selected.id);
  for (const edge of connected) {
    const other = byId.get(edge.source === selected.id ? edge.target : edge.source);
    if (other?.kind === "paper") paperIds.add(other.id);
  }
  for (const source of selected.knowledge?.sources ?? []) {
    if (source.paper_id) paperIds.add(source.paper_id);
  }
  const paperById = new Map(papers.map(paper => [paper.id, paper]));
  const summary = record?.statement || selected.knowledge?.body || paperById.get(selected.id)?.abstract;
  const sources = selected.knowledge?.sources ?? [];
  const health = record?.source_health || summarizeSourceHealth(sources.map(source => source.health));

  return <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
    <div className="max-h-96 overflow-auto rounded-[10px] border border-line bg-elevated p-2">
      <svg role="group" aria-label={en ? "Project knowledge graph" : "项目知识图谱"}
        viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="mx-auto block">
        <g className="edges" strokeWidth="1.5">
          {graph.edges.map((edge, index) => {
            const a = byId.get(edge.source);
            const b = byId.get(edge.target);
            if (!a || !b) return null;
            const related = a.id === selected.id || b.id === selected.id;
            return <line key={index} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              stroke={related ? "var(--accent)" : "var(--line)"} opacity={related ? 0.6 : 1}><title>{edge.kind}</title></line>;
          })}
        </g>
        <g className="nodes">
          {points.map(node => <g key={node.id} role="button" tabIndex={0} aria-label={node.label} aria-pressed={node.id === selected.id}
            className="cursor-pointer" onClick={() => setSelectedId(node.id)}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedId(node.id); }
            }}>
            <title>{node.label}</title>
            <rect x={node.x - 73} y={node.y - 18} width={146} height={54} fill="transparent" />
            <circle cx={node.x} cy={node.y} r={7} stroke="var(--accent)" strokeWidth="2"
              fill={node.id === selected.id ? "var(--accent)" : "var(--bg-elevated)"} />
          </g>)}
        </g>
        <g className="labels" aria-hidden="true" pointerEvents="none" fill="var(--ink-strong)" fontSize="12" textAnchor="middle">
          {points.map(node => <text key={node.id} x={node.x} y={node.y + 25}
            style={{ paintOrder: "stroke", stroke: "var(--bg-elevated)", strokeWidth: 5, strokeLinejoin: "round" }}>
            {shortLabel(node.label)}
          </text>)}
        </g>
      </svg>
    </div>
    <Card className="min-w-0 space-y-3" aria-label={en ? "Node details" : "节点详情"}>
      <h3 className="break-words font-semibold">{selected.label}</h3>
      {(selected.kind === "claim" || health) && <ClaimHealthBadge value={health} en={en} />}
      <p className="whitespace-pre-line break-words text-sm text-ink-muted">
        {summary || (en ? `${connected.length} connections` : `${connected.length} 条关联`)}
      </p>
      {paperIds.size > 0 && <div className="space-y-1 text-sm">
        <h4>{en ? "Linked papers" : "关联文献"}</h4>
        {Array.from(paperIds, id => <a key={id} className="block break-words text-accent hover:underline"
          href={`/reader?${new URLSearchParams({ paper: id, project: projectId })}`}>
          {paperById.get(id)?.title || byId.get(id)?.label || id}
        </a>)}
      </div>}
      <a className="inline-block text-sm text-accent hover:underline" href={`/lab?${new URLSearchParams({ project: projectId })}`}>
        {en ? "Discuss this concept with AI" : "在 AI 中讨论此概念"}
      </a>
    </Card>
  </div>;
}

// Reserve a fixed label lane for mixed Latin and CJK titles.
function shortLabel(label: string) {
  let units = 0;
  let result = "";
  for (const char of label) {
    units += char.codePointAt(0)! > 255 ? 2 : 1;
    if (units > 19) return result + "…";
    result += char;
  }
  return result;
}
