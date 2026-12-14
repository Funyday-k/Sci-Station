// Offline behavior checks for this repository's #125 design sample only.
// These synthetic dimensions exercise state changes, not native rendering.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {JSDOM} = require(require.resolve('jsdom', {paths: [path.resolve(__dirname, '../../frontend')]}));
const src = fs.readFileSync(path.join(__dirname, 'issue-125-library-layout.html'), 'utf8');
let viewportWidth=1380;
const deviceTheme={matches:false,addEventListener(_,fn){this.onchange=fn}};
const dom=new JSDOM(src,{url:'https://prototype.invalid/',runScripts:'dangerously',pretendToBeVisual:true,beforeParse(win){
 win.matchMedia=()=>deviceTheme;
 Object.defineProperty(win.document,'fonts',{value:{ready:Promise.resolve()}})
 Object.defineProperty(win.HTMLElement.prototype,'clientWidth',{get(){return this.id==='content'?Number(win.document.getElementById('screen').style.width.slice(0,-2))-192:852}});
 win.Element.prototype.getBoundingClientRect=function(){return {width:viewportWidth,height:900,top:0,bottom:900,right:viewportWidth,left:0}};
}});
const d=dom.window.document,el=s=>d.querySelector(s),count=s=>d.querySelectorAll(s).length,click=s=>el(s).click();
function event(s,n){el(s).dispatchEvent(new dom.window.Event(n,{bubbles:true}))}
const keydown=(key,target=d)=>target.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,bubbles:true})),set=(s,v,n='change')=>{el(s).value=v;event(s,n)};
const esc=()=>keydown('Escape');
let n=0;
function ok(x,m){assert.ok(x,m);n++}
ok(count('tbody tr')===48,'48 rows');
ok(count('#table input')===0&&count('#cols col')===5,'browse has no checkbox cells or spacer');
ok(el('#inspect #dock #q')&&el('#dock #display')&&el('#dock #byTag')&&el('#dock #byStatus'),'filter dock');
ok(el('#dock').previousElementSibling===el('#paper'),'below details');
ok(el('#searchIn').value==='title'&&count('#titles option')===48,'title suggestions');
ok(el('td.tags .tone').classList[2]===el('#paper .tone').classList[2],'same tag tone');
ok(new Set([...d.querySelectorAll('td.tags .tone')].map(x=>x.classList[2])).size===6,'six colors');
click('tr[data-id="2"] td.title');ok(el('#paper h3').textContent===el('tr[data-id="2"] td.title').textContent,'first column selects');
click('#editTag');set('#draft','A & <测试>','input');click('[data-tint="4"]');event('#tagform','submit');
ok(el('#paper [data-index="1"]').classList.contains('t4')&&el('#paper [data-index="1"]').textContent.includes('<测试>'),'color tag');
click('[data-index="1"]');click('#removeTag');ok(count('#paper [data-index]')===1,'remove tag');
set('#q','solar','input');let filtered=count('tbody tr');
ok(filtered>3&&filtered<48,'filter result');
ok([...d.querySelectorAll('td.title')].every(x=>/solar/i.test(x.textContent)),'title only');
click('#multi');ok(count('tbody input')===filtered&&el('#all')&&!el('#bulk').hidden&&el('#trash').disabled,'multi without picks');
click('#all');ok(count('tbody input:checked')===filtered,'select constrained');
click('td.title');ok(el('#all').indeterminate&&count('tbody input:checked')===filtered-1,'uncheck row');
click('#trash');click('#done');ok(count('tbody tr')===filtered&&!el('#bulk').hidden,'cancel removal');
esc();ok(!el('#all')&&count('#rows input')===0&&count('tbody tr')===filtered,'esc retained filter');
click('#clearFilter');set('#byTag','蒸发');ok(count('tbody tr')===4,'tag filter');set('#byStatus','未读');ok(count('tbody tr')<4,'intersection');
click('#clearFilter');set('#q','no-such-title','input');ok(!el('#empty').hidden&&!el('#inspect').hidden&&el('#multi').disabled,'zero result');
click('#clear');click('#multi');click('[data-select="0"]');click('#assign');set('#assignTo','LHAASO');click('#confirmAssign');click('[data-project="LHAASO"]');ok(count('tbody tr')===17,'multi assign');
click('[data-project=""]');click('#multi');click('[data-select="1"]');click('#mark');click('tr[data-id="1"] td.title');ok(el('#state').value==='已读','mark');
click('#display');click('[data-column="status"]');ok(el('td.status'),'status column');click('#done');
ok(!el('#type')&&!el('#theme')&&!el('#nowSize')&&!el('#tools [data-pref]'),'no inline preferences');
ok(el('#rail #settings svg')&&el('#settings').textContent.trim()==='设置','single sidebar settings entry');
ok(!/@(?:Settings2|Trash2|X)\b/.test(d.body.textContent),'no unresolved icons');
click('#more');ok(!el('#popup').textContent.includes('设置'),'wide library menu only contains tasks');esc();
click('#display');ok(!el('[data-pref="density"]')&&el('#display').getAttribute('aria-label')==='选择列','column panel excludes density');click('#done');
click('#settings');
ok(el('#popup').getAttribute('aria-label')==='设置'&&el('[aria-label="外观"]')&&el('#popup [aria-label="文献库"]'),'grouped preferences');
click('[data-pref="density"][data-val="2"]');ok(el('#screen').style.getPropertyValue('--row')==='48px','density from settings');
click('[data-pref="scheme"][data-val="system"]');deviceTheme.matches=true;deviceTheme.onchange();
ok(el('#screen').classList.contains('dark'),'system changes followed');
click('[data-pref="scheme"][data-val="light"]');deviceTheme.onchange();
ok(!el('#screen').classList.contains('dark'),'manual light retained');
click('[data-pref="size"][data-val="18"]');click('[data-pref="font"][data-val="inter"]');ok(el('#screen').style.getPropertyValue('--sz')==='18px'&&el('#screen').classList.contains('inter'),'font');
click('[data-pref="scheme"][data-val="dark"]');click('#done');ok(el('#screen').classList.contains('dark'),'theme');
const saved=JSON.parse(dom.window.localStorage.getItem('sci-station.125.library.design.v3'));
ok(saved.scheme==='dark'&&saved.size===18&&saved.density===2,'preferences persisted');
click('#settings');click('#restoreSettings');
ok(!el('#screen').classList.contains('dark')&&el('#screen').style.getPropertyValue('--row')==='36px'&&el('td.status'),'restore appearance retains columns');
esc();ok(d.activeElement===el('#settings'),'keyboard focus returned');
viewportWidth=540;dom.window.dispatchEvent(new dom.window.Event('resize'));
click('#more');click('#mobileSettings');ok(el('#popup [data-pref="scheme"]'),'settings without rail');esc();
viewportWidth=1380;dom.window.dispatchEvent(new dom.window.Event('resize'));

click('[data-w="900"]');ok(el('#inspect').hidden&&!el('#filter').hidden,'900 collapsed');
click('#filter');ok(!el('#inspect').hidden&&d.activeElement===el('#q'),'drawer opens filter');
set('#q','no-such-title','input');ok(!el('#inspect').hidden&&el('#q').value,'zero drawer stable');
click('#clear');esc();ok(el('#inspect').hidden,'close drawer');
set('#tour','batch');ok(count('#rows input:checked')===3&&el('#all').indeterminate,'batch demo');
set('#tour','compact');ok(el('#screen').classList.contains('drawer')&&!el('#inspect').hidden,'compact demo');
set('#tour','night');ok(el('#screen').classList.contains('dark')&&count('td.tags .tone')===48,'night demo');
set('#tour','search');ok(count('tbody tr')===filtered,'filter demo');set('#tour','browse');
ok(count('#rows input')===0&&count('tbody tr')===48,'browse demo');
click('#multi');click('[data-select="2"]');click('#trash');click('#confirmTrash');ok(count('tbody tr')===47&&count('#table input')===0,'remove in demo only');
ok(!d.querySelector('script[src],link[href^="http"],img[src^="http"]'),'offline');
// Check state after editing tags, reordering selections and resetting the demonstration.

set('#tour','browse');ok(count('tbody tr')===48,'restore original snapshot');
const c=el('tr[data-id="0"] td.tags .tone').className;
click('tr[data-id="2"] td.title');click('#editTag');set('#draft','蒸发','input');event('#tagform','submit');
ok(el('tr[data-id="0"] td.tags .tone').className===c,'no implicit recoloring');
click('[data-index="1"]');click('[data-tint="2"]');event('#tagform','submit');
ok(el('tr[data-id="0"] td.tags .tone').classList.contains('t2'),'explicit same-name recolor');
click('#multi');click('[data-select="0"]');click('[data-sort="year"]');
ok(el('#next').disabled&&el('#prev').disabled&&count('tbody input:checked')===1&&count('tbody tr[aria-selected=true]')===1,'sort during batch');
click('#all');click('#trash');click('#confirmTrash');ok(!el('#empty').hidden&&count('tbody tr')===0,'remove all clean');
set('#tour','batch');ok(count('tbody tr')===48&&count('tbody input:checked')===3,'restore on new demo');
esc();ok(count('table input')===0,'exit after rerun');set('#tour','browse');click('#closeInfo');click('#filter');ok(!el('#inspect').hidden&&d.activeElement===el('#q'),'reopen by filter');
ok(!d.querySelector('table th:first-child input'),'normal view no first checkbox');
ok([...d.querySelectorAll('svg use')].every(u=>el(u.getAttribute('href'))),'icons');
setImmediate(() => dom.window.close());
console.log('PASS '+n+' prototype assertions');
