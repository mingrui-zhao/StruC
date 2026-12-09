'use strict';
// Selection scope, reversible deletion and editable cubic handles.
$('paintMode').onclick=()=>{commitInput();S.selectionMode='paint';$('motionScope').value='paint';refresh();};
$('layerMode').onclick=()=>{commitInput();S.selectionMode='layer';$('motionScope').value='layer';refresh();};
$('curveMode').onclick=()=>{S.selectionMode='paint';S.curves=!S.curves;refresh();};
$('multiSelect').onclick=()=>{commitInput();S.multi=!S.multi;S.selectionMode='paint';refresh();};
$('allLayers').onclick=()=>{commitInput();S.allLayers=!S.allLayers;buildEditor();buildPaintList();refresh();};
$('clearSelection').onclick=()=>{
  commitInput();S.selectedPaints=[];S.paint=null;S.batch=Geom.neutral();buildEditor();refresh();
};
$('deleteLayer').onclick=()=>{
  if(!S.doc||deleted(S.selected))return;
  const name=selectedLayer().label;
  change(()=>{S.state.deletedLayers||=[];S.state.deletedLayers.push(S.selected);});
  toast(name+' deleted. Undo restores it.');
};
const motionFields={strength:'motionStrength',cycles:'motionCycles',rotation:'motionRotation',squash:'motionSquash',bend:'motionBend'};
function motionTargets(){
  const scope=$('motionScope').value;
  if(scope==='all')return{scope:'paint',ids:S.doc.paints.filter(p=>!deleted(p.layerId)).map(p=>p.id)};
  return scope==='layer'?{scope,ids:deleted(S.selected)?[]:[S.selected]}:{scope,ids:selectedPaints().map(p=>p.id)};
}
function selectedMotions(){
  const targets=motionTargets();
  return targets.ids.map(id=>Geom.matching(motionState(),targets.scope,id));
}
function replaceMotions(targets, replacements){
  const ids=new Set(targets.ids);
  S.state.motions=Geom.entries(motionState()).map(m=>({...m,ids:m.scope===targets.scope?m.ids.filter(id=>!ids.has(id)):[...m.ids]})).filter(m=>m.ids.length);
  S.state.motions.push(...replacements);
  delete S.state.motion;
}
function motionChange(fn){
  const playing=S.playing,time=S.t;
  change(()=>{fn();S.t=time;});
  if(playing)play();
}
function syncMotionControls(){
  if(!S.doc)return;
  const selected=selectedMotions(),present=selected.filter(Boolean),m=present[0],dim=Math.max(S.doc.width,S.doc.height);
  $('motionStrength').max=dim*.1;$('motionBend').max=dim*.04;
  document.querySelector('.motion-controls').classList.toggle('has-motion',!!m);
  document.querySelectorAll('[data-motion]').forEach(b=>b.classList.toggle('active',!!m&&selected.every(x=>x?.kind===b.dataset.motion)));
  if(m)for(const[k,id]of Object.entries(motionFields))if(document.activeElement!==$(id)){
    $(id).max=Math.max(Number($(id).max),...present.map(m=>m[k]));$(id).value=m[k];
  }
  for(const[k,id]of Object.entries(motionFields)){
    const n=Number($(id).value);
    const mixed=present.some(x=>x[k]!==m?.[k]);
    $(id+'Value').textContent=mixed?'Mixed':k==='squash'?Math.round(n*100)+'%':k==='rotation'?n+'°':k==='cycles'?n:fmt(n)+' px';
  }
  $('clearMotion').disabled=!present.length;
  $('timelineStart').textContent='0 s';
  $('timelineEnd').textContent=fmt(animationDuration())+' s';
}
function applyMotion(kind){
  if(!S.doc||deleted(S.selected)||!['shake','dance'].includes(kind))return;
  const targets=motionTargets(),dim=Math.max(S.doc.width,S.doc.height);
  if(!targets.ids.length)return toast('Select a paint operation first.');
  change(()=>{
    replaceMotions(targets,[{kind,...targets,strength:dim*.015,cycles:2,
      rotation:kind==='dance'?7:3,squash:kind==='dance'?.07:0,bend:0}]);
    S.animation.loop=true;$('loop').checked=true;S.t=0;
  });
  syncMotionControls();stop();play();
}
document.querySelectorAll('[data-motion]').forEach(b=>b.onclick=()=>applyMotion(b.dataset.motion));
$('clearMotion').onclick=()=>{motionChange(()=>replaceMotions(motionTargets(),[]));syncMotionControls();};
for(const[k,id]of Object.entries(motionFields)){
  $(id).addEventListener('pointerdown',beginInput);
  $(id).addEventListener('focus',beginInput);
  $(id).addEventListener('input',e=>{
    const targets=motionTargets(),replacements=targets.ids.flatMap(id=>{
      const m=Geom.matching(motionState(),targets.scope,id);
      return m?[{...m,ids:[id],[k]:Number(e.target.value)}]:[];
    });
    if(!replacements.length)return;
    beginInput();replaceMotions(targets,replacements);
    syncMotionControls();renderViews();
    if(!S.playing)play();
  });
  $(id).addEventListener('change',commitInput);$(id).addEventListener('blur',commitInput);
}
$('motionScope').onchange=()=>{
  commitInput();syncMotionControls();
};
document.addEventListener('studio-update',syncMotionControls);
document.addEventListener('studio-load',()=>{syncMotionControls();$('paletteSelect').value='';});

// Quick palettes. The source's near-identical model RGB values are grouped
// before assignment so one material does not accidentally receive many hues.
let palettes=[];
async function loadPalettes(){
  palettes=await api('/palettes.json');
  palettes.forEach(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=p.name;o.title=p.provenance||'';$('paletteSelect').append(o);});
}
function usePalette(id){
  if(!S.doc)return;
  const palette=palettes.find(p=>p.id===id),keep=$('preserveNeutrals').checked;
  const swatches=new Map();
  const wasPlaying=S.playing,previousTime=S.t;
  change(()=>{
    for(const p of S.doc.paints){
      if(!p.editableColor||deleted(p.layerId))continue;
      S.state.paints[p.id]||={};
      if(!palette){delete S.state.paints[p.id].color;continue;}
      const rgb=p.rgb,max=Math.max(...rgb),min=Math.min(...rgb);
      if(keep&&(max<65||min>228||(max-min<13&&(max<100||min>190)))){delete S.state.paints[p.id].color;continue;}
      const key=rgb.map(x=>Math.round(x/24)).join(',');
      if(!swatches.has(key))swatches.set(key,palette.colors[swatches.size%palette.colors.length]);
      S.state.paints[p.id].color=swatches.get(key);
    }
    S.t=previousTime;
  });
  $('paletteSelect').value=id;
  status(palette?palette.name+' applied. Undo restores the previous colors.':'Original SVG colors restored.');
  if(wasPlaying)play();
}
$('paletteSelect').onchange=e=>usePalette(e.target.value);
$('paletteNext').onclick=()=>{
  const i=palettes.findIndex(p=>p.id===$('paletteSelect').value);
  if(palettes.length)usePalette(palettes[(i+1)%palettes.length].id);
};
$('preserveNeutrals').onchange=()=>{if($('paletteSelect').value)usePalette($('paletteSelect').value);};
loadPalettes().catch(e=>toast(e.message));

// Curated, self-contained collection; no remote calls or result identifiers.
async function loadResult(key){
  const item=window.COLLECTION.find(x=>x.key===key);if(!item)return;
  await loadSvg(item.svg,item.name);$('examples').value=key+'.svg';
}
function openLibrary(){document.getElementById('collection').scrollIntoView({behavior:'smooth',block:'nearest'});}
const collection=document.getElementById('collection');
for(const item of window.COLLECTION){
  const button=document.createElement('button');button.className='collection-card';button.dataset.key=item.key;
  const image=document.createElement('img');image.src=item.thumbnail;image.alt='';image.loading='lazy';
  const label=document.createElement('span');label.textContent=item.name;button.append(image,label);
  button.onclick=()=>loadResult(item.key);collection.append(button);
}
document.addEventListener('studio-load',()=>{
  collection.querySelectorAll('button').forEach(b=>b.classList.toggle('chosen',b.dataset.key===S.doc.id));
});
$('libraryButton').onclick=openLibrary;
Object.assign(window.STUDIO,{
  getSelectionMode:()=>S.selectionMode,
  setSelectionMode(mode){S.selectionMode=mode==='layer'?'layer':'paint';refresh();},
  showCurveHandles(on=true){S.curves=on;S.selectionMode='paint';refresh();},
  applyMotion,usePalette,loadResult,openLibrary,
  selectedMotions:()=>clone(selectedMotions()),
  animationSettings:()=>clone(S.animation),
});

// Keep user-started playback active across scrolling and tab switches.
// Browsers throttle offscreen RAF naturally; only explicit controls stop it.
const sendHeight=()=>window.parent.postMessage({type:'studio-height',height:document.body.scrollHeight},'*');
new ResizeObserver(sendHeight).observe(document.body);window.addEventListener('load',sendHeight);
