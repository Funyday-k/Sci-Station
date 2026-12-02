import {SciStationI18n} from "./interface-language.js";

const assets = new Map();

/**
 * @param {string | URL} path
 * @param {Element} [before]
 * @returns {Promise<void>}
 */
export function loadAsset(path, before) {
  const url = new URL(path, document.baseURI);
  if (assets.has(url.href)) return assets.get(url.href);

  const stylesheet = url.pathname.endsWith(".css");
  const existing = stylesheet && Array.from(
    /** @type {NodeListOf<HTMLLinkElement>} */ (document.querySelectorAll('link[rel="stylesheet"]')),
  ).find(link => link.href === url.href);
  if (existing && existing.sheet) return Promise.resolve();

  const element = stylesheet
    ? Object.assign(document.createElement("link"), {rel: "stylesheet", href: url.href})
    : Object.assign(document.createElement("script"), {src: url.href, async: !before});
  /** @type {Promise<void>} */
  const ready = new Promise((resolve, reject) => {
    element.onload = () => resolve();
    element.onerror = () => {
      assets.delete(url.href);
      element.remove();
      reject(new Error(SciStationI18n.text("无法加载界面资源，请重试。", "Could not load an interface resource. Please try again.")));
    };
  });
  assets.set(url.href, ready);
  const anchor = existing || before;
  if (anchor) document.head.insertBefore(element, anchor);
  else document.head.append(element);
  return ready;
}

/**
 * Retry a failed entry module URL without loading another copy after success.
 * @template T
 * @param {(suffix: string) => Promise<T>} load
 * @returns {() => Promise<T>}
 */
export function retryableImport(load) {
  let pending, failures = 0;
  return () => {
    if (!pending) {
      const suffix = failures ? "?retry=" + failures : "";
      pending = load(suffix).catch(cause => {
        pending = null;
        failures++;
        throw new Error(SciStationI18n.text("无法加载界面资源，请重试。", "Could not load an interface resource. Please try again."), {cause});
      });
    }
    return pending;
  };
}
