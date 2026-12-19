import { useEffect, useState } from "react";
import { fetchPaperCollections, type PaperCollections } from "@/bridge/paper-metadata";
import type { ResearchPaper } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Switch } from "@/components/ui/switch";
import { statuses } from "./libraryDisplay";
import { ProjectRemovalNotice } from "./ProjectRemovalNotice";
import { keys, lists, metadataLabels, multiline, numeric, paperValue, projectChoice,
  type Draft, type MetadataKey, type ProjectChoice } from "./paperMetadataFields";

const grid = "grid grid-cols-2 gap-3";
const control = "block min-w-0 w-full rounded-md border border-control-line bg-surface px-2 py-1.5 text-sm text-ink-strong";
const label = "grid min-w-0 gap-1 text-sm text-ink-muted";
const group = "space-y-3 border-t border-line pt-3";
const summary = "cursor-pointer text-sm font-medium text-ink-strong";

interface FormProps {
  paper: ResearchPaper;
  en: boolean;
  projects: readonly ResearchProject[];
  draft: Draft;
  onDraft: (value: Draft) => void;
  choices: Record<string, ProjectChoice>;
  onChoices: (value: Record<string, ProjectChoice>) => void;
}

function collectionName(collections: PaperCollections, id: string) {
  const path: string[] = [];
  const seen = new Set<string>();
  while (collections[id] && !seen.has(id)) {
    seen.add(id);
    path.unshift(collections[id].name);
    id = collections[id].parent_id ?? "";
  }
  return path.join(" / ");
}

export function PaperMetadataForm({ paper, en, projects, draft, onDraft, choices, onChoices }: FormProps) {
  const [collections, setCollections] = useState<PaperCollections>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    fetchPaperCollections(abort.signal).then(data => {
      if (!abort.signal.aborted) setCollections(data);
    }, () => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, []);

  function field(key: MetadataKey) {
    const name = metadataLabels[key][en ? 1 : 0];
    const long = multiline.includes(key);
    const date = key === "published_date" || key === "source_updated_date";
    const props = {
      name: key, value: draft[key] ?? paperValue(paper, key), className: control,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
        onDraft({ ...draft, [key]: event.target.value }),
    };
    const suffix = lists.includes(key) ? (en ? " (one per line)" : "（每行一项）") : "";
    return <label key={key} className={label + (long || key === "title" ? " col-span-full" : "")}>
      <span>{name}{suffix}</span>
      {key === "status" ? <select {...props}>
        {Object.entries(statuses).map(([value, names]) => <option key={value} value={value}>{names[en ? 1 : 0]}</option>)}
      </select> : key === "collection_id" ? <select {...props} disabled={!collections}>
        <option value="">{failed ? en ? "Collection unavailable" : "集合暂不可用" : en ? "Unfiled" : "未归类"}</option>
        {props.value && !collections?.[props.value] && <option value={props.value}>{en ? "Current collection" : "原有集合"}</option>}
        {collections && Object.keys(collections).map(id => <option key={id} value={id}>{collectionName(collections, id)}</option>)}
      </select> : long ? <textarea {...props} rows={key === "authors" || key === "tags" ? 2 : 4}
        spellCheck={key !== "bibtex"} /> :
        <input {...props} required={key === "title"} type={numeric.includes(key) ? "number" : key.endsWith("url") ? "url" : "text"}
          placeholder={date ? "YYYY / YYYY-MM / YYYY-MM-DD" : undefined}
          min={key === "year" ? 1 : 0} max={key === "year" ? 9999 : 5} />}
    </label>;
  }

  return <>
    <div className={grid}>{keys.slice(0, keys.indexOf("abstract") + 1).map(field)}</div>
    <details className={group}>
      <summary className={summary}>{en ? "Publication, identifiers and references" : "出版详情、标识符与引用"}</summary>
      <div className={grid}>{keys.slice(keys.indexOf("inspire_id"), keys.indexOf("tags")).map(field)}</div>
      {(paper.bibtex || draft.bibtex) && <p className="text-xs text-ink-muted">
        {en ? "BibTeX uses the current metadata. Original BibTeX shows the source text saved here, which may have a different citation key." :
          "BibTeX 根据当前元数据生成。“原始 BibTeX”显示这里保存的来源原文，引用键可能与当前记录不同。"}
      </p>}
    </details>
    <details className={group}>
      <summary className={summary}>{en ? "Reading, tags and projects" : "阅读、标签与项目"}</summary>
      <div className={grid}>{keys.slice(keys.indexOf("tags")).map(field)}</div>
      {projects.map(project => {
        const id = project.id;
        const choice = choices[id] ?? projectChoice(paper, id);
        const change = (values: Partial<ProjectChoice>) => onChoices({ ...choices, [id]: { ...choice, ...values } });
        function toggle(key: "member" | "core" | "pinned", name: string) {
          return <label className="flex min-w-0 items-center gap-2">
            <Switch checked={choice[key]} aria-label={key === "member" ? name : project.name + " · " + name}
              className="shrink-0" onCheckedChange={checked => change({ [key]: checked })} />
            <span className="break-words [overflow-wrap:anywhere]">{name}</span>
          </label>;
        }
        return <fieldset key={id} aria-label={project.name} className={group + " min-w-0 text-sm"}>
          {toggle("member", project.name)}
          {choice.member && <div className={grid}>
            {toggle("core", en ? "Core paper" : "核心文献")}
            {toggle("pinned", en ? "Pinned" : "置顶")}
            <label className={label}>{en ? "Paper folder" : "文献文件夹"}
              <input className={control} value={choice.folder} onChange={e => change({ folder: e.target.value })} />
            </label>
            <label className={label}>{en ? "Sort order" : "排序序号"}
              <input type="number" min={Number.MIN_SAFE_INTEGER} max={Number.MAX_SAFE_INTEGER}
                className={control} value={choice.order} onChange={e => change({ order: e.target.value })} />
            </label>
            <label className={label + " col-span-full"}>{en ? "Research uses (one per line)" : "研究用途（每行一项）"}
              <textarea rows={2} className={control} value={choice.purposes} onChange={e => change({ purposes: e.target.value })} />
            </label>
          </div>}
          {!choice.member && paper.project_ids?.includes(id) && <>
            <ProjectRemovalNotice en={en} projects={projects} papers={[paper]} projectIds={[id]} />
            <p className="text-xs text-ink-muted">{en ? "The shared paper stays in the library." : "共享文献仍保留在文献库。"}</p>
          </>}
        </fieldset>;
      })}
    </details>
  </>;
}
