/* 初雪 · SnowDesk for ChenC. All dimensions are CSS pixels, y=0 is the card's top edge. */
(() => {
  'use strict';
  const first = document.querySelector('#snowLedge'), footer = document.querySelector('#snowFooter');
  if (!first || !footer) return;
  const boards = [], motion = matchMedia('(prefers-reduced-motion: reduce)');
  const toggle = first.querySelector('.snow-toggle'), panel = first.querySelector('#snowControls');
  let density = motion.matches ? 0 : 1, folded = false;
  const setting = 'chenc.snow.v1';
  try {
    const value = localStorage.getItem(setting);
    if (value && /^[012][01]$/.test(value)) {
      density = motion.matches ? 0 : Number(value[0]);
      folded = value[1] === '1';
    }
  } catch {}
  function closePanel(focus){
    panel.hidden=true; toggle.setAttribute('aria-expanded','false');
    if(focus) toggle.focus({preventScroll:true});
  }
  function settings(){
    toggle.title=folded?'展开雪景':'雪景设置';
    toggle.setAttribute('aria-label',toggle.title);
    for(const btn of panel.querySelectorAll('.snow-weather button')) {
      btn.setAttribute('aria-pressed',String(+btn.dataset.snow===density));
    }
    for(const ledge of [first,footer])ledge.classList.toggle('is-folded',folded);
  }
  function choose(value){
    if(value==='hide')folded=true;
    else if(value==='show')folded=false;
    else if(value!=='clear')density=Number(value);
    closePanel(true);settings();
    for(const board of boards)board(value);
    try{localStorage.setItem(setting,String(density)+Number(folded));}catch{}
  }
  toggle.addEventListener('click',()=>{
    if(folded){choose('show');return;}
    if(!panel.hidden){closePanel(false);return;}
    panel.hidden=false;toggle.setAttribute('aria-expanded','true');
  });
  panel.addEventListener('click',e=>{const btn=e.target.closest('[data-snow]');if(btn)choose(btn.dataset.snow);});
  document.addEventListener('pointerdown',e=>{
    if(!panel.hidden && !panel.contains(e.target) && !toggle.contains(e.target))closePanel(false);
  },{passive:true});
  first.addEventListener('focusout',e=>{if(!first.contains(e.relatedTarget))closePanel(false);});
  motion.addEventListener('change',()=>{
    if(motion.matches)density=0;
    settings();for(const board of boards)board('motion');
  });
  settings();
  mount(first,document.querySelector('#journal'),false);
  mount(footer,document.querySelector('#about .about-card'),true);

  // Each ledge owns its physics, pointer capture, animation loop and keyboard targets.
  function mount(root,journal,lower) {
    if (!root || !journal) return;
    const canvas = root.querySelector('canvas'), ctx = canvas.getContext('2d');
    if (!ctx) return;
    const bed = root.querySelector('.snow-bed'), hint = root.querySelector('.snow-note');
    const status = root.querySelector('[role="status"]');
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
    const rnd = Math.random, tau = Math.PI * 2;
    const figures = [], dust = [], flakes = [], step = 3;
    let width = 0, height = 0, dpr = 1;
    let pack, drag, near, time = 0, last = 0, request = 0, onScreen = false, sequence = 0;
    let dark = false, eye = {x:0, y:0}, seeded = false;
    // A height field lets a rolling ball leave a furrow which refills as snow falls.
    const base = x => 10.5 + 1.9*Math.sin(x*.038) + 1.15*Math.sin(x*.097+1) + 1.1*Math.cos(x*.021);
    function depth(x) {
      if (x < 0 || x > width) return 0;
      const n = x / step, i = Math.floor(n);
      return (pack[i] + (pack[i+1]-pack[i])*(n-i)) * clamp(Math.min(width-x,x)/12,0,1);
    }
    function brush(x,r,amount) {
      const end = Math.min(pack.length-1, Math.ceil((x+r)/step));
      for (let i = Math.max(0,Math.floor((x-r)/step)); i <= end; i++) {
        const k = Math.max(0,1-((i*step-x)/r)**2);
        pack[i] = clamp(pack[i]+k*amount, 4.5, base(i*step)+5);
      }
    }
    const sizeLimit = () => width <= 560 ? 16.8 : 19.4;
    const floor = (x,r) => -(depth(x)*.6 + depth(x-r*.55)*.2 + depth(x+r*.55)*.2) - r*.86;
    const radius = (f,i) => f.r * [1,.81,.68][i];
    const cy = (f,i) => f.y - f.r * [0,1.54,2.81][i];
    const top = f => cy(f,f.n-1) - radius(f,f.n-1);
    const limitX = (f,x) => clamp(x, f.r+6, width-f.r-(lower ? 7 : 44));
    function label(f) {
      f.el.setAttribute('aria-label', ['雪球，点击堆成雪人','两层雪人，点击加上围巾','三层雪人，点击换装'][f.n-1]);
    }
    function create(x,r,n=1,style=sequence++%4) {
      const el = document.createElement('button');
      el.type = 'button'; el.className = 'snow-target'; el.setAttribute('aria-describedby','snowHelp');
      const f = {x,y:0,r,n,style,el,vx:0,vy:0,spin:0,bounce:0,flying:false};
      f.x=limitX(f,x); f.y=floor(f.x,r);
      label(f);
      el.addEventListener('click',e => {if (!e.detail && !drag) tap(f);});
      root.insertBefore(el,lower ? null : toggle); figures.push(f);
      return f;
    }
    function discard(f) {
      const i=figures.indexOf(f);
      if (i<0) return;
      if (f.el === document.activeElement) bed.focus({preventScroll:true});
      figures.splice(i,1); f.el.remove();
    }
    function reset() {
      for (const f of figures.slice()) discard(f);
      dust.length=0;
      for(let i=0;i<pack.length;i++) pack[i]=base(i*step)+rnd()*.6;
      root.classList.remove('is-played');
    }
    function land(f) {
      f.x=limitX(f,f.x); f.y=floor(f.x,f.r); f.vx=f.vy=f.spin=0;
      f.flying=false; f.bounce=.72;
    }
    function burst(x,y,count,stars=false) {
      if (motion.matches) return;
      for(let i=0;i<count && dust.length<120;i++) {
        dust.push({x:x+8*rnd()-4,y,vx:(rnd()-.5)*165,vy:-34-rnd()*(stars?108:75),
          life:.38+rnd()*.45,r:1+rnd()*2,star:stars && i%3===0});
      }
    }
    function stack(f,ball) {
      if(ball) discard(ball);
      if(f.n===3) {
        burst(f.x,top(f)+20,48,true); discard(f);
        status.textContent='雪人散开了，再堆一个吧。'; return;
      }
      f.r=clamp(Math.max(f.r,ball ? ball.r*1.07 : 0),14,sizeLimit());
      f.n++; land(f); f.bounce=1; label(f);
      burst(f.x,top(f)+4,19,true);
      status.textContent=f.n===2?'堆出了雪人，再加一颗雪球试试。':'雪人戴上了围巾，点击可以换装。';
    }
    function tap(f) {
      if(f.n<3) stack(f);
      else { f.style=(f.style+1)%4; f.bounce=.94; burst(f.x,top(f),12,true);status.textContent='雪人换了新装。'; }
      wake();
    }
    function findStack(f) {
      if (f.n!==1) return null;
      let best=null, dist=Infinity;
      for(const b of figures) {
        const dx=Math.abs(f.x-b.x);
        if (b===f || b.flying || dx>=dist || dx>Math.max(21,b.r*.9+f.r*.62)) continue;
        if (f.y>b.y+6 || f.y+f.r<top(b)-40) continue;
        dist=dx; best=b;
      }
      return best;
    }
    function point(event) {
      const rect=root.getBoundingClientRect();
      return {x:event.clientX-rect.left, y:event.clientY-rect.top};
    }
    function down(e) {
      if (folded || drag || !e.isPrimary || e.button!==0 || !e.target.matches('.snow-bed,.snow-target')) return;
      e.preventDefault();
      closePanel(false);
      const p=point(e), fresh=e.target===bed;
      if (fresh && figures.length>=Math.min(26,Math.floor(width/23))) {
        status.textContent='雪堆满了，把几颗雪球叠起来吧。';return;
      }
      const f=fresh?create(p.x,9.5):figures.find(v=>v.el===e.target);
      if (!f || f.flying) return;
      root.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,f,fresh,p,when:e.timeStamp,dx:f.x-p.x,dy:f.y-p.y,vx:0,vy:0,distance:0,start:{x:f.x,y:f.y,r:f.r}};
      if(fresh) {brush(p.x,12,-3);burst(p.x,p.y,5);}
      root.classList.add('is-dragging');
      wake();
    }
    function move(e) {
      if (!drag || drag.id!==e.pointerId) return;
      const p=point(e), d=drag, f=d.f;
      const dx=p.x-d.p.x,dy=p.y-d.p.y,dt=clamp((e.timeStamp-d.when)/1000,.008,.12);
      if (!dx && !dy) return;
      d.vx=.46*d.vx+.54*dx/dt; d.vy=.46*d.vy+.54*dy/dt;
      d.p=p; d.when=e.timeStamp; d.distance+=Math.abs(dx)+Math.abs(dy);
      const before=f.x, y=p.y+d.dy;
      f.x=p.x+d.dx;
      const over=f.x>=0 && f.x<=width;
      if (f.n===1 && over && p.y<18 && y+f.r>=-depth(f.x)-12 && dx) {
        const roll=Math.min(Math.abs(dx),70), pieces=Math.ceil(roll/4);
        f.spin+=dx/f.r; f.r=Math.min(sizeLimit(),f.r+roll*(.064+.004*depth(f.x)));
        for(let i=1;i<=pieces;i++)brush(before+dx*i/pieces,f.r*.83,-Math.min(roll,4)*.58);
        if(roll>1.6)burst(f.x+Math.sign(dx)*f.r*.7,-depth(f.x),Math.min(3,pieces));
      }
      f.y=over?Math.min(y,floor(f.x,f.r)):y;
      near=findStack(f); wake();
    }
    function end(e,cancel=false) {
      if(!drag || (e && drag.id!==e.pointerId))return;
      if(!cancel)move(e);
      const d=drag, f=d.f, target=near;
      drag=near=null;
      if(root.hasPointerCapture(d.id))root.releasePointerCapture(d.id);
      root.classList.remove('is-dragging');
      if(cancel) {
        if(d.fresh)discard(f); else {Object.assign(f,d.start);land(f);}
      } else {
        root.classList.add('is-played');
        if(!d.fresh && d.distance<6) {land(f);tap(f);}
        else if(target && d.distance>6) stack(target,f);
        else {
          const grounded=f.x>=0 && f.x<=width && f.y>=floor(f.x,f.r)-5;
          const flick=(e.timeStamp-d.when<85 && d.distance>14 && (!grounded || d.vy< -320));
          if(grounded && !flick) land(f);
          else {
            f.flying=true; f.vx=flick?clamp(.7*d.vx,-730,730):0;
            f.vy=flick?clamp(.64*d.vy,-700,480):0;
          }
        }
      }
      wake();
    }
    root.addEventListener('pointerdown',down);
    root.addEventListener('pointermove',move);
    root.addEventListener('pointerup',e=>end(e));
    for(const event of ['pointercancel','lostpointercapture'])root.addEventListener(event,e=>end(e,true));
    addEventListener('blur',()=>end(null,true));
    bed.addEventListener('click',e=>{
      if (e.detail || drag) return;
      const next=figures.find(f=>!f.flying && f.n<3);
      if(next) tap(next);
      else if(figures.length<Math.floor(width/28)) {
        const slots=Array.from({length:11},(_,i)=>30+(width-100)*i/10);
        const space=x=>Math.min(...figures.map(f=>Math.abs(f.x-x)),width);
        create(slots.sort((a,b)=>space(b)-space(a))[0],15);
        status.textContent='滚出了一颗雪球，再按一次堆成雪人。';
      }
      root.classList.add('is-played');wake();
    });

    function advance(dt) {
      time+=dt;
      for(let i=0;i<pack.length;i++)pack[i]=Math.min(base(i*step)+5,pack[i]+dt*(density ? 0.34 : .12));
      for(let i=figures.length-1;i>=0;i--) {
        const f=figures[i];
        if(!f || f===drag?.f)continue;
        f.bounce=Math.max(0,f.bounce-3*dt);
        if(!f.flying) { f.y=floor(f.x,f.r);continue; }
        const previous=f.y;
        f.vy+=880*dt; f.y+=f.vy*dt; f.x+=f.vx*dt; f.vx*=Math.exp(-.36*dt);
        f.spin+=f.vx*dt/f.r;
        if(f.y>95 || f.x< -48 || f.x>width+48){discard(f);continue;}
        if(f.vy<0)continue;
        const hit=f.n===1 && figures.find(b=>b!==f && b!==drag?.f && !b.flying &&
          previous+f.r<=top(b)+6 && f.y+f.r>=top(b) && Math.abs(b.x-f.x)<(f.r+radius(b,b.n-1))*.86);
        if(hit) {
          if(f.vy>=660){burst(f.x,f.y,30);discard(f);}else stack(hit,f);
          continue;
        }
        if(f.x>=0 && f.x<=width && previous<5 && f.y>=floor(f.x,f.r)) {
          if(f.vy>660 || (f.n>1 && f.vy>480)){burst(f.x,f.y,28,true);discard(f);}
          else if(f.vy>230 && f.n===1){f.y=floor(f.x,f.r);f.vy*=-.22;f.vx*=.46;burst(f.x,f.y+f.r,7);}
          else land(f);
        }
      }
      for(let i=dust.length-1;i>=0;i--) {
        const p=dust[i];
        p.x+=p.vx*dt;p.y+=p.vy*dt;p.vy+=265*dt;p.life-=dt;
        if(p.life<=0)dust.splice(i,1);
      }
      for(const p of flakes) {
        const dx=p.x-eye.x, dy=p.y-eye.y, push=clamp(1-(dx*dx+dy*dy)/2350,0,1)*2.6;
        p.x+=dt*(dx*push+5+10*Math.sin(time*1.04+p.phase)+5*Math.cos(time*.53+p.y*.014));
        p.y+=dt*(dy*push+16+34*p.z+(density===2?14:0));
        if(p.x>width+5)p.x=-4;
        if(p.x< -5)p.x=width+4;
        if(p.y>=-depth(p.x)){
          brush(p.x,10,1.25); p.x=rnd()*width;p.y=-height-6;
        }
      }
    }

    // Canvas artwork. Each head and accessory is drawn in a local 40-unit square.
    function dot(x,y,r,color,ry=r) {
      ctx.beginPath();ctx.ellipse(x,y,r,ry,0,0,tau);ctx.fillStyle=color;ctx.fill();
    }
    function line(color,weight,...pts) {
      ctx.beginPath();ctx.moveTo(pts[0],pts[1]);
      for(let i=2;i<pts.length;i+=2)ctx.lineTo(pts[i],pts[i+1]);
      ctx.strokeStyle=color;ctx.lineWidth=weight;ctx.stroke();
    }
    function star(x,y,r,color) {
      ctx.beginPath();
      for(let i=0;i<8;i++){
        const t=i*Math.PI/4, length=i%2?r*.28:r;
        ctx.lineTo(x+Math.cos(t)*length*.86,y+Math.sin(t)*length);
      }
      ctx.closePath();ctx.fillStyle=color;ctx.fill();
    }
    function drawWeather() {
      for(const p of flakes) {
        const z=p.z, r=.85+z*1.25;
        // Fine, translucent flakes in the text area. More detail near the snowbank.
        ctx.globalAlpha=(.48+z*.45)*clamp((p.y+height)/58,0,1)*clamp(1+(p.y+95)/400,.58,1);
        if(z>.87) {
          ctx.save();ctx.translate(p.x,p.y);ctx.rotate(time*p.spin+p.phase);
          const size=3.6+16*(z-.87);
          const tint=dark?'#c3e3fb':'#75a9c7';
          ctx.strokeStyle=tint;ctx.lineWidth=.92;ctx.beginPath();
          for(let i=0;i<6;i++) {
            ctx.moveTo(0,0);ctx.lineTo(0,-size);
            ctx.moveTo(-.25*size,-.76*size);ctx.lineTo(0,-.52*size);ctx.lineTo(.25*size,-.76*size);
            ctx.rotate(Math.PI/3);
          }
          ctx.stroke();dot(0,0,.94,'#fff');ctx.restore();
        } else if(z>.77){
          star(p.x,p.y,r*2,dark?'#c9eaff':'#90b6d0');star(p.x,p.y,r*1.27,'#fff');
        } else {
          dot(p.x,p.y,r+.26,'#96bfd9');dot(p.x-.15,p.y-.25,r*.8,'#fff');
        }
      }
      ctx.globalAlpha=1;
    }
    function drift() {
      const grad=ctx.createLinearGradient(0,-16,0,2);
      grad.addColorStop(0,'#fff');grad.addColorStop(.49,'#f5fcff');
      grad.addColorStop(.78,'#dfF1fe');grad.addColorStop(1,'#b3d5eb');
      ctx.beginPath();ctx.moveTo(5,1);
      for(let x=5;x<width-5;x+=step)ctx.lineTo(x,-depth(x));
      ctx.lineTo(width-5,0);
      for(let x=width-5;x>5;){
        const prev=Math.max(5,x-29-12*Math.sin(x));
        ctx.quadraticCurveTo((x+prev)/2,2.5,prev,0);x=prev;
      }
      ctx.closePath();ctx.fillStyle=grad;ctx.fill();
      ctx.strokeStyle=dark?'#a2cbe1':'#85acc6';ctx.lineWidth=.95;ctx.stroke();
      for(let x=12;x<width-13;x+=11.5){
        const d=depth(x);
        if(d<5)continue;
        const y=-d*.55+Math.sin(x*1.5)*1.4;
        dot(x,y,.85,'#a6cbdf99',.68);dot(x+2.6,y-1,1.27,'#fff',.92);
        if(Math.floor(x/11)%6===1)star(x+4,-d*.57,2.75,'#fff');
      }
    }
    function globe(x,y,r,rotation=0) {
      ctx.save();ctx.translate(x,y);ctx.rotate(rotation);ctx.scale(r/20,r/20);
      const grad=ctx.createRadialGradient(-6,-9,1,-1,-1,21);
      grad.addColorStop(0,'#fff');grad.addColorStop(.46,'#f9fdff');
      grad.addColorStop(.81,'#e2f2fc');grad.addColorStop(1,'#adcee8');
      dot(0,0,19.7,grad,19.4);
      ctx.strokeStyle='#6997b6';ctx.lineWidth=1.06;ctx.stroke();
      ctx.beginPath();ctx.arc(0,0,16,3.55,4.36);ctx.strokeStyle='white';ctx.lineWidth=2.4;ctx.stroke();
      dot(-11,-7,2.2,'#fff');dot(10,10,1,'#a0c6dfab');dot(13,7,.9,'#a0c6df90');dot(-8,13,.9,'#94badb85');
      ctx.restore();
    }
    const colors=[
      ['#d3484c','#992e39','#ff9775'],['#177d80','#18545c','#72d5c9'],
      ['#435988','#273452','#79a8ec'],['#9860a8','#643969','#f69ac8']
    ];
    function twig(side,t) {
      ctx.save();ctx.scale(side,1);ctx.translate(14,0);ctx.rotate((Math.sin(t*2.4+side)*4+side*5)*.01745);
      const wood=dark?'#c68d67':'#865535';
      line(wood,2.6,0,0,17,-12);line(wood,2.25,10,-7,10,-15);
      line(wood,2.25,11,-8,19,-8);line('#cb8856',.8,1,-.8,16,-12);ctx.restore();
    }
    function scarf(style,t) {
      const [a,b,c]=colors[style];
      ctx.save();ctx.translate(7,0);ctx.rotate(-.38+.075*Math.cos(2.3*t));
      for(let x=-3;x<=3;x+=2)line(b,1.5,x,18,x,23);
      line(b,10,0,3,0,17);line(a,8.7,0,3,0,16);
      line(c,2,-3.5,14,3.5,14);line('#ffedc6',1.45,-3.5,17,3.5,17);
      ctx.restore();line(b,9.4,-12,1,12,1);line(a,8,-12,0,12,0);
      line(c,1.3,-12,-2,12,-2);
      for(let x=-11;x<=11;x+=5)line('#fff0d5',1.3,x,0,x+1.5,1.7);
    }
    function hat(style,t) {
      const [a,b,c]=colors[style];
      if(style===1){
        ctx.beginPath();ctx.arc(0,-1,21,Math.PI,tau);ctx.lineWidth=3.6;ctx.strokeStyle=b;ctx.stroke();
        for(const side of [-1,1]){
          dot(side*20,-1,5.5,b,8.5);dot(side*20,-1,4.5,a,7.3);dot(side*20,-2,2.8,c,4.5);
        }
      } else if(style===2){
        ctx.rotate(-.15);ctx.fillStyle=b;ctx.fillRect(-14,-36,28,22);
        ctx.fillStyle=a;ctx.fillRect(-12,-35,22,18);
        ctx.fillStyle='#f4ad50';ctx.fillRect(-14,-22,28,6);
        line(b,6,-19,-14,19,-14);star(7,-22,4,'#ffefbb');
      } else {
        ctx.rotate((style===0 ? 0.18 : -.15)+Math.sin(t*2)*.03);ctx.translate(0,-1);
        ctx.beginPath();ctx.rect(-36,-52,72,41);ctx.clip();
        dot(0,-16,17.5,b,16);dot(0,-17,16.6,a,15);
        for(let i=-12;i<=12;i+=6)line(c,2,i*.65,-27,i,-18);
        dot(1,-32,6.4,b);dot(1,-33,5.8,'#fff9e8');dot(-1,-34,3,'#fff');
        line(b,10,-15,-16,15,-16);line(a,8,-15,-17,15,-17);
        line(c,1.5,-16,-19,16,-19);
        for(let i=-12;i<=12;i+=6)line('#ffeacf',1.6,i,-17,i+1.5,-15);
      }
    }
    function face(f,r,y,t) {
      const dx=clamp((eye.x-f.x)/90,-1,1),dy=clamp((eye.y-f.y-y)/110,-1,1);
      ctx.save();ctx.translate(0,y);ctx.scale(r/20,r/20);
      if(f.n===3){ctx.save();ctx.rotate(dx*.072);hat(f.style,t);ctx.restore();}
      ctx.translate(dx*2.7,dy*1.9);
      const ink='#20354f';
      for(const side of [-1,1]){
        const x=7.8*side;
        dot(side*12,3.2,3.9,'#ff8f849e',2.45);
        if(!motion.matches && (t%4.7)<.135)line(ink,2,x-2,-2,x+2,-2);
        else {dot(x,-2,2.45,ink,3.25);dot(x-.95,-3.38,1,'white');}
      }
      ctx.beginPath();ctx.moveTo(-1,0);ctx.lineTo(-1,5.7);ctx.lineTo(4+dx*6,2.9);
      ctx.fillStyle='#f58829';ctx.fill();dot(-.45,2.8,2.7,'#f58829');dot(-1,1.65,1.8,'#ffbe52',.9);
      ctx.beginPath();ctx.ellipse(0,4.2,5.2,3.6,0,.39,2.75);ctx.strokeStyle=ink;ctx.lineWidth=1.88;ctx.stroke();
      ctx.restore();
    }
    function figure(f) {
      const t=motion.matches?1:time+f.x*.06;
      const wobble=motion.matches?0:f.bounce*Math.sin(7*f.bounce);
      if(!f.flying && f!==drag?.f)dot(f.x,f.y+f.r*.92,f.r*.95,'#5484ac4f',2.45);
      ctx.save();ctx.translate(f.x,f.y+wobble*f.r*.1);ctx.scale(1+wobble*.09,1-wobble*.1);
      if(f.n===1)globe(0,0,f.r,f.spin);
      else {
        ctx.save();ctx.translate(0,cy(f,f.n-2)-f.y);ctx.scale(f.r/19,f.r/19);
        twig(-1,t);twig(1,t);ctx.restore();
        for(let i=0;i<f.n;i++) {
          const y=cy(f,i)-f.y,r=radius(f,i);
          globe(0,y,r);
          if(i===f.n-1) {
            if(f.n===3) {ctx.save();ctx.translate(0,y+r*.82);ctx.scale(r/16,r/16);scarf(f.style,t);ctx.restore();}
            face(f,r,y,t);
          } else {
            for(const a of (i?[.10]:[-.19,.31])) {
              dot(0,y+a*r,r*.131,'#24384a');dot(-.6,y+a*r-.6,r*.043,'#87b0c6');
            }
          }
        }
      }
      ctx.restore();
    }
    function draw() {
      ctx.setTransform(dpr,0,0,dpr,0,canvas.height-3*dpr);
      ctx.clearRect(0,-height-1,width+1,height+5);
      ctx.lineCap='round';ctx.lineJoin='round';
      drawWeather();drift();
      for(const f of figures) {
        if(f===drag?.f)continue;
        figure(f);
        // These small buttons follow the figures and leave the timeline scrollable.
        const h=Math.max(38,Math.ceil(-top(f)+(f.n===3?f.r*.86:4)));
        const w=Math.max(38,Math.ceil(f.r*(f.n===1?2.12:3.35)));
        const key=Math.round(f.x*2)+'/'+h+'/'+w+'/'+f.flying;
        if(f.box!==key) {
          f.box=key;
          f.el.style.cssText='width:'+w+'px;height:'+h+'px;transform:translate('+(f.x-w/2)+'px,'+(-h)+'px)';
          f.el.hidden=f.flying;
        }
      }
      if(near) {
        const r=near.r*.72, x=near.x,y=top(near)-r*.86;
        const tint=near.n===3?'#d9673e':'#188e97';
        ctx.save();ctx.setLineDash([1.5,3.3]);ctx.beginPath();ctx.arc(x,y,r,0,tau);
        ctx.lineWidth=1.65;ctx.strokeStyle=tint;ctx.stroke();ctx.restore();
        star(x-r-6,y-6,4,tint);star(x+r+6,y+3,3.6,tint);
      }
      if(drag)figure(drag.f);
      for(const p of dust){
        ctx.globalAlpha=clamp(p.life*2.2,0,1);
        if(p.star)star(p.x,p.y,p.r*1.45,'#e2a649');
        else {dot(p.x,p.y,p.r,'#7fafca');dot(p.x,p.y-.4,p.r*.89,'#f7fdff');}
      }
      ctx.globalAlpha=1;
    }

    function refreshFlakes(){
      const total=density?Math.min(230,Math.ceil(width*height*(density===2 ? 0.00032 : .00016))):0;
      flakes.length=Math.min(flakes.length,total);
      while(flakes.length<total)flakes.push({x:rnd()*width,y:-rnd()*height,z:rnd(),phase:rnd()*tau,spin:rnd()-.5});
    }
    function measure() {
      const w=root.clientWidth, h=Math.ceil(root.getBoundingClientRect().top-journal.getBoundingClientRect().top);
      const ratio=Math.min(devicePixelRatio||1,2);
      if(!w || h<=0 || (w===width && h===height && ratio===dpr))return;
      if(drag)end(null,true);
      const old=pack;
      for(const f of figures) {
        f.x*=w/width;f.r=Math.min(f.r,w<=560?16.8:19.4);f.box=null;
      }
      width=w;height=h;dpr=ratio;
      canvas.width=Math.ceil(w*dpr);canvas.height=Math.ceil((h+3)*dpr);
      canvas.style.height=(h+3)+'px';
      pack=new Float32Array(Math.ceil(w/step)+2);
      for(let i=0;i<pack.length;i++)pack[i]=old ? old[Math.round(i*(old.length-1)/(pack.length-1))] : base(i*step)+rnd()*.6;
      if(!seeded) {
        seeded=true;eye={x:w/2,y:-50};
        if (lower) {
          create(w*.16,w<540?13.8:15.6,3,1);
          create(w*.735,w<540?13:15,1,2);
        } else {
          create(w*(w<540 ? .151 : .197),w<540?15.4:18,1,0);
          create(w*(w<540 ? .736 : .804),w<540?15.7:17.5,3,0);
        }
      }
      if(hint)hint.textContent=w<480?'拖动积雪试试':'拖动积雪，堆个雪人';
      for(const f of figures){f.x=limitX(f,f.x);f.y=floor(f.x,f.r);}
      flakes.length=0;refreshFlakes();wake();
    }
    function wake() {
      if(!request && !document.hidden && onScreen && !folded) request=requestAnimationFrame(frame);
    }
    function frame(now) {
      request=0;
      if(!onScreen || document.hidden || folded || !width){last=0;return;}
      const active=drag || dust.length || figures.some(f=>f.flying || f.bounce>0);
      const interval=active?0:(density?1000/32:65);
      if(last && now-last<interval){wake();return;}
      const dt=last?clamp((now-last)/1000,.001,.075):.016;
      last=now;
      const n=Math.ceil(dt/.016);
      for(let i=0;i<n;i++)advance(dt/n);
      draw();
      if(active || density || !motion.matches)wake();
      else last=0;
    }
    boards.push(value=>{
      end(null,true);
      if(value==='clear' && pack)reset();
      measure();refreshFlakes();last=0;
      if(folded)pause();else wake();
    });
    root.addEventListener('keydown',e=>{
      if(e.key==='Escape'){if(drag)end(null,true);else if(!panel.hidden)closePanel(true);}
    });
    // Stop work when the entire canvas is outside the viewport or the tab is hidden.
    function pause(){if(request)cancelAnimationFrame(request);request=last=0;end(null,true);}
    document.addEventListener('visibilitychange',()=>document.hidden?pause():wake());
    addEventListener('pagehide',pause);
    addEventListener('pageshow',()=>{measure();wake();});
    addEventListener('pointermove',e=>{
      if(onScreen && !folded && !motion.matches)eye=point(e);
    },{passive:true});
    function theme(){dark=document.documentElement.classList.contains('dark');wake();}
    new MutationObserver(theme).observe(document.documentElement,{attributes:true,attributeFilter:['class']});
    theme();root.hidden=false;measure();
    if('ResizeObserver' in window){
      const sizeObserver=new ResizeObserver(measure);
      sizeObserver.observe(root);sizeObserver.observe(journal);
    }
    addEventListener('resize',measure,{passive:true});
    if('IntersectionObserver' in window) {
      const observer=new IntersectionObserver(entries=>{
        onScreen=entries[0].isIntersecting;
        if(onScreen)wake();else pause();
      },{rootMargin:'42px 0px'});
      observer.observe(canvas);
    } else {onScreen=true;wake();}
  }
})();
