// Real two-browser integration over an isolated TURN service. Run only with test credentials.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import net from 'node:net';
import {createHmac,randomBytes} from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
const relay=process.env.VISIO_TEST_COTURN_URL,secret=process.env.VISIO_TEST_COTURN_SECRET;
assert(relay&&secret,'Test-only Coturn configuration required');
const dir=mkdtempSync(join(tmpdir(),'dendrila-private-'));
const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));
const port=socket.address().port;await new Promise(r=>socket.close(r));
execFileSync('openssl',['req','-x509','-nodes','-newkey','rsa:2048','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem'),'-days','1','-subj','/CN=localhost'],{stdio:'ignore'});
const proxy=https.createServer({key:readFileSync(join(dir,'key.pem')),cert:readFileSync(join(dir,'cert.pem'))},(req,res)=>{
  const fwd=http.request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
  fwd.on('error',()=>{res.writeHead(503);res.end();});req.pipe(fwd);
});
await new Promise(r=>proxy.listen(0,'127.0.0.1',r));
const origin='https://127.0.0.1:'+proxy.address().port,pwd='private-mode-browser-test';
const hash=execFileSync('php',['-r','echo password_hash($argv[1],PASSWORD_DEFAULT);',pwd],{encoding:'utf8'});
const cfg={origin,password_hash:hash,rate_secret:'local-test',database:join(dir,'db.sqlite'),ice_servers:[],turn_provider:'coturn',coturn:{urls:[relay],shared_secret:secret},confidential_enabled:true};
const php=execFileSync('php',['-r','echo var_export(json_decode($argv[1],true),true);',JSON.stringify(cfg)],{encoding:'utf8'});
const config=join(dir,'config.php');writeFileSync(config,'<?php return '+php+';');
const key=randomBytes(20),codes=Array.from({length:5},()=>randomBytes(12).toString('hex'));
writeFileSync(join(dir,'organizer-mfa.json'),JSON.stringify({key:key.toString('base64'),recovery:codes.map(c=>createHmac('sha256',key).update('backup:'+c).digest('hex'))}),{mode:0o600});
const server=spawn('php',['-S','127.0.0.1:'+port,'-t',resolve('public'),resolve('tests/router.php')],{env:{...process.env,DENDRILA_VISIO_CONFIG:config},stdio:'ignore'});
let browser;
try{
  for(let attempt=0;attempt<50;attempt++){try{if((await fetch('http://127.0.0.1:'+port)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({headless:true,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required','--no-proxy-server']});
  const contexts=await Promise.all([1,2].map(()=>browser.newContext({ignoreHTTPSErrors:true,permissions:['camera','microphone']})));
  let [host,guest]=await Promise.all(contexts.map(c=>c.newPage()));
  const errors=[];for(const p of [host,guest])p.on('pageerror',e=>errors.push(String(e)));
  const show=async(p,id)=>{
    try{await p.locator(id).waitFor({state:'visible',timeout:30000});}
    catch(e){
      console.error('Private browser diagnostic',await p.evaluate(()=>({
        status:document.getElementById('privateStatus').textContent,connection:document.getElementById('connection').textContent,
        error:document.getElementById('error').textContent,peers:[...peers.values()].map(p=>({connection:p.pc.connectionState,ice:p.pc.iceConnectionState,signaling:p.pc.signalingState,closed:p.closed,hasLocal:!!p.localFingerprint,hasRemote:!!p.remoteFingerprint,hasCode:!!p.verificationCode}))
      })));throw e;
    }
  };
  await host.goto(origin);await host.locator('#name').fill('Host');await host.locator('#password').fill(pwd);await host.locator('#otp').fill(codes.shift());
  await host.locator('#confidential').check();assert(await host.locator('#allowRecording').isDisabled());
  await host.locator('#enter').click();await show(host,'#privatePanel');
  assert.match(host.url(),/private=1/);assert(await host.locator('#mic').isDisabled());
  await guest.goto(host.url());await guest.locator('#name').fill('Guest');await guest.locator('#enter').click();
  await show(guest,'#privatePanel');await show(host,'#admitPrivate');
  assert.equal(await guest.locator('.peerTile').count(),0);assert(await guest.locator('#mic').isDisabled());
  await host.locator('#admitPrivate').click();
  await Promise.all([show(host,'#privateVerify'),show(guest,'#privateVerify')]);
  const a=await host.locator('#privateCode').inputValue(),b=await guest.locator('#privateCode').inputValue();
  await guest.setViewportSize({width:360,height:800});
  assert(await guest.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
  assert.match(a.replaceAll(' ',''),/^[a-f0-9]{64}$/);assert.equal(a,b);
  for(const p of [host,guest]){
    assert(await p.locator('#mic').isDisabled());assert(await p.locator('#cam').isDisabled());assert(await p.locator('#send').isDisabled());
    assert(await p.locator('#record').isHidden());
    assert.equal(await p.evaluate(()=>[...peers.values()].flatMap(p=>p.pc.getSenders()).filter(s=>s.track).length),0);
  }
  await host.locator('#privateCompare').fill(b);await host.locator('#verifyPrivate').click();
  assert(await host.locator('#mic').isDisabled());assert(await host.locator('#send').isDisabled());
  await guest.locator('#privateCompare').fill(a.replaceAll(' ','').toUpperCase());await guest.locator('#verifyPrivate').click();
  await host.locator('#cam').click();await host.locator('#mic').click();
  await guest.waitForFunction(()=>document.querySelector('.peerTile video')?.videoWidth>0,{},{timeout:25000});
  await host.locator('#message').fill('test only');await host.locator('#send').click();
  await guest.getByText('Host : test only').waitFor();
  console.log('Private browser positive scenario OK: real relay-only path, verified certificates, blocked media before verification, working video and chat.');
  const old=host.url();
  host.once('dialog',d=>d.accept());await host.locator('#renewPrivate').click();
  await host.waitForFunction(old=>location.href!==old,old);
  await show(guest,'#lobby');assert(await host.locator('#mic').isDisabled());
  assert.equal(await host.locator('.peerTile').count(),0);
  assert.equal(await host.locator('#messages').textContent(),'');
  console.log('Private revocation terminated the peer and replaced the invitation.');
  // Test a second room where a mismatched fingerprint blocks the connection.
  host.once('dialog',d=>d.accept());await host.locator('#leave').click();await show(guest,'#lobby');
  await Promise.all(contexts.map(c=>c.close()));
  // New isolated contexts exercise an independent session and identity, not the
  // previous page's transport teardown.
  const fresh=await Promise.all([1,2].map(()=>browser.newContext({ignoreHTTPSErrors:true,permissions:['camera','microphone']})));
  [host,guest]=await Promise.all(fresh.map(c=>c.newPage()));for(const p of [host,guest])p.on('pageerror',e=>errors.push(String(e)));
  await host.goto(origin);
  await host.locator('#name').fill('Host');await host.locator('#password').fill(pwd);await host.locator('#otp').fill(codes.shift());await host.locator('#confidential').check();await host.locator('#enter').click();await show(host,'#privatePanel');
  await guest.goto(host.url());await guest.locator('#name').fill('Guest');await guest.locator('#enter').click();await show(host,'#admitPrivate');await host.locator('#admitPrivate').click();
  await show(host,'#privateVerify');await host.locator('#privateCompare').fill('0'.repeat(64));await host.locator('#verifyPrivate').click();
  assert(await host.locator('#mic').isDisabled());assert(await host.locator('#send').isDisabled());
  assert.match(await host.locator('#privateStatus').textContent(),/ne correspondent pas/);
  // A new meeting has to remain closed if the dedicated relay is unreachable.
  await Promise.all(fresh.map(c=>c.close()));
  const third=await Promise.all([1,2].map(()=>browser.newContext({ignoreHTTPSErrors:true,permissions:['camera','microphone']})));
  [host,guest]=await Promise.all(third.map(c=>c.newPage()));
  for(const p of [host,guest])p.on('pageerror',e=>errors.push(String(e)));
  const badCfg={...cfg,private_coturn:{urls:['turn:127.0.0.1:34781?transport=udp'],shared_secret:secret}};
  const badPhp=execFileSync('php',['-r','echo var_export(json_decode($argv[1],true),true);',JSON.stringify(badCfg)],{encoding:'utf8'});
  writeFileSync(config,'<?php return '+badPhp+';');
  await host.goto(origin);await host.locator('#name').fill('Host');await host.locator('#password').fill(pwd);
  await host.locator('#otp').fill(codes.shift());await host.locator('#confidential').check();
  await host.locator('#enter').click();await show(host,'#privatePanel');
  await guest.goto(host.url());await guest.locator('#name').fill('Guest');await guest.locator('#enter').click();
  await show(host,'#admitPrivate');await host.locator('#admitPrivate').click();
  for(const p of [host,guest]){
    await p.waitForFunction(()=>[...peers.values()].some(p=>p.closed),null,{timeout:35000});
    assert(await p.locator('#mic').isDisabled());assert(await p.locator('#cam').isDisabled());
    assert(await p.locator('#send').isDisabled());assert(await p.locator('#privateVerify').isHidden());
    assert(await p.evaluate(()=>[...peers.values()].every(p=>p.pc.getConfiguration().iceTransportPolicy==='relay'&&!p.verified)));
  }
  console.log('Private unavailable relay: no direct fallback or media on either side OK');
  await Promise.all(third.map(c=>c.close()));
  // Reopen the saved host link in a clean browser without the original management grant.
  const booking=await browser.newContext({ignoreHTTPSErrors:true,timezoneId:'UTC'});
  const planner=await booking.newPage();
  planner.on('pageerror',e=>errors.push(String(e)));
  await planner.goto(origin);
  await planner.locator('#name').fill('Host');await planner.locator('#password').fill(pwd);
  await planner.locator('#otp').fill(codes.shift());await planner.locator('#confidential').check();
  await planner.locator('#schedule').check();
  await planner.locator('#scheduleDate').fill(new Date(Date.now()+3600000).toISOString().slice(0,16));
  await planner.locator('#enter').click();await show(planner,'#scheduleResult');
  const ownerUrl=await planner.locator('#hostLink').inputValue(),guestUrl=await planner.locator('#guestLink').inputValue();
  assert(!new URLSearchParams(new URL(guestUrl).hash.slice(1)).has('host'));
  assert(await planner.locator('#calendarInvite').isHidden());assert(await planner.locator('#emailInvite').isHidden());
  await booking.close();
  const reopen=await browser.newPage({ignoreHTTPSErrors:true});
  reopen.on('pageerror',e=>errors.push(String(e)));
  await reopen.goto(ownerUrl);await show(reopen,'#cancelPlan');
  await reopen.locator('#otp').fill(codes.shift());reopen.once('dialog',d=>d.accept());
  await reopen.locator('#cancelPlan').click();await show(reopen,'#meetingEnded');
  assert.match(await reopen.locator('#meetingEnded').textContent(),/annulée/);
  await reopen.goto(guestUrl);
  await reopen.waitForFunction(()=>document.querySelector('#lobbyStatus').textContent.includes('Invitation invalide'));
  assert(await reopen.locator('#planActions').isHidden());
  console.log('Private scheduling: separate links, fresh organizer factor, cancellation and expired guest link OK');
  assert.deepEqual(errors,[]);
  console.log('Private browser: real relay-only path, waiting room, verification, no media before verification, video/chat and mismatch rejection OK');
}finally{
  await browser?.close();proxy.close();server.kill();rmSync(dir,{recursive:true,force:true});
}
