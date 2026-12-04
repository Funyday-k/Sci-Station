// The local request marker is also required on some reads, including Knowledge V1.
// Scoped desktop proofs belong to their individual callers.
/** @typedef {Omit<RequestInit, "body"> & {body?: unknown}} LocalRequestOptions */

/** @param {string | URL} path @param {LocalRequestOptions} options */
export function requestResponse(path, {body, headers, ...init} = {}, fetchImpl = fetch) {
  const localHeaders = new Headers(headers);
  localHeaders.set("X-Sci-Station", "1");
  /** @type {RequestInit} */
  const options = {...init, cache: "no-store", mode: "same-origin", headers: localHeaders};
  if (init.method && !["GET", "HEAD"].includes(init.method.toUpperCase())) {
    // WebKit sends Origin: null on same-origin writes under the page's no-referrer policy.
    // The local API verifies the origin and does not need the referring page's path or query.
    options.referrerPolicy = "origin";
  }
  if (body instanceof FormData) {
    // The browser supplies the multipart boundary.
    localHeaders.delete("Content-Type");
    options.body = body;
  } else if (body !== undefined) {
    localHeaders.set("Content-Type", "application/json");
    options.body = JSON.stringify(body);
  }
  return fetchImpl(path, options);
}

/** @param {Response} response @param {string} [fallbackMessage] */
export async function requireOK(response, fallbackMessage) {
  if (response.ok) return response;
  const raw = (await response.text()).trim();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    // Some local handlers return a plain-text HTTP error.
  }
  const detail = typeof payload?.error === "string" ? payload.error : payload?.error?.message;
  const message = detail || payload?.message || (typeof payload === "string" ? payload : undefined)
    || (payload === undefined && raw) || fallbackMessage || response.statusText || `HTTP ${response.status}`;
  throw Object.assign(new Error(message), {status: response.status, payload, code: payload?.code});
}

/** @param {Response} response @param {string} [fallbackMessage] */
export async function readJSON(response, fallbackMessage) {
  await requireOK(response, fallbackMessage);
  if (response.status === 204 || response.status === 205) return null;
  return response.json();
}

/** @param {string | URL} path @param {LocalRequestOptions & {fallbackMessage?: string}} options */
export async function requestJSON(path, {fallbackMessage, headers, ...options} = {}) {
  const jsonHeaders = new Headers(headers);
  if (!jsonHeaders.has("Accept")) jsonHeaders.set("Accept", "application/json");
  return readJSON(await requestResponse(path, {...options, headers: jsonHeaders}), fallbackMessage);
}
