export type SessionHeaderName =
  | "X-Sci-Station-Credential-Session"
  | "X-Sci-Station-Connector-Session"
  | "X-Sci-Station-Connector-Review"
  | "X-Sci-Station-CLI-Session";

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Partial<Record<SessionHeaderName | string, string>>;
  signal?: AbortSignal;
  trusted?: boolean;
  keepalive?: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly payload: unknown;

  constructor(message: string, status: number, payload: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

export async function requestJSON<T>(
  url: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const isWrite = method !== "GET";
  const headers = new Headers(options.headers as HeadersInit | undefined);

  if (isWrite || options.trusted) {
    headers.set("X-Sci-Station", "1");
  }

  let body: BodyInit | undefined;
  if (options.body instanceof FormData) {
    body = options.body;
  } else if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(options.body);
  }

  const response = await fetch(url, {
    method,
    headers,
    body,
    cache: "no-store",
    credentials: "same-origin",
    referrerPolicy: isWrite ? "same-origin" : "no-referrer",
    signal: options.signal,
    keepalive: options.keepalive,
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const payload = isJson ? await response.json().catch(() => null) : await response.text();

  if (!response.ok) {
    const message =
      typeof payload === "object" &&
      payload !== null &&
      "error" in payload &&
      typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error
        : typeof payload === "string" && payload.trim()
          ? payload.trim()
          : `Request failed with status ${response.status}`;
    throw new ApiError(message, response.status, payload);
  }

  return payload as T;
}
