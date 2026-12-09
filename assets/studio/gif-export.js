'use strict';
// Self-contained GIF89a writer. A bounded LZW dictionary keeps codes at nine
// bits; clear codes reset it before a width change. No network or worker needed.
window.StudioGIF = (() => {
  function palette(frames) {
    const counts = new Uint32Array(32768);
    for (const rgba of frames) for (let i=0;i<rgba.length;i+=4) {
      if(rgba[i+3]<128)continue;
      counts[(rgba[i]>>3)<<10 | (rgba[i+1]>>3)<<5 | rgba[i+2]>>3]++;
    }
    const colors=[];
    for(let key=0;key<counts.length;key++)if(counts[key])
      colors.push({rgb:[(key>>10)*8+4,((key>>5)&31)*8+4,(key&31)*8+4],n:counts[key]});
    function box(values) {
      const lo=[255,255,255],hi=[0,0,0];let total=0;
      for(const c of values){total+=c.n;for(let d=0;d<3;d++){lo[d]=Math.min(lo[d],c.rgb[d]);hi[d]=Math.max(hi[d],c.rgb[d]);}}
      const ranges=hi.map((v,d)=>v-lo[d]),axis=ranges.indexOf(Math.max(...ranges));
      return {values,total,axis,score:Math.max(...ranges)*Math.sqrt(total)};
    }
    let boxes=colors.length?[box(colors)]:[];
    while(boxes.length<255){
      boxes.sort((a,b)=>b.score-a.score);
      const index=boxes.findIndex(b=>b.values.length>1);if(index<0)break;
      const b=boxes.splice(index,1)[0];b.values.sort((a,c)=>a.rgb[b.axis]-c.rgb[b.axis]);
      let count=0,cut=1;
      for(;cut<b.values.length;cut++){count+=b.values[cut-1].n;if(count>=b.total/2)break;}
      cut=Math.min(cut,b.values.length-1);
      boxes.push(box(b.values.slice(0,cut)),box(b.values.slice(cut)));
    }
    const table=[[0,0,0],...boxes.map(b=>{
      const rgb=[0,0,0];for(const c of b.values)for(let d=0;d<3;d++)rgb[d]+=c.rgb[d]*c.n;
      return rgb.map(v=>Math.round(v/b.total));
    })];
    // Exact white and black matter for flat artwork and its fine outlines.
    for(const c of table){if(c.every(v=>v>=248))c.fill(255);if(c.every(v=>v<=4))c.fill(0);}
    const active=table.length;
    while(table.length<256)table.push([0,0,0]);
    const lookup=new Uint8Array(32768);
    for(let key=0;key<32768;key++){
      const rgb=[(key>>10)*8+4,((key>>5)&31)*8+4,(key&31)*8+4];let best=Infinity,id=1;
      for(let j=1;j<active;j++){let distance=0;for(let d=0;d<3;d++)distance+=(rgb[d]-table[j][d])**2;if(distance<best){best=distance;id=j;}}
      lookup[key]=id;
    }
    return {table,lookup};
  }
  function lzw(indices) {
    let dictionary=new Map(),next=258,bits=0,buffer=0;
    const bytes=[];
    function emit(code){buffer|=code<<bits;bits+=9;while(bits>=8){bytes.push(buffer&255);buffer>>>=8;bits-=8;}}
    emit(256);
    let prefix=indices[0];
    for(let i=1;i<indices.length;i++){
      const value=indices[i],key=prefix*256+value,found=dictionary.get(key);
      if(found!==undefined){prefix=found;continue;}
      emit(prefix);dictionary.set(key,next++);prefix=value;
      if(next===500){emit(256);dictionary=new Map();next=258;}
    }
    emit(prefix);emit(257);if(bits)bytes.push(buffer&255);
    return Uint8Array.from(bytes);
  }
  function encode(frames,width,height,fps,onProgress=()=>{}) {
    const samples=[0,.25,.5,.75,1].map(t=>frames[Math.round(t*(frames.length-1))]);
    const {table,lookup}=palette(samples),chunks=[];
    const put=(...values)=>chunks.push(Uint8Array.from(values));
    const word=n=>[n&255,n>>8];
    chunks.push(new TextEncoder().encode('GIF89a'));
    put(...word(width),...word(height),0xf7,0,0);put(...table.flat());
    put(0x21,0xff,11,...new TextEncoder().encode('NETSCAPE2.0'),3,1,0,0,0);
    for(let f=0;f<frames.length;f++){
      const rgba=frames[f],indices=new Uint8Array(width*height);
      for(let i=0,j=0;i<rgba.length;i+=4,j++)indices[j]=rgba[i+3]<128?0:lookup[(rgba[i]>>3)<<10 | (rgba[i+1]>>3)<<5 | rgba[i+2]>>3];
      put(0x21,0xf9,4,9,...word(Math.round(100/fps)),0,0);
      put(0x2c,0,0,0,0,...word(width),...word(height),0,8);
      const data=lzw(indices);
      for(let p=0;p<data.length;p+=255){const block=data.subarray(p,p+255);put(block.length);chunks.push(block);}
      put(0);onProgress((f+1)/frames.length);
    }
    put(0x3b);
    return new Blob(chunks,{type:'image/gif'});
  }
  return {encode};
})();
