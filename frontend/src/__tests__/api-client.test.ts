import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, requestJSON } from "@/bridge/api-client";

describe("requestJSON", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("attaches X-Sci-Station header and JSON content type on writes", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );

    const data = await requestJSON<{ ok: boolean }>("/api/studio/settings", {
      method: "POST",
      body: { color_theme: "teal", reading_font: "serif" },
      headers: { "X-Sci-Station-Credential-Session": "tok-123" },
    });

    expect(data).toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init?.headers);
    expect(headers.get("X-Sci-Station")).toBe("1");
    expect(headers.get("X-Sci-Station-Credential-Session")).toBe("tok-123");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(init?.referrerPolicy).toBe("same-origin");
  });

  it("raises ApiError with server message on non-OK responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "未知配色主题" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })
    );

    await expect(
      requestJSON("/api/studio/settings", { method: "POST", body: { color_theme: "bad" } })
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      message: "未知配色主题",
    } satisfies Partial<ApiError>);
  });
});
