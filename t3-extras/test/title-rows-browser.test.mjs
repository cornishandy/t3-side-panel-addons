// Title rows, header and composer pieces: real CSS/JS and service in headless Chrome, invented rows only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fixture} from './page-fixture.mjs';
const row=(id,selected=false)=>`<li data-thread-item="private-${id}"><div data-testid="sidebar-row-card" ${selected?'aria-current="page"':''}><div class="relative z-10"><div><i class="size-4"></i><span class="flex-1">Project</span></div><div><span class="min-w-0 flex-1 text-start text-sm">PRIVATE_TITLE_${id}</span></div></div></div></li>`;
const page=({js,css})=>`<!doctype html><html><head><meta charset="utf-8"><style>
@layer native { :root{--font-sans:'PRIVATE_FONT_CANARY',Arial,sans-serif,'PRIVATE_FONT_CANARY';--warning:#fa0;--background:#111;--foreground:#eee;--border:#555;--popover:#222;--muted-foreground:#aaa;}
body{font:14px var(--font-sans);margin:0;}#side{width:240px;}ul{margin:0;padding:0;}li{list-style:none;}li[data-thread-item]{min-height:44px;}[data-testid=sidebar-row-card]{padding:4px;} .flex-1{flex:1;}.min-w-0{min-width:0;}[data-slot=sidebar-footer]{height:40px;}.relative{position:relative;} }
</style><style id="t3x-css">${css}</style></head><body><div id="side" data-slot="sidebar-content"><ul id="rows">${row(1,true)}${row(2)}</ul></div><div data-slot="sidebar-footer"><ul data-slot="sidebar-menu"></ul></div><button id="anchor">Panel</button>
<script>
window.__T3X_PICK_TEST__={};
if(!localStorage.getItem('t3x:settings:v1'))localStorage.setItem('t3x:settings:v1',JSON.stringify({fontThreadtitles:{family:'T3 system font',size:null},fontSources:{threadtitles:'own'},compactThreads:false,oneRowTitles:false,marker:'off',usageHeader:false,usageComposer:false,usageSidebar:false,burnTells:false,handoverButton:false,chainPill:false,foldOlder:false}));
</script><script id="t3x-js">${js}</script></body></html>`;
async function chrome(t,url) {
  const base=path.join(os.homedir(),'.t3/tools/chrome-headless-shell/mac-arm64');
  const versions=fs.readdirSync(base).filter(v=>/^\d+(\.\d+)+$/.test(v)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
  const exe=path.join(base,versions[0],'chrome-headless-shell');
  // The fixture deletes its server directory before this browser's after hook.
  // Keep the profile separate so Chrome cannot recreate files during removal.
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'t3x-check-chrome-'));
  const proc=spawn(exe,['--headless','--disable-gpu',`--user-data-dir=${profile}`,'--remote-debugging-port=0','about:blank'],{stdio:'ignore'});
  let ws;
  const closed = new Promise(resolve => proc.once('close', resolve));
  t.after(async () => {
    ws?.close();
    proc.kill('SIGKILL');
    await closed;
    fs.rmSync(profile, {recursive:true, force:true, maxRetries:3});
  });
  let endpoint;
  for(let i=0;i<100&&!endpoint;i++) {await new Promise(r=>setTimeout(r,100));try {const [port]=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n');endpoint=(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p=>p.type==='page')?.webSocketDebuggerUrl;}catch{}}
  assert.ok(endpoint,'headless debugger did not start');ws=new WebSocket(endpoint);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
  let id=0;const pending=new Map(),errors=[];
  ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails);});
  const send=(method,params={})=>new Promise(resolve=>{const n=++id;pending.set(n,resolve);ws.send(JSON.stringify({id:n,method,params}));});
  const ev=async expression=>{const m=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});assert.ok(!m.result?.exceptionDetails,JSON.stringify(m.result?.exceptionDetails));return m.result?.result?.value;};
  await send('Runtime.enable');await send('Page.enable');await send('Emulation.setFocusEmulationEnabled',{enabled:true});await send('Page.navigate',{url});
  const until=async expression=>{for(let i=0;i<160;i++){const v=await ev(expression);if(v)return v;await new Promise(r=>setTimeout(r,50));}assert.fail(`timed out: ${expression}; errors: ${JSON.stringify(errors)}`);};
  await until(`window.__T3X_PICK_TEST__?.openPanel && document.documentElement.hasAttribute('data-t3x-fthreadtitles')`);
  return {ev,send,until,errors};
}
test('5465 thread titles use the chosen font in card, slim and folder rows', async t => {
  const f = await fixture(t, page);
  const {ev} = await chrome(t, f.base + '/');
  await ev(`document.querySelector('#rows').innerHTML = ['card', 'slim', 'folder'].map(kind =>
    '<li data-thread-item="fixture-' + kind + '"><div data-sidebar-row="fixture-' + kind + '" data-testid="sidebar-row-' + kind + '">' +
    '<span class="truncate font-normal text-secondary-label text-xs">Project</span>' +
    '<span class="min-w-0 flex-1"></span><span class="text-start text-sm min-w-12 basis-0 grow-[100]">Thread</span>' +
    '<span class="min-w-0 truncate text-xs tabular-nums">1m</span></div></li>').join(''); true`);
  const fonts = await ev(`[...document.querySelectorAll('#rows [data-sidebar-row]')].map(row =>
    [...row.children].map(el => getComputedStyle(el).fontFamily.split(',')[0].includes('T3X Thread titles')))`);
  assert.deepEqual(fonts, Array.from({length: 3}, () => [false, false, true, false]));
});

// Only invented state/heat is overlaid in the fixture's fetch responses, so refreshes use the
// production async paths rather than assigning internals.
const namesPage=assets=>page(assets)
  .replace('<div id="side"', '<div data-workspace-titlebar-controls style="height:30px"><div style="height:30px"></div></div><div data-chat-composer-actions="right" style="height:30px"></div><div id="side"')
  .replace('<ul id="rows">','<ul id="rows"><li data-testid="sidebar-active-placeholder"></li>')
  .replace('PRIVATE_TITLE_2</span>','PRIVATE_TITLE_2</span><span class="group/sidebar-status-slot"><span>3d</span></span>')
  .replace('window.__T3X_PICK_TEST__={};',`window.__T3X_PICK_TEST__={};
window.statePatch={};
window.burnPatch={threads:{}};
const realFetch=window.fetch.bind(window);
window.fetch=async (...args)=>{
  const url=new URL(args[0],location.href);
  if(url.pathname==='/burn')return new Response(JSON.stringify(window.burnPatch));
  const res=await realFetch(...args);
  if(url.pathname==='/state'){
    const body={...await res.json(),...window.statePatch};
    if(window.statePatch.tools===null)delete body.tools;
    return new Response(JSON.stringify(body),{status:res.status,headers:res.headers});
  }
  return res;
};`);
const CHAIN={short:'test',position:1,length:2};
const LOCAL={localEnvironmentId:'local01',tools:{handover:true},handover:{chain:CHAIN}};
const USAGE={fetchedAt:Date.now(),labs:[{id:'claude',fetchedAt:Date.now(),live:true,windows:[{role:'long',usedPct:30,resetsAt:Date.now()+86400000,lengthSec:604800}]}]};
const HOT={threads:{thread1:{tier:'hot',rateUsdPerHour:42,hotForMin:6}}};

test('customizable title rows follow native wrapping across redraws and preference changes', async t => {
  const f = await fixture(t, namesPage);
  const {ev, until, errors} = await chrome(t, f.base + '/');
  await ev(`
    window.check = window.__T3X_PICK_TEST__;
    check.change({oneRowTitles:true, compactThreads:true, settingsOpen:true});
    document.head.insertAdjacentHTML('beforeend', \`
      <style>@layer native {
        .truncate {white-space:nowrap; overflow:hidden; text-overflow:ellipsis}
        .line-clamp-2 {display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; white-space:normal}
        #rows .text-start {font:14px/20px Arial; width:125px; max-width:125px}
        #rows .line {display:flex; min-width:0}
      }
      /* The keeper in an already-open window can still have the old wrap rule. */
      [data-thread-item] span.min-w-0.flex-1.text-start {white-space:normal;overflow-wrap:anywhere;text-overflow:clip}
      </style>\`);
    window.paintRows = (wrap, position) => {
      const lines = [0,1,2].map(i => '<div class="line">' + (position === i ? 'TITLE' : 'Info') + '</div>').join('');
      document.querySelector('#rows').innerHTML = ['basis-0 grow-[100] min-w-12','min-w-0 flex-1'].map((cls,i) =>
        '<li data-thread-item="env:title'+i+'"><div data-sidebar-row="env:title'+i+'" data-testid="sidebar-row-card"><div class="relative z-10">' +
        lines.replace('TITLE','<span class="text-start text-sm '+cls+(wrap?' line-clamp-2 break-words whitespace-normal':' truncate')+'">This title is long enough to need three lines (27)</span>') +
        '</div></div></li>').join('');
    };
    check.openPanel(document.querySelector('#anchor'));
    paintRows(true, 1); true`);
  await until(`!document.documentElement.hasAttribute('data-t3x-onerow')`);
  await until(`document.querySelector('.t3x-more')?.textContent.includes('Sidebar thread rows')`);
  for (const compact of [true,false]) {
    for (const wrap of [true, false]) {
      for (const position of [0,1,2]) {
        const layout = await ev(`(async()=>{
          paintRows(${wrap}, ${position});
          check.change({compactThreads:${compact},oneRowTitles:${wrap},titleLines:'unlimited'});
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return [...document.querySelectorAll('#rows .text-start')].map(el => {
            const style = getComputedStyle(el);
            return [Math.round(el.offsetHeight / parseFloat(style.lineHeight)), style.whiteSpace, style.webkitLineClamp];
          });
        })()`);
        const expected = wrap ? [2,'normal','2'] : [1,'nowrap','none'];
        assert.deepEqual(layout, [expected,expected], JSON.stringify({compact,wrap,position}));
      }
    }
  }
  await ev(`check.change({oneRowTitles:true,compactThreads:true});true`);
  assert.equal(await ev(`document.querySelector('.t3x-more').textContent.includes('Sidebar thread rows')`),true);
  assert.equal(await ev(`!!document.querySelector('[data-t3x="sfx"],[data-focus="sw-oneRowTitles"],[data-focus^="r-titleLines-"],html[data-t3x-title-lines],html[data-t3x-onerow]')`),false);
  assert.equal(await ev(`JSON.parse(localStorage.getItem('t3x:settings:v1')).oneRowTitles`),true);
  assert.deepEqual(errors,[]);
});

test('header meters, handover history and older reply lists have independent controls', async t => {
  const f = await fixture(t, assets => namesPage(assets)
    .replace('<div data-workspace-titlebar-controls', '<header data-chat-header><div id="title-space"></div><div data-workspace-titlebar-controls')
    .replace('<div data-chat-composer-actions', '</header><div data-chat-composer-actions'));
  const {ev, until, errors} = await chrome(t, f.base + '/#/local01/thread1');
  const refresh = state => ev(`window.statePatch=${JSON.stringify(state)};window.__T3X_PICK_TEST__.fetchState({fresh:true})`);
  await ev(`window.check=window.__T3X_PICK_TEST__;check.change({settingsOpen:true,chainPill:true,usageHeader:true,burnTells:false});true`);
  await refresh({...LOCAL,usage:USAGE,handover:{mode:'auto',chain:null}});
  await until(`document.querySelector('.t3x-hdr-usage .t3x-glyph') && document.querySelector('.t3x-hdr').offsetWidth>0`);
  await ev(`check.openPanel(document.querySelector('#anchor'));true`);
  const copy=await ev(`document.querySelector('.t3x-more').textContent`);
  assert.match(copy,/small usage meters/);
  assert.match(copy,/never starts a handover/);
  assert.doesNotMatch(copy,/Handover mode/);
  if (f.js.includes('showLastMessageTime')) assert.match(copy,/Even in Settled/);
  await ev(`document.querySelector('[data-focus="sw-usageHeader"]').click();true`);
  await until(`document.querySelector('.t3x-hdr').hidden && getComputedStyle(document.documentElement).getPropertyValue('--t3x-hdr-w').trim()==='0px'`);
  assert.equal(await ev(`getComputedStyle(document.querySelector('#title-space')).paddingRight`),'0px');
  assert.equal(await ev(`document.querySelector('.t3x-old-lists').open`),false);
  assert.equal(await ev(`!!document.querySelector('.t3x-old-lists ~ details [data-focus="sw-footerMadePreviewAll"]')`),true);
  await ev(`document.querySelector('.t3x-old-lists summary').click();
    document.querySelector('[data-focus="r-footerTeam-always-hide"]').click();true`);
  await until(`document.querySelector('.t3x-old-lists').open && document.documentElement.dataset.t3xFooterTeam==='always-hide'`);
  await refresh({...LOCAL,handover:{mode:'auto',chain:{...CHAIN,history:[]}}});
  await until(`document.querySelector('.t3x-chain').offsetWidth>0 && document.querySelector('.t3x-hdr-usage').hidden`);
  await ev(`document.querySelector('.t3x-chain').click();true`);
  await until(`document.querySelector('.t3x-pop')?.textContent.includes('This thread is 1 of 2')`);
  assert.doesNotMatch(await ev(`document.querySelector('.t3x-pop').textContent`),/Handover mode/);
  assert.deepEqual(errors,[]);
});

test('header and composer pieces keep their fallback, locality and tool visibility', async t => {
  const f = await fixture(t, namesPage), {ev, until} = await chrome(t, f.base + '/#/local01/thread1');
  const refresh = state => ev(`window.statePatch=${JSON.stringify(state)};window.__T3X_PICK_TEST__.fetchState({fresh:true})`);
  await ev(`window.burnPatch=${JSON.stringify(HOT)};window.__T3X_PICK_TEST__.change({usageHeader:true,usageComposer:true,chainPill:true,burnTells:true,handoverButton:true});true`);
  await refresh({...LOCAL,usage:USAGE});
  const hidden=()=>ev(`Object.fromEntries(['header','composer'].flatMap(id=>[...window.__T3X_PICK_TEST__.features[id].node.children].map(x=>[x.getAttribute('data-t3x'),x.hidden])))`);
  await until(`window.__T3X_PICK_TEST__.features.header.node.querySelector('.t3x-burn-hdr').hidden===false`);
  assert.deepEqual(await hidden(),{'burn-hdr':false,chain:false,'hdr-usage':false,'read-hdr':true,handover:false,meters:false});
  await ev(`location.hash='#/remote1/thread1';1`);
  await until(`window.__T3X_PICK_TEST__.features.header.node.querySelector('.t3x-chain').hidden===true`);
  assert.deepEqual(await hidden(),{'burn-hdr':true,chain:true,'hdr-usage':false,'read-hdr':true,handover:false,meters:false});
  await refresh({...LOCAL,tools:{handover:false}});
  assert.deepEqual(await hidden(),{'burn-hdr':true,chain:true,'hdr-usage':false,'read-hdr':true,handover:true,meters:true});
  assert.equal(await ev(`window.__T3X_PICK_TEST__.features.header.node.querySelector('.t3x-hdr-usage').textContent`),'Usage —');
});
