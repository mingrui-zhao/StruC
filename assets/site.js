'use strict';
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
let paused=reduced;
const animationButtons=[...document.querySelectorAll('[data-toggle-animations]')];
const animated=[...document.querySelectorAll('img[data-animation]')];
const visible=new Set();
function showAnimation(image){const wanted=!paused&&visible.has(image)?image.dataset.animation:image.dataset.poster;if(image.getAttribute('src')!==wanted)image.src=wanted;}
function updateToggle(){animationButtons.forEach(button=>{button.textContent=paused?'Play animations':'Pause animations';button.setAttribute('aria-pressed',String(paused));});animated.forEach(showAnimation);}
animationButtons.forEach(button=>button.addEventListener('click',()=>{paused=!paused;updateToggle();}));
const observer=new IntersectionObserver(entries=>{for(const e of entries){if(e.isIntersecting)visible.add(e.target);else visible.delete(e.target);showAnimation(e.target);}},{rootMargin:'100px'});
animated.forEach(x=>observer.observe(x));updateToggle();
// Keep one narrated video playing at a time.
// The muted overview loops like a GIF and is left out of this.
const narrated=[...document.querySelectorAll('video:not([data-loop])')];
const loops=[...document.querySelectorAll('video[data-loop]')];
narrated.forEach(v=>v.addEventListener('play',()=>narrated.forEach(other=>{if(other!==v)other.pause();})));
narrated.forEach(v=>v.addEventListener('ended',()=>v.load()));
loops.forEach(v=>{v.muted=true;if(reduced){v.removeAttribute('autoplay');v.controls=true;v.pause();}});
const studio=document.getElementById('studio');
window.addEventListener('message',event=>{if(event.source===studio.contentWindow&&event.data?.type==='studio-height'){const h=Number(event.data.height);if(Number.isFinite(h)&&h>=400&&h<=3500&&Math.abs(studio.height-h)>2)studio.height=Math.ceil(h)+2;}});
document.addEventListener('visibilitychange',()=>{if(document.hidden){document.querySelectorAll('video').forEach(v=>v.pause());animated.forEach(x=>x.src=x.dataset.poster);}else{animated.forEach(showAnimation);if(!reduced)loops.forEach(v=>v.play().catch(()=>{}));}});
document.querySelectorAll('[data-copy-bibtex]').forEach(b=>b.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(document.getElementById('bibtexCode').textContent);b.textContent='Copied';}catch{b.textContent='Select and copy';}setTimeout(()=>b.textContent='Copy',1800);}));
