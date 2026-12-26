/* js/lake-projection.js */
/* Shared camera and lake-plane coordinates. No DOM or rendering dependencies. */
(function (root) {
  'use strict';
  const camera = { horizon: .48, height: .20, focal: .92 };
  const bounds = { minX: -3, maxX: 3, minZ: .30, maxZ: 3.50 };
  function imageToWorld(x, y, aspect) {
    if (y <= camera.horizon) return null;
    const z = camera.height * camera.focal / (y - camera.horizon);
    return { x: (x - .5) * aspect * z / camera.focal, z };
  }
  function worldToImage(x, z, aspect, elevation = 0) {
    return { x: .5 + camera.focal * x / (aspect * z),
      y: camera.horizon + camera.focal * (camera.height - elevation) / z };
  }
  function screenToImage(x, y, width, height, photoWidth, photoHeight) {
    const cover = Math.max(width / photoWidth, height / photoHeight);
    const ratioX = width / (photoWidth * cover), ratioY = height / (photoHeight * cover);
    return { x: x * ratioX + (1 - ratioX) * (width < 600 ? .60 : .55),
      y: y * ratioY + (1 - ratioY) * .5 };
  }
  const api = { camera, bounds, imageToWorld, worldToImage, screenToImage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LakeProjection = api;
})(typeof window !== 'undefined' ? window : this);

;
/* js/scene-images.js */
(() => {
  'use strict';
  // file:// photos can display in CSS while being rejected as WebGL textures.
  // Classic scripts carry the same image bytes as data URLs for local HTML use.
  const scriptURL = document.currentScript.src;
  const images = new Map(), pending = new Map();
  const bundles = {day: 'scene-day-data.js', night: 'scene-night-data.js', dayMobile: 'scene-day-mobile-data.js', nightMobile: 'scene-night-mobile-data.js'};

  function embeddedImage(key) {
    if (!Object.hasOwn(bundles, key)) return Promise.reject(new Error('Unknown scene image'));
    if (images.has(key)) return Promise.resolve(images.get(key));
    if (pending.has(key)) return pending.get(key);
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL(bundles[key], scriptURL).href;
      script.async = true;
      script.onload = () => {
        script.remove();
        if (images.has(key)) resolve(images.get(key));
        else reject(new Error('Scene image bundle is incomplete'));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error('Scene image bundle is missing'));
      };
      document.head.appendChild(script);
    });
    pending.set(key, promise);
    promise.catch(() => pending.delete(key));
    return promise;
  }

  window.SceneImages = Object.freeze({
    register(key, dataURL) {
      if (!Object.hasOwn(bundles, key) || !/^data:image\/(?:webp|png);base64,/.test(dataURL)) {
        throw new Error('Invalid scene image bundle');
      }
      images.set(key, dataURL);
    },
    async assign(image, source, key, embedded = location.protocol === 'file:') {
      if (!source) throw new Error('Scene image URL is missing');
      image.src = embedded ? await embeddedImage(key) : new URL(source, document.baseURI).href;
    }
  });
})();

;
/* js/landscape.js */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const photo = new Image(), nightPhoto = new Image(), art = $('landscapeArt');
  const water = $('water'), birdsCanvas = $('particles'), ctx = birdsCanvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)'), coarse = matchMedia('(pointer: coarse)');
  const smallScreen = matchMedia('(max-width: 800px)');
  const lightweight = smallScreen.matches || coarse.matches;
  const saveData = Boolean(navigator.connection?.saveData);
  const frameInterval = lightweight ? 1000/20 : 30;
  const config = { density: 65, speed: 35, mist: 40, glow: 60, lanterns: 55 };
  const defaultConfig = {...config};
  const source = getComputedStyle(art).backgroundImage.match(/url\(["']?(.*?)["']?\)$/)?.[1];
  const embeddedImages = location.protocol === 'file:' || art.dataset.textureMode === 'embedded';
  const sceneNote = $('motionNote').textContent;
  let nightLoading = false, sceneRequested = false, initQueued = false, initializing = false, initGeneration = 0;
  photo.decoding = nightPhoto.decoding = 'async';
  const random = (a,b) => a+Math.random()*(b-a), clamp = (v,a,b) => Math.min(b,Math.max(a,v));
  // Simulate in a horizontal world plane, then project through the scene camera.
  const projection=window.LakeProjection,{camera,bounds}=projection;
  const cols=lightweight?64:256, rows=lightweight?48:192, length=cols*rows;
  const spacingX=(bounds.maxX-bounds.minX)/(cols-1),spacingZ=(bounds.maxZ-bounds.minZ)/(rows-1);
  const waveStep=.0055,weightX=(waveStep/spacingX)**2,weightZ=(waveStep/spacingZ)**2;
  const heights=new Float32Array(length), velocity=new Float32Array(length), pixels=new Uint8Array(length*4);
  let width=1,height=1,shore=.55,clock=0,previous=0,raf=0,visible=true;
  let paused=lightweight||reduced.matches||saveData,scrolling=false,ready=false,gl=null,program=null,locations={},heightTexture=null,nightTexture=null,nightReady=false;
  let accumulator=0,nextWind=0,nextFlock=12,night=0,birds=[],motes=[],lastStroke=-1;
  const touch={x:.5,y:.4,held:false,region:'',force:0,started:-10,dx:0,dy:0};

  const vertex=`attribute vec2 position; varying vec2 uv;void main(){uv=vec2((position.x+1.0)*.5,(1.0-position.y)*.5);gl_Position=vec4(position,0.0,1.0);}`;
  const fragment=`
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    varying vec2 uv;
    uniform sampler2D image;
    uniform sampler2D nightImage;
    uniform sampler2D lakeHeight;
    uniform vec2 viewport;
    uniform vec2 photoSize;
    uniform vec3 camera;
    uniform vec4 plane;
    uniform vec2 gridSpacing;
    uniform vec4 touch;
    uniform vec2 drag;
    uniform float time;
    uniform float wind;
    uniform float swell;
    uniform float mist;
    uniform float light;
    uniform float motion;
    uniform float nightMix;
    uniform float lanternDensity;
    float hash(vec2 point){
      vec3 p3=fract(vec3(point.xyx)*.1031);
      p3+=dot(p3,p3.yzx+33.33);
      return fract((p3.x+p3.y)*p3.z);
    }
    void main(){
      float cover=max(viewport.x/photoSize.x,viewport.y/photoSize.y);
      vec2 ratio=viewport/(photoSize*cover);
      vec2 focus=vec2(viewport.x<600.0?.60:.55,.5);
      vec2 p=uv*ratio+(1.0-ratio)*focus;
      vec2 original=p;
      vec3 sampleColor=texture2D(image,p).rgb;
      float lake=smoothstep(.542,.558,p.y);
      float worldZ=camera.y*camera.z/max(.025,p.y-camera.x);
      float worldX=(p.x-.5)*(photoSize.x/photoSize.y)*worldZ/camera.z;
      vec2 world=vec2(worldX,worldZ);
      vec2 planeUV=(world-plane.xy)/(plane.zw-plane.xy);
      float depth=clamp((2.8-worldZ)/2.45,0.0,1.0);
      float mountain=smoothstep(.19,.28,p.y)*(1.0-smoothstep(.515,.547,p.y));
      float sky=1.0-smoothstep(.20,.29,p.y);
      float tint=max(sampleColor.r,max(sampleColor.g,sampleColor.b))-min(sampleColor.r,min(sampleColor.g,sampleColor.b));
      float cloud=smoothstep(.49,.78,dot(sampleColor,vec3(.3,.5,.2)))*(1.0-smoothstep(.06,.24,tint));
      float t=time*(.6+wind);
      // Ambient water and clouds move their own pixels, with no separate painted effects.
      p.x+=motion*lake*(.0010+.0031*depth)*sin(p.y*112.0-t*2.4+p.x*10.0)*swell;
      p.y+=motion*lake*(.0008+.0016*depth)*sin(p.x*67.0+t*1.7+p.y*34.0)*swell;
      p.x+=motion*cloud*(sky+mountain*.5)*sin(time*.14+p.y*7.0)*.006*mist;
      p.y+=motion*cloud*sin(time*.19+p.x*14.0)*.0018*mist;
      vec2 delta=(uv-touch.xy)*vec2(viewport.x/viewport.y,1.0);
      float distance2=dot(delta,delta);
      float windEnvelope=sin(clamp(touch.w/3.2,0.0,1.0)*3.14159265);
      float windArea=exp(-distance2/.025)*windEnvelope*touch.z;
      // Wind only advects the cloud/air layer. Rock, snow, shoreline and buildings stay fixed.
      float cloudLayer=cloud*mountain*smoothstep(.32,.36,original.y)*(1.0-smoothstep(.485,.505,original.y));
      float airDepth=.3+.7*smoothstep(.33,.51,original.y);
      p-=vec2(.012+drag.x*.035,-.001+drag.y*.012)*windArea*cloudLayer*airDepth;
      vec3 field=texture2D(lakeHeight,clamp(planeUV,0.0,1.0)).rgb;
      vec2 slope=(field.gb*255.0-128.0)/64.0;
      float elevation=(field.r*255.0-128.0)/30.0*.0012;
      vec2 gradient=slope*.0012/gridSpacing;
      // The wave normal changes reflection direction; crest displacement uses perspective.
      vec3 normal=normalize(vec3(-gradient.x,1.0,-gradient.y));
      vec3 incident=normalize(vec3(worldX,-camera.y,worldZ));
      vec3 reflected=reflect(incident,normal),baseReflection=reflect(incident,vec3(0.0,1.0,0.0));
      vec2 rayChange=reflected.xy/max(.15,reflected.z)-baseReflection.xy/max(.15,baseReflection.z);
      vec2 reflectedOffset=vec2(rayChange.x*camera.z/(photoSize.x/photoSize.y),-rayChange.y*camera.z)*.065;
      p+=clamp(reflectedOffset,vec2(-.018),vec2(.018))*lake;
      p.y+=elevation*camera.z/worldZ*lake;
      vec2 sceneUV=clamp(p,.001,.999);
      vec3 color=mix(texture2D(image,sceneUV).rgb,texture2D(nightImage,sceneUV).rgb,nightMix);
      float reflectedLight=clamp(1.0+(gradient.x*.30-gradient.y*.45)*light,.89,1.12);
      color*=mix(1.0,reflectedLight,lake);
      // Daylight glints stay on the water surface.
      if(nightMix<.999 && light>0.0){
      vec2 dayGrid=world*vec2(42.0,60.0),dayCell=floor(dayGrid),dayLocal=fract(dayGrid);
      float daySeed=hash(dayCell),dayPhase=hash(dayCell+19.0);
      vec2 dayCenter=vec2(.2+.6*hash(dayCell+7.0),.2+.6*dayPhase);
      vec2 dayOffset=(dayLocal-dayCenter)/vec2(.09+.15*depth,.075);
      float daySparkle=exp(-dot(dayOffset,dayOffset)*2.0)*step(.982,daySeed);
      float pulse=max(0.0,sin(time*(1.3+dayPhase*.8)+dayPhase*40.0+gradient.x*5.0-gradient.y*9.0));
      pulse=pow(pulse,6.0);
      float alongSun=(p.x-.89)/(.13+.11*depth);
      float sunPath=exp(-alongSun*alongSun);
      float dayIntensity=daySparkle*pulse*light*smoothstep(.558,.59,original.y)*(.17+.40*sunPath);
      color+=mix(vec3(.67,.82,.84),vec3(1.0,.87,.65),sunPath)*dayIntensity*(1.0-nightMix);

      }

      // Small stable lamp heads project through the scene camera. Only their reflections
      // use the displaced water sample, so a lamp stays round while its reflection ripples.
      if(nightMix>.001 && lanternDensity>0.0 && light>0.0){
      vec2 lampGrid=world*vec2(26.0,18.0),lampCell=floor(lampGrid);
      float seed=hash(lampCell+53.0),phase=hash(lampCell+29.0);
      vec2 center=vec2(.24+.52*hash(lampCell+11.0),.24+.52*phase);
      vec2 lampWorld=(lampCell+center)/vec2(26.0,18.0);
      float ribbonA=exp(-pow((lampWorld.x-.38*sin(lampWorld.y*2.7)-.13)/.25,2.0));
      float ribbonB=exp(-pow((lampWorld.x+.48*sin(lampWorld.y*1.8)-.68)/.28,2.0));
      float ribbonC=exp(-pow((lampWorld.x-.44*sin(lampWorld.y*1.3)+.76)/.27,2.0));
      float ribbon=max(ribbonA,max(ribbonB,ribbonC));
      float amount=clamp(lanternDensity,0.0,1.0);
      float present=step(1.0-amount*mix(.06,.57,ribbon),seed);
      vec2 lampPlane=(lampWorld-plane.xy)/(plane.zw-plane.xy);
      float bob=(texture2D(lakeHeight,clamp(lampPlane,0.0,1.0)).r*255.0-128.0)/30.0*.0012;
      vec2 lampBase=vec2(.5+camera.z*lampWorld.x/(photoSize.x/photoSize.y*lampWorld.y),camera.x+camera.z*(camera.y-bob)/lampWorld.y);
      vec2 imagePixels=photoSize*cover;
      float headLift=mix(1.0,2.0,depth);
      vec2 headUV=lampBase-vec2(0.0,headLift/imagePixels.y);
      vec2 headDelta=(original-headUV)*imagePixels;
      float radius=mix(.64,1.04,depth)*(.85+.25*phase);
      float head=exp(-dot(headDelta,headDelta)/(radius*radius));
      float halo=exp(-dot(headDelta,headDelta)/(radius*radius*7.0))*.10;
      float flare=(exp(-abs(headDelta.x)*5.0-abs(headDelta.y)*1.8)+exp(-abs(headDelta.y)*5.0-abs(headDelta.x)*1.8))*.075;
      vec2 reflectionDelta=(p-lampBase)*imagePixels;
      float tailLength=mix(2.2,7.0,depth);
      float reflection=exp(-reflectionDelta.x*reflectionDelta.x/(.4+.25*depth))*exp(-max(0.0,reflectionDelta.y)/tailLength)*step(.15,reflectionDelta.y);
      reflection*=.20*(.35+.65*pow(sin(reflectionDelta.y*1.7-time*1.3+phase*20.0),2.0));
      float steadiness=.92+.08*sin(time*.45+phase*20.0);
      float lampLight=(head+halo+flare+reflection)*present*steadiness*light*nightMix*smoothstep(.558,.585,original.y);
      vec3 lampColor=mix(vec3(1.0,.96,.84),vec3(1.0,.79,.50),hash(lampCell+41.0)*.42);
      color+=lampColor*lampLight*2.1;
      }
      gl_FragColor=vec4(color,1.0);
    }
  `;
  // Compile together, then poll completion without synchronously waiting on each shader.
  function compile(type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);return s;}
  async function initialize(){
    if(initializing||ready)return;
    initializing=true;
    const generation=++initGeneration;
    try{
      gl=water.getContext('webgl',{alpha:false,antialias:false,powerPreference:'low-power'});if(!gl)throw new Error('Scene unavailable');
      program=gl.createProgram();gl.attachShader(program,compile(gl.VERTEX_SHADER,vertex));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,fragment));gl.linkProgram(program);
      const parallel=gl.getExtension('KHR_parallel_shader_compile');
      if(parallel){
        while(!gl.getProgramParameter(program,parallel.COMPLETION_STATUS_KHR)){
          await new Promise(resolve=>setTimeout(resolve,16));
          if(generation!==initGeneration||!gl||gl.isContextLost())return;
        }
      }
      if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error('Scene unavailable');gl.useProgram(program);
      const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
      const attribute=gl.getAttribLocation(program,'position');gl.enableVertexAttribArray(attribute);gl.vertexAttribPointer(attribute,2,gl.FLOAT,false,0,0);
      for(const key of ['image','nightImage','nightMix','lanternDensity','lakeHeight','viewport','photoSize','camera','plane','gridSpacing','touch','drag','time','wind','swell','mist','light','motion'])locations[key]=gl.getUniformLocation(program,key);
      const texture=gl.createTexture();gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);textureSettings();gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,photo);gl.uniform1i(locations.image,0);
      heightTexture=gl.createTexture();gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,heightTexture);textureSettings();
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,cols,rows,0,gl.RGBA,gl.UNSIGNED_BYTE,pixels);gl.uniform1i(locations.lakeHeight,1);gl.activeTexture(gl.TEXTURE0);
      nightTexture=gl.createTexture();gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,nightTexture);textureSettings();gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,photo);gl.uniform1i(locations.nightImage,2);gl.activeTexture(gl.TEXTURE0);
      if(nightPhoto.complete&&nightPhoto.naturalWidth)uploadNight();
      gl.uniform2f(locations.photoSize,photo.naturalWidth,photo.naturalHeight);
      gl.uniform3f(locations.camera,camera.horizon,camera.height,camera.focal);
      gl.uniform4f(locations.plane,bounds.minX,bounds.minZ,bounds.maxX,bounds.maxZ);
      gl.uniform2f(locations.gridSpacing,spacingX,spacingZ);
      ready=true;resize();water.classList.add('ready');$('pauseToggle').hidden=false;
      $('motionNote').textContent=paused&&reduced.matches?'系统已启用减少动画。点击“继续动画”可播放山水背景。':sceneNote;
      syncPause();
      if(document.body.classList.contains('night'))loadNight();
    }catch(error){if(generation===initGeneration)failScene(error);}
    finally{if(generation===initGeneration)initializing=false;}
  }
  function loadScene(){
    if(sceneRequested||paused||!visible||document.hidden)return;
    sceneRequested=true;
    const key=source?.includes('cangshan-erhai-mobile.webp')?'dayMobile':'day';
    window.SceneImages.assign(photo,source,key,embeddedImages).catch(failScene);
  }
  function queueInitialization(){
    if(initQueued||initializing||ready||paused||!visible||document.hidden||!photo.naturalWidth)return;
    initQueued=true;
    // Let the static landscape and navigation paint before preparing animation.
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const run=()=>{initQueued=false;if(!paused&&visible&&!document.hidden)initialize();};
      if('requestIdleCallback'in window)requestIdleCallback(run,{timeout:1800});
      else setTimeout(run,150);
    }));
  }
  function failScene(error){
    ready=false;gl=null;paused=true;water.classList.remove('ready');$('pauseToggle').hidden=true;syncPause();
    $('sceneHint').textContent='背景动画暂不可用';
    $('motionNote').textContent=error.name==='SecurityError'?'浏览器限制了背景图片的动画读取。请确认 js 文件夹已完整更新。':'背景动画未能加载。请确认 css、js 和 assets 文件夹与首页一起保留，且浏览器支持 WebGL。';
    console.warn('山水背景初始化失败：'+error.name+' / '+error.message);
  }
  function textureSettings(){gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);}
  function uploadNight(){
    if(!gl||!nightTexture)return;
    try{gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,nightTexture);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,nightPhoto);nightReady=true;}
    catch(error){failNight(error);}
    finally{gl.activeTexture(gl.TEXTURE0);}
    if(ready)draw();
  }
  function failNight(error){
    nightLoading=false;nightReady=false;night=0;document.body.classList.remove('night');
    $('nightToggle').textContent='切换夜色';$('nightToggle').setAttribute('aria-pressed','false');
    $('motionNote').textContent='夜景图片未能加载，暂时保留晨光动画。请确认夜景资源已完整更新。';
    console.warn('山水夜景加载失败：'+error.message);
  }
  function loadNight(){
    if(nightLoading||nightReady)return;
    nightLoading=true;
    const mobile=smallScreen.matches;
    window.SceneImages.assign(nightPhoto,mobile?art.dataset.nightImageMobile:art.dataset.nightImage,mobile?'nightMobile':'night',embeddedImages).catch(failNight);
  }
  function resize(){
    width=innerWidth;height=innerHeight;
    const dpr=Math.min(devicePixelRatio||1,lightweight?1:1.5);
    const scale=lightweight?Math.min(dpr,Math.sqrt(200000/(width*height))):Math.min(dpr,1.25);
    water.width=Math.floor(width*scale);water.height=Math.floor(height*scale);
    birdsCanvas.width=Math.round(width*dpr);birdsCanvas.height=Math.round(height*dpr);ctx?.setTransform(dpr,0,0,dpr,0,0);
    const cover=Math.max(width/(photo.naturalWidth||1672),height/(photo.naturalHeight||940));
    const ratio=height/((photo.naturalHeight||940)*cover);shore=clamp((.55-(1-ratio)*.5)/ratio,.1,.85);
    heights.fill(0);velocity.fill(0);accumulator=0;birds=[];addFlock(width*.93,height*.22);
    // A few fine, wind-carried motes; the sample's sparse scale, without pixelating the scenery.
    motes=Array.from({length:width<600?9:18},()=>{
      const p=projection.screenToImage(random(0,1),random(.13,.51),width,height,photo.naturalWidth||1672,photo.naturalHeight||940);
      const z=random(1.2,4.2),aspect=(photo.naturalWidth||1672)/(photo.naturalHeight||940);
      return {x:(p.x-.5)*aspect*z/camera.focal,y:camera.height-(p.y-camera.horizon)*z/camera.focal,z,phase:random(0,Math.PI*2),speed:random(.7,1.4)};
    });
    draw();schedule();
  }
  function disturb(x,y,power=-.55,radius=.05){
    if(y<shore)return;
    const p=projection.screenToImage(x,y,width,height,photo.naturalWidth,photo.naturalHeight);
    const world=projection.imageToWorld(p.x,p.y,photo.naturalWidth/photo.naturalHeight);
    if(!world||world.x<bounds.minX||world.x>bounds.maxX||world.z<bounds.minZ||world.z>bounds.maxZ)return;
    const gx=(world.x-bounds.minX)/spacingX,gz=(world.z-bounds.minZ)/spacingZ;
    const rangeX=Math.ceil(radius*2.7/spacingX),rangeZ=Math.ceil(radius*2.7/spacingZ);
    for(let yy=Math.max(1,Math.floor(gz)-rangeZ);yy<Math.min(rows-1,gz+rangeZ);yy++){
      for(let xx=Math.max(1,Math.floor(gx)-rangeX);xx<Math.min(cols-1,gx+rangeX);xx++){
        const d=((xx-gx)*spacingX)**2+((yy-gz)*spacingZ)**2,index=yy*cols+xx;
        velocity[index]=clamp(velocity[index]+power*Math.exp(-d/(radius*radius)),-1.2,1.2);
      }
    }
  }
  function simulate(dt){
    accumulator+=dt;
    let steps=0;
    while(accumulator>=1/60 && steps++<5){
      for(let y=1;y<rows-1;y++)for(let x=1;x<cols-1;x++){
        const i=y*cols+x;
        const lapX=heights[i-1]+heights[i+1]-2*heights[i];
        const lapZ=heights[i-cols]+heights[i+cols]-2*heights[i];
        const edge=Math.min(x,cols-1-x,y,rows-1-y);
        velocity[i]=(velocity[i]+lapX*weightX+lapZ*weightZ)*(edge<5?.85:.983);
      }
      for(let i=0;i<length;i++)heights[i]=clamp(heights[i]+velocity[i],-2.5,2.5);
      accumulator-=1/60;
    }
    if(clock>nextWind){disturb(random(.1,.9),random(shore+.05,.92),-.009,.07);nextWind=clock+2.4;}
    if(touch.held&&touch.region==='water'&&clock-lastStroke>.12){disturb(touch.x,touch.y,-.045,.04);lastStroke=clock;}
  }
  function draw(){
    if(ready){
      for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
        const i=y*cols+x,j=i*4;
        const dx=(heights[y*cols+Math.min(cols-1,x+1)]-heights[y*cols+Math.max(0,x-1)])*.5;
        const dy=(heights[Math.min(rows-1,y+1)*cols+x]-heights[Math.max(0,y-1)*cols+x])*.5;
        pixels[j]=clamp(128+heights[i]*30,0,255);pixels[j+1]=clamp(128+dx*64,0,255);pixels[j+2]=clamp(128+dy*64,0,255);pixels[j+3]=255;
      }
      gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,heightTexture);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,cols,rows,gl.RGBA,gl.UNSIGNED_BYTE,pixels);gl.activeTexture(gl.TEXTURE0);
      gl.viewport(0,0,water.width,water.height);gl.uniform2f(locations.viewport,width,height);gl.uniform1f(locations.time,clock);
      gl.uniform1f(locations.wind,config.speed/100);gl.uniform1f(locations.swell,config.density/65);gl.uniform1f(locations.mist,config.mist/40);gl.uniform1f(locations.light,config.glow/60);
      gl.uniform1f(locations.nightMix,nightReady?night:0);
      gl.uniform1f(locations.lanternDensity,config.lanterns/100);
      const age=touch.held&&touch.region==='mountain'?Math.min(1.25,clock-touch.started):clock-touch.started;
      gl.uniform1f(locations.motion,reduced.matches&&paused?0:1);gl.uniform4f(locations.touch,touch.x,touch.y,touch.force,age);gl.uniform2f(locations.drag,touch.dx,touch.dy);
      gl.drawArrays(gl.TRIANGLES,0,6);
    }
    if(ctx){ctx.clearRect(0,0,width,height);ctx.globalAlpha=.65*(1-night*.8);ctx.strokeStyle='#243d45';ctx.lineWidth=1.25;
      for(const b of birds){const flap=Math.sin(clock*5.6+b.phase)*b.size*.8;ctx.beginPath();ctx.moveTo(b.x-b.size,b.y-flap);ctx.quadraticCurveTo(b.x-b.size*.3,b.y-b.size*.2,b.x,b.y);ctx.quadraticCurveTo(b.x+b.size*.3,b.y-b.size*.2,b.x+b.size,b.y-flap);ctx.stroke();}
      for(const m of motes){
        const cover=Math.max(width/photo.naturalWidth,height/photo.naturalHeight),aspect=photo.naturalWidth/photo.naturalHeight;
        const rx=width/(photo.naturalWidth*cover),ry=height/(photo.naturalHeight*cover);
        const driftX=m.x+clock*.007*(.5+config.speed/60)*m.speed;
        const p={x:.5+camera.focal*driftX/(aspect*m.z),y:camera.horizon+camera.focal*(camera.height-m.y-Math.sin(clock*.22+m.phase)*.008)/m.z};
        const x=(((p.x-(1-rx)*(width<600?.60:.55))/rx*width)%(width+12)+width+12)%(width+12)-6;
        const y=(p.y-(1-ry)*.5)/ry*height;
        const fade=Math.max(0,Math.sin(clock*.7+m.phase));
        ctx.globalAlpha=fade*fade*.32*(config.glow/60)*(1-night*.65);
        ctx.fillStyle=m.z<2.4?'#eee5ca':'#cddfdd';
        const size=clamp(.002*camera.focal*photo.naturalHeight*cover/m.z,.35,1.7);ctx.fillRect(x,y,size,size);
      }
      ctx.globalAlpha=1;
    }
  }
  function addFlock(x=width+15,y=random(height*.12,height*.3)){for(let i=0;i<5;i++)birds.push({x:x+i*26,y:y+Math.abs(i-2)*8,size:random(3,5),speed:random(34,45),phase:random(0,6)});}
  function frame(now){
    raf=0;if(paused||scrolling||!visible||document.hidden||!ready){previous=0;return;}
    if(!previous)previous=now;
    if(now-previous>=frameInterval){const dt=Math.min((now-previous)/1000,.075);previous=now;clock+=dt;simulate(dt);
      night+=(Number(document.body.classList.contains('night')&&nightReady)-night)*Math.min(1,dt*2);
      for(const b of birds){b.x-=dt*b.speed;b.y+=Math.sin(clock*.6+b.phase)*dt*1.8;}birds=birds.filter(b=>b.x>-20);
      if(clock>nextFlock){if(birds.length<10)addFlock();nextFlock=clock+random(13,20);}draw();
    }schedule();
  }
  function stop(){cancelAnimationFrame(raf);raf=0;previous=0;}
  function schedule(){
    if(paused||scrolling||!visible||document.hidden)return;
    if(!ready){loadScene();if(photo.complete&&photo.naturalWidth)queueInitialization();return;}
    if(!raf)raf=requestAnimationFrame(frame);
  }
  function release(){if(touch.held&&touch.region==='mountain'&&clock-touch.started>1.25)touch.started=clock-1.25;touch.held=false;}
  function syncPause(){document.body.classList.toggle('paused',paused);$('pauseToggle').textContent=paused?'继续动画':'暂停动画';$('pauseToggle').setAttribute('aria-pressed',String(paused));$('sceneHint').textContent=paused?'动画已暂停':ready?'点水拨动倒影 · 点山吹动云雾':'苍山 · 洱海';if(paused){release();stop();draw();}else schedule();}
  function panel(open){$('settings').hidden=!open;$('settingsToggle').setAttribute('aria-expanded',String(open));(open?$('settingsClose'):$('settingsToggle')).focus();}
  function position(event){return {x:clamp(event.clientX/width,0,1),y:clamp(event.clientY/height,0,1)};}
  function eligible(event){return ready&&visible&&!paused&&event.clientY<height&&scrollY<height*.5&&!event.target.closest('a,button,input,textarea,.settings,.section,.showcase-head,.carousel-track,.carousel-controls,.profile-card,.profile-interests,footer,.site-header,.music-panel,.music-mini,.modal-overlay');}
  addEventListener('pointerdown',event=>{
    if(!eligible(event))return;
    const p=position(event);touch.x=p.x;touch.y=p.y;touch.dx=touch.dy=0;touch.held=true;touch.region=p.y>shore?'water':'mountain';
    if(touch.region==='water'){touch.force=0;disturb(p.x,p.y,-.55,.05);lastStroke=clock;}
    else{touch.force=1;touch.started=clock;}
  },{passive:true});
  addEventListener('pointermove',event=>{
    if(!eligible(event))return;
    const p=position(event);
    if(touch.held&&touch.region==='mountain'){touch.dx=clamp(p.x-touch.x,-.13,.13);touch.dy=clamp(p.y-touch.y,-.10,.10);}
    else if(p.y>shore&&clock-lastStroke>(touch.held?.07:.18)){disturb(p.x,p.y,touch.held?-.12:-.009,touch.held?.035:.025);lastStroke=clock;if(touch.held){touch.x=p.x;touch.y=p.y;}}
  },{passive:true});
  addEventListener('pointerup',release);addEventListener('pointercancel',release);addEventListener('blur',release);
  document.documentElement.addEventListener('pointerleave',release);
  $('pauseToggle').addEventListener('click',()=>{paused=!paused;syncPause();});
  $('settingsToggle').addEventListener('click',()=>panel($('settings').hidden));$('settingsClose').addEventListener('click',()=>panel(false));
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('settings').hidden)panel(false);});
  document.addEventListener('click',e=>{if(!$('settings').hidden&&!$('settings').contains(e.target)&&!$('settingsToggle').contains(e.target)){$('settings').hidden=true;$('settingsToggle').setAttribute('aria-expanded','false');}});
  for(const key of Object.keys(config))$(key).addEventListener('input',e=>{config[key]=Number(e.target.value);$(key+'Value').value=config[key]+'%';if(paused)draw();});
  $('sceneToggle').addEventListener('click',()=>{const only=document.body.classList.toggle('scene-only');$('sceneToggle').textContent=only?(document.body.classList.contains('collection-page')?'显示内容':'显示首页'):'只看风景';$('sceneToggle').setAttribute('aria-pressed',String(only));if(only)scrollTo({top:0,behavior:'instant'});});
  document.querySelectorAll('.nav-links a, a[href="#blog"], a[data-animate], .brand').forEach(a=>a.addEventListener('click',()=>{document.body.classList.remove('scene-only');$('sceneToggle').textContent='只看风景';$('sceneToggle').setAttribute('aria-pressed','false');}));
  $('nightToggle').addEventListener('click',()=>{const n=document.body.classList.toggle('night');if(n&&ready)loadNight();$('nightToggle').textContent=n?'切换晨光':'切换夜色';$('nightToggle').setAttribute('aria-pressed',String(n));if(paused){night=Number(n);draw();}});
  $('reset').addEventListener('click',()=>{Object.assign(config,defaultConfig);for(const key of Object.keys(config)){$(key).value=config[key];$(key+'Value').value=config[key]+'%';}heights.fill(0);velocity.fill(0);release();touch.force=touch.dx=touch.dy=0;touch.started=-10;document.body.classList.remove('night');$('nightToggle').textContent='切换夜色';$('nightToggle').setAttribute('aria-pressed','false');night=0;paused=lightweight||reduced.matches||saveData;syncPause();draw();});
  let scrollTimer;
  if(lightweight)addEventListener('scroll',()=>{scrolling=true;release();stop();clearTimeout(scrollTimer);scrollTimer=setTimeout(()=>{scrolling=false;schedule();},200);},{passive:true});
  let timer;addEventListener('resize',()=>{clearTimeout(timer);timer=setTimeout(resize,120);});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){release();stop();}else schedule();});
  if('IntersectionObserver'in window)new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;if(!visible){release();stop();}else schedule();}).observe(document.querySelector('.hero'));
  reduced.addEventListener('change',()=>{paused=lightweight||reduced.matches||saveData;syncPause();});
  water.addEventListener('webglcontextlost',e=>{e.preventDefault();initGeneration++;initializing=false;ready=false;paused=true;water.classList.remove('ready');$('pauseToggle').hidden=true;syncPause();});
  water.addEventListener('webglcontextrestored',()=>{paused=lightweight||reduced.matches||saveData;$('pauseToggle').hidden=false;syncPause();});
  nightPhoto.onload=uploadNight;nightPhoto.onerror=()=>failNight(new Error('Night image could not be decoded'));
  photo.onload=queueInitialization;photo.onerror=()=>failScene(new Error('Day image could not be decoded'));
  if(paused)$('motionNote').textContent=reduced.matches?'系统已启用减少动画。点击“继续动画”可播放山水背景。':saveData?'已开启节省流量，先显示静态风景。点击“继续动画”可播放山水背景。':'手机默认显示静态风景，滑动更流畅。点击“继续动画”可播放山水背景。';
  resize();syncPause();
})();

;
/* js/blog-search.js */
/* Local full-text search. The article index is loaded only when a search field is used. */
(() => {
  'use strict';
  const normalize = text => String(text).normalize('NFKC').toLocaleLowerCase();
  const terms = query => normalize(query).trim().split(/\s+/u).filter(Boolean);
  const escape = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const documents = new Map();
  let indexPromise;

  function documentFor(post) {
    return documents.get(post.id) || {text: post.content, normalized: normalize(post.content)};
  }
  function find(posts, query) {
    const tokens = terms(query);
    return posts.map(post => {
      const title = normalize(post.title), summary = normalize(post.content);
      const text = documentFor(post).normalized;
      const haystack = `${title} ${summary} ${text}`;
      if (!tokens.every(token => haystack.includes(token))) return null;
      const score = tokens.reduce((n, token) => n + (title.includes(token) ? 8 : summary.includes(token) ? 3 : 1), 0);
      return {post, score};
    }).filter(Boolean).sort((a, b) => b.score - a.score || String(b.post.date).localeCompare(String(a.post.date))).map(item => item.post);
  }
  function excerpt(post, query) {
    const tokens = terms(query);
    if (!tokens.length || tokens.some(t => normalize(post.content).includes(t))) return post.content;
    const {text, normalized} = documentFor(post);
    const positions = tokens.map(t => normalized.indexOf(t)).filter(n => n >= 0);
    if (!positions.length) return post.content;
    const start = Math.max(0, Math.min(...positions) - 28), end = Math.min(text.length, start + 130);
    return `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  }
  function highlight(text, query) {
    const tokens = terms(query).sort((a, b) => b.length - a.length);
    if (!tokens.length) return escape(text);
    // Escape regular-expression syntax before matching; HTML is always escaped separately.
    const pattern = tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const expression = new RegExp(`(${pattern})`, 'giu');
    return String(text).split(expression).map((part, i) => i % 2 ? `<mark>${escape(part)}</mark>` : escape(part)).join('');
  }
  function loadIndex() {
    if (indexPromise) return indexPromise;
    indexPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'js/blog-search-index.js?v=20261216-essays-v1';
      script.onload = () => {
        if (!Array.isArray(globalThis.ChenCBlogIndex)) { reject(new Error('Invalid index')); return; }
        globalThis.ChenCBlogIndex.forEach(item => documents.set(item.id, {text:item.text, normalized:normalize(item.text)}));
        resolve();
      };
      script.onerror = () => { script.remove(); indexPromise = null; reject(new Error('Index unavailable')); };
      document.head.append(script);
    });
    return indexPromise;
  }

  function connect({getPosts, onQuery, destination}) {
    const forms = [...document.querySelectorAll('[data-blog-search]')];
    const navbar = document.querySelector('.nav-search');
    const navInput = navbar.querySelector('input');
    const panel = document.getElementById('navSearchResults');
    const list = document.getElementById('navSearchList');
    const status = document.getElementById('navSearchStatus');
    let query = '', active = -1, matches = [], composing = false, timer;

    function close() {
      panel.hidden = true;
      navInput.setAttribute('aria-expanded', 'false');
      navInput.removeAttribute('aria-activedescendant');
      active = -1;
    }
    function preview() {
      if (document.activeElement !== navInput || !query.trim() || composing) { close(); return; }
      matches = find(getPosts(), query).filter(p => destination(p));
      active = -1;
      navInput.removeAttribute('aria-activedescendant');
      status.textContent = matches.length ? `找到 ${matches.length} 篇文章` : '没有找到文章，换个关键词试试';
      list.innerHTML = matches.slice(0, 4).map((p, i) => `<li role="option" aria-selected="false" id="search-result-${i}"><a tabindex="-1" href="${escape(destination(p))}"><span class="search-result-meta">${p.category === 'study' ? '学习' : '生活'} · ${escape(p.date.replaceAll('/', '.'))}</span><strong>${highlight(p.title, query)}</strong><span class="search-result-excerpt">${highlight(excerpt(p, query), query)}</span><span class="search-result-arrow" aria-hidden="true">↗</span></a></li>`).join('');
      navbar.querySelector('[data-search-all]').hidden = !matches.length;
      panel.hidden = false;
      navInput.setAttribute('aria-expanded', 'true');
    }
    function change(value, source) {
      query = value;
      forms.forEach(form => {
        const input = form.querySelector('input');
        if (input !== source) input.value = value;
        form.querySelector('[data-search-clear]').hidden = !value;
      });
      onQuery(value.trim());
      preview();
    }
    function refreshIndex() {
      loadIndex().then(() => {
        forms.forEach(f => f.querySelector('[data-search-hint]').textContent = '搜索全部文章 · 标题 / 正文');
        onQuery(query.trim());
        preview();
      }).catch(() => {
        forms.forEach(f => f.querySelector('[data-search-hint]').textContent = '正文索引暂不可用 · 可搜索标题和摘要');
      });
    }
    forms.forEach(form => {
      const input = form.querySelector('input');
      input.addEventListener('focus', () => { refreshIndex(); preview(); });
      input.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); close(); });
      input.addEventListener('compositionend', () => { composing = false; change(input.value, input); });
      input.addEventListener('input', event => {
        clearTimeout(timer);
        form.querySelector('[data-search-clear]').hidden = !input.value;
        if (!event.isComposing && !composing) timer = setTimeout(() => change(input.value, input), 80);
      });
      // Native search cancellation (including the browser's clear affordance).
      input.addEventListener('search', () => { if (!composing) { clearTimeout(timer); change(input.value, input); } });
      form.querySelector('[data-search-clear]').addEventListener('click', () => { clearTimeout(timer); change('', input); input.value = ''; input.focus(); });
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (composing) return;
        clearTimeout(timer); change(input.value, input);
        document.querySelector('[data-filter="all"]').click();
        input.blur(); close();
        document.getElementById('blog').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block:'start'});
      });
      input.addEventListener('keydown', event => {
        if (event.isComposing || composing || event.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); input.blur(); close(); }
        if (input !== navInput || panel.hidden) return;
        const options = [...list.querySelectorAll('[role="option"]')];
        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length) {
          event.preventDefault();
          active = (active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
          options.forEach((option, i) => option.setAttribute('aria-selected', String(i === active)));
          navInput.setAttribute('aria-activedescendant', options[active].id);
          options[active].scrollIntoView({block:'nearest'});
        }
        if (event.key === 'Enter' && active >= 0) { event.preventDefault(); options[active].querySelector('a').click(); }
      });
    });
    // Keep touch/click navigation in the suggestions alive when the input loses focus.
    navbar.addEventListener('focusout', event => {
      if (event.relatedTarget) { if (!navbar.contains(event.relatedTarget)) close(); }
      else setTimeout(() => { if (!navbar.contains(document.activeElement)) close(); },200);
    });
    document.addEventListener('pointerdown', event => { if (!navbar.contains(event.target)) close(); });
    return {refresh: () => { onQuery(query.trim()); preview(); }};
  }
  globalThis.ChenCBlogSearch = {find, excerpt, highlight, connect};
})();

;
/* js/app.js */
(() => {
  'use strict';
  const STORAGE_KEY = 'chengc_posts';
  const DEFAULT_POSTS = [
  {
    "id": "he-yi-wei-bei",
    "title": "何以为“贝”",
    "category": "life",
    "content": "从“财、货、购、贸”到“贤、质、责、赠、赏”，一枚小小的贝壳里藏着中国人的财富哲学：器物之财之外，更有品性、担当与分享的重量。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/he-yi-wei-bei.html"
  },
  {
    "id": "xiyu-yu-haifeng",
    "title": "在细雨与海风之间",
    "category": "life",
    "content": "东亚人并非不善表达爱，只是习惯把深情化作绵长无声的细雨。农耕的守候与海洋的坦率并不对立，成熟的爱既要有长久陪伴的定力，也要有及时说出口的勇气。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/xiyu-yu-haifeng.html"
  },
  {
    "id": "shijian-zhishi-liubai",
    "title": "时间只是留白",
    "category": "life",
    "content": "“时间会治愈一切”更像一句温柔的宽慰。时间本身并无治愈的力量，真正让人走出伤痛的，是在时间里主动生出的觉醒、接纳与重建；时间递来一张白纸，执笔的始终是自己。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/shijian-zhishi-liubai.html"
  },
  {
    "id": "mingzhi-cibudayi",
    "title": "明知词不达意，依然奔赴表达",
    "category": "life",
    "content": "语言注定无法完整承载心意，可表达的意义正在于向内澄清自己、向外抵达他人、向远留出理解的缝隙。哪怕只传达七分，那份“我愿意向你敞开”的信号，本身就已抵达。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/mingzhi-cibudayi.html"
  },
  {
    "id": "zhenglong-jiangsi",
    "title": "在升温的蒸笼里，别只顾着吞咽姜丝",
    "category": "life",
    "content": "蒸笼里的螃蟹把姜丝当成自救，却在麻木中错失觉醒。人也常常用短视频、消费刺激等廉价慰藉敷衍深层焦虑；真正的清醒，是郑重对待“不舒服”，看清处境、直面根源。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/zhenglong-jiangsi.html"
  },
  {
    "id": "mingyue-ben-wusi",
    "title": "明月本无私，何必向影求",
    "category": "life",
    "content": "“独不照我”与“不独照我”之痛，都源于把自我价值拴在明月的垂青上。明月高悬而无私，成熟是在冷落时自持、在共享时坦荡，不必借月色证明自己的光芒。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/mingyue-ben-wusi.html"
  },
  {
    "id": "chark-web-launch",
    "title": "Chark 网页端上线：在浏览器里和 Chark 聊天",
    "category": "life",
    "content": "Chark 第一次有了能直接在浏览器里用的网页端：邮箱验证码登录，可在 1.5 / 1.4 / 1.3 三个版本间切换，某个模型服务卡住时自动换到备用供应商；聊天记录按账号存在云端，可回看或删除。目前是纯文本对话，图像、文件能力与客户端仍在推进。",
    "date": "2026/12/12",
    "builtin": true,
    "url": "posts/chark-web-launch.html"
  },
  {
    "id": "whale-chan-qq",
    "title": "把一只大肥鱼养进 QQ",
    "category": "life",
    "content": "用 AstrBot、NapCat 和 DeepSeek 给 QQ 接了一只大肥鱼：套人设、配表情包，搬上云服务器常驻，还用代码手写了一部虚拟手机给她自己玩。",
    "date": "2026/10/20",
    "builtin": true,
    "url": "posts/whale-chan-qq.html"
  },
  {
    "id": "beacon-relay",
    "title": "烽火来信：把七道逻辑题写成一封军报",
    "category": "life",
    "content": "一个不联网、不考知识的离线推理小游戏：七座烽火燧台七道纯纸上逻辑题，从五人排序到十札联合，答错收坏收据、答对点回火，全程靠枚举验证答案唯一。",
    "date": "2026/10/16",
    "builtin": true,
    "url": "posts/beacon-relay.html"
  },
  {
    "id": "ai-web-security",
    "title": "大模型“动手”之后：AI 安全与 Web 安全正在变成同一件事",
    "category": "study",
    "content": "当大模型开始替你操作网页和工具，AI 安全与 Web 安全就不再是两条平行线。这篇安全笔记整理了一篇跨层安全研究综述：间接提示注入、检索知识污染、不当输出处理与过度代理，以及防御的落点。",
    "date": "2026/10/04",
    "builtin": true,
    "url": "posts/ai-web-security.html"
  },
  {
    "id": "building-this-site",
    "title": "我的小站是这样搭的：静态页面、博客系统与发布流程",
    "category": "life",
    "content": "一个人维护的静态小站，如何组织博客、动画与作品入口，再通过本地资源打包和 GitHub Pages 发布？本文保留早期建站记录，并补充当前流程。",
    "date": "2026/10/03",
    "builtin": true,
    "url": "posts/building-this-site.html"
  },
  {
    "id": "multi-book-qa",
    "title": "我把 6 本书的知识点，做成了一个离线问答台",
    "category": "study",
    "content": "最初的本地检索问答台，现已升级为本地检索 + DeepSeek 在线回答：6 本教材、326 条知识点，提供章节引用、生成失败回退和数据去向说明。",
    "date": "2026/09/22",
    "builtin": true,
    "url": "posts/multi-book-qa.html"
  },
  {
    "id": "linux-commands",
    "title": "Linux 命令速查：增删查改，一篇讲清楚",
    "category": "study",
    "content": "整理 WSL / Linux 终端里最常用的文件操作命令，按查、增、改、删四类分类，每条都配了人话解释，附 nano 与 vi 编辑器用法。",
    "date": "2026/09/18",
    "builtin": true,
    "url": "posts/linux-commands.html"
  },
  {
    "id": "schedule-query",
    "title": "我开源了一个「空课查询系统」",
    "category": "study",
    "content": "一个纯前端的空课查询网页，支持课节多选、全天交集与值班表，选择周数、星期、课节即可查看该时段有空的干事与干部名单，MIT 开源。",
    "date": "2026/09/14",
    "builtin": true,
    "url": "posts/schedule-query.html"
  },
  {
    "id": "summer-support-teaching",
    "title": "我的“三下乡”丨岁月留夏韵，支教启新程",
    "category": "life",
    "content": "七日乡村支教里，少儿编程启蒙、红色诗歌朗诵和文艺展演串起了一段双向成长的青春记忆。",
    "date": "2026/08/13",
    "builtin": true,
    "url": "posts/summer-support-teaching.html"
  },
  {
    "id": "painting-the-countryside",
    "title": "我的“三下乡”丨以丹青妆乡野，以热爱润童心",
    "category": "life",
    "content": "从支教课堂到“和美石章”墙绘，再到雨中的文艺展演，一次乡村实践记录了陪伴、协作与成长。",
    "date": "2026/07/24",
    "builtin": true,
    "url": "posts/painting-the-countryside.html"
  },
  {
    "id": "hello-world",
    "title": "Hello World",
    "category": "life",
    "content": "你好，世界！欢迎来到 ChenC 的网站。这是我的第一篇博客，也是这个数字空间正式启程的记录。",
    "date": "2026/06/19",
    "builtin": true,
    "url": "posts/hello-world.html"
  }
];
  let currentFilter = 'all', searchQuery = '', posts = [];
  const $ = id => document.getElementById(id);
  function loadPosts() {
    try {
      const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      const local = Array.isArray(data) ? data.filter(p => p && typeof p.id === 'string' && typeof p.title === 'string' && typeof p.content === 'string' && typeof p.date === 'string' && ['study', 'life'].includes(p.category)) : [];
      // Built-in entries always retain their canonical destinations. Local records stay intact.
      const custom = local.filter(p => !DEFAULT_POSTS.some(d => d.id === p.id));
      posts = [...custom, ...DEFAULT_POSTS];
    } catch { posts = [...DEFAULT_POSTS]; }
  }
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = String(text);
    return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function destination(post) {
    if (typeof post.url !== 'string' || !post.url.trim()) return '';
    try {
      const url = new URL(post.url, location.href);
      return ['http:', 'https:', 'file:'].includes(url.protocol) ? post.url : '';
    } catch { return ''; }
  }
  function renderPosts() {
    const candidates = posts.filter(p => currentFilter === 'all' || p.category === currentFilter);
    const search = globalThis.ChenCBlogSearch;
    const shown = search ? search.find(candidates, searchQuery) : candidates.filter(p => !searchQuery || `${p.title} ${p.content}`.toLowerCase().includes(searchQuery)).sort((a,b) => String(b.date).localeCompare(String(a.date)));
    $('postCount').textContent = searchQuery ? `找到 ${shown.length} / ${posts.length} 篇` : `共 ${shown.length} 条`;
    if (!shown.length) {
      $('postsContainer').innerHTML = '<div class="empty-state"><strong>没有找到匹配记录</strong><p>换个关键词或分类试试。</p></div>';
      return;
    }
    $('postsContainer').innerHTML = shown.map(p => {
      const url = destination(p), id = escapeHtml(p.id), title = escapeHtml(p.title);
      const displayTitle = search ? search.highlight(p.title, searchQuery) : title;
      const snippet = searchQuery && search ? search.excerpt(p, searchQuery) : p.content;
      const displayContent = search ? search.highlight(snippet, searchQuery) : escapeHtml(snippet);
      const info = `<div class="post-top"><span class="post-tag tag-${p.category}">${p.category === 'study' ? '学习' : '生活'}</span><time>${escapeHtml(p.date.replaceAll('/', '.'))}</time></div><h3 class="post-title">${displayTitle}</h3><p class="post-content" id="content-${id}">${displayContent}</p>`;
      const body = url ? `<a class="post-link" href="${escapeHtml(url)}">${info}<span class="read-more">阅读全文 <span aria-hidden="true">↗</span></span></a>` : `<div class="local-post">${info}<button class="text-button" type="button" data-expand="${id}" aria-expanded="false" aria-controls="content-${id}">展开全文 ↓</button></div>`;
      return `<article class="post-card" data-post-id="${id}">${body}${p.builtin ? '' : `<div class="post-actions"><button class="delete-btn" type="button" data-delete-id="${id}" aria-label="删除《${title}》">删除</button></div>`}</article>`;
    }).join('');
  }
  document.querySelectorAll('.filter-btn').forEach(button => button.addEventListener('click', () => {
    currentFilter = button.dataset.filter;
    document.querySelectorAll('.filter-btn').forEach(b => {
      const active = b.dataset.filter === currentFilter;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    renderPosts();
  }));
  if (!globalThis.ChenCBlogSearch) $('searchInput').addEventListener('input', event => { searchQuery = event.target.value.trim().toLowerCase(); renderPosts(); });
  $('postsContainer').addEventListener('click', event => {
    const expand = event.target.closest('[data-expand]');
    if (expand) {
      const open = expand.closest('.post-card').classList.toggle('expanded');
      expand.setAttribute('aria-expanded', String(open));
      expand.textContent = open ? '收起全文 ↑' : '展开全文 ↓';
    }
    const remove = event.target.closest('[data-delete-id]');
    if (!remove || !confirm('确定要删除这条记录吗？')) return;
    const next = posts.filter(p => p.id !== remove.dataset.deleteId || p.builtin);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); posts = next; renderPosts(); }
    catch { alert('保存失败：浏览器存储不可用或空间已满。'); }
  });
  const menu = $('menuToggle'), links = $('navLinks');
  function setMenu(open) {
    links.classList.toggle('open', open);
    menu.setAttribute('aria-expanded', String(open));
    menu.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
  }
  menu.addEventListener('click', () => setMenu(!links.classList.contains('open')));
  links.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setMenu(false)));
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && links.classList.contains('open')) { setMenu(false); menu.focus(); } });
  document.addEventListener('click', event => { if (!event.target.closest('.nav-shell')) setMenu(false); });
  $('backToTop').addEventListener('click', () => scrollTo({top:0, behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'}));
  const header = document.querySelector('.site-header');
  const refreshHeader = () => header.classList.toggle('scrolled', scrollY > 40);
  addEventListener('scroll', refreshHeader, {passive:true}); refreshHeader();
  loadPosts(); renderPosts();
  globalThis.ChenCBlogSearch?.connect({getPosts: () => posts, destination, onQuery: query => { searchQuery = query; renderPosts(); }});
})();

;
/* js/search-firefly.js */
/* The character stays beside the text caret, with its sword tip anchored to it. */
(() => {
  'use strict';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const coarse = matchMedia('(pointer: coarse)');
  const widgets = [...document.querySelectorAll('[data-blog-search]')];
  const states = [];
  const measure = document.createElement('canvas').getContext('2d');
  const viewport = window.visualViewport;
  let viewportHeight = viewport?.height || innerHeight;
  let scrollTimer;
  document.addEventListener('pointerdown', () => clearTimeout(scrollTimer), {passive:true});

  widgets.forEach(form => {
    const input = form.querySelector('input');
    const control = form.querySelector('.search-control');
    const sprite = form.querySelector('.search-firefly');
    const movie = sprite.querySelector('video');
    const canvas = form.querySelector('.search-effects');
    const ctx = canvas.getContext('2d');
    const state = {form,input,control,movie,sprite,canvas,ctx,visible:true,frame:0,active:false,target:50,last:0,width:0,height:0,caretY:28,fieldRight:0,collapseTimer:0};
    states.push(state);
    movie.muted = true;
    sprite.hidden = true;
    movie.defaultPlaybackRate = movie.playbackRate = 0.5;
    movie.addEventListener('error', () => { movie.poster = 'assets/firefly-official-pixel.png'; });

    function caret() {
      if (!measure) return;
      const inputBox = input.getBoundingClientRect(), box = control.getBoundingClientRect();
      const styles = getComputedStyle(input);
      measure.font = `${styles.fontWeight} ${styles.fontSize} ${styles.fontFamily}`;
      if ('fontKerning' in measure) measure.fontKerning = styles.fontKerning;
      // type=text retains selectionStart on Safari/Chromium, unlike type=search in some engines.
      const selection = (input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd) ?? input.value.length;
      const text = input.value.slice(0, selection);
      const spacing = parseFloat(styles.letterSpacing) || 0;
      state.target = Math.max(inputBox.left - box.left, Math.min(inputBox.right - box.left - 2,
        inputBox.left - box.left + measure.measureText(text).width + text.length * spacing - input.scrollLeft));
      state.caretY = inputBox.top - box.top + inputBox.height / 2;
      state.fieldRight = inputBox.right - box.left;
    }
    function resize() {
      const rect = control.getBoundingClientRect();
      state.width = rect.width; state.height = rect.height;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(rect.width * dpr); canvas.height = Math.round(rect.height * dpr);
      ctx?.setTransform(dpr,0,0,dpr,0,0);
      caret();
      if (state.active) position();
    }
    function stop() {
      cancelAnimationFrame(state.frame); state.frame = 0; state.last = 0;
      movie.pause();
      ctx?.clearRect(0,0,state.width,state.height);
    }
    function play() {
      if (!state.active || !state.visible || document.hidden) return;
      if (reduced.matches) { movie.poster = 'assets/firefly-official-pixel.png'; movie.pause(); caret(); position(true); return; }
      if (!movie.src && !movie.error) { movie.src = 'assets/firefly-official-pixel-loop.mp4'; movie.load(); }
      movie.play().catch(() => { movie.poster = 'assets/firefly-official-pixel.png'; });
      if (!state.frame) state.frame = requestAnimationFrame(tick);
    }
    function position() {
      const width = 36, height = 32, swordX = width * .12, swordY = height * .34;
      const bodyFitsRight = state.target + width - swordX <= state.fieldRight;
      const x = state.target - (bodyFitsRight ? swordX : width - swordX);
      sprite.style.transform = `translate(${x.toFixed(2)}px,${(state.caretY-swordY).toFixed(2)}px) scaleX(${bodyFitsRight ? 1 : -1})`;
      return bodyFitsRight ? 1 : -1;
    }
    function tick(now) {
      state.frame = 0;
      if (!state.active || !state.visible || document.hidden || reduced.matches) { stop(); return; }
      // Decorative work is capped at 30 FPS, including high-refresh-rate phones.
      if (now - state.last < 33) { state.frame = requestAnimationFrame(tick); return; }
      state.last = now;
      caret();
      const facing = position();
      if (ctx) {
        ctx.clearRect(0,0,state.width,state.height);
        const phase = now % 870;
        if (phase < 170) {
          const x = state.target, y = state.caretY, radius = 3 + phase / 40;
          ctx.strokeStyle = '#b5f4d1';ctx.lineWidth = 1.4;ctx.globalAlpha = (1-phase/170)*.8;
          ctx.beginPath();ctx.moveTo(x+facing*9,y-6);ctx.lineTo(x,y);ctx.stroke();
          for (const [dx,dy] of [[-1,-1],[1,-.7],[.4,1]]) {
            ctx.beginPath();ctx.moveTo(x+dx*radius,y+dy*radius);ctx.lineTo(x+dx*(radius+3),y+dy*(radius+3));ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }
      }
      state.frame = requestAnimationFrame(tick);
    }
    input.addEventListener('focus', () => {
      clearTimeout(state.collapseTimer); sprite.hidden = false;
      state.active = true; viewportHeight = Math.max(viewportHeight, viewport?.height || innerHeight);
      document.body.classList.add('search-active');
      form.classList.add('search-engaged');
      resize(); position(true); play();
    });
    input.addEventListener('blur', () => {
      state.active = false; sprite.hidden = true;stop();
      document.body.classList.remove('search-keyboard');
    });
    form.addEventListener('focusout', () => {
      clearTimeout(state.collapseTimer);
      // A result tap must keep its position between pointerdown and click.
      // Hide/pause the character immediately, but collapse only after focus leaves the form.
      state.collapseTimer = setTimeout(() => {
        if (form.contains(document.activeElement)) return;
        form.classList.remove('search-engaged');
        if (!states.some(s => s.form.classList.contains('search-engaged'))) document.body.classList.remove('search-active');
      },200);
    });
    form.addEventListener('submit', () => {
      clearTimeout(state.collapseTimer);
      state.active = false; sprite.hidden = true;stop();
      form.classList.remove('search-engaged');
      document.body.classList.remove('search-keyboard');
      if (!states.some(s => s.active)) document.body.classList.remove('search-active');
    });
    ['input','keyup','click','select','scroll'].forEach(name => input.addEventListener(name, () => {
      caret(); if (state.active) position();
    }));
    if ('ResizeObserver' in window) { const observer = new ResizeObserver(resize);observer.observe(control);observer.observe(input); }
    else addEventListener('resize',resize,{passive:true});
    if ('IntersectionObserver' in window) new IntersectionObserver(entries => {
      state.visible = entries[0].isIntersecting;
      if (state.visible) play(); else stop();
    }).observe(control);
    state.stop = stop;state.play = play;state.caret = caret;state.position = position;
  });
  document.addEventListener('selectionchange', () => states.forEach(s => {
    if (s.active) { s.caret(); s.position(); }
  }));
  document.addEventListener('visibilitychange', () => states.forEach(s => document.hidden ? s.stop() : s.play()));
  reduced.addEventListener('change', () => states.forEach(s => { s.stop();s.play(); }));
  addEventListener('pagehide', () => states.forEach(s => s.stop()));
  addEventListener('pageshow', () => states.forEach(s => s.play()));
  viewport?.addEventListener('resize', () => {
    const current = states.find(s => s.active);
    if (!current) { viewportHeight = viewport.height;document.body.classList.remove('search-keyboard');return; }
    const keyboard = coarse.matches && viewportHeight - viewport.height > 120;
    document.body.classList.toggle('search-keyboard',keyboard);
    if (keyboard) {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        if (current.form.classList.contains('nav-search')) {
          document.body.style.setProperty('--search-result-height', `${Math.max(100,viewport.height - 100)}px`);
          return;
        }
        // Keep room below the field for suggestions, even while the software keyboard is open.
        const top = viewport.offsetTop + 88;
        scrollTo({top:scrollY + current.control.getBoundingClientRect().top - top,behavior:'instant'});
        document.body.style.setProperty('--search-result-height', `${Math.max(100,viewport.height - (current.control.getBoundingClientRect().bottom - viewport.offsetTop) - 48)}px`);
      },100);
    } else document.body.style.removeProperty('--search-result-height');
  },{passive:true});
})();

;
/* js/private.js */
(() => {
  'use strict';

  const VAULT_KEY = 'chengc_private_v1';
  const AUTH_API = 'https://auth.chenc.com.cn'; // 邮箱验证码服务（Cloudflare Worker 自定义域，免代理）
  const ITERATIONS = 310000;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const $ = id => document.getElementById(id);
  const overlay = $('privateOverlay');
  const gateOne = $('privateGateOne');
  const gateTwo = $('privateGateTwo');
  const vaultPanel = $('privateVault');
  let verifiedEmail = '';
  let vaultKey = null;
  let saveTimer = null;

  function bytesToBase64(bytes) {
    let value = '';
    bytes.forEach(byte => { value += String.fromCharCode(byte); });
    return btoa(value);
  }

  function base64ToBytes(value) {
    return Uint8Array.from(atob(value), char => char.charCodeAt(0));
  }

  // 邮箱验证通过后，用邮箱地址作为密钥材料（稳定、不需要再记密码）
  async function deriveKey(email, salt) {
    const materialBytes = encoder.encode('chenc-private:' + email.toLowerCase());
    const material = await crypto.subtle.importKey('raw', materialBytes, 'PBKDF2', false, ['deriveKey']);
    materialBytes.fill(0);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptText(text, key, salt) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(text));
    return { version: 1, iterations: ITERATIONS, salt: bytesToBase64(salt), iv: bytesToBase64(iv), data: bytesToBase64(new Uint8Array(encrypted)) };
  }

  async function decryptVault(record, key) {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(record.iv) },
      key,
      base64ToBytes(record.data)
    );
    return decoder.decode(plain);
  }

  function storedVault() {
    try {
      const parsed = JSON.parse(localStorage.getItem(VAULT_KEY));
      return parsed && parsed.version === 1 && parsed.salt && parsed.iv && parsed.data ? parsed : null;
    } catch {
      return null;
    }
  }

  function clearCredentials() {
    verifiedEmail = '';
    $('privateFirstCode').value = '';
    $('privateSecondCode').value = '';
  }

  function showStep(step) {
    [gateOne, gateTwo, vaultPanel].forEach(panel => panel.classList.toggle('hidden', panel !== step));
  }

  function openPrivate() {
    lockVault(false);
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-open');
    document.querySelector('main').inert = true;
    document.querySelector('.site-header').inert = true;
    requestAnimationFrame(() => $('privateFirstCode').focus());
  }

  async function closePrivate() {
    if (vaultKey) await saveVault();
    lockVault(false);
    overlay.classList.add('hidden');
    overlay.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('modal-open');
    document.querySelector('main').inert = false;
    document.querySelector('.site-header').inert = false;
    $('privateBtn').focus();
  }

  function lockVault(focus = true) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    vaultKey = null;
    $('privateNotes').value = '';
    clearCredentials();
    $('privateFirstError').textContent = '';
    $('privateSecondError').textContent = '';
    const firstBtn = $('privateFirstForm').querySelector('button');
    firstBtn.disabled = false;
    firstBtn.textContent = '获取验证码';
    const secondBtn = $('privateSecondForm').querySelector('button');
    secondBtn.disabled = false;
    secondBtn.textContent = '验证并解锁';
    showStep(gateOne);
    if (focus) $('privateFirstCode').focus();
  }

  async function saveVault() {
    if (!vaultKey) return;
    const record = storedVault();
    if (!record) return;
    $('privateSaveStatus').textContent = '正在加密…';
    try {
      const next = await encryptText($('privateNotes').value, vaultKey, base64ToBytes(record.salt));
      localStorage.setItem(VAULT_KEY, JSON.stringify(next));
      $('privateSaveStatus').textContent = '已加密保存 · ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    } catch {
      $('privateSaveStatus').textContent = '保存失败，请重试';
    }
  }

  $('privateBtn').addEventListener('click', openPrivate);
  $('privateClose').addEventListener('click', closePrivate);
  $('privateLock').addEventListener('click', async () => {
    await saveVault();
    lockVault();
  });
  overlay.addEventListener('click', event => { if (event.target === overlay) closePrivate(); });
  document.addEventListener('keydown', event => {
    if (overlay.classList.contains('hidden')) return;
    if (event.key === 'Escape') { event.preventDefault(); closePrivate(); return; }
    if (event.key === 'Tab') {
      const controls = [...overlay.querySelectorAll('button,input,textarea,a[href],[tabindex="0"]')].filter(el => !el.disabled && el.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && (document.activeElement === first || !overlay.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !overlay.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    }
  });

  // 第一步：发送邮箱验证码
  $('privateFirstForm').addEventListener('submit', async event => {
    event.preventDefault();
    const input = $('privateFirstCode');
    const email = input.value.trim().toLowerCase();
    $('privateFirstError').textContent = '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      input.focus();
      $('privateFirstError').textContent = '请输入正确的邮箱地址。';
      return;
    }
    const btn = $('privateFirstForm').querySelector('button');
    btn.disabled = true;
    btn.textContent = '发送中…';
    try {
      const r = await fetch(AUTH_API + '/api/cd-auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
      const d = await r.json();
      if (r.ok && d.ok) {
        verifiedEmail = email;
        input.value = '';
        $('privateSecondHeading').textContent = '第二步 · 输入验证码';
        $('privateSecondHint').textContent = '验证码已发送到 ' + email + '，5 分钟内有效。';
        showStep(gateTwo);
        requestAnimationFrame(() => $('privateSecondCode').focus());
        cooldown(btn);
      } else {
        $('privateFirstError').textContent = d.error || '发送失败，请重试';
        btn.disabled = false;
        btn.textContent = '获取验证码';
      }
    } catch {
      $('privateFirstError').textContent = '网络错误，请重试';
      btn.disabled = false;
      btn.textContent = '获取验证码';
    }
  });

  function cooldown(btn) {
    let left = 60;
    btn.disabled = true;
    const timer = setInterval(() => {
      left--;
      btn.textContent = '重新获取(' + left + 's)';
      if (left <= 0) {
        clearInterval(timer);
        btn.disabled = false;
        btn.textContent = '获取验证码';
      }
    }, 1000);
  }

  // 第二步：校验验证码并解锁
  $('privateSecondForm').addEventListener('submit', async event => {
    event.preventDefault();
    const codeInput = $('privateSecondCode');
    const code = codeInput.value.trim();
    $('privateSecondError').textContent = '';
    if (!verifiedEmail) {
      showStep(gateOne);
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      $('privateSecondError').textContent = '请输入 6 位数字验证码。';
      return;
    }
    const btn = $('privateSecondForm').querySelector('button');
    btn.disabled = true;
    btn.textContent = '验证中…';
    try {
      const r = await fetch(AUTH_API + '/api/cd-auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: verifiedEmail, code, mode: 'json' })
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        $('privateSecondError').textContent = d.error || '验证失败';
        codeInput.value = '';
        codeInput.focus();
        btn.disabled = false;
        btn.textContent = '验证并解锁';
        return;
      }
      codeInput.value = '';
      const existing = storedVault();
      try {
        const salt = existing ? base64ToBytes(existing.salt) : crypto.getRandomValues(new Uint8Array(16));
        const key = await deriveKey(d.email, salt);
        let content = '';
        if (existing) {
          content = await decryptVault(existing, key);
        } else {
          localStorage.setItem(VAULT_KEY, JSON.stringify(await encryptText('', key, salt)));
        }
        vaultKey = key;
        $('privateNotes').value = content;
        $('privateSaveStatus').textContent = '更改将自动加密保存';
        showStep(vaultPanel);
        clearCredentials();
        requestAnimationFrame(() => $('privateNotes').focus());
      } catch {
        clearCredentials();
        showStep(gateOne);
        $('privateFirstError').textContent = '本机保存的加密资料无法用当前邮箱密钥解开（旧版数据）。如需重新开始，请清除浏览器中本站数据后重试。';
        $('privateFirstCode').focus();
      }
    } catch {
      $('privateSecondError').textContent = '网络错误，请重试';
      btn.disabled = false;
      btn.textContent = '验证并解锁';
    }
  });

  $('privateNotes').addEventListener('input', () => {
    $('privateSaveStatus').textContent = '等待保存…';
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveVault, 650);
  });
  $('privateSave').addEventListener('click', saveVault);
  window.addEventListener('pagehide', () => {
    vaultKey = null;
    clearCredentials();
  });
})();

;
/* js/music.js */
(() => {
  'use strict';

  const SONG_FILES = [
    '冯沁苑(买辣椒也用券) - 起风了.mp3',
    '孙燕姿 - 我怀念的.mp3',
    '林俊杰 - 修炼爱情.mp3',
    '林俊杰 - 当你.mp3',
    '梁静茹 - 情歌.mp3',
    '毛不易 - 一程山路.mp3',
    '汪苏泷 - 我想念.mp3',
    '郑润泽 - 如果呢.mp3',
    '陈奕迅 - 好久不见.mp3',
    '陈奕迅 - 爱情转移.mp3',
    '韦礼安 - 如果可以.mp3'
  ];

  const musicRoot = new URL('../assets/music/', document.currentScript.src);
  const SONGS = SONG_FILES.map(f => ({
    title: f.replace(/\.mp3$/, ''),
    // A new URL prevents an old HTTP cache from retaining the large ID3 covers.
    src: new URL(encodeURIComponent(f) + '?v=20261010-audio', musicRoot).href
  }));

  const $ = id => document.getElementById(id);
  const toggle = $('musicToggle');
  const panel = $('musicPanel');
  const list = $('musicList');
  const mini = $('musicMini');
  const miniTitle = $('musicMiniTitle');
  const miniSeek = $('musicMiniSeek');
  const miniPause = $('musicMiniPause');
  const miniPrev = $('musicMiniPrev');
  const miniNext = $('musicMiniNext');
  const miniStop = $('musicMiniStop');
  const grip = $('musicMiniDrag');
  const status = document.createElement('span');
  status.id = 'musicMiniStatus';
  status.className = 'music-mini-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  miniTitle.after(status);

  const audio = new Audio();
  audio.preload = 'none';
  let index = -1;
  let loadedIndex = -1;
  let playAttempt = 0;
  let wantsPlay = false;
  let state = 'idle';
  let panelOpen = false;
  const connection = navigator.connection;
  const canWarm = !connection?.saveData && !/^(slow-)?2g$/.test(connection?.effectiveType || '');

  SONGS.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = 'music-item';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = s.title;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => playSong(i));
    button.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') warmSong(i); });
    button.addEventListener('focus', () => warmSong(i));
    li.appendChild(button);
    list.appendChild(li);
  });

  function refreshActive() {
    Array.prototype.forEach.call(list.children, (li, i) => {
      li.classList.toggle('active', i === index);
      li.querySelector('button').setAttribute('aria-pressed', String(i === index));
    });
  }

  function setMiniVisible(visible) {
    mini.hidden = !visible;
    mini.classList.toggle('show', visible);
    mini.setAttribute('aria-hidden', String(!visible));
  }

  function updatePauseBtn() {
    miniPause.textContent = state === 'error' ? '↻' : wantsPlay ? '⏸' : '▶';
    miniPause.setAttribute('aria-label', state === 'error' ? '重试播放' : wantsPlay ? '暂停' : '播放');
  }

  function setState(next, message) {
    state = next;
    status.textContent = message;
    mini.dataset.state = next;
    mini.setAttribute('aria-busy', String(next === 'loading' || next === 'buffering'));
    toggle.classList.toggle('playing', next === 'playing');
    updatePauseBtn();
  }

  function prepareSong(i, reload = false) {
    if (loadedIndex === i && !reload) return;
    loadedIndex = i;
    audio.preload = 'metadata';
    audio.src = SONGS[i].src;
  }

  function warmSong(i) {
    // Only prepare metadata after the visitor opens/focuses the player.
    // Reuse this audio element on click; do not download a second copy.
    if (canWarm && index < 0 && !audio.error) prepareSong(i);
  }

  function requestPlay() {
    if (index < 0) return;
    prepareSong(index, Boolean(audio.error));
    const attempt = ++playAttempt;
    wantsPlay = true;
    setState('loading', '正在加载…');
    // Keep play() inside the click event for mobile browser audio permission.
    audio.play().catch(error => {
      if (attempt !== playAttempt || index < 0 || !wantsPlay) return;
      wantsPlay = false;
      setState('error', error.name === 'NotAllowedError' ? '点重试播放' : '加载失败，点重试');
    });
  }

  function playSong(i) {
    if (i === index) {
      if (!wantsPlay) requestPlay();
      return;
    }
    ++playAttempt;
    wantsPlay = false;
    index = i;
    prepareSong(i);
    miniTitle.textContent = SONGS[i].title;
    miniSeek.value = 0;
    miniSeek.disabled = !Number.isFinite(audio.duration) || audio.duration <= 0;
    setMiniVisible(true);
    refreshActive();
    requestPlay();
  }

  function next() { if (index < 0) return; playSong((index + 1) % SONGS.length); }
  function prev() { if (index < 0) return; playSong((index - 1 + SONGS.length) % SONGS.length); }

  function stop() {
    ++playAttempt;
    wantsPlay = false;
    index = -1;
    loadedIndex = -1;
    audio.pause();
    // Abort an outstanding download, including one still waiting to start.
    audio.removeAttribute('src');
    audio.load();
    miniTitle.textContent = '未在播放';
    setState('idle', '');
    setMiniVisible(false);
    refreshActive();
    miniSeek.value = 0;
    miniSeek.disabled = true;
  }

  function setPanelOpen(next) {
    panelOpen = next;
    panel.hidden = !next;
    toggle.setAttribute('aria-expanded', String(next));
    panel.classList.toggle('open', next);
    panel.setAttribute('aria-hidden', String(!next));
    toggle.classList.toggle('panel-open', next);
    if (next) warmSong(0);
  }

  toggle.addEventListener('click', () => {
    setPanelOpen(!panelOpen);
  });

  $('musicClose').addEventListener('click', () => { setPanelOpen(false); toggle.focus(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && panelOpen) { setPanelOpen(false); toggle.focus(); }
  });
  miniPrev.addEventListener('click', prev);
  miniNext.addEventListener('click', next);
  miniPause.addEventListener('click', () => {
    if (index < 0) return;
    if (!wantsPlay) requestPlay();
    else {
      ++playAttempt;
      wantsPlay = false;
      audio.pause();
      setState('paused', '已暂停');
    }
  });
  miniStop.addEventListener('click', stop);

  audio.addEventListener('timeupdate', () => {
    if (isFinite(audio.duration) && audio.duration > 0) {
      miniSeek.value = (audio.currentTime / audio.duration) * 100;
    }
  });
  audio.addEventListener('loadedmetadata', () => {
    miniSeek.disabled = index < 0 || !Number.isFinite(audio.duration) || audio.duration <= 0;
  });
  audio.addEventListener('playing', () => {
    if (index >= 0 && wantsPlay) setState('playing', '播放中');
  });
  audio.addEventListener('waiting', () => {
    if (index >= 0 && wantsPlay) setState('buffering', '正在缓冲…');
  });
  audio.addEventListener('pause', () => {
    if (index < 0 || state === 'error' || !audio.paused) return;
    wantsPlay = false;
    setState('paused', '已暂停');
  });
  audio.addEventListener('error', () => {
    if (index < 0 || !audio.error) return;
    wantsPlay = false;
    setState('error', '加载失败，点重试');
  });
  audio.addEventListener('ended', next);

  miniSeek.addEventListener('input', () => {
    if (index < 0 || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    audio.currentTime = (miniSeek.value / 100) * audio.duration;
  });

  // 拖动小窗
  let dragging = false, startX = 0, startY = 0, startLeft = 0, startTop = 0, width = 0, height = 0;
  grip.addEventListener('pointerdown', e => {
    dragging = true;
    const r = mini.getBoundingClientRect();
    startX = e.clientX; startY = e.clientY;
    startLeft = r.left; startTop = r.top;
    width = r.width; height = r.height;
    grip.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  grip.addEventListener('pointermove', e => {
    if (!dragging) return;
    const left = Math.max(0, Math.min(startLeft + (e.clientX - startX), window.innerWidth - width));
    const top = Math.max(0, Math.min(startTop + (e.clientY - startY), window.innerHeight - height));
    mini.style.left = left + 'px';
    mini.style.top = top + 'px';
    mini.style.bottom = 'auto';
  });
  function endDrag(e) {
    if (!dragging) return;
    dragging = false;
    if (grip.hasPointerCapture && grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
  }
  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', endDrag);

  document.addEventListener('click', e => {
    if (panelOpen && !panel.contains(e.target) && !toggle.contains(e.target)) setPanelOpen(false);
  });
})();

;
/* js/home-paper.js */
/* Home-page paper transition. Native scrolling always remains available. */
(() => {
  'use strict';
  if (!document.body.classList.contains('home-page')) return;
  // Key only the original animation's blue backdrop. SVG filtering keeps the
  // existing video and caret interaction, and also works when opened via file://.
  const filterId = 'firefly-transparent';
  const filterSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  filterSvg.setAttribute('aria-hidden', 'true');
  filterSvg.setAttribute('width', '0'); filterSvg.setAttribute('height', '0');
  filterSvg.classList.add('firefly-filter-defs');
  const distanceTable = key => Array.from({length:65}, (_,i) =>
    Math.min(1, Math.pow((i / 64 - key / 255) / .18, 2)).toFixed(5)).join(' ');
  filterSvg.innerHTML = `<defs><filter id="${filterId}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
    <feComponentTransfer in="SourceGraphic" result="distance">
      <feFuncR type="table" tableValues="${distanceTable(59)}"/>
      <feFuncG type="table" tableValues="${distanceTable(130)}"/>
      <feFuncB type="table" tableValues="${distanceTable(185)}"/>
    </feComponentTransfer>
    <feColorMatrix in="distance" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 1 1 0 0" result="key"/>
    <feComponentTransfer in="key" result="matte"><feFuncA type="linear" slope="1.4" intercept="-.08"/></feComponentTransfer>
    <feComposite in="SourceGraphic" in2="matte" operator="in"/>
  </filter></defs>`;
  document.body.append(filterSvg);
  // An absolute document URL avoids resolving the filter against the page's base.
  document.documentElement.style.setProperty('--firefly-key-filter', `url("${location.href.split('#')[0]}#${filterId}")`);
  const hero = document.querySelector('.hero');
  const art = hero.querySelector('.landscape');
  const grid = document.getElementById('postsContainer');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const compact = matchMedia('(max-width:800px)');
  const coarse = matchMedia('(pointer:coarse)');
  const clamp = n => Math.max(0, Math.min(1, n));
  let frame = 0, lastScroll = scrollY;
  let cards = [...grid.querySelectorAll(':scope > .post-card')].slice(0,2);
  // Cache the header height once; measuring it every frame forces synchronous layout.
  let headerEl = document.querySelector('.site-header');
  let navHeight = headerEl ? headerEl.offsetHeight : 0;
  const measureHeader = () => { navHeight = headerEl ? headerEl.offsetHeight : 0; };
  new ResizeObserver(measureHeader).observe(headerEl);
  const motion = window.ChenCPaperMotion = { progress:0, direction:'none', active:false, mode:'desktop', motionPreview:false };
  const motionNotice = document.createElement('button');
  motionNotice.type = 'button'; motionNotice.className = 'motion-preference-notice'; motionNotice.hidden = true;
  motionNotice.textContent = '系统已减少动态效果 · 启用本页翻页动画';
  motionNotice.title = '只在本页启用翻页，不修改系统设置；启用后可上下滚动查看。';
  motionNotice.addEventListener('click', () => {
    motion.motionPreview = true;
    document.body.classList.add('motion-preview');
    schedule();
  });
  document.body.append(motionNotice);
  function clearCard(card) {
    if (!card.classList.contains('turning-card')) return;
    // Commit the resting pose while transitions are disabled, then return
    // control to the original hover style without an extra settling animation.
    card.style.setProperty('--card-turn', 'none');
    getComputedStyle(card).transform;
    card.classList.remove('turning-card');
    card.style.removeProperty('--card-turn');
    card.style.removeProperty('--card-lift');
  }
  function render() {
    frame = 0;
    const photo = hero.getBoundingClientRect();
    document.body.classList.toggle('paper-reading', photo.bottom < innerHeight * .9);
    if (scrollY !== lastScroll) motion.direction = scrollY > lastScroll ? 'down' : 'up';
    lastScroll = scrollY;
    motionNotice.hidden = !reduced.matches || motion.motionPreview;
    const enabled = (!reduced.matches || motion.motionPreview) && cards.length > 0;
    document.body.classList.toggle('stage-enabled', enabled);
    motion.mode = compact.matches || coarse.matches ? 'lightweight' : 'desktop';
    if (!enabled) {
      document.body.classList.remove('stage-active');
      cards.forEach(clearCard);
      art.style.transform = ''; art.style.opacity = '';
      motion.active = false; motion.progress = 1;
      return;
    }
    // Measure the untransformed grid, so card motion never feeds back into progress.
    // Position alone defines the pose: scrolling back retraces it, on every visit.
    const start = innerHeight + 80;
    const end = Math.max(navHeight + (compact.matches ? 56 : 72), innerHeight * .14);
    const rawProgress = clamp((start - grid.getBoundingClientRect().top) / (start - end));
    // Integer scroll offsets can leave a fraction of a pixel at either endpoint.
    const progress = rawProgress < .002 ? 0 : rawProgress > .998 ? 1 : rawProgress;
    const active = progress > 0 && progress < 1;
    motion.progress = progress; motion.active = active;
    document.body.classList.toggle('stage-active', active);
    const ease = progress * progress * (3 - 2 * progress);
    const fold = 1 - ease;
    const lightweight = compact.matches || coarse.matches;
    cards.forEach((card,i) => {
      if (!active || (compact.matches && i > 0)) { clearCard(card); return; }
      const side = i === 0 ? -1 : 1;
      const x = compact.matches ? 0 : side * (lightweight ? 8 : 28) * fold;
      const y = (lightweight ? 36 : 76) * fold;
      const turnX = -(lightweight ? 36 : 72) * fold;
      const turnY = compact.matches ? 0 : side * (lightweight ? 3 : 12) * fold;
      const turnZ = compact.matches ? 0 : side * (lightweight ? .5 : 2.5) * fold;
      const scale = 1 - fold * (lightweight ? .025 : .06);
      card.style.setProperty('--card-turn', `perspective(1200px) translate3d(${x.toFixed(3)}px,${y.toFixed(3)}px,0) rotateX(${turnX.toFixed(3)}deg) rotateY(${turnY.toFixed(3)}deg) rotateZ(${turnZ.toFixed(3)}deg) scale(${scale.toFixed(5)})`);
      card.style.setProperty('--card-lift', `${(fold * (lightweight ? 7 : 22)).toFixed(2)}px`);
      card.classList.add('turning-card');
    });
    if (!lightweight && photo.top < 0 && photo.bottom > 0) {
      const retreat = clamp(-photo.top / photo.height);
      art.style.transform = `translateY(${-retreat * 22}px) scale(${1 - retreat * .025})`;
      art.style.opacity = String(1 - retreat * .18);
    } else {
      art.style.transform = ''; art.style.opacity = '';
    }
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(render); }
  new MutationObserver(() => {
    cards.forEach(clearCard);
    cards = [...grid.querySelectorAll(':scope > .post-card')].slice(0,2);
    schedule();
  }).observe(grid, {childList:true});
  addEventListener('scroll', schedule, {passive:true});
  addEventListener('resize', schedule, {passive:true});
  reduced.addEventListener('change', schedule); compact.addEventListener('change', schedule); coarse.addEventListener('change', schedule);
  addEventListener('pageshow', schedule);
  schedule();
})();

;
/* js/home-snow.js */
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

