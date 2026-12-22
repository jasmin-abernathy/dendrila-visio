import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
const base=resolve('public'),dir=mkdtempSync(join(tmpdir(),'visio-interview-'));
const server=createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path==='/api'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{}');return;}
  const file=path==='/'?'index.html':path.slice(1);
  if(!['index.html','app.js','style.css'].includes(file)){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html':file.endsWith('.js')?'text/javascript':'text/css','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' blob:; media-src 'self' blob:; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
  res.end(readFileSync(join(base,file)));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--autoplay-policy=no-user-gesture-required','--no-sandbox']});
  const page=await browser.newPage({acceptDownloads:true,viewport:{width:1280,height:900}});
  page.on('dialog',d=>d.accept());
  const errors=[];page.on('pageerror',e=>errors.push(String(e)));
  const origin='http://127.0.0.1:'+server.address().port;
  await page.goto(origin);
  // Synthetic independent host and guest cameras/audio; real canvas recording and IndexedDB.
  await page.evaluate(async()=>{
    function source(color){
      const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
      const c=canvas.getContext('2d');c.fillStyle=color;c.fillRect(0,0,640,360);
      const stream=canvas.captureStream(15);
      setInterval(()=>{c.fillStyle=color;c.fillRect(0,0,640,360);},65);
      return stream;
    }
    const tone=new AudioContext(),hostOsc=tone.createOscillator(),guestOsc=tone.createOscillator(),hostDest=tone.createMediaStreamDestination(),guestDest=tone.createMediaStreamDestination();
    hostOsc.frequency.value=440;guestOsc.frequency.value=880;
    for(const [osc,dest] of [[hostOsc,hostDest],[guestOsc,guestDest]]){const gain=tone.createGain();gain.gain.value=.12;osc.connect(gain);gain.connect(dest);osc.start();}
    await tone.resume();audio=hostDest.stream.getAudioTracks()[0];
    current={host:true,recording:true,name:'Nom privé',token:'test'};
    localVideo.srcObject=source('#ff0000');await localVideo.play();
    const guestVideo=document.createElement('video');guestVideo.muted=true;guestVideo.playsInline=true;
    const guestStream=source('#00ff00');guestStream.addTrack(guestDest.stream.getAudioTracks()[0]);guestVideo.srcObject=guestStream;
    guestVideo.hidden=true;document.body.append(guestVideo);await guestVideo.play();
    peers.set('testguest',{id:'testguest',info:{name:'Invitée test'},tile:{video:guestVideo},stream:guestStream,remoteMedia:{source:'camera'}});
    $('lobby').hidden=true;$('meeting').hidden=false;updateRecording(current);
    $('interviewSettings').open=true;$('interviewMode').checked=true;updateInterviewFields();
    $('interviewName').value='Pseudo';$('interviewGuest').value='Invitée';$('interviewBrand').value='Média test';
    // Replace any preconfigured portrait with a known blue synthetic avatar.
    const still=document.createElement('canvas');still.width=200;still.height=300;
    still.getContext('2d').fillStyle='#0000ff';still.getContext('2d').fillRect(0,0,200,300);
    interviewAvatar.src=still.toDataURL();interviewAvatar.hidden=false;await interviewAvatar.decode();
  });
  await page.waitForFunction(()=>localVideo.videoWidth>0&&peers.get('testguest').tile.video.videoWidth>0);
  assert(await page.locator('#interviewSettings').isVisible());
  await page.locator('#record').click();
  await page.waitForFunction(()=>capture?.interview&&$('interviewCanvas').querySelector('canvas'));
  assert.equal(await page.locator('#interviewMode').isDisabled(),true);
  const check=await page.evaluate(()=>{
    const canvas=$('interviewCanvas').querySelector('canvas'),ctx=canvas.getContext('2d');
    const rgba=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
    return {avatar:rgba(185,350),guest:rgba(700,350),localStillLive:localVideo.srcObject.getVideoTracks()[0].readyState,tracks:capture.stream.getTracks().map(t=>t.kind)};
  });
  assert(check.avatar[2]>240&&check.avatar[0]<10,JSON.stringify(check));
  assert(check.guest[1]>240&&check.guest[0]<10,JSON.stringify(check));
  assert.equal(check.localStillLive,'live');assert.deepEqual(check.tracks.sort(),['audio','video']);
  await page.screenshot({path:join(dir,'interview.png'),fullPage:true});
  for(const width of [320,390,768,1280]){
    await page.setViewportSize({width,height:900});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),'width '+width);
  }
  await page.waitForTimeout(3000);
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#record').click()]);
  assert.match(download.suggestedFilename(),/^interview-avatar-.*\.(webm|mp4)$/);
  const file=join(dir,download.suggestedFilename());await download.saveAs(file);
  assert(readFileSync(file).length>3000);
  assert.match(await page.locator('#recordFeedback').innerText(),/conservé sur cet appareil/);
  const entry=await page.evaluate(async()=>{const rows=await archiveAction('readonly',s=>s.getAll());return rows.map(r=>({name:r.filename,type:r.blob.type,bytes:r.blob.size,interview:r.interview}));});
  assert.equal(entry.length,1);assert.equal(entry[0].interview,true);
  // If ffmpeg is available, decode EVERY frame; the red synthetic local camera must never be present.
  try{
    const video=execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-i',file,'-an','-vf','scale=128:72','-pix_fmt','rgb24','-f','rawvideo','-'],{maxBuffer:24*1024*1024});
    assert(video.length>=128*72*3);
    for(let i=0;i<video.length;i+=3){assert(!(video[i]>220&&video[i+1]<30&&video[i+2]<30),'local camera red leaked into recorded pixels');}
    const pcm=execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-i',file,'-vn','-ac','1','-ar','8000','-f','s16le','-'],{maxBuffer:2*1024*1024});
    const power=f=>{let a=0,b=0;for(let i=0;i<pcm.length/2;i++){const x=pcm.readInt16LE(i*2);a+=x*Math.cos(2*Math.PI*f*i/8000);b+=x*Math.sin(2*Math.PI*f*i/8000);}return Math.hypot(a,b)/(pcm.length/2);};
    assert(power(440)>100&&power(880)>100,'both independent voices must be preserved '+power(440)+' '+power(880));
    console.log('Decoded every recorded frame: no local-camera pixels; both audio tones preserved.');
  }catch(e){if(e.code==='ENOENT')console.log('ffmpeg unavailable, decoded frame/audio assertion skipped');else throw e;}
  await page.locator('#record').click();await page.waitForFunction(()=>capture?.interview);
  await page.waitForTimeout(1100);
  const interrupted=page.waitForEvent('download');await page.evaluate(()=>{peers.get('testguest').remoteMedia.source='screen';});
  await interrupted;
  assert.match(await page.locator('#recordFeedback').innerText(),/Interview arrêtée/);
  await page.evaluate(()=>{current.host=false;updateRecording(current);});
  assert.equal(await page.locator('#interviewSettings').isVisible(),false);
  assert.deepEqual(errors,[]);
  console.log('Interview capture, consent dialog, download, local history, source interruption, role restriction and responsive widths passed.');
}finally{await browser?.close();server.close();rmSync(dir,{recursive:true,force:true});}
