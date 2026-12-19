import { useEffect, useId, useState } from "react";
import { Settings } from "lucide-react";
import {
  citationFormats, citationPreferenceKey, readCitationPreferences, validKeyRule,
  type CitationFormat, type CitationPreferences,
} from "@/bridge/paper-citations";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";

const changed = "scistation:citation-preferences";

export function useCitationPreferences() {
  const [preferences, setPreferences] = useState(readCitationPreferences);
  useEffect(() => {
    const read = () => setPreferences(readCitationPreferences());
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === citationPreferenceKey) read();
    };
    window.addEventListener(changed, read);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener(changed, read);
      window.removeEventListener("storage", storage);
    };
  }, []);
  return preferences;
}

export function FormatOptions() {
  return Object.entries(citationFormats).map(([id, label]) => <option key={id} value={id}>{label}</option>);
}

function CitationForm({ en, id, onSaved }: { en: boolean; id?: string; onSaved?: () => void }) {
  const [draft, setDraft] = useState(readCitationPreferences);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const hint = useId();
  function update(patch: Partial<CitationPreferences>) {
    setDraft(current => ({ ...current, ...patch }));
    setError("");
    setNotice("");
  }
  function save() {
    if (!draft.sourceKey && !validKeyRule(draft.rule.trim())) {
      setError(en ? "Use each field once at most. Separate fields with a single . _ : - or no separator."
        : "每个字段最多使用一次。字段可相邻，或用一个 . _ : - 分隔。");
      return;
    }
    const rule = validKeyRule(draft.rule.trim()) ? draft.rule.trim() : readCitationPreferences().rule;
    try {
      localStorage.setItem(citationPreferenceKey, JSON.stringify({ ...draft, rule }));
    } catch {
      setError(en ? "Cannot save citation settings on this device." : "无法在此设备上保存引用设置。");
      return;
    }
    setError("");
    setNotice(en ? "Citation settings saved" : "引用设置已保存");
    window.dispatchEvent(new Event(changed));
    onSaved?.();
  }
  return <form id={id} className="space-y-3 text-sm" onSubmit={event => { event.preventDefault(); save(); }}>
    <label className="settings-row flex-wrap gap-2">
      <span>{en ? "Default citation key" : "默认引用键"}</span>
      <select className="settings-input max-w-full" value={draft.sourceKey ? "source" : "rule"}
        onChange={event => update({ sourceKey: event.target.value === "source" })}>
        <option value="source">{en ? "Website default" : "网站默认"}</option>
        <option value="rule">{en ? "Use a rule" : "按规则命名"}</option>
      </select>
    </label>
    {!draft.sourceKey && <div className="space-y-1">
      <label className="block">
        <span>{en ? "Naming rule" : "命名规则"}</span>
        <input className="settings-input mt-1 w-full font-mono" value={draft.rule} maxLength={40}
          aria-describedby={hint} spellCheck={false} onChange={event => update({ rule: event.target.value })} />
      </label>
      <p id={hint} className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">
        {en ? "Use {author}, {year}, {shorttitle} or {journal}. Missing fields are skipped."
          : "可用 {author}、{year}、{shorttitle} 和 {journal}。缺少的字段会跳过。"}
      </p>
    </div>}
    <label className="settings-row flex-wrap gap-2">
      <span>{en ? "Default citation format" : "默认引用格式"}</span>
      <select className="settings-input max-w-full" value={draft.format} onChange={event => update({ format: event.target.value as CitationFormat })}>
        <FormatOptions />
      </select>
    </label>
    <p className="text-xs leading-relaxed text-ink-muted">
      {en ? "Only new imports use this key preference. If the website key or all rule fields are missing, use the first author, year and first title word. Duplicate keys get a number."
        : "命名设置仅用于新导入的文献。网站未提供键或规则字段都缺失时，改用首位作者姓、年份和标题首词。重名自动加数字。"}
    </p>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {notice && <p role="status" className="text-ink-muted">{notice}</p>}
    {!id && <Button type="submit" size="sm">{en ? "Save citation settings" : "保存引用设置"}</Button>}
  </form>;
}

export function CitationKeySettings({ en }: { en: boolean }) {
  return <Card id="citations" className="space-y-3">
    <CardTitle>{en ? "Citations" : "引用设置"}</CardTitle>
    <CitationForm en={en} />
  </Card>;
}

export function CitationSettingsButton({ en }: { en: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const title = en ? "Citation settings" : "引用设置";
  return <>
    <Button variant="ghost" size="icon" className="mr-2 size-7 shrink-0" title={title} aria-label={title} onClick={() => setOpen(true)}>
      <Settings size={14} aria-hidden="true" />
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent title={title} closeLabel={en ? "Close" : "关闭"} footer={<>
        <Button variant="ghost" onClick={() => setOpen(false)}>{en ? "Cancel" : "取消"}</Button>
        <Button type="submit" form={id} variant="primary">{en ? "Save settings" : "保存设置"}</Button>
      </>}>
        {open && <CitationForm en={en} id={id} onSaved={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  </>;
}
