import { adaptPlatformCopy, applyPlatformAttributes } from "./platform.js";

export function resolve(preference, system) {
  if (preference === "zh-Hans" || preference === "en") return preference;
  return String(system).toLowerCase().startsWith("zh") ? "zh-Hans" : "en";
}

export function translate(catalog, language, key, substitutions = []) {
  let index = 0;
  const entry = catalog[key];
  const template = entry ? adaptPlatformCopy(entry[language] ?? entry.en ?? key, language) : key;
  return template.replace(/%[@d]/g, token => index < substitutions.length ? String(substitutions[index++]) : token);
}

const originals = new WeakMap();
// Keep the current copy until the selected root returns its language setting.
let preference = "system";
let language = "zh-Hans";
let loadSerial = 0;
let saving = false;
let loaded = false;
let catalog = {};
let catalogReady, ready;
const preferredLanguage = () => navigator.languages?.[0] || navigator.language;
/**
 * @param {string} key
 * @param {...unknown} values
 * @returns {string | undefined}
 */
const message = (key, ...values) => catalog[key] ? translate(catalog, language, key, values) : undefined;
/** @param {string} zh @param {string} en */
const text = (zh, en) => language === "en" ? en : zh;

function apply() {
  document.documentElement.lang = language;
  const localizable = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("[data-en], [data-en-aria-label]"));
  for (const element of localizable) {
    if (!originals.has(element)) originals.set(element, {
      copy: element.textContent,
      ariaLabel: element.getAttribute("aria-label"),
    });
    const original = originals.get(element);
    if (element.dataset.en !== undefined) element.textContent = adaptPlatformCopy(text(original.copy, element.dataset.en), language);
    if (element.dataset.enAriaLabel !== undefined) element.setAttribute("aria-label", adaptPlatformCopy(text(original.ariaLabel, element.dataset.enAriaLabel), language));
  }
  for (const attribute of ["text", "aria-label", "title", "placeholder"]) {
    for (const element of document.querySelectorAll(`[data-l10n-${attribute}]`)) {
      const key = element.getAttribute(`data-l10n-${attribute}`);
      if (!catalog[key]) continue;
      if (attribute === "text") element.textContent = message(key);
      else element.setAttribute(attribute, message(key));
    }
  }
  applyPlatformAttributes(document, undefined, language);
  window.dispatchEvent(new Event("sci:language"));
}

function update(next) {
  preference = next;
  language = resolve(next, preferredLanguage());
  apply();
}

async function request(init) {
  const response = await fetch("/api/research/interface", init);
  if (!response.ok) throw new Error(text("无法读取或保存界面语言。", "Could not read or save the interface language."));
  return (await response.json()).language;
}

async function refresh() {
  if (saving) return;
  const serial = ++loadSerial;
  const picker = /** @type {HTMLSelectElement | null} */ (document.querySelector("#interface-language"));
  try {
    const [result] = await Promise.allSettled([request(), catalogReady]);
    if (serial !== loadSerial) return;
    if (result.status === "fulfilled") {
      loaded = true;
      update(result.value);
      if (picker) {
        picker.disabled = false;
        document.querySelector("#interface-language-status").textContent = "";
      }
    } else {
      update(preference);
      if (picker) document.querySelector("#interface-language-status").textContent = result.reason.message;
    }
  } catch (_) {
    // Keep the existing visible language if a root is unavailable.
  }
}


export const SciStationI18n = Object.freeze({
  text, message,
  get ready() { return ready; },
  get language() { return language; },
  get preference() { return preference; },
});

export function initializeLanguage() {
  if (ready) return ready;
  catalogReady = fetch("/static/interface-catalog.json")
    .then(response => response.ok ? response.json() : {})
    .then(entries => { catalog = entries; })
    .catch(() => {});
  ready = document.readyState === "loading"
    ? new Promise(resolve => document.addEventListener("DOMContentLoaded", () => resolve(refresh()), {once: true}))
    : refresh();
  window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
  window.addEventListener("languagechange", () => { if (preference === "system") update(preference); });
  ready.then(() => {
    const picker = /** @type {HTMLSelectElement | null} */ (document.querySelector("#interface-language"));
    const status = document.querySelector("#interface-language-status");
    if (!picker) return;
    picker.value = preference;
    picker.disabled = !loaded;
    window.addEventListener("beforeunload", event => {
      if (saving) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
    window.addEventListener("sci:language", () => { picker.value = preference; });
    picker.addEventListener("change", async () => {
      if (saving || !loaded) return;
      const next = picker.value;
      saving = true;
      ++loadSerial;
      picker.disabled = true;
      status.textContent = text("正在保存…", "Saving…");
      try {
        update(await request({
          method: "PATCH",
          headers: {"Content-Type": "application/json", "X-Roundtable": "1"},
          body: JSON.stringify({language: next}),
        }));
        status.textContent = text("已保存", "Saved");
      } catch (error) {
        picker.value = preference;
        status.textContent = text("未能保存，已恢复原值。", "Could not save. Restored the saved language. ") + error.message;
      } finally {
        saving = false;
        picker.disabled = false;
      }
    });
  });
  return ready;
}
