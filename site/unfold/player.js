(() => {
 'use strict';
 const el=id=>document.getElementById(id),canvas=el('film'),body=document.body;
 const params=new URLSearchParams(location.search),flag=k=>params.get(k)==='1';
 const embedded=flag('embed'),transparent=flag('alpha');
 body.classList.toggle('embed',embedded);body.classList.toggle('alpha',transparent);
 const fx=A2APaper.make(canvas,{transparent,plain:flag('plain')});
 const D=fx.duration,reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
 const clamp=t=>Math.min(D,Math.max(0,t));
 let t=clamp(Number(params.get('t'))||0),playing=!reduce&&!params.has('t')&&!flag('paused');
 let speed=1,target=null,previous=null,handle=null,drag=null;
 function fit(){
  const ratio=Math.min(devicePixelRatio||1,2,2200/Math.max(innerWidth,innerHeight));
  canvas.width=Math.max(1,Math.round(innerWidth*ratio));canvas.height=Math.max(1,Math.round(innerHeight*ratio));
  draw()
 }
 function draw(){
  fx.render(t);
  if(embedded)return;
  el('time').value=String(Math.round(t*1000));
  el('time').style.setProperty('--done',(t/D*100)+'%');
  el('now').textContent='00:'+String(Math.floor(t)).padStart(2,'0');
  el('target').textContent=t>=4.95&&t<8.9?'合拢':'展开';
  el('toggle').classList.toggle('still',!playing);
  el('toggle').setAttribute('aria-label',playing?'暂停':'播放');
  el('toggle').title=playing?'暂停':'播放';
 }
 function schedule(){
  if(playing&&!document.hidden&&handle===null)handle=requestAnimationFrame(step)
 }
 function step(now){
  handle=null;
  if(!playing||document.hidden)return;
  let dt=previous===null?0:Math.max(0,(now-previous)/1000);previous=now;
  t+=dt*speed;
  if(target!==null&&t>=target){t=target;target=null;playing=false}
  else if(t>=D){if(flag('once')){t=D;playing=false}else{t=t%D}}
  draw();schedule()
 }
 function seek(value,resume=false,until=null){
  target=until;t=clamp(value);playing=resume;previous=null;
  if(handle!==null){cancelAnimationFrame(handle);handle=null}
  draw();schedule()
 }
 function toggle(){seek(!playing&&t>=D?0:t,!playing)}
 function fold(){
  const end=t>=4.95&&t<8.9?D:5;
  if(reduce)seek(end);else seek(end===5&&t>=5?0:t,true,end)
 }
 const show=()=>body.classList.toggle('clean');
 el('hide').onclick=show;el('return').onclick=show;
 el('time').oninput=e=>seek(Number(e.target.value)/1000);
 el('toggle').onclick=toggle;el('replay').onclick=()=>seek(0,true);el('open').onclick=fold;
 el('rate').onclick=()=>{speed=speed===1 ? 0.5 : speed===0.5 ? 0.25 : speed===0.25 ? 1.5 : 1;el('rate').textContent=String(speed)+'×'};
 el('wide').hidden=!document.fullscreenEnabled;
 el('wide').onclick=async()=>{
  try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}
  catch{el('wide').hidden=true}
 };
 canvas.onpointerdown=e=>{
  if(embedded||drag||e.button!==0)return;
  drag={id:e.pointerId,x:e.clientX,t,playing,moved:false};
  canvas.setPointerCapture(e.pointerId);seek(t)
 };
 canvas.onpointermove=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  let dx=e.clientX-drag.x;
  if(Math.abs(dx)>3)drag.moved=true;
  if(drag.moved)seek(drag.t+D*dx/innerWidth)
 };
 canvas.onpointerup=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const d=drag;drag=null;
  if(!d.moved){
   if(body.classList.contains('clean')){show();seek(t,d.playing)}
   else seek(t===D?0:t,!d.playing)
  }
 };
 canvas.onpointercancel=()=>{drag=null};
 addEventListener('keydown',e=>{
  if(embedded||e.ctrlKey||e.metaKey||e.altKey)return;
  if(e.code==='Escape'&&body.classList.contains('clean')){show();return}
  if(e.target.tagName==='BUTTON'&&(e.code==='Space'||e.code==='Enter'))return;
  switch(e.code){
   case 'Space':toggle();break;
   case 'ArrowLeft':seek(t-.1);break;
   case 'ArrowRight':seek(t+.1);break;
   case 'KeyH':show();break;
   case 'KeyR':seek(0,true);break;
   case 'KeyU':fold();break;
   default:return
  }
  e.preventDefault()
 });
 document.addEventListener('visibilitychange',()=>{previous=null;schedule()});
 addEventListener('resize',fit);fit();schedule();
 window.unfoldPlayer={seek,play:()=>seek(t>=D?0:t,true),pause:()=>seek(t),get time(){return t}};
})();
