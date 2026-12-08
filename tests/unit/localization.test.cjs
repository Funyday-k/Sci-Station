const test = require('node:test');
const assert = require('node:assert/strict');
const {loadESMInContext} = require('../lib/esm-vm-loader.cjs');
const catalog = require('../../web/static/interface-catalog.json');

const turn = () => new Promise(resolve => setImmediate(resolve));
const reply = (data, ok = true) => Response.json(data, {status: ok ? 200 : 503});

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
  const sandbox = {document, window, navigator, fetch, Event, URLSearchParams};
  const {initializeLanguage, SciStationI18n, translate} = loadESMInContext('modules/shared/interface-language.js', sandbox);
  const ready = initializeLanguage();
  return {sandbox, ready, SciStationI18n, translate, window, root, navigator, button, paperTitle, readerSearch, picker, status};
}

test('switches authored button and accessible reader copy without reading paper titles', async () => {
  const app = fixture('system');
  await app.ready;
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
  await app.ready;
  assert.equal(app.root.lang, 'en');
  app.window.dispatchEvent(new Event('languagechange'));
  assert.equal(app.root.lang, 'en');
  assert.equal(app.SciStationI18n.message('readerPageFormat', 3), 'Page 3');
  assert.equal(app.translate(catalog, 'zh-Hans', 'readerPageFormat', [3]), '第 3 页');
});

test('dynamic workspace destinations use the active locale', async () => {
  const app = fixture('system');
  await app.ready;
  const {SciStationNav} = loadESMInContext('modules/shell/workspace-nav.js', app.sandbox);
  const url = new URL('http://127.0.0.1/research?view=papers');
  assert.equal(SciStationNav.destinations(url).find(item => item.active).name, '文献库');
  app.navigator.languages = ['en-GB'];
  app.window.dispatchEvent(new Event('languagechange'));
  assert.equal(SciStationNav.destinations(url).find(item => item.active).name, 'Library');
  assert.equal(SciStationNav.destinations(url).find(item => item.key === 'settings').name, 'Settings');
});

test('a stale language refresh cannot overwrite a saved selection, and failed saves restore it', async () => {
  const requests = [];
  const app = fixture('zh-Hans', init => new Promise(resolve => {
    requests.push({init, resolve});
  }));
  assert.equal(app.picker.disabled, true);
  const initial = requests.shift();
  assert.equal(initial.init.method ?? "GET", "GET");
  initial.resolve(reply({language: 'zh-Hans'}));
  await app.ready;
  assert.equal(app.picker.disabled, false);
  assert.equal(app.picker.value, 'zh-Hans');

  app.window.dispatchEvent({type: 'pageshow', persisted: true});
  const refresh = requests.shift();
  assert.equal(refresh.init.method ?? "GET", "GET");
  app.picker.value = 'en';
  app.picker.dispatchEvent(new Event('change'));
  const save = requests.shift();
  assert.equal(save.init.method, 'PATCH');
  assert.equal(save.init.headers.get('X-Sci-Station'), '1');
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
