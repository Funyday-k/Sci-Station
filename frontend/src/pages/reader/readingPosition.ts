import { ApiError, requestJSON } from "@/bridge/api-client";
import { fetchPaperDetail, type ResearchPaper } from "@/bridge/research-api";

export interface Position {
  sourceHash: string;
  page: number;
  zoom: number;
  scroll: number;
}

interface Pending {
  latest: Position;
  timer?: number;
  writing?: boolean;
  failed?: boolean;
  retired?: boolean;
}

// A detail request can finish after a newer position has been acknowledged.
// Keep only overlapping writes so a later, independent read uses server state.
const pending = new Map<string, Pending>();
const reads = new Map<string, Set<{ writer?: Pending }>>();
const listeners = new Set<() => void>();
let failed = false;
function notify() {
  failed = [...pending.values()].some(entry => entry.failed);
  listeners.forEach(fn => fn());
}
export function subscribePositionErrors(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const positionFailed = () => failed;
export function retryPositions() {
  for (const [id, entry] of pending) if (entry.failed) void flushPosition(id);
}

function retire(id: string, entry: Pending) {
  entry.retired = true;
  window.clearTimeout(entry.timer);
  if (pending.get(id) === entry) pending.delete(id);
  notify();
}

export function reconcilePositionSource(paper: ResearchPaper) {
  const entry = pending.get(paper.id);
  if (entry && (!paper.has_pdf || paper.file_sha256 !== entry.latest.sourceHash)) retire(paper.id, entry);
}

export async function fetchReadingPaper(id: string): Promise<ResearchPaper> {
  const read = { writer: pending.get(id) };
  const active = reads.get(id) ?? new Set();
  active.add(read);
  reads.set(id, active);
  try {
    const paper = await fetchPaperDetail(id);
    const writer = read.writer;
    if (writer && !writer.retired && paper.id === id && writer.latest.sourceHash === paper.file_sha256) {
      return { ...paper, reading_position: writer.latest };
    }
    return paper;
  } finally {
    active.delete(read);
    if (!active.size) reads.delete(id);
  }
}

function validPage(page?: number): page is number {
  return Number.isSafeInteger(page) && !!page && page > 0 && page <= 1_000_000;
}

export function resumePosition(paper: ResearchPaper, requested = 0): Position {
  const hash = paper.file_sha256 || "";
  const local = pending.get(paper.id)?.latest;
  const saved = local?.sourceHash === hash ? local : paper.reading_position;
  const valid = !!hash && saved?.sourceHash === hash && validPage(saved.page);
  return {
    sourceHash: hash,
    page: validPage(requested) ? requested : valid ? saved.page! : 1,
    zoom: valid && saved.zoom && saved.zoom >= .55 && saved.zoom <= 3 ? saved.zoom : 1,
    scroll: !requested && valid && saved.scroll && saved.scroll > 0 && saved.scroll <= 1 ? saved.scroll : 0,
  };
}

export function queuePosition(id: string, position: Position) {
  if (!id || !position.sourceHash || !validPage(position.page) ||
      !(position.zoom >= .55 && position.zoom <= 3 && position.scroll >= 0 && position.scroll <= 1)) return;
  const previous = pending.get(id);
  if (previous && previous.latest.sourceHash !== position.sourceHash) retire(id, previous);
  const entry = pending.get(id) ?? { latest: position };
  pending.set(id, entry);
  reads.get(id)?.forEach(read => { read.writer = entry; });
  entry.latest = position;
  window.clearTimeout(entry.timer);
  entry.timer = window.setTimeout(() => void flushPosition(id), 180);
}

async function obsoleteSource(id: string, hash: string, error: unknown) {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 404) return true;
  if (error.status !== 409) return false;
  // The service also reports 409 when a second instance changed metadata
  // on disk. It refreshes the record before replying. Check the actual file
  // identity and keep progress retryable if that check is inconclusive.
  try {
    const current = await fetchPaperDetail(id);
    return current.id === id && (current.has_pdf === false ||
      (!!current.file_sha256 && current.file_sha256 !== hash));
  } catch (detailError) {
    return detailError instanceof ApiError && detailError.status === 404;
  }
}

export async function flushPosition(id: string) {
  const entry = pending.get(id);
  if (!entry || entry.writing) return;
  window.clearTimeout(entry.timer);
  entry.writing = true;
  const position = entry.latest;
  try {
    await requestJSON<void>("/api/research/papers/" + encodeURIComponent(id) + "/reading-position",
      { body: position, keepalive: true });
    if (pending.get(id) === entry && entry.latest === position) pending.delete(id);
    entry.failed = false;
  } catch (error) {
    if (pending.get(id) !== entry) return;
    if (await obsoleteSource(id, position.sourceHash, error)) retire(id, entry);
    else if (entry.latest === position) entry.failed = true;
  } finally {
    entry.writing = false;
    notify();
    if (pending.get(id) === entry && entry.latest !== position) void flushPosition(id);
  }
}
