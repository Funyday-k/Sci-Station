import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchReadingPaper, flushPosition, positionFailed, queuePosition,
  reconcilePositionSource, resumePosition, retryPositions,
} from "@/pages/reader/readingPosition";

const point = { sourceHash: "one", page: 3, zoom: 1.25, scroll: .4 };
const paper = { id: "one", has_pdf: true, file_sha256: "one", reading_position: point };
const ok = () => new Response(null, { status: 204 });
const next = { ...point, page: 4, scroll: 0 };

describe("PDF progress", () => {
  afterEach(() => vi.restoreAllMocks());

  it("ignores invalid values, resumes only the current file and preserves a valid zero offset", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => ok());
    expect(resumePosition(paper)).toEqual(point);
    expect(resumePosition(paper, 4)).toEqual(next);
    expect(resumePosition({ ...paper, file_sha256: "two" })).toEqual({ sourceHash: "two", page: 1, zoom: 1, scroll: 0 });
    for (const invalid of [{page: 0}, {page: -1}, {page: 1.5}, {page: 1_000_001}, {zoom: 0}, {scroll: NaN}, {sourceHash: ""}]) {
      queuePosition(paper.id, { ...point, ...invalid });
    }
    await flushPosition(paper.id);
    expect(fetch).not.toHaveBeenCalled();
    queuePosition(paper.id, next);
    await flushPosition(paper.id);
    expect(fetch).toHaveBeenCalledWith("/api/research/papers/one/reading-position", expect.objectContaining({
      method: "POST", body: JSON.stringify(next), keepalive: true,
    }));
  });

  it.each([false, true])("resolves a late GET against an overlapping writer (GET came first: %s)", async first => {
    let finish!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_, options) => options?.method === "POST" ? ok() :
      new Promise<Response>(resolve => { finish = resolve; }));
    if (!first) queuePosition(paper.id, next);
    const opened = fetchReadingPaper(paper.id);
    if (first) queuePosition(paper.id, next);
    await flushPosition(paper.id);
    finish(Response.json(paper));
    expect(resumePosition(await opened)).toEqual(next);
    const fresh = fetchReadingPaper(paper.id);
    finish(Response.json(paper));
    expect(resumePosition(await fresh)).toEqual(point);
  });

  it("orders writes per paper, coalesces pending changes, and retries only the latest transient failure", async () => {
    let release!: (response: Response) => void;
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockReturnValueOnce(new Promise(resolve => { release = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(async () => ok());
    queuePosition(paper.id, point);
    const first = flushPosition(paper.id);
    queuePosition(paper.id, { ...point, scroll: .8 });
    queuePosition(paper.id, next);
    await flushPosition(paper.id);
    expect(fetch).toHaveBeenCalledTimes(1);
    release(ok());
    await first;
    await vi.waitFor(() => expect(positionFailed()).toBe(true));
    expect(resumePosition(paper)).toEqual(next);
    retryPositions();
    await vi.waitFor(() => expect(positionFailed()).toBe(false));
    expect(fetch.mock.calls.map(([, options]) => JSON.parse(options?.body as string))).toEqual([point, next, next]);
  });

  it.each([404, 409])("retires obsolete progress after %i without replaying the old file", async status => {
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(Response.json({ ...paper, file_sha256: "replacement" }));
    queuePosition(paper.id, next);
    await flushPosition(paper.id);
    retryPositions();
    expect(positionFailed()).toBe(false);
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(status === 404 ? ["POST"] : ["POST", "GET"]);
    expect(resumePosition(paper)).toEqual(point);
  });

  it.each([200, 503])("retains a 409 when the source is unchanged or uncertain (detail status %i)", async status => {
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ ...paper, revision: 9 }, { status }))
      .mockResolvedValueOnce(ok());
    queuePosition(paper.id, next);
    await flushPosition(paper.id);
    expect(positionFailed()).toBe(true);
    expect(resumePosition(paper)).toEqual(next);
    retryPositions();
    await vi.waitFor(() => expect(positionFailed()).toBe(false));
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "POST"]);
    expect(JSON.parse(fetch.mock.calls[2][1]?.body as string)).toEqual(next);
  });

  it.each([204, 409, 503])("ignores a late %i for a replaced attachment while saving its replacement", async status => {
    let release!: (response: Response) => void;
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockReturnValueOnce(new Promise(resolve => { release = resolve; }))
      .mockImplementation(async () => ok());
    queuePosition(paper.id, point);
    const old = flushPosition(paper.id);
    const replacement = { ...paper, file_sha256: "two" };
    reconcilePositionSource(replacement);
    const changed = { ...next, sourceHash: "two" };
    queuePosition(paper.id, changed);
    release(new Response(null, { status }));
    await old;
    expect(positionFailed()).toBe(false);
    expect(resumePosition(replacement)).toEqual(changed);
    await flushPosition(paper.id);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1]?.body as string)).toEqual(changed);
  });
});
