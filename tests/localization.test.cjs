const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const catalog = require('../web/static/interface-catalog.json');
const {translate} = require('../web/static/interface-language.js');
const script = fs.readFileSync(require.resolve('../web/static/interface-language.js'), 'utf8');

const turn = () => new Promise(resolve => setImmediate(resolve));
const reply = (data, ok = true) => ({ok, json: async () => data});

function fixture(preference, interfaceRequest = () => reply({language: preference})) {
  const root = {};
  const picker = Object.assign(new EventTarget(), {value: "", disabled: true});
  const status = {textContent: ""};
  const appListeners = new Map();
  const button = {textContent: '查找', dataset: {}};
  const paperTitle = {textContent: '查找', dataset: {}};
  const attrs = new Map([['aria-label', '查找全文'], ['placeholder', '查找全文'],
    ['data-l10n-aria-label', 'readerFindText'], ['data-l10n-placeholder', 'readerFindText']]);
  const readerSearch = {
    setAttribute: (key, value) => attrs.set(key, value),
    getAttribute: key => attrs.get(key) ?? null,
  };
  button.getAttribute = () => 'find';
  const window = {
    addEventListener: (name, handler) => appListeners.set(name, handler),
    dispatchEvent: event => appListeners.get(event.type)?.(event),
  };
  const navigator = {languages: ['zh-TW', 'en-US'], language: 'en-US'};
  const document = {
    readyState: 'complete', documentElement: root,
    querySelector: selector => ({
      '#interface-language': picker, '#interface-language-status': status,
    })[selector] ?? null,
    querySelectorAll: selector => ({
      '[data-l10n-text]': [button], '[data-l10n-aria-label]': [readerSearch],
      '[data-l10n-placeholder]': [readerSearch],
    })[selector] || [],
  };
  const fetch = async (url, init) => url === '/api/research/interface' ? interfaceRequest(init) : reply(catalog);
  const runtime = vm.createContext({document, window, navigator, fetch, Event});
  vm.runInContext(script, runtime);
  return {window, root, navigator, button, paperTitle, readerSearch, picker, status};
}

test('switches authored button and accessible reader copy without reading paper titles', async () => {
  const app = fixture('system');
  await app.window.SciStationI18n.ready;
  assert.equal(app.root.lang, 'zh-Hans');
  assert.equal(app.button.textContent, '查找');
  assert.equal(app.readerSearch.getAttribute('aria-label'), '查找全文');
  app.navigator.languages = ['en-GB', 'zh-Hans'];
  app.window.dispatchEvent(new Event('languagechange'));
  assert.equal(app.root.lang, 'en');
  assert.equal(app.button.textContent, 'Find');
  assert.equal(app.readerSearch.getAttribute('aria-label'), 'Find text');
  assert.equal(app.readerSearch.getAttribute('placeholder'), 'Find text');
  assert.equal(app.paperTitle.textContent, '查找');
});

test('the selected workspace preference wins over system changes and formats reader values', async () => {
  const app = fixture('en');
  await app.window.SciStationI18n.ready;
  assert.equal(app.root.lang, 'en');
  app.window.dispatchEvent(new Event('languagechange'));
  assert.equal(app.root.lang, 'en');
  assert.equal(app.window.SciStationI18n.message('readerPageFormat', 3), 'Page 3');
  assert.equal(translate(catalog, 'zh-Hans', 'readerPageFormat', [3]), '第 3 页');
});

test('dynamic workspace destinations use the active locale', async t => {
  const app = fixture('system');
  await app.window.SciStationI18n.ready;
  globalThis.SciStationI18n = app.window.SciStationI18n;
  t.after(() => { delete globalThis.SciStationI18n; });
  const {destinations} = require('../web/static/workspace-nav.js');
  const url = new URL('http://127.0.0.1/research?view=papers');
  assert.equal(destinations(url).find(item => item.active).name, '文献库');
  app.navigator.languages = ['en-GB'];
  app.window.dispatchEvent(new Event('languagechange'));
  assert.equal(destinations(url).find(item => item.active).name, 'Library');
  assert.equal(destinations(url).find(item => item.key === 'settings').name, 'Settings');
});

test('a stale language refresh cannot overwrite a saved selection, and failed saves restore it', async () => {
  const requests = [];
  const app = fixture('zh-Hans', init => new Promise(resolve => {
    requests.push({init, resolve});
  }));
  assert.equal(app.picker.disabled, true);
  const initial = requests.shift();
  assert.equal(initial.init, undefined);
  initial.resolve(reply({language: 'zh-Hans'}));
  await app.window.SciStationI18n.ready;
  assert.equal(app.picker.disabled, false);
  assert.equal(app.picker.value, 'zh-Hans');

  app.window.dispatchEvent({type: 'pageshow', persisted: true});
  const refresh = requests.shift();
  assert.equal(refresh.init, undefined);
  app.picker.value = 'en';
  app.picker.dispatchEvent(new Event('change'));
  const save = requests.shift();
  assert.equal(save.init.method, 'PATCH');
  assert.deepEqual(JSON.parse(save.init.body), {language: 'en'});
  assert.equal(app.picker.disabled, true);
  save.resolve(reply({language: 'en'}));
  await turn();
  refresh.resolve(reply({language: 'zh-Hans'}));
  await turn();
  assert.equal(app.root.lang, 'en');
  assert.equal(app.picker.value, 'en');
  assert.equal(app.status.textContent, 'Saved');

  app.picker.value = 'zh-Hans';
  app.picker.dispatchEvent(new Event('change'));
  assert.equal(app.picker.disabled, true);
  requests.shift().resolve(reply({}, false));
  await turn();
  assert.equal(app.picker.disabled, false);
  assert.equal(app.picker.value, 'en');
  assert.equal(app.root.lang, 'en');
  assert.match(app.status.textContent, /Restored the saved language/);

  app.picker.value = 'zh-Hans';
  app.picker.dispatchEvent(new Event('change'));
  requests.shift().resolve(reply({language: 'zh-Hans'}));
  await turn();
  assert.equal(app.picker.value, 'zh-Hans');
  assert.equal(app.root.lang, 'zh-Hans');
  assert.equal(app.status.textContent, '已保存');
});
