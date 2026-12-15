'use strict';
const wallpaperFX=(()=>{
 const root=document.documentElement, $=id=>document.getElementById(id)
 const mode=$('fxMode')||{value:'1'},status=$('fxStatus')||{textContent:''},guard=$('fxGuard')||{checked:true},canvas=$('fxCanvas'),ctx=canvas.getContext('2d')
 const systems=['太空','天宫','山河','森林','雪景','海底','风景']
 const rates=[0,10,18,30], widths=[0,900,1360,1774]
 let level=0,hidden=document.hidden,hot=false,calm=0,scene='',meta=null,skin=null,last=0,t=0,timer,raf,alpha=1
 const {sin,cos,PI,abs}=Math
 const rnd=Array.from({length:200},()=>Array.from({length:6},()=>Math.random()))
 const glowCache=new Map()
 function glow(x,y,r,color,a){
   let sp=glowCache.get(color)
   if(!sp){
     sp=document.createElement('canvas');sp.width=sp.height=80
     const g=sp.getContext('2d'),fill=g.createRadialGradient(40,40,0,40,40,40)
     fill.addColorStop(0,color);fill.addColorStop(.2,color+'96');fill.addColorStop(1,color+'00')
     g.fillStyle=fill;g.fillRect(0,0,80,80);glowCache.set(color,sp)
   }
   ctx.globalAlpha=a*alpha;ctx.drawImage(sp,x-r,y-r,r*2,r*2)
 }
 function oval(x,y,r,h,col,a=1,rot=0){
   ctx.globalAlpha=a*alpha;ctx.fillStyle=col;ctx.beginPath();ctx.ellipse(x,y,r,h,rot,0,2*PI);ctx.fill()
 }
 function line(x,y,x2,y2,col,a,width=1){
   ctx.globalAlpha=alpha*a;ctx.strokeStyle=col;ctx.lineWidth=width;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x2,y2);ctx.stroke()
 }
 function mist(y,color){
   ctx.save();ctx.scale(1,.18)
   for(let i=0;i<level*5+5;i++){
     const [a,b,d]=rnd[i];glow((a*2600+t*(9+12*b))%2600-400,(y+110*b+sin(t*.3+i)*30)/.18,220+d*195,color,.22)
   }
   ctx.restore()
 }
 function birds(crane){
   for(let i=0;i<3+level;i++){
     const x=t*41%2500-420+abs(i-2)*58,y=220+i*25+24*sin(t*.6+i)
     const w=crane?23:14,h=sin(t*(crane?3.5:6)+i)*w*.67
     const col=crane?'#fff8da':'#182639'
     oval(x,y,w*.45,2.6,col,.98)
     if(crane){line(x,y,x+w,y-6,col,.95,3);line(x+w,y-6,x+w*1.4,y-4,'#f3a152',1,2);line(x,y,x-w,y+2,'#45323e',1,2)}
     for(let side of [-1,1]){
       const wx=x+side*w*.49
       line(x,y,wx,y-h*.82,col,.98,crane?6:3)
       line(wx,y-h*.82,x+side*w,y-h+4,crane?'#443740':col,.98,crane?3.8:2)
     }
   }
 }
 function rays(x){
   ctx.save();ctx.translate(x,-65);ctx.globalCompositeOperation='lighter'
   for(let i=0;i<3+level*2;i++){
     const a=sin(t*.27+i)*.08+(i-3)*.185
     ctx.save();ctx.rotate(a)
     const g=ctx.createLinearGradient(0,0,0,850)
     g.addColorStop(0,'#fffad9');g.addColorStop(1,'#fffad900')
     ctx.fillStyle=g;ctx.globalAlpha=alpha*(.13+.05*sin(i+t*.63))
     ctx.beginPath();ctx.moveTo(i*35,0);ctx.lineTo(i*35+11,0);ctx.lineTo(i*35+140,850);ctx.lineTo(i*35-32,850);ctx.fill();ctx.restore()
   }
   ctx.restore()
 }
 function orbit(){
   const [x,y,r,ang,ring]=meta.orb
   ctx.save();ctx.translate(x,y);ctx.rotate(ang)
   for(let i=0;i<level*16+8;i++){
     const [a,b,d]=rnd[i],theta=a*PI*2+t*.074,u=b*1.7-.85,rr=r*Math.sqrt(1-u*u)
     if(cos(theta)<0)continue
     const px=rr*sin(theta),py=r*u
     oval(px,py,(2+10*d)*cos(theta),1.3,'#a4e9ff',.25+.2*d)
   }
   for(let i=0;i<3+level;i++){
     const q=t*(.12+i*.008)+i*2.35,rad=r*(1.42+i*.135),u=rad*cos(q),v=rad*.225*sin(q)
     if(v<0&&Math.hypot(u,v)<r)continue
     glow(u,v,ring?24:15,'#b4e6ff',.9);oval(u,v,3,3,'#fff')
   }
   ctx.restore()
 }
 function draw(){
   const [sx,sy,water]=meta.sun, count=[0,34,78,150][level]
   const snow=scene==='雪景',sea=scene==='海底',garden=scene==='森林',temple=scene==='天宫',sky=scene==='太空',lake=scene==='山河'
   const tint=garden?'#faff97':temple?'#ffbd49':'#fffcef'
   if(sky){
     mist(110,'#78bcff')
     orbit()
     const q=t%9
     if(q<2.4){
       const x=1630-q*610,y=35+q*290
       for(let i=0;i<26;i++)line(x+i*9,y-i*4.28,x+i*9+9,y-i*4.28-4.28,'#cff7ff',.88*(1-i/26),3-i/12)
       glow(x,y,24,'#b1e2ff',1)
     }
   }else if(temple){
     mist(460,'#ffe4c4');birds(true)
     meta.lamps.forEach(([x,y],i)=>{if(i%(4-level)===0)glow(x,y,20,'#ffae32',.58+.4*sin(i+t*2.1))})
   }else if(sea||garden)rays(sx)
   else if(snow)mist(595,'#c8eaff')
   else{
     mist(lake?365:99,'#fff2dd');if(lake)birds(false)
     for(let i=0;i<count;i++){
       const [a,b,d]=rnd[i],y=water+((887-water)*b+t*5)%(887-water)
       const x=sx+(a-.5)*680+30*sin(t*.88+i)
       oval(x,y,6+d*29,1.35,'#fff4c2',.18+.17*sin(i+t*2.5))
     }
   }
   if(sea)for(let i=0;i<4+level*3;i++){
     const [a,b,d]=rnd[i],x=(a*2000+t*(19+d*27))%2000-105,y=190+b*348+sin(t+i)*20,r=9+d*20
     ctx.fillStyle='#082739';ctx.globalAlpha=.84*alpha;ctx.beginPath();ctx.moveTo(x-r*.6,y)
     ctx.lineTo(x-r*(1.38+.18*sin(t*6+i)),y-r*.48);ctx.lineTo(x-r*1.42,y+r*.47);ctx.fill()
     oval(x,y,r,r*.38,'#082739',.92);oval(x+r*.59,y-2,1.4,1.4,'#ffe7a4')
   }
   for(let i=0;i<count;i++){
     const [a,b,d,e,f]=rnd[i],pulse=.54+.42*sin(t*(.74+d*1.6)+i)
     let x=1774*a,y=887*b,r=1+d*2.2
     if(sky){
       if(Math.hypot(x-meta.orb[0],y-meta.orb[1])<meta.orb[2]||y>720)continue
       glow(x,y,r*5,'#afcfff',pulse);oval(x,y,r*.65,r*.65,tint,pulse)
     }else if(sea){
       x+=sin(i+t)*16;y=928-(b*970+t*(23+e*40))%970;r*=2.9
       ctx.globalAlpha=.38*alpha;ctx.strokeStyle='#bdecff';ctx.lineWidth=1.6;ctx.beginPath();ctx.arc(x,y,r,0,PI*2);ctx.stroke()
       oval(x-r*.36,y-r*.52,r*.28,r*.15,'#fff',.8,-.61)
     }else if(temple||garden&&i%4){
       x+=sin(i+t*.7)*27;y=910-(b*940+t*(5+e*22))%940
       glow(x,y,r*6,tint,pulse);oval(x,y,r*.72,r*.72,tint,pulse)
     }else if(!lake){
       x=(x+40*sin(t*.82+i)+t*13+90)%1920-65;y=(b*960+t*(18+41*e))%960-32
       let turn=i+t*(.8+e)
       if(snow){
         oval(x,y,r,r,'#fff',.48+.48*f)
         if(d>.83)for(let j=0;j<3;j++){let u=cos(turn+j*PI/3)*r*2,v=sin(turn+j*PI/3)*r*2;line(x-u,y-v,x+u,y+v,'#fff',.72,1.3)}
       }else oval(x,y,r*2.7,r*(.4+abs(cos(turn))),garden?'#eab955':'#ffcbdb',.85,turn)
     }
   }
 }

 function resize(){
   if(!level||!skin)return
   const w=innerWidth,h=innerHeight,fit=$('wallFit').value
   const scale=(fit==='cover'?Math.max(w/1774,h/887):Math.min(w/1774,h/887,fit==='native'?1:Infinity))*(fit==='native'?1:Number($('wallZoom').value)/100)
   const size=Math.min(widths[level],Math.round(1774*scale))
   canvas.width=size;canvas.height=Math.round(size/2)
   canvas.style.width=(1774*scale)+'px';canvas.style.height=(887*scale)+'px'
   ctx.setTransform(size/1774,0,0,canvas.height/887,0,0)
 }
 function frame(now){
   if(!root.classList.contains('animated'))return
   if(last)t+=Math.min(.25,(now-last)/1000)
   last=now;ctx.clearRect(0,0,1774,887)
   draw()
   timer=setTimeout(()=>{raf=requestAnimationFrame(frame)},Math.max(1,1000/rates[level]-9))
 }
 function sync(){
   clearTimeout(timer);cancelAnimationFrame(raf);last=0
   level=Number(mode.value)
   const run=!!(skin&&level&&!hidden&&!hot)
   canvas.hidden=!run
   root.classList.toggle('animated',run)
   status.textContent=!skin?'选择皮肤后生效':!level?'静态':hot?'CPU 高负载 · 暂停':hidden?'后台暂停':scene+' · '+rates[level]+' 帧/秒上限'
   if(run){resize();raf=requestAnimationFrame(frame)}
   else document.querySelectorAll('.fxRipple,.fxScan').forEach(n=>n.remove())
 }
 function set(m){
   skin=m
   const idx=Number(m?.id?.split('-')[1])-1
   meta=m?.id?.startsWith('wide-')&&skyAnchors[idx]||null
   scene=meta?systems[idx%7]:systems.includes(m?.category)?m.category:['太空','森林','风景','天宫','太空','风景','海底','森林','雪景','太空','天宫','山河'][(m?.base||1)-1]
   if(!meta)meta={sun:[850,230,570],lamps:[],orb:[920,340,150,0,false]}
   sync()
 }
 function cpu(n){
   if(!guard.checked||!Number.isFinite(n))return
   if(n>=85){calm=0;if(!hot){hot=true;sync()}}
   else if(hot){calm=n<=65?calm+1:0;if(calm>=3){hot=false;calm=0;sync()}}
 }
 mode.value=localStorage.fxLevel??(localStorage.skinMotion==='0'||matchMedia('(prefers-reduced-motion: reduce)').matches?'0':'1')
 guard.checked=localStorage.fxGuard!=='0'
 mode.onchange=()=>{localStorage.fxLevel=mode.value;localStorage.skinMotion=mode.value==='0'?'0':'1';sync()}
 guard.onchange=()=>{localStorage.fxGuard=guard.checked?'1':'0';hot=false;calm=0;sync()}
 addEventListener('resize',resize)
 document.addEventListener('visibilitychange',()=>{hidden=document.hidden;sync()})
 document.addEventListener('input',e=>{if(['wallFit','wallZoom'].includes(e.target.id))resize()})
 document.addEventListener('change',e=>{if(e.target.id==='wallFit')resize()})
 const burst=(el,cls,x,y)=>{
   if(!root.classList.contains('animated'))return
   const n=document.createElement('i');n.className=cls;n.setAttribute('aria-hidden','true')
   if(x!=null){n.style.left=x+'px';n.style.top=y+'px'}
   el.append(n);n.onanimationend=()=>n.remove();setTimeout(()=>n.remove(),1400)
 }
 document.addEventListener('click',e=>{
   const b=e.target.closest('button:is(.button,.filter):enabled')
   if(!b)return
   const r=b.getBoundingClientRect()
   burst(b,'fxRipple',e.detail?e.clientX-r.left:r.width/2,e.detail?e.clientY-r.top:r.height/2)
 },true)
 return {set,cpu,resize,scan:el=>burst(el,'fxScan')}
})()


