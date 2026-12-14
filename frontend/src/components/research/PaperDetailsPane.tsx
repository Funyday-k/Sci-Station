import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { Ellipsis, Menu, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { useReorder } from "./useReorder";
import { PaperInspector, type InspectorProps } from "./PaperInspector";
import { defaults, panelKey, readLayout, sectionNames, sections, toggleSection, type PanelLayout } from "./paperSections";

interface PaneProps {
  en: boolean;
  width: number;
  onClose: () => void;
  record?: InspectorProps;
  navigation?: ReactNode;
  footer?: ReactNode;
  batch?: boolean;
  annotationRequest?: number;
}

export function PaperDetailsPane({ en, width, onClose, record, navigation, footer, batch, annotationRequest }: PaneProps) {
  const [layout, setLayout] = useState(readLayout);
  const [menu, setMenu] = useState(false);
  const [anchor, setAnchor] = useState<{ heading: HTMLButtonElement; getBoundingClientRect: () => DOMRect } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [failed, setFailed] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const title = en ? "Paper details" : "文献信息";
  const customize = en ? "Customize paper details" : "自定义信息栏";
  const close = en ? "Close paper details" : "收起文献信息";
  function change(next: PanelLayout) {
    setLayout(next);
    try {
      localStorage.setItem(panelKey, JSON.stringify(next));
      setFailed(false);
    } catch { setFailed(true); }
  }

  function openFor(node: EventTarget) {
    if (!(node instanceof Element)) return;
    // Keep the popup in place when its section is moved or hidden.
    const heading = node.closest("[data-paper-section]")?.querySelector<HTMLButtonElement>("h3 button");
    const rect = heading?.getBoundingClientRect();
    setAnchor(heading && rect ? { heading, getBoundingClientRect: () => rect } : null);
    setMenu(true);
  }

  const handled = useRef(0);
  useLayoutEffect(() => {
    if (!annotationRequest) { handled.current = 0; return; }
    if (handled.current === annotationRequest) return;
    if (layout.folded.includes("annotations") || layout.hidden.includes("annotations")) {
      change({ ...layout, folded: layout.folded.filter(k => k !== "annotations"),
        hidden: layout.hidden.filter(k => k !== "annotations") });
      return;
    }
    handled.current = annotationRequest;
    const heading = body.current?.querySelector<HTMLButtonElement>('[data-paper-section="annotations"] button');
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView?.({ block: "start" });
  }, [annotationRequest, layout]);

  function canCustomize(target: EventTarget) {
    return !batch && target instanceof Element && !target.closest("input,select,textarea,a,[contenteditable=true],[role=dialog]") &&
      !window.getSelection()?.toString();
  }

  return <aside id="library-inspector" aria-label={title} className="flex min-h-0 min-w-0 flex-col bg-surface" style={{ width, fontSize: "var(--library-font)" }}
    onContextMenu={e => {
      if (!canCustomize(e.target)) return;
      e.preventDefault();
      openFor(e.target);
    }}
    onKeyDown={e => {
      if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && canCustomize(e.target)) {
        e.preventDefault();
        openFor(e.target);
      }
    }}>
    <div className="flex h-11 shrink-0 items-center gap-0.5 border-b border-line px-2">
      <h2 className="ml-1 min-w-0 flex-1 truncate font-semibold" title={title}>{en ? "Details" : "详情"}</h2>
      {navigation}
      <Popover.Root open={menu} onOpenChange={next => {
        setMenu(next);
        if (!next) setAnchor(null);
      }}>
        <Popover.Trigger ref={trigger} render={<Button size="icon" variant="ghost" />} disabled={batch} title={customize} aria-label={customize}>
          <Ellipsis size={17} />
        </Popover.Trigger>
        {menu && <Popover.Portal>
          <Popover.Positioner anchor={anchor ?? undefined} side="bottom" sideOffset={4} align="end" className="z-40">
            <Popover.Popup data-reorder-scroll=""
              finalFocus={() => anchor?.heading.isConnected && !anchor.heading.closest("[hidden]") ? anchor.heading : trigger.current}
              className="max-h-[min(80vh,var(--available-height))] w-[min(300px,calc(100vw-24px))] overflow-auto rounded-lg border border-line bg-elevated p-3 text-sm text-ink shadow-lg">
              <div className="mb-1 flex items-center justify-between">
                <Popover.Title className="font-semibold">{customize}</Popover.Title>
                <Popover.Close render={<Button size="icon" variant="ghost" />} aria-label={en ? "Close" : "关闭"}><X size={16} /></Popover.Close>
              </div>
              <SectionList en={en} layout={layout} change={change} />
              <div className="mt-2 flex flex-wrap gap-1 border-t border-line pt-2">
                <Button size="sm" variant="ghost" onClick={() => change({ ...layout, folded: [] })}>{en ? "Expand all" : "全部展开"}</Button>
                <Button size="sm" variant="ghost" onClick={() => change({ ...layout, folded: sections })}>{en ? "Collapse all" : "全部折叠"}</Button>
                <Button size="sm" variant="ghost" onClick={() => change(defaults)}>{en ? "Reset" : "恢复默认"}</Button>
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>}
      </Popover.Root>
      <Button size="icon" variant="ghost" title={close} aria-label={close} onClick={onClose}><X size={17} /></Button>
    </div>
    {failed && <p role="alert" className="px-3 text-sm text-warning">{en ? "Layout changes apply to this view only." : "布局仅在当前页面生效。"}</p>}
    <div ref={body} data-reorder-scroll="" key={record?.row.paper.id} tabIndex={0} inert={batch} className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain", batch && "opacity-60")}>
      {record ? <PaperInspector {...record} layout={layout} onFold={key => change({ ...layout, folded: toggleSection(layout.folded, key) })} />
        : <p className="p-4 text-sm text-ink-muted">{en ? "No paper selected." : "暂无文献。"}</p>}
    </div>
    {footer && <div inert={batch} className="flex shrink-0 justify-end border-t border-line px-2 py-1.5">{footer}</div>}
  </aside>;
}

// Keep pointer capture state scoped to the lifetime of the popup.
function SectionList({ en, layout, change }: { en: boolean; layout: PanelLayout; change: (layout: PanelLayout) => void }) {
  const { bind, dragging, target } = useReorder(layout.order, order => change({ ...layout, order }), "y");
  return <>{layout.order.map(key => {
    const label = sectionNames[key][en ? 1 : 0];
    const action = (en ? "Drag to reorder " : "拖动调整顺序 · ") + label;
    return <div key={key} data-reorder-item={key} className={cn("flex items-center gap-2 rounded-md py-1 pr-1",
      dragging === key && "opacity-60", target === key && "bg-accent-soft")}>
      <Button size="icon" variant="ghost" {...bind(key)} title={action} aria-label={action} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        className="size-7 touch-none cursor-grab select-none active:cursor-grabbing">
        <Menu size={15} aria-hidden="true" />
      </Button>
      <span className="flex-1">{label}</span>
      <Switch checked={!layout.hidden.includes(key)} aria-label={label}
        onCheckedChange={() => change({ ...layout, hidden: toggleSection(layout.hidden, key) })} />
    </div>;
  })}</>;
}
