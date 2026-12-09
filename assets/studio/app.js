'use strict';
const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const clone = value => structuredClone(value);
const S = {
  doc: null, source: '', state: null, selected: null, paint: null,
  undo: [], redo: [], views: [], cards: [], t: 1, playing: false, atRest: true,
  list: false, hover: -1, view: null, drag: null, space: false, revision: 0,
  selectionMode: 'paint', curves: false, selectedPaints: [], multi: false, allLayers: false, batch: Geom.neutral(),
  animation: {duration: 2, hold: .35, fps: 24, size: 768, loop: true, mode:'combined'},
};
let toastTimer, rasterPending = false, inputBefore = null, activeJob = null;
const fmt = n => Number(n.toFixed(4)).toString();
const node = (tag, attrs = {}, parent = null) => {
  const e = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) e.setAttribute(key, value);
  if (parent) parent.append(e);
  return e;
};
function toast(message) {
  $('toast').textContent = message; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, 5500);
}
function status(message) { $('status').textContent = message; }
async function api(path, body) {
  if(path==='/palettes.json')return clone(window.PALETTES);
  if(path==='/api/examples')return window.COLLECTION.map(x=>({file:x.key+'.svg',name:x.name}));
  if(path.startsWith('/api/example/')){
    const key=path.split('/').pop().replace('.svg','');
    const item=window.COLLECTION.find(x=>x.key===key);if(!item)throw new Error('Choose a result from the collection.');
    return {svg:item.svg,name:item.name};
  }
  if(path==='/api/import'){
    const item=window.COLLECTION.find(x=>x.svg===body.svg);
    if(!item)throw new Error('This demo opens the bundled collection and projects saved from it.');
    return clone(item.document);
  }
  throw new Error('This action is unavailable in this web demo.');
}
function selectedLayer() { return S.doc?.layers.find(l => l.id === S.selected); }
function selectedPaint() { return S.doc?.paints.find(p => p.id === S.paint); }
function deleted(id) { return S.state?.deletedLayers?.includes(id); }
function selectedPaints() { return (S.doc?.paints||[]).filter(p=>S.selectedPaints.includes(p.id)&&!deleted(p.layerId)); }
function multiSelection() { return S.selectionMode==='paint'&&selectedPaints().length>1; }
function motionState() { return S.state?.motions??S.state?.motion; }
function paintCorners(p) {
  const a=S.state.paints[p.id]?.transform||Geom.neutral(),[x,y,w,h]=p.bounds;
  const matrix=Geom.mul(Geom.pose(S.doc.layers.find(l=>l.id===p.layerId).center,S.state.layers[p.layerId]),Geom.pose(p.center,a));
  return [[x,y],[x+w,y],[x+w,y+h],[x,y+h]].map(q=>Geom.point(matrix,...q));
}
function selectionBounds(){
  const points=selectedPaints().flatMap(paintCorners),xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,h=Math.max(...ys)-y;
  return{bounds:[x,y,w,h],center:[x+w/2,y+h/2]};
}
function selectedObject() {
  if(multiSelection())return selectionBounds();
  return S.selectionMode==='paint'&&selectedPaint()?selectedPaint():selectedLayer();
}
function selectedTransform(create=false) {
  if(multiSelection())return S.batch;
  if(S.selectionMode==='paint'&&selectedPaint()){
    if(create){S.state.paints[S.paint]||={};S.state.paints[S.paint].transform||=Geom.neutral();}
    return S.state.paints[S.paint]?.transform||Geom.neutral();
  }
  return S.state.layers[S.selected];
}
function selectPaint(id, additive=false, toggle=true) {
  const p=S.doc?.paints.find(p=>p.id===id);if(!p||deleted(p.layerId))return;
  commitInput();
  if(additive){
    if(S.selectedPaints.includes(id)){if(toggle)S.selectedPaints=S.selectedPaints.filter(x=>x!==id);}
    else S.selectedPaints.push(id);
  }else S.selectedPaints=[id];
  S.paint=S.selectedPaints.includes(id)?id:S.selectedPaints.at(-1)||null;
  S.selected=p.layerId;S.selectionMode='paint';S.batch=Geom.neutral();
  $('motionScope').value='paint';
  buildEditor();buildPaintList();refresh();
}
// Batch controls are relative. Translation is in canvas space; scale/rotation
// use each paint's own pivot, retaining their separate layer membership.
function applyBatch(delta, bases=null){
  for(const p of selectedPaints()){
    const base=bases?.[p.id]||S.state.paints[p.id]?.transform||Geom.neutral();
    const inv=Geom.inverse(Geom.pose(S.doc.layers.find(l=>l.id===p.layerId).center,S.state.layers[p.layerId]));
    S.state.paints[p.id]||={};
    S.state.paints[p.id].transform={
      tx:base.tx+inv[0]*delta.tx+inv[2]*delta.ty,ty:base.ty+inv[1]*delta.tx+inv[3]*delta.ty,
      sx:Math.max(.01,Math.min(50,base.sx*delta.sx)),sy:Math.max(.01,Math.min(50,base.sy*delta.sy)),
      angle:Math.max(-3600,Math.min(3600,base.angle+delta.angle)),
    };
  }
}
let playbackToken=0;
function playbackCue(){
  const button=$('play'),changed=!!S.undo.length;
  button.textContent=S.playing?'Ⅱ Pause':changed?'▶ Play edits':'▶ Play';
  button.setAttribute('aria-label',S.playing?'Pause animation':'Play your edits');
  button.setAttribute('aria-pressed',String(S.playing));
  button.classList.toggle('ready',changed&&!S.playing);
}
function stop() { S.playing = false; playbackToken++;playbackCue(); }
function animationDuration(){
  const a=S.animation;
  return 2*a.hold+a.duration*(a.loop?2:1);
}
function previewFrame(){
  if(S.atRest)return{t:1,seconds:null,duration:animationDuration()};
  const duration=animationDuration(),seconds=S.t*duration;
  return{t:animationFraction(seconds),seconds,duration};
}
function setTime(t) {
  S.t = Math.min(1, Math.max(0, t));
  $('timeline').value = S.t;
  $('timelineValue').textContent = S.atRest?'Ready':fmt(S.t*animationDuration())+' s';
  $('liveLabel').textContent = S.playing?'Playing':S.atRest?'Live':'Paused';
  $('timelineStart').textContent='0 s';
  $('timelineEnd').textContent=fmt(animationDuration())+' s';
  renderViews();
}
function editing() {
  stop();S.atRest=true;
  S.t=(S.animation.hold+S.animation.duration)/animationDuration();
  $('timeline').value=S.t;$('timelineValue').textContent='Ready';
  $('liveLabel').textContent='Live';
}
function history(before) {
  if (!before || JSON.stringify(before) === JSON.stringify(S.state)) return;
  S.undo.push(before); if (S.undo.length > 100) S.undo.shift();
  S.redo = []; historyButtons();playbackCue();
}
function historyButtons() {
  $('undo').disabled = !S.undo.length; $('redo').disabled = !S.redo.length;
}
function undo() {
  commitInput();
  if (!S.undo.length) return;
  S.redo.push(clone(S.state)); S.state = S.undo.pop(); editing(); refresh(); historyButtons();
}
function redo() {
  commitInput();
  if (!S.redo.length) return;
  S.undo.push(clone(S.state)); S.state = S.redo.pop(); editing(); refresh(); historyButtons();
}
function beginInput() { if (!inputBefore && S.state) inputBefore = clone(S.state); }
function commitInput() { if (inputBefore) { history(inputBefore); inputBefore = null; } }
function change(fn) { commitInput(); const before = clone(S.state); editing(); fn(); history(before); refresh(); }
function download(blob, name) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function loadFile(file) {
  if (!file) return;
  if (file.size > 30 * 1024 * 1024) return toast('Please load a file smaller than 30 MB.');
  try {
    const text = await file.text();
    if (file.name.toLowerCase().endsWith('.json')) {
      const project = JSON.parse(text);
      if (project.schema !== 'svg-layer-studio/1') throw new Error('This is not a Layer Studio project.');
      await loadSvg(project.sourceSvg, project.name, project.state, project.animation);
    } else await loadSvg(text, file.name);
  } catch (e) { toast(e.message); status('Could not load this file. ' + e.message); }
}
function validateProjectState(state, doc) {
  const next = clone(doc.defaultState);
  for (const [id, a] of Object.entries(state.layers || {})) {
    if (!Object.hasOwn(next.layers,id)) throw new Error('The saved layer structure does not match this SVG.');
    for (const key of Object.keys(next.layers[id])) {
      if (a[key] !== undefined) {
        const n = Number(a[key]), scale = key === 'sx' || key === 'sy';
        if (!Number.isFinite(n) || (scale && (n < .01 || n > 50)) || Math.abs(n) > 100 * Math.max(doc.width, doc.height))
          throw new Error('A saved transform is out of range.');
        next.layers[id][key] = n;
      }
    }
  }
  for (const [id, a] of Object.entries(state.paints || {})) {
    const p = doc.paints.find(p => p.id === id);
    if (!p) throw new Error('A saved paint is missing.');
    const v = {};
    if (a.color !== undefined) {
      if (!p.editableColor || !/^#[a-f\d]{6}$/i.test(a.color)) throw new Error('Invalid saved color.');
      v.color = a.color;
    }
    if (a.width !== undefined) {
      if (p.width === null || !Number.isFinite(a.width) || a.width < 0 || a.width > 100000) throw new Error('Invalid saved stroke width.');
      v.width = a.width;
    }
    if (a.opacity !== undefined) {
      if (!Number.isFinite(a.opacity) || a.opacity < 0 || a.opacity > 1) throw new Error('Invalid saved opacity.');
      v.opacity = a.opacity;
    }
    if(a.transform){
      v.transform=Geom.neutral();
      for(const k of Object.keys(v.transform)){const n=Number(a.transform[k]??v.transform[k]);if(!Number.isFinite(n))throw new Error('Invalid paint transform.');v.transform[k]=n;}
      if(v.transform.sx<.01||v.transform.sy<.01||v.transform.sx>50||v.transform.sy>50)throw new Error('Invalid paint scale.');
    }
    if(a.curve){
      if(!p.curve||a.curve.length!==p.curve.length||a.curve.some((c,i)=>c.length!==p.curve[i].length||c[0]!==p.curve[i][0]||c.slice(1).some(x=>!Number.isFinite(x))))throw new Error('Invalid curve edits.');
      v.curve=clone(a.curve);
    }
    next.paints[id] = v;
  }
  if(state.deletedLayers){if(!Array.isArray(state.deletedLayers)||state.deletedLayers.some(id=>!Object.hasOwn(next.layers,id)))throw new Error('Invalid deleted layer.');next.deletedLayers=[...state.deletedLayers];}
  const motions=state.motions??(state.motion?[state.motion]:[]),seen=new Set();
  if(!Array.isArray(motions)||motions.length>doc.paints.length+doc.layers.length)throw new Error('Invalid motion collection.');
  for(const m of motions){
    const allowed=m.scope==='paint'?doc.paints.map(p=>p.id):doc.layers.map(l=>l.id);
    if(!['shake','dance'].includes(m.kind)||!['paint','layer'].includes(m.scope)||!Array.isArray(m.ids)||m.ids.some(id=>!allowed.includes(id)))throw new Error('Invalid motion.');
    if(['strength','cycles','rotation','squash','bend'].some(k=>!Number.isFinite(m[k])))throw new Error('Invalid motion parameters.');
    const dim=Math.max(doc.width,doc.height);
    if(m.strength<0||m.strength>dim||m.cycles<1||m.cycles>12||!Number.isInteger(m.cycles)||m.rotation<0||m.rotation>90||m.squash<0||m.squash>.75||m.bend<0||m.bend>dim*.25)throw new Error('Motion parameters are out of range.');
    for(const id of new Set(m.ids)){const key=m.scope+':'+id;if(seen.has(key))throw new Error('Duplicate motion target.');seen.add(key);}
  }
  if(state.motions||state.motion)next.motions=clone(motions);
  return next;
}
async function loadSvg(text, name, savedState = null, animation = null) {
  stop(); $('busy').hidden = false; status('Opening the saved SVG layers…');
  try {
    const doc = await api('/api/import', {svg: text, name});
    const state = savedState ? validateProjectState(savedState, doc) : clone(doc.defaultState);
    S.doc = doc; S.source = text; S.state = state; S.undo = []; S.redo = []; inputBefore = null;
    S.selected = doc.layers[0].id; S.paint = doc.layers[0].paintIds[0] || null;
    $('examples').value=doc.id+'.svg';
    const first=doc.layers.find(l=>!deleted(l.id));if(first){S.selected=first.id;S.paint=first.paintIds[0]||null;}else S.paint=null;
    S.selectedPaints=S.paint?[S.paint]:[];S.batch=Geom.neutral();
    S.t = 1; S.hover = -1;S.atRest=true;
    if (animation) {
      for (const k of ['duration', 'hold', 'fps', 'size']) if (Number.isFinite(animation[k])) S.animation[k] = animation[k];
      S.animation.loop = animation.loop !== false;
      S.animation.duration = Math.min(8, Math.max(.3, S.animation.duration));
      S.animation.hold = Math.min(2, Math.max(0, S.animation.hold));
    }
    $('fileName').textContent = doc.name;
    $('fileInfo').textContent = `${Math.round(doc.width)} × ${Math.round(doc.height)} · ${doc.layers.length} layers · ${doc.paints.length} paints`;
    $('layerSummary').textContent = `${doc.layers.length} layers · ${doc.paints.length} paints. ${doc.grouping}.`;
    $('layerSummary').title = 'These layer groups use saved prediction metadata. Layer membership stays fixed while editing.';
    $('canvasMat').style.aspectRatio = `${doc.width} / ${doc.height}`;
    $('duration').value = S.animation.duration; $('loop').checked = S.animation.loop;
    buildViews(); fitCanvas(); buildPaintList(); refresh(); historyButtons(); setTime(1);
    document.dispatchEvent(new CustomEvent('studio-load'));
    status(`${doc.name} · ${doc.layers.length} layers ready. Hover over the stack, then click a layer to edit.`);
    if (doc.warnings.length) toast(doc.warnings.join(' '));
  } finally { $('busy').hidden = true; }
}
function namespace(root, prefix) {
  const map = new Map();
  root.querySelectorAll('[id]').forEach(e => map.set(e.id, prefix + e.id));
  root.querySelectorAll('*').forEach(e => {
    if (e.id) e.id = map.get(e.id);
    for (const a of [...e.attributes]) {
      let value = a.value.replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${map.get(id) || id})`);
      if (a.localName === 'href' && value[0] === '#') value = '#' + (map.get(value.slice(1)) || value.slice(1));
      if (value !== a.value) e.setAttributeNS(a.namespaceURI, a.name, value);
    }
  });
}
let viewSerial = 0;
function makeView(layers, mode) {
  const svg = node('svg', {xmlns: NS, width: S.doc.width, height: S.doc.height,
    viewBox: `0 0 ${S.doc.width} ${S.doc.height}`});
  const groups = new Map(), paints = new Map(), paintGroups=new Map();
  for (const l of [...layers].reverse()) {
    const g = node('g', {'data-studio-layer': l.id}, svg);
    groups.set(l.id, g);
    for (const uid of l.unitIds) {
      const u = S.doc.units.find(u => u.id === uid);
      const parsed = new DOMParser().parseFromString(u.svg, 'image/svg+xml').documentElement;
      const part = document.importNode(parsed, true);
      g.append(part);
      for (const pid of u.paintIds) {
        const p = S.doc.paints.find(p => p.id === pid);
        const e = part.querySelector(`[data-studio-target="${p.targetId}"]`);
        if (!e) continue;
        e.setAttribute('data-paint', pid);
        paints.set(pid, {node: e, attrs: {[p.kind]: e.getAttribute(p.kind),
          [p.kind + '-opacity']: e.getAttribute(p.kind + '-opacity'), 'stroke-width': e.getAttribute('stroke-width')},
          baseTag:e.localName,baseAttrs:Object.fromEntries([...e.attributes].map(a=>[a.name,a.value]))});
        paintGroups.set(pid,part.querySelector(`[data-studio-paint="${pid}"]`));
      }
    }
  }
  namespace(svg, `v${++viewSerial}-`);
  paints.forEach(entry=>{
    entry.baseAttrs=Object.fromEntries([...entry.node.attributes].map(a=>[a.name,a.value]));
    for(const key of Object.keys(entry.attrs))entry.attrs[key]=entry.node.getAttribute(key);
  });
  const view = {svg, groups, paints, paintGroups, mode};
  S.views.push(view);
  return view;
}
function buildViews() {
  S.views = []; S.cards = [];
  S.compositeView = makeView(S.doc.layers, 'composite');
  const stack = $('layerStack'); stack.replaceChildren();
  S.doc.layers.forEach((layer, index) => {
    const b = document.createElement('button'); b.className = 'layer-card';
    b.dataset.layer = layer.id; b.dataset.index = index; b.setAttribute('role', 'option');
    b.setAttribute('aria-label', `${layer.label}, ${layer.paintIds.length} paint operations`);
    const view = makeView([layer], 'thumbnail');
    const title = document.createElement('div'); title.className = 'card-label';
    const label = document.createElement('span'); label.textContent = layer.label;
    const count = document.createElement('span'); count.textContent = `${layer.paintIds.length} PO`;
    title.append(label, count); b.append(title, view.svg); stack.append(b);
    S.cards.push(b);
    b.addEventListener('click', e => selectLayer(layer.id,S.multi||e.shiftKey||e.metaKey||e.ctrlKey));
  });
  buildEditor(); layoutStack();
}
function buildEditor() {
  S.views = S.views.filter(v => v.mode !== 'editor');
  const retained=new Set(selectedPaints().map(p=>p.layerId));
  const layers=S.allLayers?S.doc.layers.filter(l=>!deleted(l.id)):S.doc.layers.filter(l=>!deleted(l.id)&&(l.id===S.selected||retained.has(l.id)));
  S.editorView = makeView(layers, 'editor');
  $('artwork').replaceChildren(...S.editorView.svg.children);
  const guides = $('canvasGuides'); guides.replaceChildren();
  node('rect', {x: 0, y: 0, width: S.doc.width, height: S.doc.height, fill: '#fffefa',
    stroke: '#bbb4a4', 'stroke-dasharray': '4 4', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke'}, guides);
  $('editTitle').textContent = deleted(S.selected)?'No active layers':S.allLayers?'All layers':layers.length>1?'Selected layers':selectedLayer().label;
}
function selectLayer(id, preserve=false) {
  if (!S.doc || !S.state.layers[id] || deleted(id)) return;
  commitInput(); S.selected = id;
  if(!preserve){S.paint=selectedLayer().paintIds[0]||null;S.selectedPaints=S.paint?[S.paint]:[];}
  $('motionScope').value=S.selectionMode==='layer'?'layer':'paint';
  S.batch=Geom.neutral();buildEditor(); buildPaintList(); refresh();
  status(`${selectedLayer().label} · Shift/Cmd-click paints to add or remove them from the selection.`);
}
function layoutStack() {
  if (!S.doc) return;
  const step = S.list ? 155 : 72, visible=S.cards.filter(c=>!deleted(c.dataset.layer));
  S.stackStep = step;
  $('layerStack').style.height = `${visible.length * step + 104}px`;
  S.cards.forEach(card=>card.hidden=deleted(card.dataset.layer));
  visible.forEach((card,i)=>{card.style.top=`${i*step}px`;card.dataset.slot=i;});
  $('layerSummary').textContent=`${visible.length} layers`;
  $('stackMode').textContent = S.list ? 'Stack' : 'List';
  wave(S.hover);
}
function wave(index) {
  S.hover = index;
  S.cards.forEach((card, i) => {
    const near = index < 0 ? 0 : Math.exp(-Math.pow((Number(card.dataset.slot)-index)/.95, 2));
    const selected = card.dataset.layer === S.selected;
    const lift = S.list ? near * 3 : near * 27;
    const scale = 1 + near * .035;
    const angle = S.list ? 0 : 26 - near * 16;
    card.style.transform = `translateY(${-lift}px) perspective(650px) rotateX(${angle}deg) scale(${scale})`;
    card.style.zIndex = String(near > .55 ? 1000 : S.cards.length-i);
    card.classList.toggle('selected', selected);
    card.classList.toggle('contains-selection',selectedPaints().some(p=>p.layerId===card.dataset.layer));
    card.setAttribute('aria-selected', selected);
  });
}
function transform(layer, a, t) {
  const [cx, cy] = layer.center;
  if ((!a.tx && !a.ty && !a.angle && a.sx === 1 && a.sy === 1) || !t) return '';
  return `translate(${cx+a.tx*t} ${cy+a.ty*t}) rotate(${a.angle*t}) scale(${1+(a.sx-1)*t} ${1+(a.sy-1)*t}) translate(${-cx} ${-cy})`;
}
function applyView(view, t) {
  const frame=view.mode==='composite'?previewFrame():{t:1,seconds:null,duration:S.animation.duration};
  const seconds=frame.seconds;t=frame.t;
  view.groups.forEach((g, lid) => {
    const layer = S.doc.layers.find(l => l.id === lid);
    const a=Geom.posed(Geom.interpolate(S.state.layers[lid],t),motionState(),'layer',lid,seconds,frame.duration);
    const value = transform(layer, a, 1);
    if (value) g.setAttribute('transform', value); else g.removeAttribute('transform');
    g.style.display=deleted(lid)&&t===1?'none':'';
    g.setAttribute('opacity',deleted(lid)?1-t:1);
  });
  view.paints.forEach((entry, pid) => {
    let e=entry.node;const attrs=entry.attrs;
    const p = S.doc.paints.find(p => p.id === pid), v = S.state.paints[pid] || {};
    const commands=Geom.curve(p,v,t,motionState(),seconds,frame.duration);
    const wanted=commands?'path':entry.baseTag;
    if(e.localName!==wanted){
      const fresh=node(wanted,entry.baseAttrs);e.replaceWith(fresh);entry.node=fresh;e=fresh;
    }
    if(commands){
      for(const attr of ['x','y','width','height','rx','ry','cx','cy','r','points','x1','y1','x2','y2'])e.removeAttribute(attr);
      e.setAttribute('d',Geom.curveText(commands));
    }else if(entry.baseTag==='path')e.setAttribute('d',entry.baseAttrs.d||'');
    const pa=Geom.posed(Geom.interpolate(v.transform||Geom.neutral(),t),motionState(),'paint',pid,seconds,frame.duration);
    const pg=view.paintGroups.get(pid);
    if(pg){
      const m=Geom.mul(Geom.mul(Geom.inverse(p.parentMatrix),Geom.pose(p.center,pa)),p.parentMatrix);
      if(JSON.stringify(pa)===JSON.stringify(Geom.neutral()))pg.removeAttribute('transform');
      else pg.setAttribute('transform',Geom.matrix(m));
    }
    // Start each update from the immutable source attributes.
    for (const key of [p.kind, p.kind+'-opacity']) {
      if (attrs[key] === null) e.removeAttribute(key); else e.setAttribute(key, attrs[key]);
    }
    if (p.kind === 'stroke') {
      if (attrs['stroke-width'] === null) e.removeAttribute('stroke-width');
      else e.setAttribute('stroke-width', attrs['stroke-width']);
    }
    if (t > 0 && v.color) {
      const rgb = p.rgb.map((c, i) => c*(1-t)+parseInt(v.color.slice(1+i*2,3+i*2),16)*t);
      e.setAttribute(p.kind, `rgb(${rgb.join(',')})`);
      e.setAttribute(p.kind+'-opacity', p.opacity);
    }
    if (t > 0 && v.opacity !== undefined) {
      if (p.rgb && !v.color) e.setAttribute(p.kind, `rgb(${p.rgb.join(',')})`);
      e.setAttribute(p.kind+'-opacity', p.opacity*(1-t)+v.opacity*t);
    }
    if (v.width !== undefined) e.setAttribute('stroke-width', p.width*(1-t)+v.width*t);
  });
}
function renderViews() {
  if (!S.doc) return;
  for (const v of S.views) applyView(v, v.mode === 'composite' ? S.t : 1);
  raster();
}
function raster() {
  S.revision++;
  if (rasterPending) return;
  rasterPending = true;
  requestAnimationFrame(async () => {
    const revision = S.revision,documentId=S.doc.id;
    const text = new XMLSerializer().serializeToString(S.compositeView.svg);
    const url = URL.createObjectURL(new Blob([text], {type:'image/svg+xml'}));
    try {
      const img = new Image(); img.src = url; await img.decode();
      // Display completed frames during continuous playback. Requiring an
      // unchanged revision starves the canvas when decoding spans a RAF tick.
      if (documentId === S.doc.id) {
        const canvas = $('composite'), ratio = 1024/Math.max(S.doc.width, S.doc.height);
        const w = Math.max(1, Math.round(S.doc.width*ratio)), h = Math.max(1, Math.round(S.doc.height*ratio));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
      }
    } catch (e) { console.error('Preview render failed', e); }
    finally {
      URL.revokeObjectURL(url); rasterPending = false;
      if (revision !== S.revision) raster();
    }
  });
}
function paintValue(p, field) { return S.state.paints[p.id]?.[field] ?? p[field]; }
function buildPaintList() {
  const list = $('paintList'),scroll=list.scrollTop; list.replaceChildren();
  const ids=S.allLayers?S.doc.paints.filter(p=>!deleted(p.layerId)).map(p=>p.id):deleted(S.selected)?[]:selectedLayer().paintIds;
  $('paintCount').textContent = ids.length;
  ids.forEach((pid, i) => {
    const p = S.doc.paints.find(p => p.id === pid);
    const b = document.createElement('button'); b.className = 'paint-item'; b.dataset.paint = pid;
    b.setAttribute('role', 'option');
    const swatch = document.createElement('span'); swatch.className = 'swatch '+p.kind;
    const text = document.createElement('span'); text.className = 'paint-name';
    text.textContent = `${S.allLayers?p.layerId.toUpperCase()+' · ':i+1+'. '}${p.label}`;
    b.append(swatch, text);
    b.addEventListener('click', e => selectPaint(pid,S.multi||e.shiftKey||e.metaKey||e.ctrlKey));
    list.append(b);
  });
  list.scrollTop=scroll;
}
function updateInspector() {
  const p = selectedPaint();
  $('paintControls').hidden = !p;
  document.querySelectorAll('.paint-item').forEach(b => {
    const paint = S.doc.paints.find(p => p.id === b.dataset.paint);
    b.classList.toggle('selected', S.selectedPaints.includes(paint.id));
    b.setAttribute('aria-selected', S.selectedPaints.includes(paint.id));
    b.querySelector('.swatch').style.background = paintValue(paint, 'color') || 'linear-gradient(135deg,#a2b687,#e5d9a8)';
  });
  if (!p) return;
  const paints=selectedPaints(),multi=multiSelection(),strokes=paints.filter(p=>p.kind==='stroke'&&p.width!==null);
  $('paintCaption').textContent = multi?`${paints.length} paints selected`:p.label;
  $('paintColor').disabled = $('paintHex').disabled = !paints.some(p=>p.editableColor);
  $('paintColor').value = paintValue(p, 'color') || '#888888';
  if (document.activeElement !== $('paintHex')) $('paintHex').value = paintValue(p, 'color') || 'Gradient';
  $('strokeControls').hidden = !strokes.length;
  if (strokes.length) {
    const stroke=strokes[0],width = paintValue(stroke, 'width'), step = Math.max(.000001, stroke.width/100);
    if (document.activeElement !== $('strokeWidth')) $('strokeWidth').value = Number(width.toPrecision(7));
    $('strokeWidth').step = step;
    $('strokeRange').max = Math.max(stroke.width*5, width*1.1, .01);
    $('strokeRange').step = step;
    if (document.activeElement !== $('strokeRange')) $('strokeRange').value = width;
  }
  $('resetPaint').textContent='Reset';
}
function refresh() {
  if (!S.doc) return;
  S.selectedPaints=selectedPaints().map(p=>p.id);
  if(!S.selectedPaints.includes(S.paint))S.paint=S.selectedPaints.at(-1)||null;
  if(deleted(S.selected)){const l=S.doc.layers.find(l=>!deleted(l.id));if(l){S.selected=l.id;S.paint=l.paintIds[0]||null;S.selectedPaints=S.paint?[S.paint]:[];}else{S.paint=null;S.selectedPaints=[];}buildEditor();buildPaintList();}
  if(S.editorView.groups.size===0&&!deleted(S.selected)){S.paint=selectedLayer().paintIds[0]||null;S.selectedPaints=S.paint?[S.paint]:[];buildEditor();buildPaintList();}
  const retained=new Set(selectedPaints().map(p=>p.layerId)),wanted=S.doc.layers.filter(l=>!deleted(l.id)&&(S.allLayers||l.id===S.selected||retained.has(l.id))).map(l=>l.id);
  if(wanted.length!==S.editorView.groups.size||wanted.some(id=>!S.editorView.groups.has(id))){buildEditor();buildPaintList();}
  renderViews(); layoutStack(); updateInspector(); selection();
  $('paintMode').classList.toggle('active',S.selectionMode==='paint');$('layerMode').classList.toggle('active',S.selectionMode==='layer');
  $('curveMode').classList.toggle('active',S.curves);$('curveMode').disabled=!selectedPaint()?.curve||S.selectionMode!=='paint';
  $('deleteLayer').disabled=deleted(S.selected);
  document.querySelectorAll('[data-transform]').forEach(e=>e.disabled=deleted(S.selected)||(S.selectionMode==='paint'&&!S.paint));
  $('multiSelect').classList.toggle('active',S.multi);$('allLayers').classList.toggle('active',S.allLayers);
  $('selectionInfo').textContent=deleted(S.selected)?'All layers deleted · Undo to restore':S.selectionMode==='paint'?`${selectedPaints().length} selected · Shift / Cmd-click to toggle · ${multiSelection()?'transforms are relative at each paint’s center':'drag to move'}`:'Transforming the entire layer';
  document.dispatchEvent(new CustomEvent('studio-update'));
}
function viewBox() { $('editor').setAttribute('viewBox', S.view.join(' ')); }
function fitCanvas() {
  if (!S.doc) return;
  const {width:w, height:h} = S.doc, pad = Math.max(w,h)*.20;
  S.view = [-pad, -pad, w+pad*2, h+pad*2]; S.initialViewWidth = S.view[2];
  viewBox(); selection();
}
function pointTransform(x, y, layer, a) {
  const [cx,cy] = layer.center, rad = a.angle*Math.PI/180, cos = Math.cos(rad), sin = Math.sin(rad);
  const lx=(x-cx)*a.sx, ly=(y-cy)*a.sy;
  return [cx+a.tx+cos*lx-sin*ly, cy+a.ty+sin*lx+cos*ly];
}
function corners() {
  if(multiSelection()){const[x,y,w,h]=selectionBounds().bounds;return[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];}
  if(S.selectionMode==='paint'&&selectedPaint())return paintCorners(selectedPaint());
  const obj=selectedObject(),a=selectedTransform(),[x,y,w,h]=obj.bounds;
  let result=[[x,y],[x+w,y],[x+w,y+h],[x,y+h]].map(([x,y])=>pointTransform(x,y,obj,a));
  if(S.selectionMode==='paint')result=result.map(p=>Geom.point(Geom.pose(selectedLayer().center,S.state.layers[S.selected]),...p));
  return result;
}
function fitLayer() {
  const c=corners(), xs=c.map(p=>p[0]), ys=c.map(p=>p[1]);
  const x=Math.min(...xs), y=Math.min(...ys), w=Math.max(...xs)-x, h=Math.max(...ys)-y;
  const pad=Math.max(w,h)*.35 || 10;
  S.view=[x-pad,y-pad,w+2*pad,h+2*pad]; viewBox(); selection();
}
function screenPoint(event) {
  return new DOMPoint(event.clientX,event.clientY).matrixTransform($('editor').getScreenCTM().inverse());
}
function manipulationPoint(event){
  const p=screenPoint(event);
  if(S.selectionMode!=='paint'||multiSelection())return p;
  const lid=selectedPaint()?.layerId||S.selected,l=S.doc.layers.find(l=>l.id===lid);
  const q=Geom.point(Geom.inverse(Geom.pose(l.center,S.state.layers[lid])),p.x,p.y);
  return {x:q[0],y:q[1]};
}
function pixelSize() {
  const m=$('editor').getScreenCTM();
  return m ? 1/Math.hypot(m.a,m.b) : 1;
}
function selection() {
  if (!S.doc || !S.view) return;
  const group=$('selection'); group.replaceChildren();
  if(deleted(S.selected)||(S.selectionMode==='paint'&&!selectedPaint()))return;
  const l=selectedObject(), a=selectedTransform(), c=corners(), px=pixelSize(), r=5*px;
  if(multiSelection())for(const p of selectedPaints())node('polygon',{points:paintCorners(p).map(q=>q.join(',')).join(' '),class:'paint-outline'},group);
  // Transparent bbox gives small/disconnected pieces a generous drag target.
  const area=node('polygon',{points:c.map(p=>p.join(',')).join(' '),class:'move-area','data-handle':'move'},group);
  if(S.selectionMode==='paint')area.style.pointerEvents='none';
  const outline=node('polygon',{points:c.map(p=>p.join(',')).join(' '),class:'outline','data-handle':'move'},group);
  outline.style.pointerEvents='stroke';outline.style.cursor='move';
  const positions=[c[0],[(c[0][0]+c[1][0])/2,(c[0][1]+c[1][1])/2],c[1],
    [(c[1][0]+c[2][0])/2,(c[1][1]+c[2][1])/2],c[2],[(c[2][0]+c[3][0])/2,(c[2][1]+c[3][1])/2],c[3],
    [(c[3][0]+c[0][0])/2,(c[3][1]+c[0][1])/2]];
  const labels=['nw','n','ne','e','se','s','sw','w'];
  positions.forEach(([x,y],i)=>{
    const h=node('rect',{x:x-r,y:y-r,width:r*2,height:r*2,rx:r*.3,class:'handle',
      'data-handle':labels[i]},group);
    h.style.cursor=labels[i]+'-resize';
  });
  const top=positions[1],dx=c[1][0]-c[0][0],dy=c[1][1]-c[0][1],len=Math.hypot(dx,dy)||1;
  const rot=[top[0]+dy/len*30*px,top[1]-dx/len*30*px];
  node('line',{x1:top[0],y1:top[1],x2:rot[0],y2:rot[1],class:'connector'},group);
  node('circle',{cx:rot[0],cy:rot[1],r:r*1.25,class:'handle rotate-handle','data-handle':'rotate'},group);
  const center=[(c[0][0]+c[2][0])/2,(c[0][1]+c[2][1])/2];
  node('circle',{cx:center[0],cy:center[1],r:2*px,fill:'#82735a',opacity:'.5'},group);
  $('zoomLabel').textContent=Math.round((S.initialViewWidth||S.view[2])/S.view[2]*100)+'%';
  if(S.curves&&S.selectionMode==='paint')drawCurveHandles(group,px);
}
function drawCurveHandles(group,px){
  const p=selectedPaint(),e=S.editorView.paints.get(p?.id)?.node;if(!p?.curve||!e)return;
  const commands=S.state.paints[p.id]?.curve||p.curve;
  const m=$('editor').getScreenCTM().inverse().multiply(e.getScreenCTM());
  const pos=(x,y)=>{const q=new DOMPoint(x,y).matrixTransform(m);return[q.x,q.y];};
  let previous=null;
  commands.forEach((c,i)=>{
    if(c[0]==='Z'){previous=null;return;}
    if(c[0]==='C'&&previous){
      for(const pair of [[previous,pos(c[1],c[2])],[pos(c[5],c[6]),pos(c[3],c[4])]])
        node('line',{x1:pair[0][0],y1:pair[0][1],x2:pair[1][0],y2:pair[1][1],class:'curve-tangent'},group);
    }
    for(const j of c[0]==='M'?[1]:[1,3,5]){
      const q=pos(c[j],c[j+1]),anchor=c[0]==='M'||j===5;
      node('circle',{cx:q[0],cy:q[1],r:(anchor?3.4:2.8)*px,class:'curve-point '+(anchor?'anchor':'control'),
        'data-handle':'curve','data-command':i,'data-offset':j},group);
    }
    previous=pos(c[c.length-2],c[c.length-1]);
  });
}
function pointerDown(e) {
  if (!S.doc || (e.button !== 0 && e.button !== 1)) return;
  const handle=e.target.dataset.handle;
  const paint=e.target.closest('[data-paint]');
  if(paint&&!S.space&&S.selectionMode==='paint'){
    const additive=S.multi||e.shiftKey||e.metaKey||e.ctrlKey;
    selectPaint(paint.dataset.paint,additive||S.selectedPaints.includes(paint.dataset.paint),additive);
    if(additive){e.preventDefault();return;}
  }
  const mode=S.space || e.button===1 ? 'pan' : handle || (paint||e.target.closest('#artwork') ? 'move' : null);
  if (!mode||(mode!=='pan'&&S.selectionMode==='paint'&&!selectedPaint())) return;
  e.preventDefault(); $('editor').focus(); commitInput();
  const before=clone(S.state);
  const multi=multiSelection(),p=manipulationPoint(e),a=multi?Geom.neutral():clone(selectedTransform()),l=selectedObject();
  const center=[l.center[0]+a.tx,l.center[1]+a.ty];
  S.drag={mode,start:p,a,before,multi,object:clone(l),client:[e.clientX,e.clientY],moved:false,
    bases:Object.fromEntries(selectedPaints().map(p=>[p.id,clone(S.state.paints[p.id]?.transform||Geom.neutral())])),view:[...S.view],pointerId:e.pointerId,
    center,lastAngle:Math.atan2(p.y-center[1],p.x-center[0]),rotation:0};
  if(mode==='curve'){
    const paint=selectedPaint(),el=S.editorView.paints.get(paint.id).node;
    const inv=el.getScreenCTM().inverse(),q=new DOMPoint(e.clientX,e.clientY).matrixTransform(inv);
    S.drag.curve={commands:clone(S.state.paints[paint.id]?.curve||paint.curve),index:Number(e.target.dataset.command),offset:Number(e.target.dataset.offset),inv,start:q};
  }
  $('editor').setPointerCapture(e.pointerId);
}
function pointerMove(e) {
  if (!S.drag) return;
  const d=S.drag;
  if(!d.moved){if(Math.hypot(e.clientX-d.client[0],e.clientY-d.client[1])<3)return;d.moved=true;if(d.mode!=='pan')editing();}
  const p=manipulationPoint(e), a=d.multi?Geom.neutral():selectedTransform(d.mode!=='pan'), l=d.object;
  if(d.mode==='curve'){
    const c=d.curve,q=new DOMPoint(e.clientX,e.clientY).matrixTransform(c.inv);
    S.state.paints[S.paint]||={};
    S.state.paints[S.paint].curve=Geom.movedCurve(c.commands,c.index,c.offset,q.x-c.start.x,q.y-c.start.y);
    refresh();return;
  }
  if (d.mode==='pan') {
    // Use the original view's coordinate scale, not a recursively moving origin.
    const m=$('editor').getScreenCTM();
    const dx=e.movementX/Math.hypot(m.a,m.b), dy=e.movementY/Math.hypot(m.a,m.b);
    S.view[0]-=dx; S.view[1]-=dy; viewBox(); selection(); return;
  }
  if (d.mode==='move') {
    let dx=p.x-d.start.x,dy=p.y-d.start.y;
    if (e.shiftKey) { if (Math.abs(dx)>Math.abs(dy)) dy=0; else dx=0; }
    a.tx=d.a.tx+dx; a.ty=d.a.ty+dy;
  } else if (d.mode==='rotate') {
    const angle=Math.atan2(p.y-d.center[1],p.x-d.center[0]);
    let delta=angle-d.lastAngle;
    if (delta>Math.PI) delta-=2*Math.PI; if (delta<-Math.PI) delta+=2*Math.PI;
    d.rotation+=delta; d.lastAngle=angle;
    a.angle=Math.max(-3600,Math.min(3600,d.a.angle+d.rotation*180/Math.PI));
    if (e.shiftKey) a.angle=Math.round(a.angle/15)*15;
  } else {
    const rad=-d.a.angle*Math.PI/180, dx=p.x-d.center[0], dy=p.y-d.center[1];
    const localX=Math.cos(rad)*dx-Math.sin(rad)*dy,localY=Math.sin(rad)*dx+Math.cos(rad)*dy;
    const [, , w,h]=l.bounds;
    let sx=Math.max(.01,Math.min(50,Math.abs(localX)/Math.max(w/2,1e-9)));
    let sy=Math.max(.01,Math.min(50,Math.abs(localY)/Math.max(h/2,1e-9)));
    const affectsX=/[ew]/.test(d.mode), affectsY=/[ns]/.test(d.mode);
    if (!affectsX) sx=d.a.sx; if (!affectsY) sy=d.a.sy;
    if (e.shiftKey) {
      const ratio=affectsX ? sx/d.a.sx : sy/d.a.sy;
      sx=Math.max(.01,Math.min(50,d.a.sx*ratio));sy=Math.max(.01,Math.min(50,d.a.sy*ratio));
    }
    a.sx=sx; a.sy=sy;
  }
  if(d.multi)applyBatch(a,d.bases);
  refresh();
}
function pointerUp(e) {
  if (!S.drag) return;
  const d=S.drag; S.drag=null;
  if ($('editor').hasPointerCapture(d.pointerId)) $('editor').releasePointerCapture(d.pointerId);
  if (d.mode!=='pan') history(d.before);
  S.batch=Geom.neutral();
  refresh();
}
function paintInput(field, value) {
  const p=selectedPaint(); if (!p) return;
  beginInput(); editing();
  for(const target of selectedPaints()){
    if(field==='color'&&!target.editableColor||field==='width'&&(target.kind!=='stroke'||target.width===null))continue;
    S.state.paints[target.id]||={};S.state.paints[target.id][field]=value;
  }
  refresh();
}
function animationFraction(seconds) {
  const {duration:d,hold:h,loop}=S.animation;
  if (seconds<h) return 0;
  if (seconds<h+d) { const u=(seconds-h)/d; return u*u*(3-2*u); }
  if (seconds<2*h+d || !loop) return 1;
  const u=Math.min(1,(seconds-2*h-d)/d); return 1-u*u*(3-2*u);
}
function play() {
  if (!S.doc) return;
  if (S.playing) return stop();
  commitInput();
  const hasEdits=JSON.stringify(S.state.layers)!==JSON.stringify(S.doc.defaultState.layers)
    ||Object.values(S.state.paints).some(p=>Object.keys(p).length)
    ||!!S.state.deletedLayers?.length;
  if(!hasEdits&&!Geom.entries(motionState()).length){
    // A pristine sample otherwise runs an invisible source-to-identical-target
    // animation. Give the Play action a visible, reversible default.
    const before=clone(S.state),dim=Math.max(S.doc.width,S.doc.height);
    const scope=S.selectionMode==='layer'?'layer':'paint';
    const ids=scope==='layer'?[S.selected]:selectedPaints().map(p=>p.id);
    if(ids.length){
      S.state.motions=[{kind:'dance',scope,ids,strength:dim*.015,cycles:2,
        rotation:7,squash:.07,bend:0}];
      history(before);document.dispatchEvent(new CustomEvent('studio-update'));
    }
  }
  S.playing=true;S.atRest=false;playbackCue();
  const token=++playbackToken,start=performance.now();
  function frame() {
    if (!S.playing||token!==playbackToken) return;
    const total=animationDuration();
    // Read the clock here rather than trusting the rAF timestamp: inside an
    // embedded iframe that timestamp can lag performance.now() by seconds,
    // which made elapsed time negative and froze playback at frame 0.
    let seconds=Math.max(0,(performance.now()-start)/1000);
    if (S.animation.loop) seconds%=total;
    setTime(seconds/total);
    if (!S.animation.loop && seconds>=total) { stop();return; }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
let exporting=false,exportCancelled=false;
async function exportFile(format='gif') {
  if(!S.doc||exporting||format!=='gif')return;
  commitInput();exporting=true;exportCancelled=false;
  const previous={t:S.t,atRest:S.atRest,playing:S.playing};stop();S.atRest=false;
  $('exportDialog').showModal();$('exportProgress').hidden=false;
  $('exportResult').textContent='';$('exportButton').disabled=true;
  const canvas=document.createElement('canvas'),size=512,fps=20;
  canvas.width=Math.round(size*S.doc.width/Math.max(S.doc.width,S.doc.height));
  canvas.height=Math.round(size*S.doc.height/Math.max(S.doc.width,S.doc.height));
  const context=canvas.getContext('2d',{willReadFrequently:true}),frames=[];
  const total=animationDuration(),count=Math.max(2,Math.ceil(total*fps));
  try{
    for(let i=0;i<count;i++){
      if(exportCancelled)throw new Error('Export cancelled.');
      const seconds=i/fps;
      S.t=seconds/total;
      applyView(S.compositeView,S.t);
      const svg=new XMLSerializer().serializeToString(S.compositeView.svg);
      const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
      try{
        const image=new Image();image.src=url;await image.decode();
        context.clearRect(0,0,canvas.width,canvas.height);
        context.drawImage(image,0,0,canvas.width,canvas.height);
        frames.push(context.getImageData(0,0,canvas.width,canvas.height).data);
      }finally{URL.revokeObjectURL(url);}
      $('exportMessage').textContent=`Making GIF · ${Math.round((i+1)/count*85)}%`;
      $('progressBar').value=(i+1)/count*.85;
      if(i%4===0)await new Promise(resolve=>setTimeout(resolve,0));
    }
    $('exportMessage').textContent='Finishing GIF…';
    await new Promise(resolve=>setTimeout(resolve,30));
    if(exportCancelled)throw new Error('Export cancelled.');
    const gif=StudioGIF.encode(frames,canvas.width,canvas.height,fps);
    const filename=S.doc.name.toLowerCase().replace(/[^a-z0-9]+/g,'-')+'-animation.gif';
    download(gif,filename);$('progressBar').value=1;
    $('exportDialog').close();toast('GIF downloaded.');
  }catch(error){toast(error.message);$('exportDialog').close();}
  finally{
    exporting=false;$('exportButton').disabled=false;
    S.atRest=previous.atRest;setTime(previous.t);
    if(previous.playing)play();
  }
}

// File operations
$('openButton').onclick=()=>$('fileInput').click();
$('fileInput').onchange=async e=>{await loadFile(e.target.files[0]);e.target.value='';};
$('examples').onchange=async e=>{
  if (!e.target.value) return;
  try {const sample=await api('/api/example/'+e.target.value);await loadSvg(sample.svg,sample.name);}
  catch (error) {toast(error.message);}
  e.target.value='';
};
$('undo').onclick=undo;$('redo').onclick=redo;
$('exportButton').onclick=()=>exportFile();
document.querySelectorAll('[data-export]').forEach(b=>b.onclick=()=>exportFile(b.dataset.export));
$('cancelExport').onclick=()=>{exportCancelled=true;};
$('exportDialog').addEventListener('cancel',()=>{exportCancelled=true;});
// Layer stack uses untransformed slots to avoid hover oscillation.
$('layerScroll').addEventListener('pointermove',e=>{
  if(!S.doc)return;
  const y=e.clientY-$('layerStack').getBoundingClientRect().top;
  const index=Math.max(0,Math.min(S.cards.filter(c=>!c.hidden).length-1,Math.round((y-35)/S.stackStep)));
  wave(index);
});
$('layerScroll').addEventListener('pointerleave',()=>wave(-1));
$('stackMode').onclick=()=>{S.list=!S.list;layoutStack();};
$('layerStack').addEventListener('keydown',e=>{
  if(!['ArrowUp','ArrowDown'].includes(e.key))return;
  e.preventDefault();const index=S.doc.layers.findIndex(l=>l.id===S.selected);
  const next=S.doc.layers[Math.max(0,Math.min(S.doc.layers.length-1,index+(e.key==='ArrowDown'?1:-1)))];
  selectLayer(next.id);S.cards.find(c=>c.dataset.layer===next.id).scrollIntoView({block:'nearest'});
});
// Canvas and transform controls
$('editor').addEventListener('pointerdown',pointerDown);
$('editor').addEventListener('pointermove',pointerMove);
$('editor').addEventListener('pointerup',pointerUp);
$('editor').addEventListener('pointercancel',pointerUp);
$('editor').addEventListener('wheel',e=>{
  if(!S.doc)return;e.preventDefault();const p=screenPoint(e),factor=Math.exp(Math.max(-.2,Math.min(.2,e.deltaY*.001)));
  const w=S.view[2]*factor;
  if(w<S.doc.width*.03||w>S.doc.width*40)return;
  S.view=[p.x+(S.view[0]-p.x)*factor,p.y+(S.view[1]-p.y)*factor,w,S.view[3]*factor];
  viewBox();selection();
},{passive:false});
$('fit').onclick=fitCanvas;$('fitLayer').onclick=fitLayer;
$('resetLayer').onclick=()=>change(()=>{
  S.state.layers[S.selected]=clone(S.doc.defaultState.layers[S.selected]);
  selectedLayer().paintIds.forEach(id=>delete S.state.paints[id]);
});
$('resetPaint').onclick=()=>change(()=>selectedPaints().forEach(p=>delete S.state.paints[p.id]));
document.querySelectorAll('[data-transform]').forEach(input=>{
  input.addEventListener('focus',beginInput);
  input.addEventListener('input',()=>{
    const key=input.dataset.transform;let n=Number(input.value);
    if(!input.value||!Number.isFinite(n))return;
    if(key==='sx'||key==='sy')n=Math.max(.01,Math.min(50,n/100));
    if(key==='angle')n=Math.max(-3600,Math.min(3600,n));
    if(key==='tx'||key==='ty')n=Math.max(-100*Math.max(S.doc.width,S.doc.height),Math.min(100*Math.max(S.doc.width,S.doc.height),n));
    beginInput();editing();
    if(multiSelection()){
      const delta=Geom.neutral();delta[key]=(key==='sx'||key==='sy')?n/S.batch[key]:n-S.batch[key];
      applyBatch(delta);S.batch[key]=n;
    }else selectedTransform(true)[key]=n;
    refresh();
  });
  input.addEventListener('change',commitInput);input.addEventListener('blur',()=>{commitInput();refresh();});
});
$('paintColor').addEventListener('pointerdown',beginInput);
$('paintColor').addEventListener('input',e=>paintInput('color',e.target.value));
$('paintColor').addEventListener('change',commitInput);
$('paintHex').addEventListener('focus',beginInput);
$('paintHex').addEventListener('input',e=>{
  let v=e.target.value;if(/^[a-f\d]{6}$/i.test(v))v='#'+v;
  if(/^#[a-f\d]{6}$/i.test(v))paintInput('color',v.toLowerCase());
});
$('paintHex').addEventListener('change',commitInput);$('paintHex').addEventListener('blur',()=>{commitInput();updateInspector();});
for(const id of ['strokeWidth','strokeRange']){
  $(id).addEventListener('focus',beginInput);$(id).addEventListener('pointerdown',beginInput);
  $(id).addEventListener('input',e=>{const n=Number(e.target.value);if(e.target.value&&Number.isFinite(n)&&n>=0&&n<=100000)paintInput('width',n);});
  $(id).addEventListener('change',commitInput);$(id).addEventListener('blur',commitInput);
}
// Preview and animation
$('background').onchange=e=>{$('canvasMat').className='canvas-mat '+e.target.value;};
$('peekSource').onclick=()=>{
  stop();if(!S.atRest&&S.t===0){S.atRest=true;setTime(1);$('peekSource').textContent='Show source';}
  else{S.atRest=false;setTime(0);$('peekSource').textContent='Show edit';}
};
$('timeline').oninput=e=>{stop();S.atRest=false;setTime(Number(e.target.value));};
$('play').onclick=play;
$('duration').onchange=e=>{S.animation.duration=Math.max(.3,Math.min(8,Number(e.target.value)||2));e.target.value=S.animation.duration;setTime(S.t);};
$('loop').onchange=e=>{S.animation.loop=e.target.checked;setTime(S.t);};
let dragDepth=0;
window.addEventListener('dragenter',e=>{if(e.dataTransfer?.types.includes('Files')){e.preventDefault();dragDepth++;$('dropOverlay').hidden=false;}});
window.addEventListener('dragleave',e=>{e.preventDefault();if(--dragDepth<=0){dragDepth=0;$('dropOverlay').hidden=true;}});
window.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('Files'))e.preventDefault();});
window.addEventListener('drop',e=>{e.preventDefault();dragDepth=0;$('dropOverlay').hidden=true;loadFile(e.dataTransfer.files[0]);});
window.addEventListener('keydown',e=>{
  const typing=['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName);
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){e.preventDefault();return;}
  if(typing)return;
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();e.shiftKey?redo():undo();return;}
  if(e.code==='Space'&&!$('exportDialog').open){e.preventDefault();S.space=true;$('editor').style.cursor='grab';}
  if(e.key==='Escape'){stop();if(S.drag){S.state=S.drag.before;S.drag=null;refresh();}}
  if(S.doc&&!(S.selectionMode==='paint'&&!S.paint)&&e.target.closest('#editor')&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault();const step=e.shiftKey?10:1;
    change(()=>{const a=multiSelection()?Geom.neutral():selectedTransform(true);if(e.key==='ArrowLeft')a.tx-=step;if(e.key==='ArrowRight')a.tx+=step;if(e.key==='ArrowUp')a.ty-=step;if(e.key==='ArrowDown')a.ty+=step;if(multiSelection())applyBatch(a);});
  }
});
window.addEventListener('keyup',e=>{if(e.code==='Space'){S.space=false;$('editor').style.cursor='';}});
window.addEventListener('blur',()=>{S.space=false;commitInput();});
new ResizeObserver(()=>{if(S.doc){selection();layoutStack();}}).observe($('editSpace'));
window.addEventListener('beforeunload',e=>{
  if(S.undo.length){e.preventDefault();e.returnValue='';}
});
// Small public surface for reproducible QA and local scripting.
window.STUDIO={get document(){return S.doc;},get state(){return clone(S.state);},
  get selected(){return S.selected;},get paint(){return S.paint;},get time(){return S.t;},
  get source(){return S.source;},get playing(){return S.playing;},loadSvg,loadFile,selectLayer,exportFile,
  setState(value){S.state=validateProjectState(value,S.doc);editing();refresh();},
  selectPaint,get selectedPaints(){return [...S.selectedPaints];},
  scene(){return new XMLSerializer().serializeToString(S.compositeView.svg);},
  selectTime(t){stop();S.atRest=false;setTime(t);},refresh};
(async()=>{
  try{
    const examples=await api('/api/examples');
    examples.forEach(x=>{const o=document.createElement('option');o.value=x.file;o.textContent=x.name;$('examples').append(o);});
    const sample=await api('/api/example/snail.svg');await loadSvg(sample.svg,sample.name);
  }catch(e){$('fileName').textContent='Open an SVG to begin';toast(e.message);status(e.message);}
})();
