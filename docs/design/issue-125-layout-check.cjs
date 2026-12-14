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
 win.HTMLElement.prototype.setPointerCapture=function(){};
 Object.defineProperty(win.HTMLElement.prototype,'clientWidth',{get(){
   const app=win.document.getElementById('screen'),css=app.style;
   const main=parseFloat(css.width)-parseFloat(css.getPropertyValue('--nav'));
   if(this.id==='content')return main;
   const docked=!app.classList.contains('drawer')&&!win.document.getElementById('inspect').hidden;
   return main-(docked?parseFloat(css.getPropertyValue('--info'))+8:0);
 }});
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
ok(!el('#byTag,#byStatus,#q,#searchIn,#filter,#clearFilter,#activeFilters'),'no generic filters');
ok(el('#rail #sideTags')&&el('#tagArea').nextElementSibling.id==='tagShortcut'&&el('#tagShortcut').nextElementSibling.classList.contains('railend'),'tags above settings');
ok(el('#dock #display')&&count('#dock input,#dock select')===0,'right footer only picks columns');
const label=(name,root='#sideTags')=>root+' [data-browse-tag="'+name+'"]';
ok(count('#sideTags button')===12&&el(label('蒸发')+' .total').textContent==='4','scoped counts');
ok(el(label('蒸发')).classList[2]===el('#paper .tag').classList[2],'tag colors match inspector');
ok(el('td.tags .tone').classList[2]===el('#paper .tone').classList[2],'same tag tone');
ok(new Set([...d.querySelectorAll('td.tags .tone')].map(x=>x.classList[2])).size===6,'six colors');
click('tr[data-id="2"] td.title');ok(el('#paper h3').textContent===el('tr[data-id="2"] td.title').textContent,'first column selects');
click('#editTag');set('#draft','A & <测试>','input');click('[data-tint="4"]');event('#tagform','submit');
ok(el('#paper [data-index="1"]').classList.contains('t4')&&el('#paper [data-index="1"]').textContent.includes('<测试>'),'color tag');
click('[data-index="1"]');click('#removeTag');ok(count('#paper [data-index]')===1,'remove tag');
click(label('蒸发'));let filtered=count('tbody tr');
ok(filtered===4&&el('#count').textContent==='4 / 48 篇','tag result');
ok([...d.querySelectorAll('td.tags')].every(x=>x.textContent.includes('蒸发')),'only tagged papers');
ok(el(label('蒸发')).getAttribute('aria-pressed')==='true','active tag');
click('#multi');ok(count('tbody input')===filtered&&el('#all')&&!el('#bulk').hidden&&el('#trash').disabled,'multi without picks');
ok(el(label('热化')).disabled&&el('#tagShortcut').disabled&&el('#showAll').disabled,'scope locked while selecting');
click('#all');ok(count('tbody input:checked')===filtered,'select constrained');
click('td.title');ok(el('#all').indeterminate&&count('tbody input:checked')===filtered-1,'uncheck row');
click('#trash');click('#done');ok(count('tbody tr')===filtered&&!el('#bulk').hidden,'cancel removal');
esc();ok(!el('#all')&&count('#rows input')===0&&count('tbody tr')===filtered,'esc retained filter');
click(label('蒸发'));ok(count('tbody tr')===48,'repeat tag clears');
click(label('水合'));click('#showAll');ok(count('tbody tr')===48,'all restores');
click('[data-project="Paper"]');ok(count('#sideTags button')===4&&!el(label('蒸发')),'project specific tag list');
click(label('氢键'));click('[data-project="Dark Matter"]');ok(count('tbody tr')===16&&el('#showAll').hidden,'new project clears tag');
click('[data-project=""]');click('tr[data-id="0"] td.title');click('#editTag');set('#draft','唯一标签','input');event('#tagform','submit');
ok(el(label('唯一标签')+' .total').textContent==='1','new tag listed immediately');click(label('唯一标签'));
ok(count('tbody tr')===1,'secondary tag filter');click('[data-index="1"]');click('#removeTag');
ok(count('tbody tr')===48&&!el(label('唯一标签'))&&el('#showAll').hidden,'no stale filter after removing last occurrence');

click('#multi');click('[data-select="0"]');click('#assign');set('#assignTo','LHAASO');click('#confirmAssign');click('[data-project="LHAASO"]');ok(count('tbody tr')===17,'multi assign');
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
click('#more');click('#mobileTags');click(label('蒸发','#popup'));ok(count('tbody tr')===4&&el('#popup').hidden,'tags with rail hidden');
click('#activeTag');ok(count('tbody tr')===48,'clear when rail hidden');
click('#more');click('#mobileSettings');ok(el('#popup [data-pref="scheme"]'),'settings without rail');esc();
viewportWidth=1380;dom.window.dispatchEvent(new dom.window.Event('resize'));

click('[data-w="900"]');ok(el('#inspect').hidden&&el('#screen').classList.contains('sideSmall'),'900 collapsed');
click('#tagShortcut');ok(count('#popup [data-browse-tag]')===12,'compact tag picker');click(label('蒸发','#popup'));
ok(count('tbody tr')===4&&!el('#activeTag').hidden&&el('#inspect').hidden,'compact filter keeps list unobstructed');
click('#tagShortcut');click('#showAllCompact');ok(count('tbody tr')===48,'clear from popup');
set('#tour','batch');ok(count('#rows input:checked')===3&&el('#all').indeterminate,'batch demo');
set('#tour','compact');ok(el('#screen').classList.contains('drawer')&&!el('#inspect').hidden,'compact demo');
set('#tour','night');ok(el('#screen').classList.contains('dark')&&count('td.tags .tone')===47&&count('td.tags .tip')===1,'night demo includes untagged paper');
set('#tour','tags');ok(count('tbody tr')===filtered,'filter demo');set('#tour','browse');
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
esc();ok(count('table input')===0,'exit after rerun');set('#tour','browse');click('#closeInfo');click(label('蒸发'));ok(el('#inspect').hidden&&count('tbody tr')===filtered,'tags work with right side closed');
ok(!d.querySelector('table th:first-child input'),'normal view no first checkbox');
ok([...d.querySelectorAll('svg use')].every(u=>el(u.getAttribute('href'))),'icons');

// The main actions use recognizable icons and keep labels for keyboard / screen-reader users.
set('#tour','browse');
ok([...d.querySelectorAll('#tools button:not([hidden])')].map(x=>x.id).join(',')==='add,multi,info,more','import precedes icons');
ok(el('#add span').textContent==='导入文件'&&el('#add svg'),'import has text');
ok([...d.querySelectorAll('#tools .icon, #bulk .icon')].every(x=>!x.textContent.trim()&&x.title&&x.getAttribute('aria-label')&&x.querySelector('svg')),'compact, named actions');
ok(el('#tagHeading').parentElement.lastElementChild===el('#tagFilter')&&el('#tagFilter use').getAttribute('href')==='#ic-Funnel','funnel next to heading');
ok(!el('#tools #tagFilter, #inspect #tagFilter'),'one filter entry');

// Exercise a scaled drag, keyboard steps, persisted sizes and restoration.
const pixels=id=>Number(el(id).getAttribute('aria-valuenow'));
const stored=()=>JSON.parse(dom.window.localStorage.getItem('sci-station.125.library.design.v3'));
const resize=()=>dom.window.dispatchEvent(new dom.window.Event('resize'));
function drag(id,dx,dy=0,cancel=false){
 const emit=(type,x,y)=>{
   const e=new dom.window.MouseEvent(type,{bubbles:true,clientX:100+x,clientY:100+y,button:0});
   Object.defineProperty(e,'pointerId',{value:1});el(id).dispatchEvent(e);
 };
 emit('pointerdown',0,0);emit('pointermove',dx,dy);emit(cancel?'pointercancel':'pointerup',dx,dy);
}
ok(pixels('#navDivider')===192&&pixels('#divider')===320&&pixels('#tagDivider')===246,'initial split values');
drag('#navDivider',28);
ok(pixels('#navDivider')===220&&stored().nav===220&&el('#screen').style.getPropertyValue('--nav')==='220px','nav drag');
drag('#tagDivider',0,-36);
ok(pixels('#tagDivider')===282&&stored().tagHeight===282,'tag height drag');
drag('#divider',-18);
ok(pixels('#divider')===338&&stored().wide===338,'inspector drag');
keydown('ArrowUp',el('#tagDivider'));keydown('ArrowLeft',el('#navDivider'));keydown('ArrowRight',el('#divider'));
ok(pixels('#navDivider')===212&&pixels('#tagDivider')===290&&pixels('#divider')===330,'directional steps');
drag('#navDivider',1000);
ok(pixels('#navDivider')===308&&pixels('#divider')===280&&!el('#inspect').hidden,'reserve space for list');
event('#navDivider','dblclick');
ok(pixels('#navDivider')===192&&pixels('#divider')===330,'relaxing bounds restores preferred right width');
event('#divider','dblclick');event('#tagDivider','dblclick');
ok(pixels('#divider')===320&&pixels('#tagDivider')===246,'double click restores');
viewportWidth=690;resize();drag('#navDivider',14);
ok(pixels('#navDivider')===220,'half-scale drag');
viewportWidth=1380;resize();keydown('Enter',el('#navDivider'));
ok(pixels('#navDivider')===192,'keyboard reset');
click('#fold');ok(el('#navDivider').hidden&&el('#tagDivider').hidden&&el('#screen').style.getPropertyValue('--nav')==='58px','hidden handles when folded');click('#fold');
const titleGrip='[data-resize="title"]',titlePx=pixels(titleGrip);
ok(count('th [data-resize]')===4,'four column boundaries');
drag(titleGrip,31,0,true);ok(pixels(titleGrip)===titlePx+31&&!el('#screen').classList.contains('resizing'),'column drag and capture cleanup');
click('[data-sort="authors"]');ok(pixels(titleGrip)===titlePx+31&&stored().widths.title===titlePx+31,'column persists after sort');
event(titleGrip,'dblclick');ok(pixels(titleGrip)===titlePx&&stored().widths.title===undefined,'auto sizing restored');
set('#tour','compact');ok(!el('#divider').hidden&&pixels('#divider')===356,'drawer has independent handle');
drag('#divider',22);ok(pixels('#divider')===334&&stored().drawerWidth===334&&stored().wide===320,'drawer resize independent');
click('#closeInfo');click('#fold');ok(!el('#navDivider').hidden&&el('#screen').style.getPropertyValue('--nav')==='192px','compact can expand nav');
click('#fold');click('#tagShortcut');set('#match-mode','any');click(label('蒸发','#popup'));click(label('轨道','#popup'));
ok(!el('#popup').hidden&&count('tbody tr')===8,'compact multi-tag without premature close');
click('#done');click('#activeTag');ok(count('tbody tr')===48,'compact clears combined conditions');

// IDs 0, 12, 24 and 36 have 蒸发. Only 12 also has 轨道; 47 has no tag.
set('#tour','browse');click('#tagFilter');
ok(count('#match-mode option')===5&&el('#match-mode').value==='one','five match modes');
set('#match-mode','any');click(label('蒸发','#popup'));click(label('轨道','#popup'));
ok(count('tbody tr')===8&&el('#done').textContent==='查看 8 篇','union de-duplicates');
set('#match-mode','all');
ok(count('tbody tr')===1&&el('tbody tr').dataset.id==='12'&&el('#filterSummary').textContent==='包含全部标签','intersection');
set('#match-mode','exclude');
ok(count('tbody tr')===40&&el('tr[data-id="47"]')&&!el('tr[data-id="12"]'),'exclude any of the selected tags');
set('#match-mode','none');
ok(!el('#popup .tagcloud')&&count('tbody tr')===1&&el('tbody tr').dataset.id==='47','untagged only');
set('#match-mode','all');click(label('蒸发','#popup'));click(label('氢键','#popup'));
ok(!el('#empty').hidden&&el('#multi').disabled&&el('#done').textContent==='查看 0 篇','no matches');
click('#done');click('#clear');ok(count('tbody tr')===48&&el('#filterSummary').hidden,'recover from empty intersection');
click(label('蒸发'));click('#tagFilter');set('#match-status','未读');set('#match-year','2025');set('#match-journal','Phys. Rev. D');
ok(count('tbody tr')===1&&el('tbody tr').dataset.id==='12','combine tag, state, year, journal');
click('#done');click('#multi');click('#all');
ok(el('#tagFilter').disabled&&el('#filterSummary').disabled&&count('#rows input:checked')===1,'bulk scope locked for all conditions');
esc();click('#filterSummary');click('#showAllCompact');ok(count('tbody tr')===48&&el('#showAll').hidden,'reset all conditions');
click('#tagFilter');set('#match-mode','any');click('#done');click(label('蒸发'));click(label('热化'));
ok(count('tbody tr')===8&&count('#sideTags [aria-pressed="true"]')===2,'multi-tag mode via side rail');
click('[data-project="Paper"]');click('#tagFilter');
ok(el('#match-mode').value==='one'&&count('tbody tr')===16&&el('#showAll').hidden,'new project clears modes');
click('#done');set('#tour','browse');

// Clearing the last extra condition should retain a visible popover anchor.
click('#tagFilter');set('#match-status','未读');click('#done');click('#filterSummary');set('#match-status','');
ok(el('#filterSummary').hidden&&el('#tagFilter').getAttribute('aria-expanded')==='true','filter anchored to stable icon');
esc();ok(d.activeElement===el('#tagFilter'),'return focus to visible control');
click('#tagFilter');click(label('蒸发','#popup'));
ok(!el('#popup').hidden&&el('#done').textContent==='查看 4 篇'&&el('#sideTags [aria-pressed=true] svg'),'wide filter stays open for additional conditions');
click('#showAllCompact');
click('[data-w="0"]');viewportWidth=1264;resize();click('#closeInfo');
drag('#navDivider',100);
ok(pixels('#navDivider')===292&&el('#inspect').hidden,'closed inspector frees room for navigation');
click('#info');ok(pixels('#navDivider')===292&&!el('#inspect').hidden&&el('#screen').classList.contains('drawer'),'drawer preserves custom navigation width when reopening');
click('#info');ok(pixels('#navDivider')===292,'preferred width retained across toggles');
viewportWidth=1380;set('#tour','browse');
setImmediate(() => dom.window.close());
console.log('PASS '+n+' prototype assertions');
