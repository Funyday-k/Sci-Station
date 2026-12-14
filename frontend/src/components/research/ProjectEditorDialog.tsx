import { useEffect, useState } from "react";
import { FolderPlus, Plus, Trash2 } from "lucide-react";
import { ApiError, requestJSON } from "@/bridge/api-client";
import type { ResearchProject } from "@/bridge/studio-api";
import {
  normalizeProjectBadgeLabel,
  normalizeProjectColor,
  PROJECT_BADGE_SHAPES,
  PROJECT_COLOR_PRESETS,
  ProjectBadge,
  type ProjectBadgeShape,
} from "@/components/research/ProjectBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";

export function ProjectEditorDialog({
  open,
  onOpenChange,
  locale,
  project,
  onConflict,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  locale: "zh-CN" | "en";
  project?: ResearchProject;
  onConflict?: () => void;
  onSaved: (project: ResearchProject) => void;
}) {
  const isEn = locale === "en";
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [colorHex, setColorHex] = useState<string>(PROJECT_COLOR_PRESETS[0].hex);
  const [badgeShape, setBadgeShape] = useState<ProjectBadgeShape>("rounded");
  const [badgeLabel, setBadgeLabel] = useState("");
  const [primaryFolder, setPrimaryFolder] = useState("");
  const [attachedFolders, setAttachedFolders] = useState<string[]>([]);
  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [conflicted, setConflicted] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(project?.name ?? "");
    setDescription(project?.description ?? "");
    setColorHex(project ? normalizeProjectColor(project.colorHex || project.color) : PROJECT_COLOR_PRESETS[0].hex);
    const shape = project?.badgeShape;
    setBadgeShape(shape && Object.hasOwn(PROJECT_BADGE_SHAPES, shape) ? shape as ProjectBadgeShape : "rounded");
    setBadgeLabel(project?.badgeLabel ?? "");
    setPrimaryFolder("");
    setAttachedFolders([]);
    setShowCreateFolder(false);
    setNewFolderName("");
    setErrorText("");
    setConflicted(false);
  }, [open, project]);

  async function pickFolder(input: { newFolderName?: string }) {
    setBusy(true);
    setErrorText("");
    try {
      const picked = await requestJSON<{ path?: string }>("/api/studio/pick-project", {
        method: "POST",
        body: input,
      });
      const pickedPath = picked?.path?.trim();
      if (!pickedPath) return;
      if (pickedPath === primaryFolder || attachedFolders.includes(pickedPath)) {
        setErrorText(isEn ? "This folder is already attached." : "该文件夹已添加。");
        return;
      }
      if (attachedFolders.length === 0 && !primaryFolder) {
        setPrimaryFolder(pickedPath);
      }
      setAttachedFolders((prev) => [...prev, pickedPath]);
      if (input.newFolderName) {
        setNewFolderName("");
        setShowCreateFolder(false);
      }
    } catch (err) {
      setErrorText(
        err instanceof Error
          ? err.message
          : isEn
            ? "Could not select folder."
            : "无法选择文件夹。"
      );
    } finally {
      setBusy(false);
    }
  }

  function removeFolder(path: string) {
    setAttachedFolders((prev) => {
      const next = prev.filter((item) => item !== path);
      if (primaryFolder === path) {
        setPrimaryFolder(next[0] || "");
      }
      return next;
    });
  }

  async function handleSubmit(event?: React.FormEvent) {
    event?.preventDefault();
    const cleanName = name.trim();
    if (!cleanName || busy || conflicted || (project && !project.revision)) return;
    setBusy(true);
    setErrorText("");
    try {
      const folders = [
        { path: primaryFolder, primary: true },
        ...attachedFolders
          .filter((p) => p !== primaryFolder)
          .map((p) => ({ path: p, primary: false })),
      ];
      const payload = {
        name: cleanName,
        description: description.trim(),
        colorHex: normalizeProjectColor(colorHex),
        badgeShape,
        badgeLabel: normalizeProjectBadgeLabel(badgeLabel),
        // Metadata edits must never replace the existing directory grants.
        ...(project ? { revision: project.revision } : { folders }),
      };
      const endpoint = "/api/research/projects" + (project ? "/" + encodeURIComponent(project.id) : "");
      const saved = await requestJSON<ResearchProject>(endpoint, {
        method: project ? "PATCH" : "POST",
        body: payload,
      });
      onOpenChange(false);
      onSaved(saved);
    } catch (err) {
      if (project && err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        // Keep the original edit snapshot and the user's draft separate from the refreshed list.
        setConflicted(true);
        onConflict?.();
        setErrorText(isEn
          ? `${err.message} Your draft is still here. Copy your edits, then reopen the project to review its latest version.`
          : `${err.message}。草稿仍保留在此处。请复制需要保留的修改，再重新打开项目核对最新内容。`);
        return;
      }
      setErrorText(
        err instanceof Error ? err.message : isEn ? "Failed to save project." : "保存项目失败。"
      );
    } finally {
      setBusy(false);
    }
  }

  const folderOptions = ["", ...attachedFolders];

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent
        title={project ? (isEn ? "Edit project" : "编辑项目") : (isEn ? "New project" : "新建项目")}
        closeLabel={isEn ? "Close" : "关闭"}
        footer={
          <>
            <span className="text-[12px] text-ink-muted">
              {isEn ? "Saved in active workspace" : "写入当前工作区"}
            </span>
            <div className="flex items-center gap-2">
              <DialogClose
                render={
                  <Button variant="secondary" disabled={busy}>
                    {isEn ? "Cancel" : "取消"}
                  </Button>
                }
              />
              <Button
                variant="primary"
                disabled={busy || conflicted || !name.trim() || (!!project && !project.revision)}
                onClick={() => void handleSubmit()}
              >
                {!project && <FolderPlus className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />}
                <span>{project ? (isEn ? "Save changes" : "保存更改") : (isEn ? "Create project" : "创建项目")}</span>
              </Button>
            </div>
          </>
        }
      >
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-4"
        >
          <label className="block space-y-1.5 text-[12.5px] font-medium text-ink-muted">
            <span>{isEn ? "Project name" : "项目名称"}</span>
            <input
              type="text"
              required
              maxLength={160}
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isEn ? "e.g. Molecular Flow Matching" : "例如：分子扩散采样研究"}
              className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-3 text-[13.5px] text-ink-strong"
            />
          </label>

          {!project && <fieldset className="space-y-2.5 rounded-[10px] border border-line bg-canvas p-3">
            <legend className="px-1 text-[12px] font-semibold text-ink-muted">
              {isEn ? "Project folders" : "项目文件夹"}
            </legend>
            {attachedFolders.length > 0 && <p className="m-0 text-[11.5px] text-ink-muted">
              {isEn
                ? "Select one primary folder. Other folders are attached as additional folders."
                : "请选择一个主文件夹。其余文件夹将作为附加目录。"}
            </p>}

            <div className="space-y-1.5">
              {folderOptions.map((path) => {
                const isPrimary = path === primaryFolder;
                const caption =
                  path || (isEn ? "Sci-Station managed folder" : "Sci-Station 管理的文件夹");
                return (
                  <div
                    key={path || "__managed__"}
                    className="flex items-center justify-between gap-2 rounded-[7px] border border-line bg-surface px-2.5 py-1.5 text-[12.5px]"
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="primaryFolder"
                        checked={isPrimary}
                        onChange={() => setPrimaryFolder(path)}
                      />
                      <span className="truncate text-ink-strong" title={caption}>
                        {caption}
                      </span>
                    </label>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isPrimary ? (
                        <Badge variant="accent">{isEn ? "Primary" : "主文件夹"}</Badge>
                      ) : path ? (
                        <Badge variant="neutral">{isEn ? "Additional" : "附加目录"}</Badge>
                      ) : null}
                      {path && (
                        <button
                          type="button"
                          onClick={() => removeFolder(path)}
                          aria-label={isEn ? `Remove ${caption}` : `移除 ${caption}`}
                          className="cursor-pointer border-0 bg-transparent p-0.5 text-ink-muted hover:text-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void pickFolder({})}
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Add existing folder…" : "添加已有文件夹…"}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => setShowCreateFolder((v) => !v)}
              >
                <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Create folder…" : "新建并添加文件夹…"}</span>
              </Button>
            </div>

            {showCreateFolder && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  type="text"
                  maxLength={255}
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder={isEn ? "New folder name" : "新文件夹名称"}
                  className="h-8 min-w-[180px] flex-1 rounded-[6px] border border-control-line bg-surface px-2.5 text-[12.5px] text-ink-strong"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || !newFolderName.trim()}
                  onClick={() => void pickFolder({ newFolderName: newFolderName.trim() })}
                >
                  {isEn ? "Choose location & create…" : "选择位置并创建…"}
                </Button>
              </div>
            )}
          </fieldset>}

          {/* Color and Logo (classic parity) */}
          <fieldset className="space-y-3 rounded-[10px] border border-line bg-canvas p-3">
            <legend className="px-1 text-[12px] font-semibold text-ink-muted">
              {isEn ? "Color and logo" : "颜色与 Logo"}
            </legend>

            <div className="flex flex-wrap items-center gap-2">
              {PROJECT_COLOR_PRESETS.map((preset) => {
                const selected = normalizeProjectColor(colorHex) === preset.hex;
                return (
                  <button
                    key={preset.hex}
                    type="button"
                    aria-label={isEn ? preset.en : preset.zh}
                    aria-pressed={selected}
                    onClick={() => setColorHex(preset.hex)}
                    className={cn(
                      "h-7 w-7 cursor-pointer rounded-full border-2 transition-transform",
                      selected ? "scale-110 border-ink-strong" : "border-transparent hover:scale-105"
                    )}
                    style={{ backgroundColor: preset.hex }}
                  />
                );
              })}
              <label
                title={isEn ? "Custom color" : "自定义颜色"}
                className="relative grid h-7 w-7 cursor-pointer place-items-center rounded-full border border-dashed border-control-line bg-surface text-[13px] font-semibold text-ink-muted hover:text-ink-strong"
              >
                <span aria-hidden="true">+</span>
                <input
                  type="color"
                  value={colorHex.toLowerCase()}
                  onChange={(e) => setColorHex(normalizeProjectColor(e.target.value))}
                  aria-label={isEn ? "Custom color" : "自定义颜色"}
                  className="absolute inset-0 cursor-pointer opacity-0"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={isEn ? "Badge shape" : "徽章形状"}>
              {(Object.keys(PROJECT_BADGE_SHAPES) as ProjectBadgeShape[]).map((shapeKey) => {
                const active = badgeShape === shapeKey;
                const info = PROJECT_BADGE_SHAPES[shapeKey];
                return (
                  <button
                    key={shapeKey}
                    type="button"
                    aria-label={isEn ? info.en : info.zh}
                    aria-pressed={active}
                    onClick={() => setBadgeShape(shapeKey)}
                    className={cn(
                      "grid h-9 w-9 cursor-pointer place-items-center rounded-[8px] border transition-colors",
                      active
                        ? "border-accent bg-elevated ring-2 ring-accent/20"
                        : "border-line bg-surface hover:bg-hover"
                    )}
                  >
                    <ProjectBadge colorHex={colorHex} badgeShape={shapeKey} size={20} />
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-[12px] text-ink-muted">
                <span>{isEn ? "Logo character (optional)" : "Logo 单字（选填）"}</span>
                <input
                  type="text"
                  maxLength={2}
                  value={badgeLabel}
                  onChange={(e) => setBadgeLabel(normalizeProjectBadgeLabel(e.target.value))}
                  className="h-8 w-14 rounded-[6px] border border-control-line bg-surface px-2 text-center text-[13px] font-semibold text-ink-strong"
                />
              </label>

              <div className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-[8px] border border-line bg-elevated px-3 py-1.5">
                <ProjectBadge
                  colorHex={colorHex}
                  badgeShape={badgeShape}
                  badgeLabel={badgeLabel}
                  size={22}
                />
                <strong className="truncate text-[13px] font-semibold text-ink-strong">
                  {name.trim() || (isEn ? "Project preview" : "项目预览")}
                </strong>
              </div>
            </div>
          </fieldset>

          <label className="block space-y-1.5 text-[12.5px] font-medium text-ink-muted">
            <span>{isEn ? "Project description (optional)" : "项目简介（选填）"}</span>
            <textarea
              rows={2}
              maxLength={12000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                isEn
                  ? "Brief notes on research goals or experimental scope…"
                  : "选填：简述研究目标、关键假设或实验范围…"
              }
              className="w-full resize-none rounded-[6px] border border-control-line bg-surface px-3 py-2 text-[13px] text-ink-strong"
            />
          </label>

          {errorText && (
            <p className="m-0 text-[12px] text-danger" role="alert">
              {errorText}
            </p>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
