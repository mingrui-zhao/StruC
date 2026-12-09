'use strict';
const Geom = {
  neutral:()=>({tx:0,ty:0,sx:1,sy:1,angle:0}),
  mul:(a,b)=>[a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]],
  inverse:a=>{const d=a[0]*a[3]-a[1]*a[2];return[a[3]/d,-a[1]/d,-a[2]/d,a[0]/d,(a[2]*a[5]-a[3]*a[4])/d,(a[1]*a[4]-a[0]*a[5])/d];},
  point:(m,x,y)=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]],
  matrix:m=>'matrix('+m.join(' ')+')',
  pose:(center,a)=>{const[cx,cy]=center,r=a.angle*Math.PI/180,c=Math.cos(r),s=Math.sin(r);return[c*a.sx,s*a.sx,-s*a.sy,c*a.sy,cx+a.tx-c*a.sx*cx+s*a.sy*cy,cy+a.ty-s*a.sx*cx-c*a.sy*cy];},
  interpolate:(base,t)=>Object.fromEntries(Object.entries(base).map(([k,v])=>[k,k==='sx'||k==='sy'?1+(v-1)*t:v*t])),
  phase:id=>{let n=2166136261;for(const c of id)n=Math.imul(n^c.charCodeAt(0),16777619)>>>0;return(n%1000)/1000*2*Math.PI;},
  entries:m=>Array.isArray(m)?m:m?[m]:[],
  matching:(m,scope,id)=>Geom.entries(m).findLast(m=>m.kind!=='none'&&m.scope===scope&&m.ids.includes(id)),
  active:(m,scope,id)=>!!Geom.matching(m,scope,id),
  posed:(base,m,scope,id,seconds,duration)=>{
    const a={...base};m=Geom.matching(m,scope,id);if(seconds===null||!m)return a;
    const p=2*Math.PI*m.cycles*seconds/duration+Geom.phase(id),amp=m.strength,rot=m.rotation,q=m.squash;
    if(m.kind==='shake'){a.tx+=amp*Math.sin(p);a.ty+=amp*.3*Math.sin(2*p);a.angle+=rot*.35*Math.sin(p);}
    else if(m.kind==='dance'){a.tx+=amp*.5*Math.sin(p);a.ty+=amp*Math.sin(p+Math.PI/3);a.angle+=rot*Math.sin(p);a.sx*=1+q*Math.sin(2*p);a.sy*=1-q*.7*Math.sin(2*p);}
    else if(m.kind==='vibrate'){a.tx+=amp*.18*Math.sin(p);a.ty+=amp*.18*Math.sin(2*p);a.angle+=rot*.15*Math.sin(p);}
    return a;
  },
  curveText:commands=>commands.map(c=>c[0]+(c.length>1?' '+c.slice(1).join(' '):'')).join(' '),
  curve: (p,v,t,m,seconds,duration)=>{
    let c=v.curve&&t>0?p.curve.map((a,i)=>[a[0],...a.slice(1).map((x,j)=>x*(1-t)+v.curve[i][j+1]*t)]):null;
    const motions=[Geom.matching(m,'layer',p.layerId),Geom.matching(m,'paint',p.id)].filter(m=>m?.bend);
    if(seconds===null||!p.curve||!motions.length)return c;
    c=c||p.curve.map(a=>[...a]);
    for(const m of motions){
      const phase=2*Math.PI*m.cycles*seconds/duration+Geom.phase(p.id),inv=Geom.inverse(p.nativeMatrix);
      c.forEach((cmd,i)=>{if(cmd[0]!=='C')return;for(const j of [1,3]){
        const q=phase+i*.73+j*.39,dx=m.bend*Math.sin(q),dy=m.bend*.75*Math.sin(q+1.1);
        cmd[j]+=inv[0]*dx+inv[2]*dy;cmd[j+1]+=inv[1]*dx+inv[3]*dy;
      }});
    }return c;
  },
  movedCurve:(commands,index,offset,dx,dy)=>{
    const out=commands.map(c=>[...c]),c=commands[index],anchor=c[0]==='M'||offset===5;
    const edits=new Set([index+':'+offset]);
    if(anchor){
      const x=c[offset],y=c[offset+1],same=(a,b)=>Math.abs(a-x)<1e-10&&Math.abs(b-y)<1e-10;
      let previous=null;
      commands.forEach((cmd,i)=>{
        if(cmd[0]==='M'){previous=[cmd[1],cmd[2]];if(same(...previous))edits.add(i+':1');}
        else if(cmd[0]==='C'){
          if(previous&&same(...previous))edits.add(i+':1');
          if(same(cmd[5],cmd[6])){edits.add(i+':5');edits.add(i+':3');}
          previous=[cmd[5],cmd[6]];
        }else previous=null;
      });
    }
    edits.forEach(key=>{const[i,j]=key.split(':').map(Number);out[i][j]+=dx;out[i][j+1]+=dy;});
    return out;
  },
};
