import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import net from 'node:net';
const dir=mkdtempSync(join(tmpdir(),'dendrila-browser-'));
const sock=net.createServer();
await new Promise(r=>sock.listen(0,'127.0.0.1',r));
const port=sock.address().port;
await new Promise(r=>sock.close(r));
const origin='http://127.0.0.1:'+port, password='local-browser-test-only';
const hash=execFileSync('php',['-r','echo password_hash($argv[1],PASSWORD_DEFAULT);',password],{encoding:'utf8'});
const cfg={origin,password_hash:hash,rate_secret:'local-test-only',database:join(dir,'visio.sqlite'),ice_servers:JSON.parse(process.env.VISIO_TEST_ICE_SERVERS||'[]'),max_participants:8};
const code=execFileSync('php',['-r','echo var_export(json_decode($argv[1],true),true);',JSON.stringify(cfg)],{encoding:'utf8'});
const config=join(dir,'config.php');writeFileSync(config,'<?php return '+code+';');
const server=spawn('php',['-S','127.0.0.1:'+port,'-t',resolve('public'),resolve('tests/router.php')],{env:{...process.env,DENDRILA_VISIO_CONFIG:config,PHP_CLI_SERVER_WORKERS:'4'},detached:true,stdio:['ignore','ignore','pipe']});
let serverLog='';server.stderr.on('data',d=>{serverLog=(serverLog+d.toString()).slice(-30000);});
// No web fonts are loaded by this app; prevent an unrelated Chromium font-ready stall during captures.
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
let browser;
try{
  let ready=false;
  for(let i=0;i<80;i++){try{ready=(await fetch(origin)).ok;if(ready)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  assert(ready,'PHP failed to start');
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required','--no-proxy-server']});
  const contexts=await Promise.all([browser.newContext({permissions:['camera','microphone']}),browser.newContext({permissions:['camera','microphone']})]);
  for(const context of contexts)await context.addInitScript(forceRelay=>{
    const Native=window.RTCPeerConnection;
    window.RTCPeerConnection=class extends Native{
      constructor(options){
        super(forceRelay?{...options,iceTransportPolicy:'relay'}:options);
      }
    };
  },Boolean(process.env.VISIO_TEST_ICE_SERVERS));
  const [host,guest]=await Promise.all(contexts.map(c=>c.newPage()));
  const errors=[];for(const p of [host,guest])p.on('pageerror',e=>errors.push(String(e)));
  const visible=(page,id)=>page.locator(id).waitFor({state:'visible',timeout:30000});
  async function dimensions(page,phase){
    for(const width of [320,375,390,430,768,1280]){
      await page.setViewportSize({width,height:900});
      const result=await page.evaluate(()=>({w:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
      assert(result.scroll<=result.w+1,phase+' overflows at '+width+': '+JSON.stringify(result));
      if(width===390||width===1280){
        mkdirSync('test-results',{recursive:true});await page.screenshot({path:'test-results/'+phase+'-'+width+'.png',fullPage:true});
      }
    }
  }
  const lobbyResponse=await host.goto(origin,{waitUntil:'domcontentloaded'});
  assert.match(lobbyResponse.headers()['content-security-policy'],/connect-src 'self' blob:/);
  const favicon=await host.locator('link[rel="icon"]').getAttribute('href');
  assert.match(favicon,/^data:image\/svg\+xml,/);
  assert(await host.evaluate(async href=>{const img=new Image();img.src=href;await img.decode();return img.naturalWidth===24&&img.naturalHeight===24;},favicon),'SVG favicon must decode under the live content security policy');
  await dimensions(host,'lobby');
  await host.locator('#deviceTest summary').click();
  await host.locator('#testCam').click();
  await host.locator('#testMic').click();
  await host.waitForFunction(()=>document.getElementById('testPreview').videoWidth>0&&document.getElementById('testLevel').value>0);
  await host.evaluate(()=>{window.previewUnderTest=document.getElementById('testPreview').srcObject.getVideoTracks()[0];});
  await dimensions(host,'device-test');
  await host.locator('#testSound').click();
  await host.getByText('Son de test joué.').waitFor();

  await host.locator('#name').fill('Organisateur');await host.locator('#password').fill(password);await host.locator('#allowRecording').check();await host.locator('#enter').click();
  await visible(host,'#meeting');assert.equal(await host.evaluate(()=>window.previewUnderTest.readyState),'ended');assert.equal(await host.locator('#mic').getAttribute('aria-pressed'),'false');assert.equal(await host.locator('#cam').getAttribute('aria-pressed'),'false');
  async function buttonColors(page,id,active){
    const button=page.locator(id);
    assert.equal(await button.getAttribute('aria-pressed'),String(active));
    const color=await button.evaluate(b=>getComputedStyle(b).backgroundColor);
    const [r,g,b]=color.match(/\d+/g).map(Number);
    assert(active?g>r&&g>b:r>g+15&&r>b+15,id+' color '+color);
    assert((await button.boundingBox()).height>=44);
  }
  await buttonColors(host,'#mic',false);await buttonColors(host,'#cam',false);
  // The four icon buttons have stable positions and state-dependent SVGs at every width.
  for(const width of [320,375,390,430,768,1280]){
    await host.setViewportSize({width,height:900});
    const layout=await host.evaluate(()=>{
      const button=id=>document.getElementById(id);
      const rect=id=>button(id).getBoundingClientRect();
      const bounds=['mic','cam','hand',...(button('record').hidden?[]:['record'])].map(rect);
      const toolbar=document.querySelector('.toolbar');
      const record=button('record');
      return {first:bounds.every(b=>b.y===bounds[0].y&&b.width>=44&&b.height>=44&&Math.abs(b.width-b.height)<1),
        order:bounds[0].x<bounds[1].x&&bounds[1].x<bounds[2].x,
        second:rect('screen').y===rect('leave').y&&rect('screen').y>bounds[0].y,
        chat:toolbar.nextElementSibling.querySelector('#chatForm')!==null,
        slots:getComputedStyle(toolbar).gridTemplateColumns.split(' ').length,
        recordSlot:getComputedStyle(record).gridColumnStart,
        recordDot:record.querySelector('.icon-off circle').getAttribute('r')==='2.5',
        recordStroke:Number(getComputedStyle(record.querySelector('.icon-off')).strokeWidth.replace('px',''))>=2.8,
        icons:['mic','cam','hand','record'].every(id=>button(id).querySelectorAll('svg').length===2&&!!button(id).getAttribute('aria-label'))};
    });
    assert(layout.first&&layout.order&&layout.second&&layout.chat&&layout.slots===4&&layout.recordSlot==='4'&&layout.icons&&layout.recordDot&&layout.recordStroke,JSON.stringify({width,layout}));
  }
  async function iconState(page,id,active){
    const button=page.locator('#'+id);
    assert.equal(await button.getAttribute('aria-pressed'),String(active));
    assert.equal(await button.locator('.icon-on').isVisible(),active);
    assert.equal(await button.locator('.icon-off').isVisible(),!active);
    assert(await button.getAttribute('aria-label'));
    if(id==='hand'||id==='record'){
      assert.equal(await button.locator('.icon-slash').count(),0);
      assert.equal(await button.locator(active?'.icon-on':'.icon-off').evaluate(svg=>Number(getComputedStyle(svg).opacity)),active?1:0.55);
    }
  }
  for(const id of ['mic','cam','hand'])await iconState(host,id,false);

  await dimensions(host,'media-off');
  const invite=host.url();assert.match(invite,/#join=[a-f0-9]{64}$/);
  // Simulate a browser rejecting the initial local video playback attempt.
  await host.evaluate(()=>{
    const v=document.getElementById('localVideo'), native=v.play.bind(v);
    window.testPreviewBlocked=true;v.autoplay=false;
    v.play=()=>window.testPreviewBlocked?Promise.reject(new DOMException('Autoplay blocked','NotAllowedError')):native();
  });
  await host.locator('#cam').click();
  await host.locator('#playLocal').waitFor({state:'visible',timeout:10000});
  await host.evaluate(()=>{window.testPreviewBlocked=false;});
  await host.locator('#playLocal').click();
  await host.waitForFunction(()=>{const v=document.getElementById('localVideo');return v.videoWidth>0&&!v.paused;},{},{timeout:20000});
  // No local microphone graph may be connected to an audio output.
  await host.evaluate(()=>{
    window.localOutputConnections=0;
    const native=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(destination,...args){
      if(destination instanceof AudioDestinationNode)window.localOutputConnections++;
      return native.call(this,destination,...args);
    };
  });
  await host.evaluate(()=>{
    const capture=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia=constraints=>{if(constraints.audio)window.requestedAudioConstraints=constraints.audio;return capture(constraints);};
  });
  await host.locator('#mic').click();
  assert.deepEqual(await host.evaluate(()=>window.requestedAudioConstraints),{echoCancellation:true,noiseSuppression:true,autoGainControl:true});
  await host.waitForFunction(()=>Number(document.getElementById('micLevel').value)>0,{},{timeout:20000});
  assert.equal(await host.locator('#listen').count(),0);
  assert.equal(await host.locator('#localVideo').evaluate(v=>v.srcObject.getAudioTracks().length),0);
  assert.equal(await host.evaluate(()=>window.localOutputConnections),0);
  assert.equal(await host.locator('#localVideo').evaluate(v=>v.muted&&!v.paused),true);
  // Solo preview and microphone must work without any peer.
  assert.equal(await host.locator('#tiles').getAttribute('data-peer-count'),'0');
  assert.equal(await host.locator('#localVideo').evaluate(v=>getComputedStyle(v).transform),'matrix(-1, 0, 0, 1, 0, 0)');
  assert.equal(await host.locator('#localTile').evaluate(v=>getComputedStyle(v).position),'relative');
  await buttonColors(host,'#mic',true);await buttonColors(host,'#cam',true);
  await iconState(host,'mic',true);await iconState(host,'cam',true);
  await dimensions(host,'solo');
  // Join/leave must change layout, not restart the local camera track.
  await host.evaluate(()=>{window.originalLocalTrack=document.getElementById('localVideo').srcObject.getVideoTracks()[0];});
  await guest.goto(invite,{waitUntil:'domcontentloaded'});assert.equal(await guest.locator('#hostFields').isVisible(),false);
  await guest.locator('#name').fill('Invité');await guest.locator('#enter').click();await visible(guest,'#meeting');
  await Promise.all([host,guest].map(p=>p.waitForFunction(()=>document.querySelector('#tiles').children.length===2&&!document.querySelector('#send').disabled,{},{timeout:30000})));
  if(process.env.VISIO_TEST_ICE_SERVERS)await Promise.all([host,guest].map(page=>page.waitForFunction(()=>[...peers.values()][0]?.health?.route==='relay')));
  await host.locator('#lock').click();
  await host.locator('#lock[aria-pressed=true]').waitFor();
  const lateGuest=await contexts[1].newPage();
  await lateGuest.goto(invite);
  await lateGuest.locator('#name').fill('En retard');
  await lateGuest.locator('#enter').click();
  await lateGuest.getByText('L’organisateur a verrouillé les entrées.').waitFor();
  await lateGuest.close();
  await host.locator('#lock').click();
  await host.locator('#lock[aria-pressed=false]').waitFor();
  assert.equal(await guest.locator('#lock').isVisible(),false);
  await host.locator('#viewSettings summary').click();
  await host.locator('#viewMode').selectOption({label:'Grille'});
  assert.equal(await host.locator('#tiles').getAttribute('data-layout-mode'),'grid');
  await host.locator('#viewMode').selectOption({label:'Invité'});
  await host.locator('.peerTile.featured').waitFor();
  await host.locator('#viewMode').selectOption('auto');
  await host.locator('#viewSettings summary').click();
  // Inject the mobile failure notification, then use real WebRTC SDP/ICE to recover.
  const offerSide=await host.evaluate(()=>current.peer<[...peers.keys()][0])?host:guest;
  const answerSide=offerSide===host?guest:host;
  const ufrag=page=>page.evaluate(()=>[...peers.values()][0]?.pc.localDescription?.sdp.match(/a=ice-ufrag:([^\r\n]+)/)?.[1]);
  const before=await ufrag(offerSide);
  await answerSide.evaluate(()=>{
    const peer=[...peers.values()][0], pc=peer.pc;
    Object.defineProperty(pc,'iceConnectionState',{get:()=> 'failed',configurable:true});
    pc.oniceconnectionstatechange();
  });
  await offerSide.waitForFunction(before=>{
    const pc=[...peers.values()][0]?.pc;
    return pc?.signalingState==='stable'&&pc.localDescription?.sdp.match(/a=ice-ufrag:([^\r\n]+)/)?.[1]!==before;
  },before,{timeout:30000});
  await answerSide.evaluate(()=>{delete [...peers.values()][0].pc.iceConnectionState;});

  async function checkLayout(count,phase){
    await host.waitForFunction(n=>document.getElementById('tiles').dataset.peerCount===String(n)&&document.getElementById('tiles').dataset.layoutMode==='speaker',count,{timeout:20000});
    for(const width of [320,375,390,430,768,1280]){
      await host.setViewportSize({width,height:900});
      const g=await host.evaluate(()=>{
        const stage=document.getElementById('tiles'),s=stage.getBoundingClientRect();
        const main=[...stage.querySelectorAll('.featured')].map(e=>{const r=e.getBoundingClientRect();return {width:r.width/s.width,height:r.height/s.height,position:getComputedStyle(e).position};});
        const stack=[...stage.querySelectorAll('.stacked')].sort((a,b)=>Number(a.dataset.stackIndex)-Number(b.dataset.stackIndex)).map(e=>{const r=e.getBoundingClientRect();return {position:getComputedStyle(e).position,ratio:r.width/s.width,right:s.right-r.right,bottom:s.bottom-r.bottom,top:r.top-s.top,height:r.height};});
        return {main,stack,remote:[...stage.querySelectorAll('.peerTile video')].map(v=>getComputedStyle(v).transform),sameTrack:document.getElementById('localVideo').srcObject.getVideoTracks()[0]===window.originalLocalTrack,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1};
      });
      assert.equal(g.main.length,1);assert(g.main[0].width>.99&&g.main[0].height>.99&&g.main[0].position==='relative',JSON.stringify(g));
      assert.equal(g.stack.length,count);
      for(const [i,tile] of g.stack.entries()){
        assert.equal(tile.position,'absolute');assert(tile.ratio<.4&&tile.ratio>.1,JSON.stringify(g));
        assert(tile.right>=0&&tile.right<20&&tile.bottom>=0&&tile.top>=0,JSON.stringify(g));
        if(i===0)assert(tile.bottom<20,JSON.stringify(g));
        else assert(tile.bottom>=g.stack[i-1].bottom+g.stack[i-1].height-1,JSON.stringify(g));
      }
      assert.equal(g.remote.length,count);assert(g.remote.every(t=>t==='none'));assert(g.sameTrack);assert(!g.overflow);
    }
    await dimensions(host,phase);
  }
  // Reproduce the reported asymmetry: host media already active at join, guest
  // enables camera/mic later, and host's browser blocks audible autoplay.
  await host.evaluate(()=>{
    const sound=[...peers.values()][0].tile.sound;
    const native=sound.play.bind(sound);
    window.testRemoteAudioBlocked=true;
    sound.autoplay=false;sound.pause();
    sound.play=()=>window.testRemoteAudioBlocked?Promise.reject(new DOMException('Autoplay blocked','NotAllowedError')):native();
  });
  await guest.locator('#mic').click();
  await guest.locator('#cam').click();
  for(const page of [host,guest]){
    await page.waitForFunction(()=>{
      const video=document.querySelector('.peerTile video');
      return video&&video.muted&&!video.paused&&video.videoWidth>0&&video.readyState>=2&&video.currentTime>0;
    },{},{timeout:30000});
    const actual=await page.evaluate(async()=>{
      const v=document.querySelector('.peerTile video');
      const start=v.getVideoPlaybackQuality().totalVideoFrames;
      await new Promise(r=>setTimeout(r,450));
      return {advances:v.getVideoPlaybackQuality().totalVideoFrames>start,videoTracks:v.srcObject.getVideoTracks().length,audioTracks:v.srcObject.getAudioTracks().length};
    });
    assert(actual.advances&&actual.videoTracks===1&&actual.audioTracks===0,JSON.stringify(actual));
  }
  await host.locator('#play').waitFor({state:'visible',timeout:15000});
  assert.equal(await host.locator('#play').textContent(),'Activer le son');
  await dimensions(host,'son-bloque-video-bidirectionnelle');
  await host.evaluate(()=>{window.testRemoteAudioBlocked=false;});
  await host.locator('#play').click();
  await host.waitForFunction(()=>[...peers.values()].every(p=>!p.tile.sound.paused&&p.tile.sound.srcObject.getAudioTracks().length===1&&p.tile.sound.srcObject.getVideoTracks().length===0),{},{timeout:15000});
  await host.locator('#play').waitFor({state:'hidden',timeout:15000});
  // Reconstruct a lost sound binding without touching the peer connection or video.
  await host.evaluate(()=>{const p=[...peers.values()][0];window.audioRepairPeer=p.pc;p.tile.sound.srcObject=null;});
  await host.waitForFunction(()=>{const p=[...peers.values()][0];return p.pc===window.audioRepairPeer&&p.tile.sound.srcObject?.getAudioTracks().length===1&&!p.tile.sound.paused;},{},{timeout:20000});
  // Real sender stream associations and bidirectional aggregate RTP health.
  for(const page of [host,guest]){
    await page.waitForFunction(()=>[...peers.values()].every(p=>p.remoteMedia?.video===true&&p.health?.decoded>0&&p.health?.sent>0&&p.remoteMedia.sent>0),{},{timeout:20000});
    assert.equal(await page.evaluate(()=>[...peers.values()].every(p=>p.sendStream.getVideoTracks().length===1&&p.associated.has(p.pc.getTransceivers().find(t=>t.receiver.track.kind==='video').sender))),true);
  }
  // Simulate a broken rendering binding while the peer remains connected.
  await host.evaluate(()=>{
    const p=[...peers.values()][0];window.originalPeer=p.pc;
    p.tile.video.srcObject=null;p.videoStallSince=null;p.videoRepairAttempts=0;p.videoLastRepair=null;
    const real=p.pc.getStats.bind(p.pc);
    p.pc.getStats=async()=>{
      const report=await real();
      return new Map([...report].map(([id,r])=>[id,r.type==='inbound-rtp'&&(r.kind||r.mediaType)==='video'?{...r,framesDecoded:0}:r]));
    };
    window.restoreVideoStats=()=>{p.pc.getStats=real;};
  });
  await host.waitForFunction(()=>{const p=[...peers.values()][0];return p.pc===window.originalPeer&&p.tile.video.videoWidth>0&&!p.tile.video.paused;},{},{timeout:15000});
  await host.evaluate(()=>window.restoreVideoStats());
  await host.locator('#videoHelp summary').click();
  assert.match(await host.locator('#videoReport').innerText(),/images décodées/i);
  await host.locator('#repairVideo').click();
  await host.waitForFunction(()=>{const p=[...peers.values()][0];return p.pc===window.originalPeer&&p.tile.video.videoWidth>0&&!p.tile.video.paused;},{},{timeout:15000});
  await dimensions(host,'diagnostic-video');
  await host.locator('#videoHelp summary').click();
  // Verify a real received audio track is analysed before simulating deterministic RMS levels.
  await host.waitForFunction(()=>[...peers.values()].some(p=>p.speakerAnalyser&&p.speakerTrack?.readyState==='live'&&!p.speakerTrack.muted&&sampleRms(p.speakerAnalyser,p.speakerTrack,p.speakerSamples)>0.001),{},{timeout:20000});
  await host.evaluate(()=>{
    window.testSpeech={local:0,remote:0};
    const native=AnalyserNode.prototype.getFloatTimeDomainData;
    AnalyserNode.prototype.getFloatTimeDomainData=function(samples){
      if(this===analyser){samples.fill(window.testSpeech.local);return;}
      if([...peers.values()].some(p=>p.speakerAnalyser===this)){samples.fill(window.testSpeech.remote);return;}
      return native.call(this,samples);
    };
  });
  async function setSpeech(local,remote){
    await host.evaluate(([l,r])=>{window.testSpeech={local:l,remote:r};},[local,remote]);
  }
  async function waitMode(mode){
    await host.waitForFunction(m=>document.getElementById('tiles').dataset.layoutMode===m,mode,{timeout:10000});
  }
  async function speech(local,remote,expected){
    await setSpeech(local,remote);
    await host.waitForFunction(isLocal=>document.getElementById('tiles').dataset.layoutMode==='speaker'&&document.getElementById('localTile').classList.contains('featured')===isLocal,expected,{timeout:10000});
  }
  async function checkGrid(count,phase){
    await host.waitForFunction(n=>document.getElementById('tiles').dataset.peerCount===String(n)&&document.getElementById('tiles').dataset.layoutMode==='grid',count,{timeout:20000});
    for(const width of [320,375,390,430,768,1280]){
      await host.setViewportSize({width,height:900});
      const g=await host.evaluate(()=>{
        const stage=document.getElementById('tiles'),s=stage.getBoundingClientRect();
        const tiles=[...stage.querySelectorAll('.gridTile')].sort((a,b)=>Number(a.dataset.gridIndex)-Number(b.dataset.gridIndex)).map(e=>{const r=e.getBoundingClientRect();return {x:r.x-s.x,y:r.y-s.y,w:r.width,h:r.height,position:getComputedStyle(e).position};});
        return {tiles,w:s.width,h:s.height,featured:stage.querySelectorAll('.featured,.stacked').length,display:getComputedStyle(stage).display,sameTrack:document.getElementById('localVideo').srcObject.getVideoTracks()[0]===window.originalLocalTrack,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1};
      });
      const p=g.tiles;
      assert.equal(g.display,'grid');assert.equal(g.featured,0);assert.equal(p.length,count+1);assert(g.sameTrack&&!g.overflow);
      assert(p.every(r=>r.position==='relative'&&r.x>=-1&&r.y>=-1&&r.x+r.w<=g.w+1&&r.y+r.h<=g.h+1),JSON.stringify(g));
      assert(Math.abs(p[0].y-p[1].y)<1&&Math.abs(p[0].w-p[1].w)<1&&p[1].x>=p[0].x+p[0].w,JSON.stringify(g));
      if(count===1)assert(Math.abs(p[0].h-g.h)<1&&Math.abs(p[1].h-g.h)<1,JSON.stringify(g));
      else{
        assert(p[2].y>=p[0].y+p[0].h&&Math.abs(p[2].h-p[0].h)<1,JSON.stringify(g));
        if(count===2)assert(Math.abs(p[2].w-g.w)<1,JSON.stringify(g));
        else assert(Math.abs(p[2].w-p[0].w)<1&&Math.abs(p[3].x-p[1].x)<1&&Math.abs(p[3].y-p[2].y)<1&&Math.abs(p[3].h-p[2].h)<1,JSON.stringify(g));
      }
    }
    await dimensions(host,phase);
  }
  await setSpeech(0,0);await checkGrid(1,'grille-duo');
  const remoteBadge=(page,name)=>page.locator('.peerTile').filter({has:page.locator('.tileName',{hasText:name})}).locator('.handBadge');
  async function expectHand(badge,number){
    await badge.waitFor({state:'visible',timeout:15000});
    for(let i=0;i<100;i++){if(await badge.textContent()===number)return;await new Promise(r=>setTimeout(r,100));}
    assert.equal(await badge.textContent(),number);
  }
  await guest.locator('#hand').click();
  await expectHand(guest.locator('#localHand'),'');
  await expectHand(remoteBadge(host,'Invité'),'');
  await iconState(guest,'hand',true);
  await host.locator('#hand').click();
  await expectHand(host.locator('#localHand'),'');
  await expectHand(remoteBadge(guest,'Organisateur'),'');
  // Noise shorter than confirmation must not leave the grid.
  await setSpeech(0.1,0);await host.waitForTimeout(150);await setSpeech(0,0);await host.waitForTimeout(700);
  assert.equal(await host.locator('#tiles').getAttribute('data-layout-mode'),'grid');
  await speech(0.06,0,true);await checkLayout(1,'orateur-duo');
  await speech(0,0.07,false);
  // A short pause keeps the speaker; a sustained pause returns to the grid.
  await setSpeech(0,0);await host.waitForTimeout(400);
  assert.equal(await host.locator('#tiles').getAttribute('data-layout-mode'),'speaker');
  await waitMode('grid');await checkGrid(1,'retour-grille-duo');
  // The same last speaker must still be confirmed before leaving the grid.
  await setSpeech(0,0.07);await host.waitForTimeout(150);
  assert.equal(await host.locator('#tiles').getAttribute('data-layout-mode'),'grid');
  await speech(0,0.07,false);
  await setSpeech(0,0);await waitMode('grid');
  assert.equal(await host.evaluate(()=>window.localOutputConnections),0);
  // Group layout checks use additional API participants (no physical media).
  async function roomApi(action,fields={},token){
    const headers={'Content-Type':'application/json','Origin':origin};if(token)headers.Authorization='Bearer '+token;
    const r=await fetch(origin+'/api',{method:'POST',headers,body:JSON.stringify({action,...fields})});
    assert.equal(r.status,200);return r.json();
  }
  const key=new URLSearchParams(new URL(invite).hash.slice(1)).get('join');
  const extra1=await roomApi('join',{name:'Troisième',invite:key});
  await checkGrid(2,'grille-trio');
  await expectHand(remoteBadge(host,'Invité'),'1');
  await expectHand(host.locator('#localHand'),'2');
  await expectHand(guest.locator('#localHand'),'1');
  await expectHand(remoteBadge(guest,'Organisateur'),'2');
  const extra2=await roomApi('join',{name:'Quatrième',invite:key});
  await checkGrid(3,'grille-quatre');
  await roomApi('hand',{raised:true},extra1.token);
  await expectHand(remoteBadge(host,'Troisième'),'3');
  await roomApi('hand',{raised:true},extra2.token);
  await expectHand(remoteBadge(host,'Quatrième'),'4');
  async function checkHandSpacing(){
    for(const width of [320,375,390,430,768,1280]){
      await host.setViewportSize({width,height:900});
      const ok=await host.evaluate(()=>[...document.querySelectorAll('.tile.handRaised')].every(tile=>{
        const badge=tile.querySelector('.handBadge').getBoundingClientRect();
        const bounds=tile.getBoundingClientRect();
        if(badge.left<bounds.left||badge.right>bounds.right||badge.top<bounds.top||badge.bottom>bounds.bottom)return false;
        return [...tile.querySelectorAll('.tileName,.tileState,.miniName')].every(label=>{
          const rect=label.getBoundingClientRect();
          if(rect.width<=1||rect.height<=1)return true;
          return rect.right<=badge.left+1||rect.left>=badge.right-1||rect.bottom<=badge.top+1||rect.top>=badge.bottom-1;
        });
      }));
      assert(ok,'Raised hand overlaps a caption or escapes its tile at '+width);
    }
  }
  await checkHandSpacing();
  await dimensions(host,'mains-quatre');
  await guest.locator('#hand').click();
  await guest.locator('#localHand').waitFor({state:'hidden',timeout:15000});
  await remoteBadge(host,'Invité').waitFor({state:'hidden',timeout:15000});
  await expectHand(host.locator('#localHand'),'1');
  await expectHand(remoteBadge(host,'Troisième'),'2');
  await expectHand(remoteBadge(host,'Quatrième'),'3');
  await guest.locator('#hand').click();
  await expectHand(remoteBadge(host,'Invité'),'4');
  // Local speaker takes the full stage while three other people remain in the stack.
  await speech(0.06,0,true);
  await checkLayout(3,'orateur-quatre-local');
  await expectHand(host.locator('#localHand'),'1');
  await expectHand(remoteBadge(host,'Invité'),'4');
  await checkHandSpacing();
  await dimensions(host,'mains-orateur');
  await speech(0,0.07,false);await checkLayout(3,'orateur-quatre-distant');
  await setSpeech(0,0);await checkGrid(3,'retour-grille-quatre');
  // Experimental 8-seat layout with API-only extra guests; no claim of
  // eight simultaneous physical video feeds or real-world capacity.
  const extras=[];
  for(let i=5;i<=8;i++)extras.push(await roomApi('join',{name:'Participant '+i,invite:key}));
  await host.waitForFunction(()=>document.getElementById('tiles').dataset.peerCount==='7'&&document.getElementById('connection').textContent.includes('8 / 8'),{},{timeout:20000});
  async function checkLarge(mode){
    await waitMode(mode);
    for(const width of [320,375,390,430,768,1280]){
      await host.setViewportSize({width,height:900});
      const ok=await host.evaluate(()=>{
        const tiles=[...document.querySelectorAll('#tiles .tile')];
        return tiles.length===8&&tiles.every((t,i)=>{
          const a=t.getBoundingClientRect();
          return a.width>80&&a.height>=140&&tiles.slice(i+1).every(o=>{
            const b=o.getBoundingClientRect();
            return a.right<=b.left+1||b.right<=a.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1;
          });
        });
      });
      assert(ok,'Large room tile overlap at '+width);
    }
    await dimensions(host,'groupe-huit-'+mode);
  }
  await checkLarge('grid');
  await speech(0.06,0,true);await checkLarge('speaker');
  await setSpeech(0,0);await waitMode('grid');
  for(const extra of extras)await roomApi('leave',{},extra.token);
  await roomApi('leave',{},extra2.token);await roomApi('leave',{},extra1.token);
  await Promise.all([host,guest].map(page=>page.waitForFunction(
    ()=>document.getElementById('tiles').dataset.peerCount==='1',{},{timeout:20000})));
  await expectHand(host.locator('#localHand'),'');
  await expectHand(remoteBadge(host,'Invité'),'');
  await host.locator('#hand').click();
  await host.locator('#localHand').waitFor({state:'hidden',timeout:15000});
  // Simulated screen source, but actual transmission and decoding by the other browser.
  // Distinguish shared pixels from the fake camera instead of testing only the local mirror.
  if(await host.locator('#screen').isEnabled()){
    await host.evaluate(()=>{
      navigator.mediaDevices.getDisplayMedia=async options=>{
        window.requestedScreenOptions=options;
        const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
        const ctx=canvas.getContext('2d');let n=0;
        const draw=()=>{ctx.fillStyle=n++%2?'#f02020':'#d82020';ctx.fillRect(0,0,640,360);};
        draw();window.testShareTimer=setInterval(draw,100);
        return canvas.captureStream(15);
      };
    });
    await host.locator('#screen').click();
    await host.waitForFunction(()=>document.getElementById('screen').getAttribute('aria-pressed')==='true',{},{timeout:10000});
    assert.equal(await host.locator('#localVideo').evaluate(v=>getComputedStyle(v).transform),'none');
    assert.equal(await host.evaluate(()=>window.requestedScreenOptions.audio),false);
    async function waitSharedPixels(red){
      await guest.waitForFunction(expected=>{
        const video=document.querySelector('.peerTile video');
        if(!video||video.paused||video.readyState<2||!video.videoWidth)return false;
        const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
        const ctx=canvas.getContext('2d');ctx.drawImage(video,0,0,1,1);
        const [r,g,b]=ctx.getImageData(0,0,1,1).data;
        return (r>160&&g<85&&b<85)===expected;
      },red,{timeout:30000});
    }
    await guest.locator('#viewSettings summary').click();
    await guest.locator('#videoMode').selectOption('slides');
    assert.equal(await guest.locator('#cam').getAttribute('aria-label'),'Caméra en aperçu');
    await guest.locator('#viewMode').selectOption('screen');
    await guest.locator('.peerTile.featured').waitFor();
    await waitSharedPixels(true);
    await guest.locator('#videoMode').selectOption('audio');
    await guest.locator('.peerTile.videoSuppressed').waitFor();
    await host.waitForFunction(()=>[...peers.values()][0]?.pc.getSenders().every(sender=>sender.track?.kind!=='video'));
    assert.equal(await host.evaluate(()=>[...peers.values()][0].pc.getSenders().some(sender=>sender.track?.kind==='audio')),true);
    await guest.locator('#videoMode').selectOption('all');
    await guest.locator('#viewMode').selectOption('auto');
    await guest.locator('#viewSettings summary').click();
    await waitSharedPixels(true);
    await host.locator('#screen').click();
    await host.evaluate(()=>clearInterval(window.testShareTimer));
    assert.equal(await host.locator('#localVideo').evaluate(v=>getComputedStyle(v).transform),'matrix(-1, 0, 0, 1, 0, 0)');
    await waitSharedPixels(false);
  }
  // A refused screen capture must leave other media on and show a useful message.
  if(await host.locator('#screen').isEnabled()){
    await host.evaluate(()=>{navigator.mediaDevices.getDisplayMedia=()=>Promise.reject(new DOMException('Permission denied by user','NotAllowedError'));});
    await host.locator('#screen').click();
    await host.locator('#mediaError').waitFor({state:'visible'});
    assert.match(await host.locator('#mediaError').innerText(),/Partage d’écran refusé/);
    assert.equal(await host.locator('#cam').getAttribute('aria-pressed'),'true');
    assert.equal(await host.locator('#mic').getAttribute('aria-pressed'),'true');
  }
  await Promise.all([host,guest].map(page=>page.waitForFunction(()=>{const v=document.querySelector('.peerTile video');return v&&v.videoWidth>0&&!v.paused;},{},{timeout:30000})));
  await host.locator('#message').fill('Bonjour depuis WebRTC');await host.locator('#send').click();
  await guest.getByText('Bonjour depuis WebRTC',{exact:false}).waitFor({timeout:30000});
  await guest.locator('#message').fill('Réponse locale');await guest.locator('#send').click();
  await host.getByText('Réponse locale',{exact:false}).waitFor({timeout:30000});
  await dimensions(host,'meeting');
  await guest.locator('#leave').click();
  await host.waitForFunction(()=>document.getElementById('tiles').dataset.peerCount==='0',{},{timeout:20000});
  assert.equal(await host.locator('#localTile').evaluate(v=>getComputedStyle(v).position),'relative');
  assert.equal(await host.locator('#localVideo').evaluate(v=>v.srcObject.getVideoTracks()[0]===window.originalLocalTrack),true);
  assert.equal(await host.locator('#localTile').evaluate(e=>e.classList.contains('featured')),true);
  assert.equal(await host.locator('#tiles').getAttribute('data-layout-mode'),'grid');
  assert.equal(await host.locator('#localHand').isVisible(),false);
  await host.locator('#cam').click();assert.equal(await host.locator('#cam').getAttribute('aria-pressed'),'false');
  await host.locator('#mic').click();assert.equal(await host.locator('#mic').getAttribute('aria-pressed'),'false');assert.equal(await host.locator('#micLevel').evaluate(el=>el.value),0);
  // A guest may rejoin after leaving; the organizer's leave closes every session.
  await guest.locator('#enter').click();await visible(guest,'#meeting');
  await host.waitForFunction(()=>document.getElementById('tiles').dataset.peerCount==='1',{},{timeout:20000});
  assert.equal(await host.locator('#leave').innerText(),'Terminer pour tout le monde');
  assert.equal(await host.getByRole('button',{name:'Fermer le salon',exact:true}).count(),0);
  host.on('dialog',d=>d.accept());guest.on('dialog',d=>d.accept());
  // A third real client starts with its mic off, then enables it after negotiation.
  const thirdContext=await browser.newContext({permissions:['camera','microphone']});
  const third=await thirdContext.newPage();third.on('pageerror',e=>errors.push(String(e)));
  await third.goto(host.url());await third.locator('#name').fill('Troisième participant');await third.locator('#enter').click();await visible(third,'#meeting');
  for(const page of [host,guest,third])await page.waitForFunction(()=>peers.size===2&&[...peers.values()].every(p=>p.pc.connectionState==='connected'),{},{timeout:30000});
  await third.locator('#mic').click();
  for(const page of [host,guest])await page.waitForFunction(()=>[...peers.values()].some(p=>p.info.name==='Troisième participant'&&p.health?.audioReceived>0&&p.tile.sound.srcObject?.getAudioTracks().some(t=>!t.muted)&&!p.tile.sound.paused),{},{timeout:30000});
  await third.locator('#leave').click();await visible(third,'#lobby');await thirdContext.close();
  for(const page of [host,guest])await page.waitForFunction(()=>peers.size===1,{},{timeout:20000});
  console.log('Three live clients: delayed third microphone reached both existing participants.');
  // Keep both recordings running when the host closes the room.
  for(const page of [host,guest]){
    await page.locator('#cam').click();await page.locator('#mic').click();
    await page.waitForFunction(()=>document.getElementById('localVideo').videoWidth>0);
    await visible(page,'#record');await iconState(page,'record',false);await page.locator('#record').click();
    await page.waitForFunction(()=>document.getElementById('record').getAttribute('aria-pressed')==='true');
    await iconState(page,'record',true);
  }
  await host.waitForTimeout(2200);
  const automaticDownloads=[host,guest].map(page=>page.waitForEvent('download',{timeout:30000}));
  await host.locator('#leave').click();
  const recordings=await Promise.all(automaticDownloads);
  for(const [index,page] of [host,guest].entries()){
    await visible(page,'#lobby');await visible(page,'#recordDownload');
    assert.match(recordings[index].suggestedFilename(),/\.(webm|mp4)$/);
    const first=readFileSync(await recordings[index].path());
    assert(first.length>1024,'Recording file was empty or truncated');
    // Android WebView retrieves this exact URL using fetch and reads Blob slices.
    // The production CSP used by the router must allow this, not just anchor clicks.
    const nativeBytes=await page.evaluate(async()=>{
      const url=document.getElementById('recordFile').href;
      const res=await fetch(url);if(!res.ok)throw Error('Blob fetch failed');
      const blob=await res.blob();const bytes=new Uint8Array(await blob.arrayBuffer());
      return Array.from(bytes);
    });
    assert.deepEqual(Buffer.from(nativeBytes),first,'Android-style blob fetch differs from downloaded file');
    assert.match(await page.locator('#recordFeedback').innerText(),/Enregistrement conservé sur cet appareil/);
    const [again]=await Promise.all([page.waitForEvent('download'),page.locator('#recordFile').click()]);
    assert.deepEqual(readFileSync(await again.path()),first,'Manual download after closure differs from original');
  }
  console.log('Recording smoke: host and guest downloaded active recordings after host closed the room, then downloaded the same file again from the lobby.');
  await visible(host,'#lobby');await visible(guest,'#lobby');
  assert.equal(await guest.locator('#meetingEnded').innerText(),'L’organisateur a terminé la réunion.');
  assert.equal(await guest.evaluate(()=>location.hash),'');
  assert.equal(await guest.locator('#tiles').getAttribute('data-peer-count'),'0');
  // Re-enter via a fresh page in the same browser profile. The saved bytes must survive.
  await guest.reload();
  await guest.locator('#archiveOpen').click();
  await guest.locator('#archiveList .archiveItem').waitFor();
  assert.equal(await guest.locator('#archiveList .archiveItem').count(),1);
  {
    const [saved]=await Promise.all([guest.waitForEvent('download'),guest.locator('#archiveList a[download]').click()]);
    assert.deepEqual(readFileSync(await saved.path()),readFileSync(await recordings[1].path()),'Archived recording changed after reload');
  }
  await dimensions(guest,'recording-archive');
  await guest.locator('#archiveList button.danger').click();
  await guest.getByText('Aucun enregistrement conservé sur cet appareil.').waitFor();
  await guest.locator('#archiveClose').click();
  await guest.reload();await guest.locator('#archiveOpen').click();
  await guest.getByText('Aucun enregistrement conservé sur cet appareil.').waitFor();
  await guest.locator('#archiveClose').click();
  // The other browser profile keeps its own independent archive.
  await host.locator('#archiveOpen').click();await host.locator('#archiveList .archiveItem').waitFor();
  assert.equal(await host.locator('#archiveList .archiveItem').count(),1);
  await host.locator('#archiveClose').click();
  console.log('Local recording history: persisted byte-identical bytes after reload, deletion persisted and profiles stayed isolated.');
  // A browser with no capture API must not offer a nonfunctional control.
  const unsupported=await contexts[1].newPage();
  await unsupported.addInitScript(()=>{Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined,configurable:true});});
  await unsupported.goto(origin,{waitUntil:'domcontentloaded'});
  assert.equal(await unsupported.locator('#screen').isDisabled(),true);
  assert.equal(await unsupported.locator('#screenHint').evaluate(e=>e.hidden),false);
  assert.match(await unsupported.locator('#screenHint').textContent(),/ordinateur/);
  await unsupported.close();
  // The participant can receive a manual link, wait, test devices and save an ICS without email.
  const scheduled=await host.evaluate(async pwd=>{
    const planned=await api('schedule',{name:'Host',password:pwd,title:'Réunion de préparation',starts:Math.floor(Date.now()/1000)+3600,participants:['guest@example.invalid']},null);
    const manual=await api('manualLink',{invite:planned.invite,hostKey:planned.hostKey,email:'guest@example.invalid'},null);
    return {link:inviteUrl(planned.invite)+'&access='+manual.access};
  },password);
  await guest.goto(scheduled.link);
  await visible(guest,'#guestCalendar');
  assert.equal(await guest.locator('#enter').isDisabled(),true);
  assert.equal(await guest.locator('#codeField').isVisible(),false);
  assert.equal(await guest.locator('#deviceTest').evaluate(e=>e.open),true);
  const [calendarDownload]=await Promise.all([guest.waitForEvent('download'),guest.locator('#guestCalendar').click()]);
  const ics=readFileSync(await calendarDownload.path(),'utf8').replace(/\r\n /g,'');
  assert(ics.includes('BEGIN:VCALENDAR')&&ics.includes('SUMMARY:Réunion de préparation')&&ics.includes(scheduled.link)&&ics.includes('DTSTART:'));
  await dimensions(guest,'scheduled-lobby');
  // Pairing UI and the app-facing setter: real API, no password in the paired form.
  execFileSync('php',['-r','$d=new PDO("sqlite:".$argv[1]);$d->exec("DELETE FROM attempts");',cfg.database]);
  await host.goto(origin);assert.equal(await host.locator('#pairGenerate').isVisible(),false);
  await host.locator('#organizerOpen').click();await visible(host,'#organizerLogin');
  assert.equal(await host.locator('#pairGenerate').isVisible(),false);
  await host.locator('#managementPassword').fill(password);
  await host.locator('#organizerLoginButton').click();await visible(host,'#organizerMenu');
  assert.equal(await host.locator('#pairGenerate').isVisible(),false);
  await host.locator('#showPlanned').click();await visible(host,'#plannedPanel');
  await host.getByText('Réunion de préparation',{exact:true}).waitFor();
  await host.locator('#plannedList').getByText('web / code organisateur',{exact:false}).waitFor();
  assert.equal(await host.locator('#plannedList button').isDisabled(),true);
  await host.locator('#showDevices').click();await visible(host,'#pairGenerate');
  await host.getByText('Aucun appareil associé.',{exact:true}).waitFor();
  await host.locator('#pairGenerate').click();await visible(host,'#pairCode');
  const pairingCode=(await host.locator('#pairCode').textContent()).match(/(?:[A-F0-9]{4}-){3}[A-F0-9]{4}/)[0];
  const response=await fetch(origin+'/api',{method:'POST',headers:{'Content-Type':'application/json','Origin':origin},body:JSON.stringify({action:'pairRedeem',code:pairingCode,label:'Android browser test'})});
  assert.equal(response.status,200);const {deviceToken}=await response.json();
  const pairedPage=await contexts[0].newPage();await pairedPage.goto(origin);
  assert.equal(await pairedPage.evaluate(token=>window.dendrilaPairDevice(token),deviceToken),true);
  await visible(pairedPage,'#pairedDeviceStatus');assert.equal(await pairedPage.locator('#password').isVisible(),false);
  await pairedPage.locator('#name').fill('Android test');
  await visible(pairedPage,'#plannedOpen');await pairedPage.locator('#plannedOpen').click();
  await pairedPage.getByText('Réunion de préparation',{exact:true}).waitFor();
  assert.equal(await pairedPage.locator('#plannedList button').isDisabled(),true);
  execFileSync('php',['-r','$d=new PDO("sqlite:".$argv[1]);$d->exec("UPDATE scheduled_rooms SET starts=". (time()+60));',cfg.database]);
  await pairedPage.locator('#plannedRefresh').click();
  await pairedPage.getByRole('button',{name:'Ouvrir comme organisateur'}).click();
  await visible(pairedPage,'#meeting');
  assert.equal(await pairedPage.locator('#lock').isVisible(),true);
  await guest.goto(scheduled.link);await guest.locator('#name').fill('Participant invité');await guest.locator('#enter').click();await visible(guest,'#meeting');
  pairedPage.on('dialog',d=>d.accept());await pairedPage.locator('#leave').click();await visible(pairedPage,'#lobby');await visible(guest,'#lobby');
  await pairedPage.locator('#plannedOpen').click();await pairedPage.getByText('Aucune réunion prévue pour le moment.').waitFor();
  await pairedPage.locator('#plannedOpen').click();
  await pairedPage.locator('#name').fill('Android test');await pairedPage.locator('#enter').click();
  await visible(pairedPage,'#meeting');
  await pairedPage.locator('#leave').click();await visible(pairedPage,'#lobby');
  await pairedPage.close();
  await host.locator('#pairList').click();await host.getByText('Android browser test',{exact:false}).waitFor();
  await host.getByRole('button',{name:'Révoquer',exact:true}).click();
  await host.getByText('Appareil révoqué.',{exact:false}).waitFor();
  await host.locator('#organizerLogout').click();await visible(host,'#lobby');
  assert.equal(await host.locator('#pairGenerate').isVisible(),false);
  assert.deepEqual(errors,[]);
  console.log('Browser smoke: two real WebRTC peers, bidirectional decoded video, explicit sender streams, RTP health, rendering recovery and independent remote audio, bidirectional data channel, media controls, requested microphone echo/noise/gain processing, remote shared-screen pixels and camera restoration, unsupported capture detection, local camera recovery, microphone measurement without local audio output, local-only mirror, active-speaker hysteresis, sustained-silence grid transitions, side-by-side and 2x2 geometry, synchronized numbered raised hands, stacked solo/duo/group layouts, camera continuity, room closure, viewport overflow checks OK');
}catch(e){console.error(serverLog);throw e;}finally{
  await browser?.close();
  if(server.exitCode===null){const exited=new Promise(r=>server.once('exit',r));try{process.kill(-server.pid,'SIGTERM');}catch{}await exited;}
  rmSync(dir,{recursive:true,force:true});
}
