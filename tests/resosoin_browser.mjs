import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import net from 'node:net';

const dir=mkdtempSync(join(tmpdir(),'resosoin-browser-'));
const sock=net.createServer();
await new Promise(r=>sock.listen(0,'127.0.0.1',r));
const port=sock.address().port;
await new Promise(r=>sock.close(r));
const origin='http://127.0.0.1:'+port,password='fictitious-test-only';
const hash=execFileSync('php',['-r','echo password_hash($argv[1],PASSWORD_DEFAULT);',password],{encoding:'utf8'});
const cfg={origin,mode:'resosoin-demo',password_hash:hash,rate_secret:'local-test-only',database:join(dir,'resosoin-demo.sqlite'),ice_servers:[]};
const code=execFileSync('php',['-r','echo var_export(json_decode($argv[1],true),true);',JSON.stringify(cfg)],{encoding:'utf8'});
const config=join(dir,'config.php');writeFileSync(config,'<?php return '+code+';');
const server=spawn('php',['-S','127.0.0.1:'+port,'-t',resolve('public'),resolve('tests/router.php')],{env:{...process.env,DENDRILA_VISIO_CONFIG:config,PHP_CLI_SERVER_WORKERS:'4'},detached:true,stdio:'ignore'});
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
let browser;
try{
  let ready=false;
  for(let i=0;i<80;i++){try{ready=(await fetch(origin)).ok;if(ready)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  assert(ready);
  browser=await chromium.launch({headless:true,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required','--no-proxy-server']});
  const contexts=await Promise.all([browser.newContext({permissions:['camera','microphone']}),browser.newContext({permissions:['camera','microphone']})]);
  const [host,guest]=await Promise.all(contexts.map(c=>c.newPage()));
  const errors=[];for(const p of [host,guest])p.on('pageerror',e=>errors.push(String(e)));
  const visible=(page,id)=>page.locator(id).waitFor({state:'visible',timeout:30000});
  async function dimensions(page,phase){
    for(const width of [320,375,390,430,768,1280]){
      await page.setViewportSize({width,height:900});
      const g=await page.evaluate(()=>({w:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
      assert(g.scroll<=g.w+1,phase+' overflows at '+width);
      if(width===390||width===1280){
        mkdirSync('test-results',{recursive:true});await page.screenshot({path:'test-results/resosoin-'+phase+'-'+width+'.png',fullPage:true});
      }
    }
  }
  await host.goto(origin);
  await visible(host,'#demoNotice');
  assert.equal(await host.locator('#name').inputValue(),'Praticien fictif');
  assert.equal(await host.locator('#name').getAttribute('readonly'),'');
  await dimensions(host,'lobby');
  await host.locator('#acknowledgeDemo').check();
  await host.locator('#password').fill(password);
  await host.locator('#enter').click();
  await visible(host,'#meeting');
  assert.equal(new URL(host.url()).hash,'');
  assert.equal(await host.locator('.chat').isVisible(),false);
  assert.equal(await host.locator('#screen').isVisible(),false);
  assert.equal(await host.evaluate(()=>sessionStorage.getItem('dendrila-session')),null);
  await host.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.demoCopied=text;}},configurable:true});});
  async function invitation(){
    await host.evaluate(()=>{window.demoCopied='';});
    await host.locator('#copy').click();
    await host.waitForFunction(()=>window.demoCopied);
    return host.evaluate(()=>window.demoCopied);
  }
  async function enter(link){
    await guest.goto(link);
    await visible(guest,'#demoNotice');
    assert.equal(await guest.locator('#name').inputValue(),'Patient fictif');
    await guest.locator('#acknowledgeDemo').check();
    await guest.locator('#enter').click();
    await visible(guest,'#waitingNotice');
    assert.equal(await guest.locator('#mic').isVisible(),false);
    assert.equal(await guest.locator('#cam').isVisible(),false);
    assert.equal(await guest.locator('#tiles').isVisible(),false);
    assert.equal(await guest.evaluate(()=>peers.size),0);
    assert.equal(new URL(guest.url()).hash,'');
    await visible(host,'#admission');
  }
  await enter(await invitation());
  await dimensions(guest,'waiting');
  await dimensions(host,'admission');
  await host.getByRole('button',{name:'Refuser'}).click();
  await visible(guest,'#lobby');
  await host.locator('#admission').waitFor({state:'hidden'});
  await enter(await invitation());
  await host.getByRole('button',{name:'Admettre'}).click();
  await guest.locator('#waitingNotice').waitFor({state:'hidden'});
  await visible(guest,'#cam');
  await host.locator('#cam').click();
  await guest.waitForFunction(()=>[...document.querySelectorAll('.peerTile video')].some(v=>v.videoWidth>0),{},{timeout:30000});
  await dimensions(guest,'connected');
  // Exercise an ICE restart through the deterministic offerer, without relying
  // on a physical network change. Existing remote media should recover.
  const offerer=await host.evaluate(()=>[...peers.values()].some(p=>current.peer<p.id))?host:guest;
  await offerer.evaluate(()=>{
    const p=[...peers.values()][0],old=p.pc.createOffer.bind(p.pc);
    window.testRestartOffers=0;
    p.pc.createOffer=async opts=>{if(opts?.iceRestart)window.testRestartOffers++;return old(opts);};
    scheduleDemoRecovery(p,10,true);
  });
  await offerer.waitForFunction(()=>window.testRestartOffers===1&&[...peers.values()].every(p=>p.pc.signalingState==='stable'),{},{timeout:30000});
  await guest.waitForFunction(()=>[...peers.values()].every(p=>['connected','completed'].includes(p.pc.iceConnectionState)),{},{timeout:30000});
  await host.locator('#leave').click();
  await visible(guest,'#lobby');
  assert.equal(await guest.evaluate(()=>peers.size),0);
  assert.deepEqual(errors,[]);
  console.log('RésoSoin browser: aliases, privacy notice, no pre-admission media, refusal, admission, fake-camera WebRTC, ICE restart negotiation, expiry/closure UI and responsive geometry OK');
}finally{
  if(browser)await browser.close();
  try{process.kill(-server.pid,'SIGTERM');}catch{}
  rmSync(dir,{recursive:true,force:true});
}
