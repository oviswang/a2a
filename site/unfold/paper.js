/* A2A.FUN — paper study. Coordinates follow the 1536 × 1102 artboard.
   All paper is drawn from 3D points. The source photograph is not sampled. */
(function(global){
'use strict';
const PI=Math.PI, TAU=2*PI, {sin,cos,pow,min,max,abs}=Math, rad=d=>d*PI/180;
const clamp=(a,l=0,h=1)=>max(l,min(h,a)), lerp=(a,b,f)=>a+(b-a)*f;
function smooth(a,b,t){let f=clamp((t-a)/(b-a));return f*f*(3-2*f)}
const add=(p,q)=>[p[0]+q[0],p[1]+q[1],p[2]+q[2]], sub=(p,q)=>[p[0]-q[0],p[1]-q[1],p[2]-q[2]];
const mul=(p,g)=>[p[0]*g,p[1]*g,p[2]*g], dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(p,q)=>[p[1]*q[2]-p[2]*q[1],p[2]*q[0]-p[0]*q[2],p[0]*q[1]-p[1]*q[0]];
const unit=v=>mul(v,1/(Math.hypot(...v)||1));
const mix=(p,q,g)=>add(p,mul(sub(q,p),g));
const vx=[1,0,0],vy=[0,1,0],vz=[0,0,1];
function spin(v,axis,a){let c=cos(a),s=sin(a);return add(add(mul(v,c),mul(cross(axis,v),s)),mul(axis,(1-c)*dot(axis,v)))}
function fold(a,b,alpha){const ax=unit(sub(b,a));return p=>add(a,spin(sub(p,a),ax,alpha))}
function path(c,pts){c.beginPath();for(let i=0;i<pts.length;i++){let p=pts[i];if(i)c.lineTo(p[0],p[1]);else c.moveTo(p[0],p[1])} c.closePath()}
const pt=(x,y,z=0)=>[x,y,z], mid=(a,b)=>mix(a,b,.5);
function swatch(c,a,b,stops){let g=c.createLinearGradient(a[0],a[1],b[0],b[1]);for(let [x,col] of stops)g.addColorStop(x,col);return g}
function glow(c,x,y,rx,ry,rgb,alpha){if(alpha<.001)return;c.save();c.translate(x,y);c.scale(rx,ry);const f=c.createRadialGradient(0,0,0,0,0,1);for(let [t,g] of [[0,1],[.32,.62],[.72,.12],[1,0]])f.addColorStop(t,'rgba('+rgb+','+alpha*g+')');c.fillStyle=f;c.fillRect(-1,-1,2,2);c.restore()}
function rgba(color,alpha){return 'rgba('+color+','+alpha+')'}
function polygon(c,pts,fill,edge,w){path(c,pts);c.fillStyle=fill;c.fill();if(edge){c.strokeStyle=edge;c.lineWidth=w;c.stroke()}}
function stroke(c,a,b,color,w){c.beginPath();c.moveTo(a[0],a[1]);c.lineTo(b[0],b[1]);c.lineWidth=w;c.strokeStyle=color;c.stroke()}
function random(seed){return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}}
const duration=10;
function state(t){
 t=clamp(t,0,duration);
 let u=smooth(1.10,4.80,t)-smooth(5.32,8.48,t);
 let e=smooth(.58,3.55,t)-smooth(6,8.91,t);
 let arc=sin(PI*u),phase=t<5?1:-1;
 return {t,u,e,arc,phase,angle:rad(-15+2*sin(t*1.3)),pop:sin(PI*e),sweep:(t-.14)/1.87,finish:smooth(8.05,8.9,t)};
}
/* Build a ribbon from successive cross-sections. A section is an edge shared
   by two panels. Each panel inherits all rotations on the path to its root. */
function rig(s){
 const {t,u,e,phase,arc,angle}=s,faces=[];
 function drive(start,end){return smooth(start,end,t)-smooth(9.85-end,9.85-start,t)}
 function hinge(start,end){return drive(start,end)*PI}
 function build(name,rows,angles,root,pose){
  let fs=[];
  for(let j=0;j<rows.length-1;j++){
   const chain=p=>{
    for(let k=j;k>root;k--)p=fold(...rows[k],angles[k]||0)(p);
    for(let k=j;k<root;k++)p=fold(...rows[k+1],angles[k+1]||0)(p);
    return pose(p)
   };
   let [a,b]=rows[j],[d,c]=rows[j+1];
   let v=[a,b,c,d].map(chain);
   if(name==='R'&&j===3){
    const tab=fold(rows[4][0],rows[4][1],-angles[4]);
    fs.push({id:'Rtab',name:'R',j:3,v:[d,c,tab([643,700,0]),tab([538,700,0])].map(chain)});
   }
   fs.push({id:name+j,v,j,name});
  }
  faces.push(...fs);
 }
 // The two A's open from the bridge toward the peak. Their crease axes
 // follow the 21.7 degree slope of the legs.
 for(let i of [0,1]){
  let side=i?1:-1,q=drive(i?1.35:.96,i?4.64:4.32),wave=sin(q*PI);
  const rows=[
   [[194,793,0],[299,793,0]],[[289,553,0],[394,553,0]],
   [[384,315,0],[489,315,0]],[[442,459,0],[547,459,0]],
   [[534.5,692,0],[601,594,0]],[[287,692,0],[376,594,0]]
  ];
  const a=hinge(i?1.65:1.4,i?4.19:3.94),b=hinge(i?1.21:.91,i?3.85:3.36);
  const rot=[0,rad(16*wave),a,rad(-14*wave),b];
  let rest=[436.5,315,0],end=[768+side*55,554+side*153,0];
  let center=mix([i?1536-rest[0]:rest[0],315,0],end,q);
  center[0]+=side*125*wave; center[1]+=side*56*wave; center[2]=58*wave;
  let pitch=rad((i?9:-6)*q+side*phase*14*wave),roll=(i?angle-rad(68.32):angle+rad(68.32))*q;
  let pose=p=>{
   let v=sub(p,rest); if(i)v[0]*=-1;
   v=spin(v,vz,roll);
   v=spin(v,vy,rad(side*23*wave));
   v=spin(v,vx,pitch);
   return add(center,v)
  };
  build(i?'R':'L',rows,rot,0,pose);
 }
 // The 2 is three overlapping paper pieces: arch, bias and baseline.
 // The two corner tabs turn on 45° creases.
 let h=drive(1.54,4.45), k=sin(PI*h);
 function align(p,from,to,r,tilt,turn,v,off){
  let loc=spin(spin(spin(sub(p,from),vx,tilt),vy,turn),vz,r);
  return add(add(mix(from,to,v),off),loc)
 }
 let cen=[768,554,0], pos=(x,y=0)=>add(cen,spin([x,y,0],vz,angle));
 const arch=[[[605,480,0],[697,480,0]],[[605,409,0],[697,315,0]],[[929,407,0],[837,315,0]],[[929,510,0],[837,588,0]]];
 build('H',arch,[0,-hinge(1.5,3.69),hinge(1.8,4.12)],1,
  p=>align(p,[747,362,0],pos(-411),angle*h,rad(-18*k),rad(12*k),h,[0,-145*k,78*k]));
 let m=drive(1.53,4.21),km=sin(m*PI);
 let diag=[[[606,793,0],[606,666,0]],[[755,664,0],[752,539,0]],[[929,510,0],[929,410,0]]];
 build('D',diag,[0,rad(-42*km)],0,p=>align(p,[768,590,0],pos(119),m*(angle+rad(40.9)),rad(30*km),rad(-28*km),m,[0,0,165*km]));
 let g=drive(1.18,4.39),kg=sin(g*PI);
 const base=[[[606,793,0],[701,700,0]],[[797,793,0],[797,700,0]],[[918,793,0],[997,700,0]]];
 build('B',base,[0,rad(-40*kg)],0,p=>align(p,[811,746,0],pos(505),angle*g,rad(2*g+18*kg),rad(15*kg),g,[0,155*kg,0]));
 return faces
}
const shades={L0:217,L1:198,L2:244,L3:238,L4:237,R0:213,R1:194,R2:246,Rtab:239,R3:245,R4:226,H0:199,H1:238,H2:231,D0:239,D1:235,B0:212,B1:232};
const lightRGB='203,255,107';
function project(s){
 let f=rig(s),{u,e,arc,t,phase}=s;
 let yaw=rad(-18*arc*phase+3*sin(t*1.4)*e),tilt=rad(-13*arc+2*u);
 let center=[768,554,0];
 let cam=p=>spin(spin(sub(p,center),vy,yaw),vx,tilt);
 let view=p=>{let k=2850/(2850-p[2]);return [p[0]*k,p[1]*k,p[2]]};
 let maxX=0,maxY=0;
 for(let face of f){
  let camV=face.v.map(cam);
  let normal=unit(cross(sub(camV[1],camV[0]),sub(camV[3],camV[0])));
  
  face.n=normal;
  face.p=camV.map(view);
  face.z=camV.reduce((r,p)=>r+p[2],0)/4;
  for(let [x,y] of face.p){maxX=max(maxX,abs(x));maxY=max(maxY,abs(y))}
 }
 let scale=min(1-.23*arc-.116*u,650/maxX,358/maxY);
 for(let face of f){
  face.p=face.p.map(v=>[v[0]*scale,v[1]*scale-22*e,v[2]]);
 }
 // Keep front/back order stable where two faces share a fold.
 // The bridge lifts over the leg, and the two tabs clear before they pass behind it.
 const stack=['B1','B0','H0','H1','D1','D0','H2','L1','L0','L2','L3','L4','R1','R0','Rtab','R2','R3','R4'];
 if(u<.27)stack.splice(stack.indexOf('Rtab'),0,stack.pop());
 return f.sort((a,b)=>stack.indexOf(a.id)-stack.indexOf(b.id));
}
function paper(c,f,s){
 let {id,p,n}=f,[a,b,d,h]=p, {u,e,t,phase}=s;
 const left=mid(a,h),right=mid(b,d),lo=mid(a,b),hi=mid(d,h);
 // Local paper side, independent of the viewer.
 let sign=(f.name==='R'||f.name==='D'?1:-1);
 if(f.name==='B')sign=1;
 if(f.name==='H')sign=1;
 if(f.name==='L'||f.name==='R')sign*=(f.j===4?1:f.j>=2?-1:1);
 if(f.name==='H'&&f.j!==1)sign=-1;
 // Backfaces are hand-inked chartreuse.
 let back=n[2]*sign<0;
 
 if(id==='Rtab')back=false;
 let nn=n[2]<0?mul(n,-1):n;
 let tone=shades[id]||222;
 let lit=tone-55*(1-abs(n[2]))-74*nn[0]-56*nn[1];
 let drift=sin(t*1.7+f.j*1.45)*s.e;
 
 const dist=x=>max(0,min(255,Math.round(x)));
 let paint=v=>{
  let L=clamp(lit+v+drift*13,48,255);
  return back?'rgb('+dist((L-15)*.885)+','+dist(L*1.106)+','+dist((L-60)*.46)+')':
  'rgb('+dist(L-1)+','+dist(L)+','+dist(L+1)+')'
 };
 if(id==='B1')lit-=13*(1-u);
 let darkA={L1:50,R1:68,L0:3,R0:0,L2:0,R2:0,L3:5,R3:3,L4:61,R4:76,B0:85,H0:6,H1:4,H2:0,D1:0}[id]||0;
 let darkB={L1:70,R1:80,L3:31,R3:20,L4:7,R4:52,H0:18,H2:54,D1:34,B1:22}[id]||0;
 let w=1-smooth(0,.6,u);
 if(id==='Rtab')lit+=6;
 let grad=swatch(c,lo,hi,[[0,paint((['D1','B1'].includes(id)?-8:12)-darkA*w)],[.09,paint(4-darkA*w*.33)],[.42,paint(0)],[.8,paint(-7-darkB*w*.19)],[1,paint(-17-darkB*w)]]);
 c.save();
 c.lineJoin='round';
 polygon(c,p,grad,paint(-6),.86);
 path(c,p);c.clip();
 let corner=swatch(c,left,right,[[0,'#ffffff38'],[.22,'#ffffff00'],[.84,'#0d162009'],[1,'#00000026']]);
 c.fillStyle=corner;c.fill();
 // Shallow diagonal facets and a light-catching rolled rim.
 let q=mix(b,d,.56+.13*sin(f.j+id.charCodeAt(0)));
 polygon(c,[a,q,d,h],swatch(c,a,d,[[0,'#ffffff06'],[.5,'#ffffff24'],[1,'#34353919']]));
 polygon(c,[a,mix(a,h,.62),q],swatch(c,a,q,[[0,'#ffffff05'],[1,'#21271b12']]));
 let shade=(pts,color)=>polygon(c,pts,color);
 if(w>0){
  c.globalAlpha=w;
  if(id==='L1'||id==='R1')shade([h,d,mix(d,b,.82)],swatch(c,h,d,[[0,'#00000009'],[1,'#11131980']]));
  if(id==='R0'||id==='L0'){
   let r=mix(b,d,.44),q=mix(a,d,.34);
   shade([q,r,b],swatch(c,b,r,[[0,'#16181912'],[1,'#15171962']]))
  }
  if(id==='L0'||id==='R0')shade([b,mix(b,d,.45),mix(a,b,.65)],swatch(c,b,d,[[0,'#20221f24'],[1,'#1014126b']]));
  if(id==='D1')shade([h,d,mix(h,a,.58)],swatch(c,a,d,[[0,'#ffffff11'],[1,'#0d111437']]));
  if(id==='H0')shade([a,b,d,h],swatch(c,a,h,[[0,'#00000000'],[.73,'#00000040'],[1,'#0000009a']]));
  if(id==='Rtab')shade([a,b,d,h],swatch(c,lo,hi,[[0,'#888a8925'],[1,'#ffffffeb']]));
  if(id==='H1')shade([h,d,mix(h,a,.2)],'#0002');
  c.globalAlpha=1;
 }
 if(back){
   let gl=swatch(c,lo,hi,[[0,'#b0fe3500'],[.44,'#d8ff8b36'],[1,'#b7fa3b00']]);c.fillStyle=gl;c.fill();
 }
 const hlight=swatch(c,a,d,[[0,'#ffffffed'],[.2,'#ffffff44'],[.55,'#ffffff11'],[.99,'#ffffffd9']]);
 path(c,p);c.strokeStyle=hlight;c.lineWidth=1.65;c.stroke();
 stroke(c,a,b,'#fff5',.84);stroke(c,h,d,'#19191415',.65);
 // Studio softbox reflected in the folds
 let x=-1100+2200*((t<5?t-.18:t-8.07)/1.72);
 let flash=swatch(c,[x-135,0],[x+135,-102],[[0,'#ffffff00'],[.4,'#fffffc3d'],[.6,'#ffffff60'],[1,'#ffffff00']]);
 path(c,p);c.fillStyle=flash;c.fill();
 c.restore()
}
function highlights(c,faces,s,opts){
 let {u,e,t,arc}=s;
 if(!opts.transparent){
  let x=-740+1480*(t<5?t-.08:t-8.19)/1.72;
  let g=max(0,1-Math.pow(x/780,8));
  let h=1-e;
  if(g*h>.01){
   c.save();c.globalCompositeOperation='lighter';
   let y=-239;
   for(let [a,b] of [[-384,-279],[-71,69],[279,384]]){
    let X=clamp(x,a,b),bri=(1-smooth(0,138,abs(x-X)))*h;
    glow(c,X,y,93,23,'247,255,253',bri*.30);
    glow(c,X,y,150,2.8,'253,255,251',bri*.62);
    glow(c,X,y,13,12,'255,255,250',bri*.59);
   }
   c.restore()
  }
 }
 if(!opts.transparent && arc>.05){
  c.save();c.globalCompositeOperation='lighter';
  for(let f of faces){
   if(!['L2','R3','H0'].includes(f.id))continue;
   let p=f.p[0];
   glow(c,p[0],p[1],102,82,lightRGB,.17*arc);
   glow(c,p[0],p[1],42,2.1,lightRGB,.53*arc)
  }
  c.restore()
 }
}
/* The printed wordmark is a small set of geometric paths. No fonts needed. */
function brand(c,x,y,h,ink){
 c.save();c.translate(x,y);c.scale(h/50,h/50);c.translate(-149,-25);c.fillStyle=ink;
 const poly=(x,pts)=>polygon(c,pts.map(q=>[q[0]+x,q[1]]),ink);
 function A(x){
  poly(x,[[0,50],[18,0],[33,0],[51,50],[37.5,50],[25.3,13],[13.2,50]]);
  poly(x,[[10,40],[14,30],[37,30],[41,40]])
 }
 A(0);A(103);
 poly(55,[[0,17],[0,10],[9,0],[34,0],[43,9],[43,22],[18,39],[43,39],[43,50],[0,50],[0,36],[30,16],[30,11],[13,11],[13,17]]);
 c.fillRect(158,38,12,12);
 poly(178,[[0,0],[36,0],[36,11],[13,11],[13,21],[33,21],[33,32],[13,32],[13,50],[0,50]]);
 poly(219,[[0,0],[13,0],[13,35],[17,39],[28,39],[32,35],[32,0],[45,0],[45,39],[34,50],[11,50],[0,39]]);
 poly(271,[[0,0],[13,0],[33,29],[33,0],[45,0],[45,50],[32,50],[12,21],[12,50],[0,50]]);
 c.restore()
}
function lettering(c,s){
 const {t,u}=s;
 let a=smooth(4.03,4.46,t)-smooth(5.52,5.84,t);
 if(a>0){
  c.save();c.globalAlpha=a;
  c.translate(0,-22);c.rotate(s.angle);
  c.beginPath();c.rect(-40,-36,320*a,72);c.clip();
  brand(c,103,0,41,'#101412');
  c.restore()
 }
}
// Short histories of the actual corner trajectories in camera space.
function tracers(c,s){
 if(s.arc<.005)return;
 let tracks=['L2','R2','H0','D0','B1'].map(()=>[]);
 for(let i=0;i<12;i++){
  const set=project(state(s.t-i*.021));
  for(let [j,id] of ['L2','R2','H0','D0','B1'].entries()){
   let tile=set.find(o=>o.id===id);tracks[j].push(tile.p[[1,0,0,0,2][j]]);
  }
 }
 c.save();c.globalCompositeOperation='lighter';
 for(let [j,p] of tracks.entries()){
  let tint=j<3?lightRGB:'200,211,216';
  const w=s.arc*min(1,Math.hypot(...sub(p[0],p[11]))/130);
  for(let i=1;i<p.length;i++){
   let a=w*(1-i/p.length);
   stroke(c,p[i-1],p[i],rgba(tint,a*.063),6*a);
   stroke(c,p[i-1],p[i],rgba(tint,a*.52),.6+a*.61);
  }
  for(let i=0;i<14;i++){
   let [x,y]=p[1+i%10],n=1+i%10;
   c.fillStyle=rgba(tint,w*(.4+.23*sin(j+i)));
   c.beginPath();c.arc(x+sin(i*8.2)*n*2,y+cos(i*93)*n*3,.57+i%4*.27,0,TAU);c.fill();
  }
 }
 c.restore()
}
function make(canvas,opts={}){
 let c=canvas.getContext('2d',{alpha:true}),seed=random(98),rays=Array.from({length:138},()=>[seed(),seed(),seed(),seed()]);
 let floor=document.createElement('canvas');floor.width=800;floor.height=100;
 let ctx=floor.getContext('2d');
 // Fine stock texture, generated once. No photo inputs.
 let grain=document.createElement('canvas');grain.width=grain.height=210;
 let gc=grain.getContext('2d'),data=gc.createImageData(210,210);
 for(let i=0;i<data.data.length;i+=4){data.data[i]=data.data[i+1]=data.data[i+2]=seed()>.5?0:255;data.data[i+3]=12*seed()}
 gc.putImageData(data,0,0);let stock=c.createPattern(grain,'repeat');
 function render(t){
  const s=state(t),{e,arc,u}=s,f=project(s);
  let W=canvas.width,H=canvas.height,k=min(W/(W<H?1360:1610),H/905);
  let cy=H/2-k*16,base=239;
  c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,W,H);
  if(!opts.transparent){
   c.fillStyle='#090b0b';c.fillRect(0,0,W,H)
  }
  c.setTransform(k,0,0,k,W/2,cy);
  if(!opts.transparent){
   glow(c,0,-40,1050,780,'86,93,92',.25);
   glow(c,0,243,940,224,'111,123,116',.19);
   glow(c,370*sin(t*.9),-58,590,550,'100,117,134',.087*e);
   glow(c,0,-24,814,429,'164,232,63',.082*u);
   if(!opts.plain){
    c.save();c.globalCompositeOperation='lighter';
    for(let [x,y,z,w] of rays){
     let X=((x*2100+115*e*z+43*sin(z*PI+t*TAU/10)+2100)%2100)-1050,Y=(y-.5)*1010-60*e*z+42*cos(t*TAU/10+w*TAU);
     c.fillStyle=rgba(z>.76?lightRGB:'241,247,244',(.05+z*.24)*(.32+.68*e)*(.64+.36*sin(TAU*(t/5+w))));
     c.beginPath();c.arc(X,Y,.34+z*.99,0,TAU);c.fill()
    }
    c.restore()
   }
   if(e<.98){
    c.save();c.globalAlpha=(1-e)*.58;
    ctx.setTransform(.56,0,0,-.56,400,base*.56+4);
    ctx.clearRect(-850,-600,1700,1900);
    for(let r of f)polygon(ctx,r.p,'#b5b8b4');
    ctx.globalCompositeOperation='destination-in';let fade=swatch(ctx,[0,239],[0,75],[[0,'#000b'],[1,'#0000']]);
    ctx.fillStyle=fade;ctx.fillRect(-780,-600,1560,1660);
    ctx.globalCompositeOperation='source-over';
    c.filter='blur('+max(1,7*k)+'px)';c.drawImage(floor,-714,base,1428,180);c.restore()
   }
   glow(c,0,252,740,43,'0,0,0',.75-.58*e);
   for(let [x,r] of [[-521,110],[525,110],[3,270]])glow(c,x,242,r,10,'0,0,0',.96*(1-e));
  }
  if(!opts.plain&&!opts.transparent)tracers(c,s);
  for(let face of f)paper(c,face,s);
  if(!opts.transparent&&e<.06) {
   c.save();c.globalAlpha=1-e/.06;
   for(let [x,r] of [[-521,110],[525,110],[-3,274]])glow(c,x,240.2,r,2.9,'0,0,0',.85);
   c.restore()
  }
  highlights(c,f,s,opts);
  if(!opts.plain) lettering(c,s);

  if(!opts.transparent){c.save();c.globalAlpha=.45;c.fillStyle=stock;c.fillRect(-W/k,-H/k,2*W/k,2*H/k);c.restore()}
  c.setTransform(1,0,0,1,0,0)
 }
 return {render,duration}
}
global.A2APaper={make,duration,state,project,brand};
})(window);
