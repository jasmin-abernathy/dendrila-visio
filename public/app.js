'use strict';
const $=id=>document.getElementById(id);
const invitePattern=/^[a-f0-9]{64}$/;
let current=null, peers=new Map(), ack=0, polling=false, stopped=true, timer=0, failures=0;
let audio=null, camera=null, screen=null;
const localVideo=$('localVideo');
localVideo.muted=true;localVideo.defaultMuted=true;localVideo.playsInline=true;
let previewTrack=null, audioContext=null, micSource=null, analyser=null, stopMeetingMeter=null;
let featuredId='local', candidateId=null, candidateSince=0, lastSpeakerSwitch=0, speakerTimer=0;
let layoutMode='grid', silenceSince=null, viewMode='auto', videoMode='all';
let lockPending=false, lockEpoch=0;
const RESTART_LIMIT=2, RESTART_WAIT=7000, DISCONNECT_GRACE=3000;
let handQueue=[], handPending=false, handEpoch=0;
let videoHealthTimer=0;
let sessionWatchdog=0,lastServerContact=0;
const SESSION_TIMEOUT_MS=120000;
const VIDEO_REPAIR_DELAY=3000, VIDEO_REPAIR_INTERVAL=5000, VIDEO_REPAIR_MAX=2;
const SPEECH_RMS=0.008, SPEECH_CONFIRM_MS=450, SPEAKER_HOLD_MS=1200, SPEAKER_DOMINANCE=1.35, SILENCE_GRID_MS=1500;
function mediaError(message){$('mediaError').textContent=message||'';$('mediaError').hidden=!message;}
function screenAvailable(){return typeof navigator.mediaDevices?.getDisplayMedia==='function';}
function androidBrowser(){return navigator.userAgentData?.platform==='Android'||/Android/i.test(navigator.userAgent);}
function screenControl(){
  $('screen').disabled=!screenAvailable();
  $('screenHint').hidden=screenAvailable();
  $('screenHint').textContent='Le partage d’écran n’est pas disponible dans ce navigateur. Utilisez un navigateur compatible sur ordinateur.';
}
screenControl();
function updatePreviewControl(){
  $('playLocal').hidden=!(previewTrack&&previewTrack.readyState==='live'&&(localVideo.paused||localVideo.readyState<2));
}
function playPreview(){
  if(!previewTrack)return;
  updatePreviewControl();
  try{Promise.resolve(localVideo.play()).then(updatePreviewControl).catch(updatePreviewControl);}
  catch{updatePreviewControl();}
}
for(const event of ['playing','pause','loadeddata','emptied','waiting'])localVideo.addEventListener(event,updatePreviewControl);
$('playLocal').onclick=()=>playPreview();
function friendlyMediaError(e,kind){
  if(e?.name==='NotAllowedError'||e?.name==='PermissionDeniedError'||/permission denied/i.test(e?.message||'')){
    return kind==='screen'?(androidBrowser()?'Partage d’écran refusé ou indisponible sur ce navigateur Android. Utilisez un ordinateur pour partager votre écran. Le micro et la caméra restent inchangés.':'Partage d’écran refusé ou annulé. Autorisez la capture dans le sélecteur du navigateur. Le micro et la caméra restent inchangés.'):'Accès '+(kind==='audio'?'au micro':'à la caméra')+' refusé. Vérifiez les autorisations du site et du navigateur dans les paramètres de l’appareil.';
  }
  if(e?.name==='NotFoundError')return kind==='screen'?'Aucune source de partage disponible.':kind==='audio'?'Aucun microphone disponible.':'Aucune caméra disponible.';
  if(e?.name==='NotReadableError')return 'Périphérique indisponible : vérifiez qu’une autre application ne l’utilise pas.';
  if(e?.name==='InvalidStateError')return 'Gardez cette page au premier plan puis réessayez.';
  return 'Impossible d’activer '+(kind==='audio'?'le micro':kind==='video'?'la caméra':'le partage d’écran')+'. Réessayez ou utilisez un autre navigateur.';
}
// Separate image and sound: an audible autoplay restriction must never hide video.
function hasPlayableTrack(player){
  return Boolean(player.srcObject?.getTracks().some(t=>t.readyState==='live'&&!t.muted&&t.enabled));
}
function refreshPlayback(){
  let videoBlocked=false,audioBlocked=false;
  for(const p of peers.values()){
    if(p.closed)continue;
    videoBlocked||=hasPlayableTrack(p.tile.video)&&p.tile.video.paused;
    audioBlocked||=hasPlayableTrack(p.tile.sound)&&p.tile.sound.paused;
  }
  $('play').hidden=!(videoBlocked||audioBlocked);
  $('play').textContent=videoBlocked?'Activer la lecture':'Activer le son';
}
function playElement(player){
  // Starting playback must not wait for an unmute event that some browsers delay.
  if(!player.srcObject?.getTracks().some(t=>t.readyState==='live')||!player.paused)return Promise.resolve();
  try{return Promise.resolve(player.play()).catch(()=>{}).finally(refreshPlayback);}
  catch{refreshPlayback();return Promise.resolve();}
}
function playPeer(p){
  if(p.closed)return;
  // Call both play() methods in the same gesture, without awaiting either one.
  void playElement(p.tile.video);void playElement(p.tile.sound);
}
function resumeRemoteMedia(){
  for(const p of peers.values())playPeer(p);
  refreshPlayback();
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)resumeRemoteMedia();});
function stopMicMeter(){
  stopMeetingMeter?.();stopMeetingMeter=null;
  if(micSource)micSource.disconnect();
  if(analyser)analyser.disconnect();
  micSource=analyser=null;
  $('micLevel').value=0;
  $('meterStatus').textContent='Micro coupé';
  $('resumeMeter').hidden=true;
}
function prepareAudioContext(){
  try{
    const Ctx=window.AudioContext||window.webkitAudioContext;
    if(!Ctx)return null;
    if(!audioContext||audioContext.state==='closed')audioContext=new Ctx();
    if(audioContext.state!=='running')void audioContext.resume().catch(()=>{});
    return audioContext;
  }catch{return null;}
}
function startMicMeter(){
  stopMicMeter();
  if(!audio)return;
  const ctx=audioContext;
  if(!ctx||ctx.state==='closed'){$('meterStatus').textContent='Mesure du niveau indisponible sur ce navigateur.';return;}
  try{
    micSource=ctx.createMediaStreamSource(new MediaStream([audio]));
    analyser=ctx.createAnalyser();analyser.fftSize=1024;
    // Analyse only. An AnalyserNode does not need an output connection.
    // Never connect the local microphone graph to the loudspeaker.
    micSource.connect(analyser);
    stopMeetingMeter=watchMicLevel(ctx,analyser,$('micLevel'),$('meterStatus'),ready=>{$('resumeMeter').hidden=ready;});
  }catch{stopMicMeter();$('meterStatus').textContent='Mesure du niveau indisponible.';}
}
function watchMicLevel(ctx,node,meter,feedback,updateReady){
  const samples=new Float32Array(node.fftSize);
  const measure=()=>{
    const ready=ctx.state==='running';
    updateReady(ready);
    const level=ready?Math.max(0,Math.min(100,Math.round((20*Math.log10(Math.max(sampleRms(node,null,samples,true),0.001))+60)*100/60))):0;
    meter.value=level;
    const label=!ready?'Mesure du micro en pause.':level>90?'Signal très fort':level>20?'Signal détecté':'Parlez pour tester votre micro';
    if(feedback.textContent!==label)feedback.textContent=label;
  };
  const id=setInterval(measure,125);
  measure();
  return ()=>clearInterval(id);
}
$('resumeMeter').onclick=()=>{if(audio){prepareAudioContext();if(!analyser)startMicMeter();}};
function error(message){$('error').textContent=message||'';$('error').hidden=!message;}
function status(message){$('connection').textContent=message;}
function invitation(){return new URLSearchParams(location.hash.slice(1)).get('join')||'';}
function inviteUrl(key){const u=new URL(location.href);u.search='';u.hash='join='+key;return u.href;}
function store(value){try{if(value)sessionStorage.setItem('dendrila-session',JSON.stringify(value));else sessionStorage.removeItem('dendrila-session');}catch{}}
function stored(){try{return JSON.parse(sessionStorage.getItem('dendrila-session')||'null');}catch{return null;}}
async function api(action,fields={},token=current?.token,keepalive=false){
  const headers={'Content-Type':'application/json'};
  if(token)headers.Authorization='Bearer '+token;
  let response;const controller=keepalive?null:new AbortController();const timeout=controller?setTimeout(()=>controller.abort(),12000):0;
  try{response=await fetch('api',{method:'POST',headers,body:JSON.stringify({action,...fields}),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',keepalive,signal:controller?.signal});}
  catch{throw new Error('Connexion au serveur impossible.');}finally{clearTimeout(timeout);}
  const data=await response.json().catch(()=>({error:'Réponse du serveur invalide.'}));
  if(!response.ok){const e=new Error(data.error||'Erreur du serveur.');e.status=response.status;throw e;}return data;
}
const deviceTest={audio:null,video:null,tone:null,toneTimer:0,pending:{audio:0,video:0},meter:null};
const deviceChoices=[['audioinput','micChoice','micDevice','Microphone'],['videoinput','camChoice','camDevice','Caméra'],['audiooutput','soundChoice','soundDevice','Sortie audio']];
function captureConstraints(kind){
  const selection=$(kind==='audio'?'micDevice':'camDevice').value;
  const settings=kind==='audio'
    ?{echoCancellation:true,noiseSuppression:true,autoGainControl:true}
    :{width:{ideal:640},height:{ideal:360},frameRate:{ideal:20,max:30}};
  if(selection)settings.deviceId={exact:selection};
  return {[kind]:settings};
}
function deviceStatus(text){$('deviceStatus').textContent=text;}
async function refreshDevices(){
  try{
    const devices=await navigator.mediaDevices.enumerateDevices();
    for(const [kind,labelId,selectId,name] of deviceChoices){
      const select=$(selectId), previous=select.value;
      const available=devices.filter(item=>item.kind===kind&&item.deviceId&&item.deviceId!=='default');
      select.replaceChildren(new Option('Par défaut',''),...available.map((item,i)=>new Option(item.label||name+' '+(i+1),item.deviceId)));
      if(available.some(item=>item.deviceId===previous))select.value=previous;
      $(labelId).hidden=!available.length||(kind==='audiooutput'&&typeof $('testTone').setSinkId!=='function');
    }
  }catch{/* Browser or system exposes the default device only. */}
}
function stopDevicePreview(kind){
  deviceTest.pending[kind]++;
  deviceTest[kind]?.stop();
  deviceTest[kind]=null;
  const active=$(kind==='audio'?'testMic':'testCam');
  active.setAttribute('aria-pressed','false');
  active.textContent=kind==='audio'?'Tester le micro':'Tester la caméra';
  if(kind==='audio'){
    deviceTest.meter?.();
    deviceTest.meter=null;
    $('testMeter').hidden=true;
  }else{
    $('testPreview').srcObject=null;
    $('testPreview').hidden=true;
  }
}
function stopTone(){
  clearTimeout(deviceTest.toneTimer);
  deviceTest.tone?.disconnect();
  deviceTest.tone=null;
  $('testTone').pause();
  $('testTone').srcObject=null;
}
function stopDeviceTest(){
  stopDevicePreview('audio');
  stopDevicePreview('video');
  stopTone();
  deviceStatus('');
}
async function testDevice(kind,restart=false){
  if(current||!$('deviceTest').open)return;
  const wasActive=Boolean(deviceTest[kind]);
  stopDevicePreview(kind);
  if(wasActive&&!restart)return;
  const attempt=deviceTest.pending[kind];
  const button=$(kind==='audio'?'testMic':'testCam');
  const ctx=kind==='audio'?prepareAudioContext():null;
  button.disabled=true;
  deviceStatus('Autorisez l’accès dans votre navigateur.');
  try{
    const stream=await navigator.mediaDevices.getUserMedia(captureConstraints(kind));
    const track=stream.getTracks()[0];
    if(attempt!==deviceTest.pending[kind]||current||!$('deviceTest').open){
      stream.getTracks().forEach(item=>item.stop());
      return;
    }
    if(!track||track.readyState!=='live')throw new DOMException('No live track','NotFoundError');
    deviceTest[kind]=track;
    track.onended=()=>{if(deviceTest[kind]===track)stopDevicePreview(kind);};
    if(kind==='audio'){
      $('testMeter').hidden=false;
      if(ctx){
        const source=ctx.createMediaStreamSource(stream), node=ctx.createAnalyser();
        source.connect(node);
        deviceTest.meter=watchMicLevel(ctx,node,$('testLevel'),$('testMeterStatus'),()=>{});
        const stopMeter=deviceTest.meter;
        deviceTest.meter=()=>{stopMeter();source.disconnect();node.disconnect();};
      }else $('testMeterStatus').textContent='Mesure du niveau indisponible.';
    }else{
      $('testPreview').srcObject=stream;
      $('testPreview').hidden=false;
      void playElement($('testPreview'));
    }
    button.setAttribute('aria-pressed','true');
    button.textContent=kind==='audio'?'Arrêter le test micro':'Arrêter le test caméra';
    deviceStatus('');
    void refreshDevices();
  }catch(e){
    if(attempt===deviceTest.pending[kind]){
      stopDevicePreview(kind);
      deviceStatus(friendlyMediaError(e,kind));
    }
  }finally{button.disabled=false;}
}
$('deviceTest').addEventListener('toggle',()=>{
  if($('deviceTest').open&&!current)void refreshDevices();
  else stopDeviceTest();
});
$('testMic').onclick=()=>void testDevice('audio');
$('testCam').onclick=()=>void testDevice('video');
$('micDevice').onchange=()=>{if(deviceTest.audio)void testDevice('audio',true);};
$('camDevice').onchange=()=>{if(deviceTest.video)void testDevice('video',true);};
$('soundDevice').onchange=stopTone;
$('testSound').onclick=async()=>{
  stopTone();
  const ctx=prepareAudioContext(), player=$('testTone');
  if(!ctx){deviceStatus('Test audio indisponible.');return;}
  const oscillator=ctx.createOscillator(), volume=ctx.createGain(), destination=ctx.createMediaStreamDestination();
  deviceTest.tone=oscillator;
  oscillator.frequency.value=523.25;
  oscillator.connect(volume);
  volume.connect(destination);
  try{
    if(typeof player.setSinkId==='function')await player.setSinkId($('soundDevice').value);
    if(deviceTest.tone!==oscillator)return;
    player.srcObject=destination.stream;
    const start=ctx.currentTime;
    volume.gain.setValueAtTime(0,start);
    volume.gain.linearRampToValueAtTime(.12,start+.08);
    volume.gain.exponentialRampToValueAtTime(.001,start+.8);
    oscillator.start(start);
    oscillator.stop(start+.85);
    deviceTest.toneTimer=setTimeout(stopTone,1400);
    await player.play();
    if(deviceTest.tone===oscillator)deviceStatus('Son de test joué.');
    void refreshDevices();
  }catch{
    if(deviceTest.tone!==oscillator)return;
    stopTone();
    deviceStatus('Impossible de jouer le son sur cette sortie.');
  }
};

function manualAccess(){return new URLSearchParams(location.hash.slice(1)).get('access')||'';}
function hostKey(){return new URLSearchParams(location.hash.slice(1)).get('host')||'';}
function configureSchedule(){
  const planning=!invitePattern.test(invitation())&&$('schedule').checked;
  $('scheduleFields').hidden=!planning;
  for(const id of ['scheduleTitle','scheduleDate'])$(id).required=planning;
  $('enter').textContent=planning?'Programmer la réunion':invitePattern.test(invitation())?(invitePattern.test(hostKey())?'Ouvrir la réunion programmée':'Rejoindre le salon'):'Créer une réunion';
}
$('schedule').onchange=configureSchedule;
function setCalendar(anchor,title,starts,link,uid){
  const stamp=t=>new Date(t*1000).toISOString().replace(/[-:]|\.\d{3}/g,'');
  const esc=t=>String(t).replace(/\\/g,'\\\\').replace(/[,;]/g,'\\$&').replace(/\r?\n/g,'\\n');
  // Fold at 75 UTF-8 octets without splitting a Unicode code point.
  const encoder=new TextEncoder();
  const fold=line=>{
    let result='',length=0;
    for(const char of line){const size=encoder.encode(char).length;if(length+size>75){result+='\r\n ';length=1;}result+=char;length+=size;}
    return result;
  };
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Dendrila//Visio//FR','CALSCALE:GREGORIAN','BEGIN:VEVENT','UID:'+uid+'@dendrila-visio','DTSTAMP:'+stamp(Date.now()/1000),'DTSTART:'+stamp(starts),'SUMMARY:'+esc(title),'DESCRIPTION:'+esc('Lien de participation personnel : '+link),'URL:'+link,'END:VEVENT','END:VCALENDAR',''];
  if(anchor.href.startsWith('blob:'))URL.revokeObjectURL(anchor.href);
  anchor.href=URL.createObjectURL(new Blob([lines.map(fold).join('\r\n')],{type:'text/calendar;charset=utf-8'}));
}
function showSchedule(data){
  const guest=inviteUrl(data.invite),host=guest+'&host='+data.hostKey;
  const when=new Date(data.starts*1000).toLocaleString();
  $('scheduleInfo').textContent=data.title+' — '+when+'. Ouverture possible 15 minutes avant.';
  $('guestLink').value=guest;$('hostLink').value=host;
  $('emailInvite').href='mailto:?subject='+encodeURIComponent(data.title)+'&body='+encodeURIComponent('Bonjour,\nRéunion prévue le '+when+'.\nLien de participation : '+guest+'\n');
  setCalendar($('calendarInvite'),data.title,data.starts,host,data.invite);
  showRecipients(data.invitations||[],data.invite,data.hostKey,data.title);
  $('emailInvite').hidden=!!data.invitations?.length;
  $('scheduleResult').hidden=false;
}
let notifyContext=null;
function showRecipients(items,invite,key,title){
  const panel=$('individualInvites'),list=$('recipientList');
  panel.hidden=!items.length;
  notifyContext={invite,key};
  list.replaceChildren();
  $('inviteSubject').value='Invitation : '+title;
  $('inviteMessage').value='Bonjour,\nJe vous invite à cette visioconférence.';
  $('notifyStatus').textContent='';
  for(const item of items){
    const row=document.createElement('label'),check=document.createElement('input');
    check.type='checkbox';check.value=item.email;check.disabled=item.sent;
    row.append(check,' '+item.email+(item.sent?' — envoi accepté':' — non notifié'));
    const copy=document.createElement('button');copy.type='button';copy.textContent='Copier le lien individuel';
    copy.onclick=async()=>{
      copy.disabled=true;
      try{
        const r=await api('manualLink',{invite,hostKey:key,email:item.email},null);
        const link=inviteUrl(invite)+'&access='+r.access;
        try{await navigator.clipboard.writeText(link);$('notifyStatus').textContent='Lien individuel copié pour '+item.email+'. Aucun e-mail envoyé.';}
        catch{window.prompt('Copiez ce lien individuel :',link);}
      }catch(e){$('notifyStatus').textContent=e.message;}finally{copy.disabled=false;}
    };
    const itemRow=document.createElement('div');itemRow.className='recipientRow';itemRow.append(row,copy);list.append(itemRow);
  }
  $('sendSelected').disabled=!items.some(x=>!x.sent);
}
$('sendSelected').onclick=async()=>{
  if(!notifyContext)return;
  const recipients=[...$('recipientList').querySelectorAll('input:checked:not(:disabled)')].map(x=>x.value);
  if(!recipients.length){$('notifyStatus').textContent='Sélectionnez au moins un destinataire.';return;}
  const ctx=notifyContext,subject=$('inviteSubject').value,message=$('inviteMessage').value;
  $('sendSelected').disabled=true;
  try{
    const data=await api('notify',{invite:ctx.invite,hostKey:ctx.key,recipients,subject,message},null);
    if(notifyContext!==ctx)return;
    const accepted=data.invitations.filter(x=>recipients.includes(x.email)&&x.sent).length;
    showRecipients(data.invitations,ctx.invite,ctx.key,'');$('inviteSubject').value=subject;$('inviteMessage').value=message;
    $('notifyStatus').textContent=accepted+' / '+recipients.length+' envoi(s) accepté(s) par le serveur. '+(accepted<recipients.length?'Vous pouvez réessayer les envois non confirmés.':'');
  }catch(e){if(notifyContext===ctx){$('notifyStatus').textContent=e.message;$('sendSelected').disabled=false;}}
};
for(const [button,field] of [['copyGuest','guestLink'],['copyHost','hostLink']])$(button).onclick=async()=>{try{await navigator.clipboard.writeText($(field).value);$('scheduleInfo').textContent+=' · Lien copié.';}catch{$(field).select();}};
let lobbyTimer=0,lobbyEpoch=0;
async function refreshLobby(epoch){
  const key=invitation();
  if(current||epoch!==lobbyEpoch||!invitePattern.test(key))return;
  try{
    const data=await api('lobby',{invite:key},null);
    if(current||epoch!==lobbyEpoch)return;
    const host=invitePattern.test(hostKey());
    $('codeField').hidden=host||!data.requiresCode||invitePattern.test(manualAccess());
    $('lobbyStatus').hidden=false;
    const waiting=data.state==='waiting';
    const when=data.starts?new Date(data.starts*1000).toLocaleString():'';
    $('lobbyStatus').textContent=waiting?data.title+' — '+when+' · '+(host?'Ouverture possible 15 minutes avant.':'En attente de l’organisateur. Testez votre matériel en attendant.'):'Le salon est ouvert.';
    $('enter').disabled=waiting&&(!host||Date.now()/1000<data.starts-900);
    $('guestCalendar').hidden=!waiting;
    if(waiting)setCalendar($('guestCalendar'),data.title,data.starts,location.href,key);
    if(host&&waiting&&!notifyContext){
      const privateKey=hostKey();
      try{
        const list=await api('inviteList',{invite:key,hostKey:privateKey},null);
        if(epoch===lobbyEpoch&&!current)showRecipients(list.invitations,key,privateKey,data.title);
      }catch{}
    }
  }catch(e){if(epoch!==lobbyEpoch||current)return;$('lobbyStatus').hidden=false;$('lobbyStatus').textContent=e.message;$('enter').disabled=false;}
  if(epoch===lobbyEpoch&&!current)lobbyTimer=setTimeout(()=>refreshLobby(epoch),15000);
}
function recoveryToken(){return new URLSearchParams(location.hash.slice(1)).get('reset')||'';}
$('recoveryForm').addEventListener('submit',async e=>{
  e.preventDefault();$('recoverySend').disabled=true;
  try{
    await api('requestRecovery',{email:$('recoveryEmail').value.trim()},null);
    $('recoveryStatus').textContent='Si cette adresse correspond à l’organisateur, un lien de récupération vous sera envoyé. Vérifiez aussi vos courriers indésirables.';
  }catch(e){$('recoveryStatus').textContent=e.message;}finally{$('recoverySend').disabled=false;}
});
$('resetForm').addEventListener('submit',async e=>{
  e.preventDefault();const password=$('newPassword').value,token=recoveryToken();
  if(password!==$('confirmPassword').value){$('resetStatus').textContent='Les deux codes ne correspondent pas.';return;}
  if(new TextEncoder().encode(password).length>72){$('resetStatus').textContent='Le code ne doit pas dépasser 72 octets.';return;}
  $('resetSubmit').disabled=true;
  try{
    await api('resetPassword',{resetToken:token,password},null);$('newPassword').value='';$('confirmPassword').value='';
    history.replaceState(null,'',location.pathname);configureLobby();$('recoveryDetails').open=true;
    $('recoveryStatus').textContent='Votre code a été réinitialisé. Vous pouvez maintenant créer une réunion.';
  }catch(e){$('resetStatus').textContent=e.message;}finally{$('resetSubmit').disabled=false;}
});
// The Android vault provides only its scoped device token, never the master password.
let nativeDeviceToken='';
function organizerAuth(){return nativeDeviceToken?{deviceToken:nativeDeviceToken}:{password:$('password').value,identifier:$('identifier').value.trim()};}
function renderPairedDevice(){
  const paired=!!nativeDeviceToken;$('organizerCredentials').hidden=paired;$('pairedDeviceStatus').hidden=!paired;
  $('identifier').disabled=paired;$('password').disabled=paired;
  $('password').required=!paired&&!invitePattern.test(invitation());
  const plain=!invitePattern.test(invitation())&&!invitePattern.test(recoveryToken());
  $('organizerOpen').hidden=paired||!plain;$('plannedOpen').hidden=!paired||!plain;
  if(!plain&&!$('plannedPanel').hidden)closePlanned();
}
Object.defineProperty(window,'dendrilaPairDevice',{value:function(token){
  if(!/^[a-f0-9]{64}$/.test(token)||location.search||location.hash||$('lobby').hidden)return false;
  nativeDeviceToken=token;$('password').value='';$('identifier').value='';renderPairedDevice();return true;
},writable:false,configurable:false});
let pairingBusy=false,pairCodeTimer=0,shownPairCode='';
function hidePairCode(){clearTimeout(pairCodeTimer);shownPairCode='';$('pairCode').hidden=true;$('pairCode').textContent='';$('pairCopy').hidden=true;}
async function managePairing(action,extra={}){
  if(pairingBusy||!managementToken||$('pairManage').hidden)return;pairingBusy=true;$('pairStatus').textContent='Vérification…';
  const active=managementToken;
  try{
    const data=await api(action,extra,active);
    if(active!==managementToken||$('pairManage').hidden)return;
    if(action==='pairCreate'){
      hidePairCode();shownPairCode=data.code;$('pairCode').textContent=data.code+' — valable 10 minutes, une seule utilisation.';$('pairCode').hidden=false;$('pairCopy').hidden=false;
      pairCodeTimer=setTimeout(hidePairCode,600000);
      $('pairStatus').textContent='Saisissez le code dans l’application. Ne le communiquez à personne.';
    }else if(action==='pairList'){
      const list=$('pairDevices');list.replaceChildren();
      for(const device of data.devices){
        const item=document.createElement('p'),label=document.createElement('span'),revoke=document.createElement('button');
        label.textContent=device.label+' — '+new Date(Number(device.created)*1000).toLocaleDateString('fr-FR')+' ';
        revoke.type='button';revoke.textContent='Révoquer';revoke.addEventListener('click',()=>{if(confirm('Révoquer cet appareil ?'))void managePairing('pairRevoke',{deviceId:device.id});});
        item.append(label,revoke);list.append(item);
      }
      $('pairStatus').textContent=data.devices.length?'Appareils associés : '+data.devices.length:'Aucun appareil associé.';
    }else{
      $('pairDevices').replaceChildren();$('pairStatus').textContent='Appareil révoqué. Actualisez la liste pour voir les appareils restants.';
    }
  }catch(e){if(active!==managementToken)return;if(e.status===401){clearManagement();$('managementStatus').textContent='Session expirée. Connectez-vous à nouveau.';}else if(managementToken)$('pairStatus').textContent=e.message;}finally{pairingBusy=false;}
}
$('pairGenerate').addEventListener('click',()=>void managePairing('pairCreate'));
$('pairList').addEventListener('click',()=>void managePairing('pairList'));
$('pairCopy').addEventListener('click',async()=>{if(!shownPairCode)return;try{await navigator.clipboard.writeText(shownPairCode);$('pairStatus').textContent='Code copié. Collez-le dans l’application.';}catch{$('pairStatus').textContent='Copiez le code affiché manuellement.';}});


// Short-lived management session, kept in memory only. Paired-device credentials cannot manage devices.
let managementToken='',managementTimer=0,managementEpoch=0;
let plannedEpoch=0,plannedStarting=false,plannedTimer=0,plannedContext='';
function closePlanned(){
  plannedEpoch++;clearInterval(plannedTimer);plannedTimer=0;plannedContext='';
  $('plannedPanel').hidden=true;$('plannedList').replaceChildren();$('plannedStatus').textContent='';
  $('plannedOpen').setAttribute('aria-expanded','false');$('showPlanned').setAttribute('aria-expanded','false');
}
function plannedAuth(context){
  return context==='device'&&nativeDeviceToken?[{deviceToken:nativeDeviceToken},null]:
    context==='web'&&managementToken?[{},managementToken]:null;
}
function updatePlannedButtons(){
  const now=Date.now()/1000;
  for(const button of $('plannedList').querySelectorAll('button[data-start]')){
    const open=now>=Number(button.dataset.start)-900&&now<Number(button.dataset.expires);
    button.disabled=plannedStarting||!open;
    button.textContent=open?'Ouvrir comme organisateur':'Ouverture '+new Date(Number(button.dataset.openAt)*1000).toLocaleString('fr-FR');
  }
}
async function refreshPlanned(){
  if(plannedStarting||!plannedContext)return;
  const context=plannedContext,auth=plannedAuth(context),epoch=++plannedEpoch;
  if(!auth)return;
  $('plannedRefresh').disabled=true;$('plannedStatus').textContent='Chargement…';
  try{
    const data=await api('plannedList',auth[0],auth[1]);
    if(epoch!==plannedEpoch||context!==plannedContext)return;
    const list=$('plannedList');list.replaceChildren();
    for(const item of data.meetings){
      const row=document.createElement('div'),title=document.createElement('h3'),date=document.createElement('p'),open=document.createElement('button');
      row.className='recipientRow';title.textContent=item.title;date.textContent=new Date(item.starts*1000).toLocaleString('fr-FR',{dateStyle:'full',timeStyle:'short'});open.type='button';open.className='primary';
      // Offset using the server clock (even if the phone's clock is inaccurate).
      const offset=Date.now()/1000-data.serverTime;
      open.dataset.openAt=String(item.starts-900);open.dataset.start=String(item.starts+offset);open.dataset.expires=String(item.expires+offset);
      open.addEventListener('click',()=>void openPlanned(item.id));
      const info=document.createElement('div');info.append(title,date);
      if(Number.isFinite(item.created)&&item.created>0){
        const provenance=document.createElement('p');
        const sources={'android-paired':'application Android associée','android-webview':'WebView Android (détectée)','web-password':'web / code organisateur'};
        provenance.className='muted';provenance.textContent='Créée le '+new Date(item.created*1000).toLocaleString('fr-FR')+' · '+(sources[item.source]||'origine inconnue');
        info.append(provenance);
      }
      row.append(info,open);list.append(row);
    }
    $('plannedStatus').textContent=data.meetings.length?'':'Aucune réunion prévue pour le moment.';
    updatePlannedButtons();
  }catch(e){if(epoch===plannedEpoch){$('plannedList').replaceChildren();$('plannedStatus').textContent=e.message;}}
  finally{if(epoch===plannedEpoch)$('plannedRefresh').disabled=false;}
}
function togglePlanned(context){
  if(plannedStarting)return;
  if(plannedContext===context){closePlanned();return;}
  closePlanned();
  if(!plannedAuth(context))return;
  if(context==='web'){
    $('pairManage').hidden=true;$('showDevices').setAttribute('aria-expanded','false');hidePairCode();
  }
  plannedContext=context;$((context==='device'?'plannedHome':'plannedManagement')).append($('plannedPanel'));
  $('plannedName').value=$('name').value;$('plannedPanel').hidden=false;
  $(context==='device'?'plannedOpen':'showPlanned').setAttribute('aria-expanded','true');
  $('plannedRefresh').disabled=false;plannedTimer=setInterval(updatePlannedButtons,1000);void refreshPlanned();
}
async function openPlanned(meetingId){
  if(plannedStarting||current||$('enter').disabled)return;
  const name=$('plannedName').value.trim(),auth=plannedAuth(plannedContext);
  if(!auth)return;
  if(!name){$('plannedStatus').textContent='Indiquez un prénom ou un pseudonyme.';$('plannedName').focus();return;}
  if(!window.isSecureContext||!window.RTCPeerConnection){$('plannedStatus').textContent='Un navigateur compatible WebRTC et HTTPS est requis.';return;}
  plannedStarting=true;$('enter').disabled=true;$('plannedRefresh').disabled=true;updatePlannedButtons();$('plannedStatus').textContent='Ouverture…';
  prepareAudioContext();
  try{
    current=await api('plannedStart',{...auth[0],meetingId,name},auth[1]);
    if(managementToken)closeManagementPanel();
    closePlanned();$('name').value=name;enterMeeting(name);
  }catch(e){$('plannedStatus').textContent=e.message;}
  finally{plannedStarting=false;$('enter').disabled=false;$('plannedRefresh').disabled=false;updatePlannedButtons();}
}
$('plannedOpen').addEventListener('click',()=>togglePlanned('device'));
$('showPlanned').addEventListener('click',()=>togglePlanned('web'));
$('plannedRefresh').addEventListener('click',()=>void refreshPlanned());

function clearManagement(){
  if(plannedContext==='web')closePlanned();
  managementEpoch++;clearTimeout(managementTimer);managementToken='';hidePairCode();
  $('organizerLogin').hidden=false;$('organizerMenu').hidden=true;$('pairManage').hidden=true;
  $('showDevices').setAttribute('aria-expanded','false');$('pairDevices').replaceChildren();$('pairStatus').textContent='';
  $('managementPassword').value='';$('organizerLoginButton').disabled=false;$('managementStatus').textContent='';
}
function closeManagementPanel(){
  const token=managementToken;clearManagement();$('organizerPanel').hidden=true;$('lobby').hidden=false;
  if(token)void api('organizerLogout',{},token,true).catch(()=>{});
  $('organizerOpen').focus();
}
$('organizerOpen').addEventListener('click',()=>{
  if(current||nativeDeviceToken)return;
  stopDeviceTest();$('deviceTest').open=false;clearManagement();$('managementIdentifier').value=$('identifier').value.trim();
  $('password').value='';$('lobby').hidden=true;$('organizerPanel').hidden=false;$('managementIdentifier').focus();
});
$('organizerBack').addEventListener('click',closeManagementPanel);
$('organizerLogout').addEventListener('click',closeManagementPanel);
$('organizerLogin').addEventListener('submit',async e=>{
  e.preventDefault();const epoch=++managementEpoch;$('organizerLoginButton').disabled=true;$('managementStatus').textContent='Connexion…';
  const fields={identifier:$('managementIdentifier').value.trim(),password:$('managementPassword').value};
  $('managementPassword').value='';
  try{
    const data=await api('organizerLogin',fields,null);
    if(epoch!==managementEpoch||$('organizerPanel').hidden){if(data.managementToken)void api('organizerLogout',{},data.managementToken,true).catch(()=>{});return;}
    if(!/^[a-f0-9]{64}$/.test(data.managementToken))throw Error('Réponse de connexion invalide.');
    managementToken=data.managementToken;$('organizerLogin').hidden=true;$('organizerMenu').hidden=false;
    managementTimer=setTimeout(()=>{clearManagement();$('managementStatus').textContent='Session expirée. Connectez-vous à nouveau.';},1800000);
    $('showDevices').focus();
  }catch(e){if(epoch===managementEpoch)$('managementStatus').textContent=e.message;}
  finally{if(epoch===managementEpoch)$('organizerLoginButton').disabled=false;}
});
$('showDevices').addEventListener('click',()=>{
  if(!managementToken||plannedStarting)return;
  if(plannedContext==='web')closePlanned();
  const opening=$('pairManage').hidden;$('pairManage').hidden=!opening;$('showDevices').setAttribute('aria-expanded',String(opening));
  if(opening)void managePairing('pairList');else hidePairCode();
});
function configureLobby(){
  const guest=invitePattern.test(invitation()),reset=invitePattern.test(recoveryToken());
  $('resetPanel').hidden=!reset;$('entry').hidden=reset;$('recoveryDetails').hidden=guest||reset;
  $('deviceTest').hidden=reset;
  if(reset){$('deviceTest').open=false;$('scheduleResult').hidden=true;$('newPassword').focus();}
  if(guest)$('scheduleResult').hidden=true;notifyContext=null;$('individualInvites').hidden=true;
  $('hostFields').hidden=guest;renderPairedDevice();$('password').required=!guest&&!nativeDeviceToken;$('joinManual').hidden=guest||reset;
  $('welcome').textContent=guest?'Vous êtes invité à une réunion.':'Votre réunion, simplement.';
  configureSchedule();
  clearTimeout(lobbyTimer);lobbyEpoch++;$('enter').disabled=false;
  $('lobbyStatus').hidden=true;$('guestCalendar').hidden=true;$('codeField').hidden=true;
  if(guest){$('guestCode').value='';$('deviceTest').open=true;void refreshLobby(lobbyEpoch);}
}
configureLobby();
$('joinForm').addEventListener('submit',e=>{e.preventDefault();try{const u=new URL($('joinLink').value,location.href);const key=new URLSearchParams(u.hash.slice(1)).get('join');if(u.origin!==location.origin||!invitePattern.test(key||''))throw Error();location.hash='join='+key+(invitePattern.test(new URLSearchParams(u.hash.slice(1)).get('host')||'')?'&host='+new URLSearchParams(u.hash.slice(1)).get('host'):'')+(invitePattern.test(new URLSearchParams(u.hash.slice(1)).get('access')||'')?'&access='+new URLSearchParams(u.hash.slice(1)).get('access'):'');configureLobby();$('name').focus();}catch{error('Lien d’invitation invalide pour ce serveur.');}});
window.addEventListener('hashchange',()=>{if(!current){if(!$('organizerPanel').hidden)closeManagementPanel();configureLobby();}});
$('entry').addEventListener('submit',async e=>{
  e.preventDefault();if(plannedStarting||current)return;error('');$('meetingEnded').hidden=true;
  if(!window.isSecureContext||!window.RTCPeerConnection){error('Un navigateur compatible WebRTC et HTTPS est requis.');return;}
  $('enter').disabled=true;
  // Start the local analysis context during a user gesture, including for listeners with mic off.
  prepareAudioContext();
  const name=$('name').value.trim(),key=invitation(),prior=stored();
  try{
    if(!invitePattern.test(key)&&$('schedule').checked){
      const starts=Math.floor(new Date($('scheduleDate').value).getTime()/1000);
      if(!Number.isFinite(starts)||starts<=Date.now()/1000)throw new Error('Choisissez une date future.');
      const planned=await api('schedule',{name,...organizerAuth(),title:$('scheduleTitle').value.trim(),starts,participants:$('participantEmails').value.split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean),recording:$('allowRecording').checked},null);
      showSchedule(planned);$('password').value='';if(plannedContext==='device')void refreshPlanned();return;
    }
    current=invitePattern.test(key)?(invitePattern.test(hostKey())?await api('start',{name,invite:key,hostKey:hostKey()},null):await api('join',{name,invite:key,code:$('guestCode').value.trim(),access:manualAccess(),previous:prior?.invite===key?prior.token:''},null)):await api('create',{name,...organizerAuth(),recording:$('allowRecording').checked},null);
    enterMeeting(name);
  }catch(e){error(e.message);}finally{$('enter').disabled=false;}
});
function enterMeeting(name){
  closePlanned();error('');$('meetingEnded').hidden=true;
    hidePairCode();clearTimeout(lobbyTimer);lobbyEpoch++;stopDeviceTest();$('deviceTest').open=false;
    $('scheduleResult').hidden=true;$('individualInvites').hidden=true;notifyContext=null;updateRecording(current);
    current.name=name;resetHands();refreshPinOptions();store({invite:current.invite,token:current.token});history.replaceState(null,'',inviteUrl(current.invite)+(invitePattern.test(manualAccess())?'&access='+manualAccess():''));
    $('password').value='';mediaError('');screenControl();$('lobby').hidden=true;$('meeting').hidden=false;$('localName').textContent=name+' (vous)';$('lock').hidden=!current.host;setRoomLocked(current.locked);$('share').hidden=typeof navigator.share!=='function';$('leave').textContent=current.host?'Terminer pour tout le monde':'Quitter';
    stopped=false;ack=0;failures=0;startSessionWatchdog();updateTileLayout();startSpeakerTracking();startVideoHealth();status('Recherche des participants…');poll();
}
function refreshPinOptions(){
  $('pinOptions').replaceChildren(new Option('Vous','local'),...[...peers.values()].map(peer=>new Option(peer.info.name,peer.id)));
  if(viewMode!=='auto'&&viewMode!=='grid'&&viewMode!=='screen'&&viewMode!=='local'&&!peers.has(viewMode))viewMode='auto';
  $('viewMode').value=viewMode;
}
function displayedSource(){
  if(viewMode==='screen'){
    if(videoMode==='audio')return null;
    if(screen)return 'local';
    return [...peers.values()].find(peer=>peer.remoteMedia?.source==='screen')?.id??null;
  }
  return viewMode==='local'||peers.has(viewMode)?viewMode:null;
}
function updateViewFeedback(){
  const hints=[];
  if(viewMode==='screen'&&!displayedSource())hints.push(videoMode==='audio'?'Sélectionnez « Audio et partage d’écran » pour voir une présentation.':'En attente d’un partage d’écran.');
  if(videoMode!=='all'&&camera)hints.push('L’image de votre caméra reste visible uniquement pour vous.');
  const feedback=hints.join(' ');
  if($('viewStatus').textContent!==feedback)$('viewStatus').textContent=feedback;
  $('viewSummary').textContent=videoMode==='all'?'':' · '+$('videoMode').selectedOptions[0].textContent;
}
$('viewMode').onchange=()=>{
  viewMode=$('viewMode').value;
  layoutMode='grid';
  silenceSince=null;
  candidateId=null;
  updateTileLayout();
};
const videoModes=new Set(['all','slides','audio']);
function allowsVideo(mode,source){return mode==='all'||(mode==='slides'&&source==='screen');}
function updateVideoPreference(p){
  const show=p.remoteMedia?.source;
  p.tile.article.classList.toggle('videoSuppressed',videoMode!=='all'&&!allowsVideo(videoMode,show));
}
$('videoMode').onchange=()=>{
  videoMode=$('videoMode').value;
  for(const p of peers.values())updateVideoPreference(p);
  syncLocal();
};

// Keep all video elements and their MediaStreams mounted; only the layout changes.
function updateTileLayout(){
  const stage=$('tiles'),count=peers.size,previousCount=Number(stage.dataset.peerCount||0);
  if(!count){
    featuredId='local';layoutMode='grid';silenceSince=null;
  }else if(previousCount===0||(featuredId!=='local'&&!peers.has(featuredId))){
    // New group or departed speaker: start from an equal grid until speech is confirmed.
    featuredId='local';layoutMode='grid';silenceSince=null;
  }
  if(previousCount!==count){candidateId=null;candidateSince=0;refreshPinOptions();}
  const pinned=displayedSource();
  const shownMode=viewMode==='auto'?layoutMode:pinned!==null?'speaker':'grid';
  const mainId=viewMode==='auto'?featuredId:pinned;
  stage.dataset.peerCount=String(count);
  stage.dataset.layoutMode=shownMode;
  stage.classList.toggle('has-peers',count>0);
  stage.classList.toggle('large-group',count>=4);
  let slot=0,index=0;
  for(const [id,tile] of [['local',$('localTile')],...[...peers].map(([id,p])=>[id,p.tile.article])]){
    const main=!count||(shownMode==='speaker'&&id===mainId);
    const stacked=count>0&&shownMode==='speaker'&&!main;
    const grid=count>0&&shownMode==='grid';
    tile.classList.toggle('featured',main);
    tile.classList.toggle('stacked',stacked);
    tile.classList.toggle('gridTile',grid);
    if(stacked)tile.dataset.stackIndex=String(slot++);else delete tile.dataset.stackIndex;
    if(grid)tile.dataset.gridIndex=String(index++);else delete tile.dataset.gridIndex;
  }
  const showingSpeaker=count>0&&shownMode==='speaker';
  $('speakerName').textContent=showingSpeaker?(mainId==='local'?'Vous':peers.get(mainId)?.info.name??''):'';
  $('speakerMode').textContent=viewMode==='auto'?' · automatique':viewMode==='screen'?' · partage d’écran':' · épinglé';
  $('speakerInfo').hidden=!showingSpeaker;
  updateViewFeedback();
}
function stopPeerAnalysis(p){
  if(p.speakerSource)p.speakerSource.disconnect();
  if(p.speakerAnalyser)p.speakerAnalyser.disconnect();
  p.speakerSource=p.speakerAnalyser=p.speakerTrack=p.speakerSamples=null;
}
function ensurePeerAnalysis(p){
  if(p.closed||!audioContext||audioContext.state==='closed')return;
  const track=p.stream.getAudioTracks().find(t=>t.readyState==='live');
  if(!track){stopPeerAnalysis(p);return;}
  if(p.speakerTrack===track&&p.speakerAnalyser)return;
  stopPeerAnalysis(p);
  try{
    p.speakerSource=audioContext.createMediaStreamSource(new MediaStream([track]));
    p.speakerAnalyser=audioContext.createAnalyser();
    p.speakerAnalyser.fftSize=1024;
    p.speakerSamples=new Float32Array(p.speakerAnalyser.fftSize);
    p.speakerSource.connect(p.speakerAnalyser);
    p.speakerTrack=track;
    // The analyser is not connected to any output. Remote audio is played by the video element only.
  }catch{stopPeerAnalysis(p);}
}
function sampleRms(node,track,samples,localTest=false){
  if(!node||(!localTest&&(!track||track.readyState!=='live'||track.muted||!track.enabled)))return 0;
  try{
    node.getFloatTimeDomainData(samples);
    let sum=0;for(const x of samples)sum+=x*x;
    const value=Math.sqrt(sum/samples.length);
    return Number.isFinite(value)?value:0;
  }catch{return 0;}
}
const localSpeakerSamples=new Float32Array(1024);
function sampleActiveSpeaker(){
  if(!current||stopped||!peers.size||viewMode!=='auto'){$('speakerResume').hidden=true;return;}
  const ready=audioContext?.state==='running';
  $('speakerResume').hidden=ready||!(window.AudioContext||window.webkitAudioContext);
  if(!ready){
    candidateId=null;candidateSince=0;silenceSince=null;
    if(layoutMode!=='grid'){layoutMode='grid';updateTileLayout();}
    return;
  }
  const levels=[{id:'local',rms:sampleRms(analyser,audio,localSpeakerSamples)}];
  for(const p of peers.values()){
    ensurePeerAnalysis(p);
    levels.push({id:p.id,rms:sampleRms(p.speakerAnalyser,p.speakerTrack,p.speakerSamples)});
  }
  const main=levels.find(x=>x.id===featuredId)?.rms||0;
  const best=levels.reduce((a,b)=>a.rms>=b.rms?a:b);
  const now=performance.now();
  // Brief pauses keep the speaker visible; sustained silence restores an equal grid.
  if(best.rms<SPEECH_RMS){
    candidateId=null;candidateSince=0;
    if(silenceSince===null)silenceSince=now;
    if(layoutMode==='speaker'&&now-silenceSince>=SILENCE_GRID_MS){
      layoutMode='grid';updateTileLayout();
    }
    return;
  }
  silenceSince=null;
  if(layoutMode==='speaker'&&(best.id===featuredId||(main>=SPEECH_RMS&&best.rms<main*SPEAKER_DOMINANCE))){
    candidateId=null;candidateSince=0;return;
  }
  // Speech must be sustained even when returning to the same speaker from the grid.
  if(candidateId!==best.id){candidateId=best.id;candidateSince=now;return;}
  if(now-candidateSince<SPEECH_CONFIRM_MS||(layoutMode==='speaker'&&now-lastSpeakerSwitch<SPEAKER_HOLD_MS))return;
  featuredId=best.id;layoutMode='speaker';lastSpeakerSwitch=now;candidateId=null;candidateSince=0;updateTileLayout();
}
function startSpeakerTracking(){
  clearInterval(speakerTimer);speakerTimer=setInterval(sampleActiveSpeaker,150);
}
function stopSpeakerTracking(){
  clearInterval(speakerTimer);speakerTimer=0;candidateId=null;candidateSince=0;featuredId='local';lastSpeakerSwitch=0;layoutMode='grid';silenceSince=null;
  $('speakerResume').hidden=true;
}
$('speakerResume').onclick=()=>{prepareAudioContext();};
function handBadge(badge,rank,numbered){
  badge.hidden=rank===0;
  badge.parentElement.classList.toggle('handRaised',rank>0);
  badge.textContent=rank&&numbered?String(rank):'';
  if(rank){
    const label=numbered?'Main levée — position '+rank:'Main levée';
    badge.setAttribute('aria-label',label);badge.title=label;
  }else{badge.removeAttribute('aria-label');badge.removeAttribute('title');}
}
function setControlLabel(button,label){
  button.querySelector(".control-label").textContent=label;
  button.setAttribute("aria-label",label);button.title=label;
}
function renderHands(){
  const numbered=peers.size>=2;
  const rank=id=>handQueue.indexOf(id)+1;
  const localRank=current?rank(current.peer):0;
  handBadge($('localHand'),localRank,numbered);
  for(const [id,p] of peers)handBadge(p.tile.hand,rank(id),numbered);
  const button=$('hand');
  button.disabled=!current||handPending;
  button.setAttribute('aria-pressed',String(localRank>0));
  setControlLabel(button,localRank?'Baisser la main':'Lever la main');
  const entries=handQueue.map((id,i)=>({name:id===current?.peer?'Vous':peers.get(id)?.info.name,rank:i+1})).filter(item=>item.name);
  const announcement=entries.length?'File de parole : '+entries.map(item=>item.rank+'. '+item.name).join(', ')+'.'+(localRank?' Votre position : '+localRank+'.':''):'';
  if($('handStatus').textContent!==announcement){
    $('handStatus').textContent=announcement;
    $('handNames').replaceChildren(...entries.map(item=>{
      const li=document.createElement('li');
      li.value=item.rank;li.textContent=item.name;
      return li;
    }));
  }
  $('handQueue').hidden=!entries.length;
}
function setHands(value){
  if(!Array.isArray(value))return;
  handQueue=[...new Set(value.filter(id=>typeof id==='string'))];
  renderHands();
}
function resetHands(){
  handEpoch++;handPending=false;handQueue=[];renderHands();
  $('handError').textContent='';$('handError').hidden=true;
}
$('hand').onclick=async()=>{
  if(!current||handPending)return;
  const session=current,raised=!handQueue.includes(session.peer);
  handPending=true;handEpoch++;renderHands();
  $('handError').textContent='';$('handError').hidden=true;
  try{
    const data=await api('hand',{raised},session.token);
    if(current!==session)return;
    if(!Array.isArray(data.hands))throw new Error('Réponse de la demande de parole invalide.');
    setHands(data.hands);
  }catch(e){
    if(current!==session)return;
    $('handError').textContent='Impossible de modifier la main levée. '+e.message;
    $('handError').hidden=false;
  }finally{
    if(current===session){handPending=false;handEpoch++;renderHands();}
  }
};
function createTile(info){
  const article=document.createElement('article');article.className='tile peerTile';
  const video=document.createElement('video');video.autoplay=true;video.playsInline=true;video.muted=true;video.defaultMuted=true;
  const sound=document.createElement('audio');sound.autoplay=true;sound.hidden=true;
  // Bind a populated stream when ontrack arrives, not an empty stream before negotiation.
  const label=document.createElement('div');label.className='tileLabel';
  const name=document.createElement('span');name.className='tileName';name.textContent=info.name;name.title=info.name;
  const state=document.createElement('span');state.className='tileState';state.textContent='Connexion…';
  const hand=document.createElement('span');hand.className='handBadge';hand.setAttribute('role','img');hand.hidden=true;
  label.append(name,state);article.append(video,sound,label,hand);$('tiles').append(article);
  return {article,video,sound,state,name,hand};
}
function activeVideo(){return screen||camera;}
function outgoingVideo(p){
  const source=screen?'screen':camera?'camera':null;
  return source&&allowsVideo(videoMode,source)&&allowsVideo(p.remoteMedia?.receive??'all',source)?activeVideo():null;
}
// Like Galène, associate each outgoing track with a real, stable media stream.
// Keep the two reserved sendrecv transceivers for our small peer-to-peer mesh.
// Mesh uplink grows with room size. Apply a conservative per-peer ceiling in
// experimental groups of five or more. Browser rejection never stops media.
async function tuneVideoSender(p){
  if(p.closed||p.pc.connectionState!=='connected')return;
  const sender=p.pc.getSenders().find(s=>s.track?.kind==='video');
  if(!sender||typeof sender.setParameters!=='function')return;
  const large=peers.size>=4,sharing=sender.track===screen;
  if(!large&&!p.qualityLimited)return;
  const key=large?(sharing?'screen':'camera'):'normal';
  if(p.qualityKey===key&&p.qualityTrack===sender.track)return;
  try{
    const params=sender.getParameters();
    if(!params.encodings?.length)return;
    for(const encoding of params.encodings){
      if(large){encoding.maxBitrate=sharing?550000:300000;encoding.maxFramerate=sharing?10:15;}
      else {delete encoding.maxBitrate;delete encoding.maxFramerate;}
    }
    await sender.setParameters(params);
    p.qualityLimited=large;p.qualityKey=key;p.qualityTrack=sender.track;
  }catch{/* Optional adaptation, not a media failure. */}
}
function tuneGroup(){
  for(const p of peers.values())p.queue=p.queue.then(()=>tuneVideoSender(p)).catch(()=>{});
}
async function attachTracks(p){
  if(p.closed)return;
  const tracks=[audio,outgoingVideo(p)].filter(t=>t&&t.readyState==='live');
  for(const track of p.sendStream.getTracks())if(!tracks.includes(track))p.sendStream.removeTrack(track);
  for(const track of tracks)if(!p.sendStream.getTracks().includes(track))p.sendStream.addTrack(track);
  const jobs=p.pc.getTransceivers().map(async t=>{
    const kind=t.receiver.track.kind;
    if(kind!=='audio'&&kind!=='video')return;
    if(!p.associated.has(t.sender)){
      if(typeof t.sender.setStreams==='function')t.sender.setStreams(p.sendStream);
      p.associated.add(t.sender);
    }
    const next=tracks.find(track=>track.kind===kind)||null;
    if(t.sender.track!==next)await t.sender.replaceTrack(next);
  });
  // An audio sender error must not prevent attaching the video sender (or vice versa).
  const results=await Promise.allSettled(jobs);
  p.sendProblem=results.some(r=>r.status==='rejected');
  if(p.sendProblem&&!p.closed)p.tile.state.textContent='Envoi média incomplet';
  sendMediaState(p);await tuneVideoSender(p);
}
function transmit(p,kind,payload){
  if(!current||p.closed)return Promise.resolve();
  const token=current.token, generation=p.signalGeneration;
  // Flush pending candidates from the previous transport when we restart it.
  p.out=p.out.catch(()=>{}).then(()=>{
    if(!p.closed&&p.signalGeneration===generation)return api('signal',{to:p.id,kind,payload},token);
  }).catch(()=>{});
  return p.out;
}
function addChat(name,message){
  const line=document.createElement('p'),who=document.createElement('strong');who.textContent=name+' : ';
  line.append(who,document.createTextNode(message));$('messages').append(line);
  while($('messages').children.length>200)$('messages').firstChild.remove();
  $('messages').scrollTop=$('messages').scrollHeight;
}
function refreshChat(){ $('send').disabled=![...peers.values()].some(p=>p.channel?.readyState==='open'); }
function bindChannel(p,channel){
  p.channel=channel;channel.onopen=refreshChat;channel.onclose=refreshChat;
  channel.onmessage=e=>{if(typeof e.data==='string'&&e.data.length<=1000)addChat(p.info.name,e.data);};refreshChat();
}
// Peer-only media status and aggregate WebRTC counters. No server telemetry,
 // SDP, addresses, identifiers, credential values or remote device information.
function metric(report,type,key,kind='video'){
  const values=[...report.values()].filter(r=>r.type===type&&(r.kind||r.mediaType)===kind&&Number.isFinite(r[key])).map(r=>r[key]);
  return values.length?values.reduce((a,b)=>a+b,0):null;
}
function candidateKind(report){
  for(const r of report.values())if(r.type==='transport'&&r.selectedCandidatePairId){
    const pair=report.get(r.selectedCandidatePairId);
    const kind=report.get(pair?.localCandidateId)?.candidateType;
    if(['host','srflx','prflx','relay'].includes(kind))return kind;
  }
  return 'inconnu';
}
function sendMediaState(p){
  if(p.closed||p.control?.readyState!=='open'||p.control.bufferedAmount>4096)return;
  const count=p.health?.sent??null;
  const track=outgoingVideo(p),source=track?(track===screen?'screen':'camera'):null;
  try{p.control.send(JSON.stringify({video:!!track,source,receive:videoMode,sent:count,sendProblem:!!p.sendProblem}));}catch{}
}
function bindMediaControl(p,channel){
  p.control=channel;
  channel.onopen=()=>sendMediaState(p);
  channel.onmessage=e=>{
    if(typeof e.data!=='string'||e.data.length>256)return;
    try{
      const data=JSON.parse(e.data);
      if(typeof data.video!=='boolean'||typeof data.sendProblem!=='boolean')return;
      const sent=Number.isSafeInteger(data.sent)&&data.sent>=0?data.sent:null;
      const source=data.video?(data.source==='screen'?'screen':'camera'):null;
      const receive=videoModes.has(data.receive)?data.receive:'all';
      const previous=p.remoteMedia;
      p.remoteMedia={video:data.video,source,receive,sent,sendProblem:data.sendProblem};
      if(source!==previous?.source){updateVideoPreference(p);if(viewMode==='screen')updateTileLayout();}
      if(receive!==(previous?.receive??'all'))p.queue=p.queue.then(()=>attachTracks(p)).catch(()=>{});
    }catch{}
  };
}
function bindRemoteTrack(p,track,force=false){
  if(p.closed)return;
  const player=track.kind==='video'?p.tile.video:p.tile.sound;
  if(force||!player.srcObject?.getTracks().includes(track)){
    // Reattach a populated stream to reset a stalled/frozen media element.
    player.srcObject=new MediaStream([track]);
  }
  if(track.kind==='video'){player.muted=true;player.defaultMuted=true;player.playsInline=true;}
  void playElement(player);
}
function repairRemoteAudio(p){
  if(p.closed)return false;
  const track=p.stream.getAudioTracks().find(t=>t.readyState==='live');
  if(!track)return false;
  bindRemoteTrack(p,track,true);return true;
}
function recoverAudio(p,health,previous,now=performance.now()){
  const track=p.stream.getAudioTracks().find(t=>t.readyState==='live'&&!t.muted&&t.enabled);
  const sound=p.tile.sound;
  const receiving=previous?.audioReceived!=null&&health.audioReceived!=null&&health.audioReceived>previous.audioReceived;
  const missing=track&&(!sound.srcObject?.getAudioTracks().includes(track)||sound.paused||sound.readyState<2);
  if(!track||p.pc.connectionState!=='connected'||!missing){p.audioStallSince=null;p.audioRepairAttempts=0;p.audioLastRepair=null;return;}
  if(!receiving||document.hidden)return;
  p.audioStallSince??=now;
  if(now-p.audioStallSince<VIDEO_REPAIR_DELAY||(p.audioRepairAttempts||0)>=VIDEO_REPAIR_MAX)return;
  if(p.audioLastRepair!=null&&now-p.audioLastRepair<VIDEO_REPAIR_INTERVAL)return;
  if(repairRemoteAudio(p)){p.audioLastRepair=now;p.audioRepairAttempts=(p.audioRepairAttempts||0)+1;}
}
function repairRemoteVideo(p){
  if(p.closed)return false;
  const track=p.stream.getVideoTracks().find(t=>t.readyState==='live');
  if(!track)return false;
  bindRemoteTrack(p,track,true);return true;
}
// Retry the same local repair as the manual button, even if a blank reader
// has no advancing decoder counter. Bound retries within each failure episode.
function recoverVideo(p,health,previous,now=performance.now()){
  const player=p.tile.video;
  const track=p.stream.getVideoTracks().find(t=>t.readyState==='live');
  const decodedAdvances=previous?.decoded!=null&&health.decoded!=null&&health.decoded>previous.decoded;
  const renderedAdvances=previous?.rendered!=null&&health.rendered!=null&&health.rendered>previous.rendered;
  const expected=track&&!p.tile.article.classList.contains('videoSuppressed')&&p.pc.connectionState==='connected'&&p.remoteMedia?.video!==false&&(p.remoteMedia?.video===true||!track.muted||decodedAdvances);
  const missing=!player.videoWidth||!player.srcObject?.getVideoTracks().includes(track)||player.readyState<2||player.paused;
  const frozen=decodedAdvances&&health.rendered!=null&&!renderedAdvances;
  if(!expected||(!missing&&!frozen)){p.videoStallSince=null;p.videoRepairAttempts=0;p.videoLastRepair=null;return;}
  if(document.hidden)return;
  p.videoStallSince??=now;
  if(now-p.videoStallSince<VIDEO_REPAIR_DELAY)return;
  if((p.videoRepairAttempts||0)>=VIDEO_REPAIR_MAX)return;
  if(p.videoLastRepair!=null&&now-p.videoLastRepair<VIDEO_REPAIR_INTERVAL)return;
  if(repairRemoteVideo(p)){
    p.videoLastRepair=now;p.videoRepairAttempts=(p.videoRepairAttempts||0)+1;
  }
}
function videoReport(){
  const show=n=>n===null||n===undefined?'n.d.':String(n);
  const lines=[...peers.values()].map((p,i)=>{
    const h=p.health||{},r=p.remoteMedia;
    return 'Participant '+(i+1)+' : '+p.pc.connectionState+' · réseau '+(h.route||'inconnu')+'\n'
      +'Caméra distante : '+(r?r.video?'activée':'coupée':'état inconnu')+'\n'
      +'Images envoyées par cet appareil : '+show(h.sent)+'\n'
      +'Images envoyées par l’autre appareil : '+show(r?.sent)+'\n'
      +'Octets vidéo reçus : '+show(h.received)+' · images décodées : '+show(h.decoded)+'\n'
      +'Images présentées : '+show(h.rendered)+' · lecture '+(p.tile.video.paused?'en pause':'active')
      +'\n'+'Octets audio reçus : '+show(h.audioReceived)+' · lecture du son '+(p.tile.sound.paused?'en pause':'active')
      +(r?.sendProblem||p.sendProblem?' · erreur d’envoi média':'');
  });
  $('videoReport').textContent=lines.join('\n\n')||'Aucun autre participant connecté.';
}
async function inspectVideo(p){
  if(p.closed||p.inspecting)return;
  p.inspecting=true;
  try{
    const report=await p.pc.getStats();
    if(p.closed)return;
    const player=p.tile.video,previous=p.health;
    const health={sent:metric(report,'outbound-rtp','framesEncoded'),received:metric(report,'inbound-rtp','bytesReceived'),decoded:metric(report,'inbound-rtp','framesDecoded'),rendered:player.getVideoPlaybackQuality?.().totalVideoFrames??null,audioReceived:metric(report,'inbound-rtp','bytesReceived','audio'),route:candidateKind(report)};
    p.health=health;
    recoverVideo(p,health,previous);recoverAudio(p,health,previous);
    if(p.pc.connectionState==='connected'){
      const label=p.remoteMedia?.video===false?'Caméra coupée':
        (p.remoteMedia?.video===true&&!player.videoWidth?'Image en attente':'Connecté');
      if(!p.sendProblem)p.tile.state.textContent=label;
    }
    sendMediaState(p);
  }catch{}finally{p.inspecting=false;if(!p.closed)videoReport();}
}
function startVideoHealth(){
  clearInterval(videoHealthTimer);
  videoHealthTimer=setInterval(()=>{
    if(document.hidden)return;
    for(const p of peers.values()){watchPeerNetwork(p);void inspectVideo(p);}
    refreshNetworkHelp();
  },2000);
}
function stopVideoHealth(){clearInterval(videoHealthTimer);videoHealthTimer=0;$('videoReport').textContent='Aucun autre participant connecté.';$('videoHelp').open=false;}
$('repairVideo').onclick=()=>{
  for(const p of peers.values()){p.videoRepairAttempts=0;p.videoStallSince=null;p.videoLastRepair=null;repairRemoteVideo(p);void inspectVideo(p);}
  resumeRemoteMedia();
};
$('repairAudio').onclick=()=>{
  prepareAudioContext();
  for(const p of peers.values()){p.audioRepairAttempts=0;p.audioStallSince=null;p.audioLastRepair=null;repairRemoteAudio(p);}
  resumeRemoteMedia();
};
function iceUfrag(sdp){return sdp?.match(/^a=ice-ufrag:([^\r\n]+)$/m)?.[1]??null;}
function usableConnection(p){
  return p.pc.connectionState==='connected'&&['connected','completed'].includes(p.pc.iceConnectionState);
}
function refreshNetworkHelp(){
  const affected=[...peers.values()].filter(p=>p.interrupted);
  const retry=affected.some(p=>p.networkAttempts>=RESTART_LIMIT&&Date.now()>=p.nextNetworkAttempt);
  $('networkStatus').textContent=retry?'Connexion interrompue avec un ou plusieurs participants.':affected.length?'Reconnexion…':'';
  $('retryNetwork').hidden=!retry;
  $('networkHelp').hidden=!affected.length;
}
async function sendDescription(p,type,restart=false,offerUfrag=null){
  const pc=p.pc;
  if(restart)p.signalGeneration++;
  p.localCandidates=[];
  try{
    if(restart&&pc.signalingState==='have-local-offer')await pc.setLocalDescription({type:'rollback'});
    if(restart&&typeof pc.restartIce==='function')pc.restartIce();
    const description=type==='offer'?await pc.createOffer(restart?{iceRestart:true}:undefined):await pc.createAnswer();
    await pc.setLocalDescription(description);
    const payload=pc.localDescription.toJSON();
    if(offerUfrag)payload.offerUfrag=offerUfrag;
    await transmit(p,type,payload);
  }finally{
    const candidates=p.localCandidates;
    p.localCandidates=null;
    const ufrag=iceUfrag(pc.localDescription?.sdp);
    for(const candidate of candidates){
      if(!candidate.usernameFragment||candidate.usernameFragment===ufrag)void transmit(p,'ice',candidate);
    }
  }
}
function attemptNetworkRecovery(p,requested=false){
  if(p.closed||p.restarting||p.networkAttempts>=RESTART_LIMIT||Date.now()<p.nextNetworkAttempt)return;
  p.networkAttempts++;
  p.nextNetworkAttempt=Date.now()+RESTART_WAIT;
  p.restarting=true;
  const initiator=current.peer<p.id;
  p.queue=p.queue.then(async()=>{
    if(p.closed||(!requested&&usableConnection(p)))return;
    if(initiator)await sendDescription(p,'offer',true);
    else await transmit(p,'restart',{});
  }).catch(()=>{}).finally(()=>{
    p.restarting=false;
    if(!p.closed)watchPeerNetwork(p);
  });
}
function watchPeerNetwork(p){
  if(p.closed)return;
  if(usableConnection(p)){
    if(!p.wasUsable)p.networkAttempts=0;
    p.wasUsable=true;
    if(p.interrupted){
      p.interrupted=false;
      p.disconnectedSince=null;
      p.tile.state.textContent='Connecté';
      playPeer(p);
    }
    p.disconnectedSince=null;
    return;
  }
  p.wasUsable=false;
  const now=Date.now();
  const failed=p.pc.connectionState==='failed'||p.pc.iceConnectionState==='failed';
  const transient=p.pc.connectionState==='disconnected'||p.pc.iceConnectionState==='disconnected';
  p.disconnectedSince??=now;
  const grace=transient?DISCONNECT_GRACE:12000;
  if(!failed&&!p.interrupted&&now-p.disconnectedSince<grace)return;
  p.interrupted=true;
  const exhausted=p.networkAttempts>=RESTART_LIMIT&&now>=p.nextNetworkAttempt;
  p.tile.state.textContent=exhausted?'Connexion interrompue':'Reconnexion…';
  if(!exhausted)attemptNetworkRecovery(p);
}
$('retryNetwork').onclick=()=>{
  for(const p of peers.values()){
    if(!p.interrupted)continue;
    p.networkAttempts=0;p.nextNetworkAttempt=0;watchPeerNetwork(p);
  }
  refreshNetworkHelp();
};

function createPeer(info){
  const pc=new RTCPeerConnection({iceServers:current.iceServers||[]});
  const p={id:info.id,info,pc,tile:createTile(info),stream:new MediaStream(),sendStream:new MediaStream(),associated:new WeakSet(),pending:[],localCandidates:null,signalGeneration:0,networkAttempts:0,nextNetworkAttempt:0,disconnectedSince:Date.now(),queue:Promise.resolve(),out:Promise.resolve(),closed:false};
  peers.set(info.id,p);updateVideoPreference(p);updateTileLayout();
  if($('soundDevice').value&&typeof p.tile.sound.setSinkId==='function'){
    void p.tile.sound.setSinkId($('soundDevice').value).catch(()=>mediaError('Sortie audio sélectionnée indisponible.'));
  }
  for(const player of [p.tile.video,p.tile.sound]){
    for(const event of ['playing','pause','loadeddata','emptied','ended','error'])player.addEventListener(event,refreshPlayback);
  }
  pc.ontrack=e=>{
    if(p.closed)return;
    const track=e.track,player=track.kind==='video'?p.tile.video:p.tile.sound;
    // Prefer the browser's real track event; support older streamless senders too.
    if(!p.stream.getTracks().includes(track))p.stream.addTrack(track);
    bindRemoteTrack(p,track);
    if(track.kind==='audio')ensurePeerAnalysis(p);
    // ontrack can precede any usable frames, particularly when the other camera
    // starts after joining or a mobile network temporarily interrupts RTP.
    const resume=()=>{if(!p.closed){bindRemoteTrack(p,track);playPeer(p);refreshPlayback();}};
    track.addEventListener('unmute',resume);
    track.addEventListener('mute',refreshPlayback);
    track.addEventListener('ended',()=>{
      p.stream.removeTrack(track);player.srcObject?.removeTrack(track);
      if(track.kind==='audio'&&!p.closed)ensurePeerAnalysis(p);
      refreshPlayback();
    });
    resume();
  };
  pc.onicecandidate=e=>{
    if(!e.candidate)return;
    const candidate=e.candidate.toJSON();
    if(p.localCandidates)p.localCandidates.push(candidate);
    else void transmit(p,'ice',candidate);
  };
  pc.oniceconnectionstatechange=()=>{watchPeerNetwork(p);refreshNetworkHelp();};
  pc.onconnectionstatechange=()=>{
    if(pc.connectionState==='connected'){
      p.tile.state.textContent='Connecté';playPeer(p);
      p.queue=p.queue.then(()=>tuneVideoSender(p)).catch(()=>{});
    }
    watchPeerNetwork(p);refreshNetworkHelp();
  };
  pc.ondatachannel=e=>{if(e.channel.label==='chat')bindChannel(p,e.channel);else if(e.channel.label==='media-state')bindMediaControl(p,e.channel);else e.channel.close();};
  if(current.peer<info.id){
    p.queue=p.queue.then(async()=>{
      for(const kind of ['audio','video']){
        const t=pc.addTransceiver(kind,{direction:'sendrecv',streams:[p.sendStream]});p.associated.add(t.sender);
      }
      await attachTracks(p);bindChannel(p,pc.createDataChannel('chat'));bindMediaControl(p,pc.createDataChannel('media-state'));
      await sendDescription(p,'offer');
    }).catch(e=>{p.tile.state.textContent='Impossible de préparer la connexion.';});
  }
  return p;
}
function removePeer(id){const p=peers.get(id);if(!p)return;p.closed=true;stopPeerAnalysis(p);p.pc.close();for(const player of [p.tile.video,p.tile.sound]){player.pause();player.srcObject=null;}p.tile.article.remove();peers.delete(id);updateTileLayout();refreshChat();refreshPlayback();refreshNetworkHelp();}
async function handleSignal(p,s){
  if(p.closed)return;
  if(s.kind==='restart'){
    if(current.peer<p.id)attemptNetworkRecovery(p,true);
    return;
  }
  if(s.kind==='ice'){
    if(!p.pc.remoteDescription){if(p.pending.length<160)p.pending.push(s.payload);return;}
    try{await p.pc.addIceCandidate(s.payload);}
    catch(e){if(e.name!=='OperationError')throw e;}
    return;
  }
  if(s.kind==='offer'&&current.peer<p.id)return;
  if(s.kind==='answer'){
    if(current.peer>p.id||p.pc.signalingState!=='have-local-offer')return;
    if(s.payload.offerUfrag&&s.payload.offerUfrag!==iceUfrag(p.pc.localDescription?.sdp))return;
  }
  await p.pc.setRemoteDescription(s.payload);
  for(const c of p.pending.splice(0)){try{await p.pc.addIceCandidate(c);}catch{}}
  if(s.kind==='offer'){
    for(const t of p.pc.getTransceivers())t.direction='sendrecv';
    await attachTracks(p);await sendDescription(p,'answer',false,iceUfrag(s.payload.sdp));
  }
}
async function poll(){
  if(stopped||polling||!current)return;polling=true;const session=current,epoch=handEpoch,roomEpoch=lockEpoch;
  try{
    const data=await api('poll',{ack},session.token);if(stopped||current!==session)return;
    lastServerContact=Date.now();
    if(!lockPending&&roomEpoch===lockEpoch)setRoomLocked(data.locked);
    updateRecording(data);
    const oldCount=peers.size;
    const ids=new Set(data.peers.filter(p=>p.id!==current.peer).map(p=>p.id));
    for(const id of peers.keys())if(!ids.has(id))removePeer(id);
    for(const info of data.peers)if(info.id!==current.peer&&!peers.has(info.id))createPeer(info);
    // A poll begun before a hand action must never overwrite its newer result.
    if(!handPending&&epoch===handEpoch)setHands(data.hands);
    else renderHands();
    for(const s of data.signals){
      const p=peers.get(s.src);
      if(p){p.queue=p.queue.then(()=>handleSignal(p,s)).catch(()=>{if(!p.closed)p.tile.state.textContent='La connexion média est interrompue.';});await p.queue;}
      if(current!==session||stopped)return;
      ack=Math.max(ack,s.id);
    }
    if(oldCount!==peers.size)tuneGroup();
    const capacity=Number.isInteger(data.maxParticipants)&&data.maxParticipants>=2&&data.maxParticipants<=8?data.maxParticipants:4;
    failures=0;status(data.peers.length+' / '+capacity+' participants · '+(peers.size?'Salon ouvert':'En attente d’un invité')+(current.locked?' · Entrées verrouillées':'')+(current.turnStatus==='unavailable'?' · Relais indisponible':''));
  }catch(e){
    if(current!==session||stopped)return;
    if(e.status===401){
      reset(true);
      $('meetingEnded').hidden=false;
      $('meetingEnded').textContent=e.message;
      return;
    }
    failures++;status('Serveur temporairement inaccessible — nouvelle tentative…');
  }finally{polling=false;if(!stopped&&current)timer=setTimeout(poll,Math.min(8000,1000*Math.max(1,failures)));}
}
function syncLocal(){
  const next=screen||camera;
  updateTileLayout();
  // Mirror the local camera visually only; never mirror outgoing tracks or shared screens.
  localVideo.classList.toggle('mirrored',Boolean(next&&next===camera&&!screen));
  if(next!==previewTrack){
    previewTrack=next;
    localVideo.srcObject=next?new MediaStream([next]):null;
    localVideo.muted=true;
    if(next)playPreview();else updatePreviewControl();
  }
  if(!audio)stopMicMeter();
  $('mic').setAttribute('aria-pressed',String(!!audio));setControlLabel($('mic'),audio?'Micro activé':'Micro désactivé');
  const cameraButton=$('cam'), previewOnly=Boolean(camera&&videoMode!=='all');
  cameraButton.setAttribute('aria-pressed',String(!!camera));
  cameraButton.classList.toggle('previewOnly',previewOnly);
  setControlLabel(cameraButton,previewOnly?'Caméra en aperçu':camera?'Caméra activée':'Caméra désactivée');
  $('screen').setAttribute('aria-pressed',String(!!screen));$('screen').textContent=screen?'Arrêter le partage':'Partager l’écran';
  $('localState').textContent=[audio?'Micro activé':'Micro coupé',screen?(videoMode==='audio'?'Partage en pause':'Écran partagé'):camera?(videoMode==='all'?'Caméra activée':'Caméra en aperçu'):'Caméra coupée'].join(' · ');
  for(const p of peers.values())p.queue=p.queue.then(()=>attachTracks(p)).catch(()=>{p.tile.state.textContent='Média indisponible.';});
}
async function media(kind,button){
  if(!current)return;const session=current;mediaError('');button.disabled=true;
  try{
    const old=kind==='audio'?audio:camera;
    if(old){old.stop();if(kind==='audio')audio=null;else camera=null;}
    else{
      if(!navigator.mediaDevices?.getUserMedia)throw Error('Accès au média indisponible.');
      if(kind==='audio')prepareAudioContext();
      const stream=await navigator.mediaDevices.getUserMedia(captureConstraints(kind));
      const t=kind==='audio'?stream.getAudioTracks()[0]:stream.getVideoTracks()[0];if(current!==session){stream.getTracks().forEach(x=>x.stop());return;}
      if(!t||t.readyState!=='live'){stream.getTracks().forEach(x=>x.stop());throw new DOMException('No live track','NotFoundError');}
      if(kind==='audio'){audio=t;startMicMeter();}else camera=t;
      t.onended=()=>{if(kind==='audio'&&audio===t)audio=null;if(kind==='video'&&camera===t)camera=null;syncLocal();};
    }syncLocal();
  }catch(e){if(current===session)mediaError(friendlyMediaError(e,kind));}finally{button.disabled=false;}
}
$('mic').onclick=()=>{resumeRemoteMedia();void media('audio',$('mic'));};$('cam').onclick=()=>{resumeRemoteMedia();void media('video',$('cam'));};
$('screen').onclick=async()=>{
  if(!current)return;const session=current;mediaError('');
  if(capture?.interview){mediaError('Le partage d’écran est indisponible pendant l’interview. Arrêtez l’enregistrement avant de partager.');return;}
  if(!screen&&videoMode==='audio'){mediaError('Sélectionnez « Audio et partage d’écran » pour partager votre écran.');return;}
  $('screen').disabled=true;
  try{
    if(screen){screen.stop();screen=null;}
    else{
      if(!navigator.mediaDevices?.getDisplayMedia)throw Error('Partage d’écran non pris en charge par ce navigateur.');
      const s=await navigator.mediaDevices.getDisplayMedia({video:{width:{ideal:1280},height:{ideal:720},frameRate:{ideal:15,max:30}},audio:false});
      if(current!==session){s.getTracks().forEach(x=>x.stop());return;}
      const t=s.getVideoTracks()[0];if(!t||t.readyState!=='live'){s.getTracks().forEach(x=>x.stop());throw new DOMException('No live track','NotFoundError');}
      screen=t;t.onended=()=>{if(screen===t){screen=null;syncLocal();}};
    }syncLocal();
  }catch(e){if(current===session)mediaError(friendlyMediaError(e,'screen'));}finally{screenControl();}
};
$('play').onclick=()=>{prepareAudioContext();resumeRemoteMedia();};
$('copy').onclick=async()=>{if(!current)return;
  const link=inviteUrl(current.invite);
  try{await navigator.clipboard.writeText(link);$('inviteStatus').textContent='Invitation copiée.';}
  catch{window.prompt('Copiez le lien d’invitation :',link);}};
$('share').onclick=async()=>{
  if(!current)return;
  try{await navigator.share({title:'Invitation Dendrila Visio',url:inviteUrl(current.invite)});}
  catch(e){if(e.name!=='AbortError')$('inviteStatus').textContent='Partage indisponible. Vous pouvez copier l’invitation.';}
};
function setRoomLocked(value){
  if(!current||typeof value!=='boolean')return;
  current.locked=value;
  const button=$('lock');
  button.setAttribute('aria-pressed',String(value));
  button.textContent=value?'Rouvrir les entrées':'Verrouiller les entrées';
}
$('lock').onclick=async()=>{
  if(!current?.host||lockPending)return;
  const session=current,button=$('lock');
  lockEpoch++;lockPending=true;button.disabled=true;
  try{
    const result=await api('lock',{locked:!session.locked},session.token);
    if(current!==session)return;
    setRoomLocked(result.locked);
    $('inviteStatus').textContent=result.locked?'Les nouvelles entrées sont verrouillées.':'Les entrées sont ouvertes.';
  }catch(e){if(current===session)$('inviteStatus').textContent=e.message;}
  finally{if(current===session){lockEpoch++;lockPending=false;button.disabled=false;}}
};
$('chatForm').addEventListener('submit',e=>{e.preventDefault();const text=$('message').value.trim();if(!text||text.length>1000)return;let sent=0;for(const p of peers.values()){if(p.channel?.readyState==='open'&&p.channel.bufferedAmount<65536){try{p.channel.send(text);sent++;}catch{}}}if(sent){addChat('Vous',text);$('message').value='';}else error('Aucun participant connecté pour recevoir le message.');});
function startSessionWatchdog(){
  clearInterval(sessionWatchdog);lastServerContact=Date.now();
  // WebRTC media is peer-to-peer. Do not retain it indefinitely if signaling is lost.
  sessionWatchdog=setInterval(()=>{
    if(current&&!stopped&&Date.now()-lastServerContact>=SESSION_TIMEOUT_MS){
      error('Connexion au serveur perdue depuis deux minutes. La réunion est interrompue.');reset(true);
    }
  },1000);
}
function reset(clearHash){
  stopRecording(false);$('recordNotice').hidden=true;$('interviewMode').checked=false;updateInterviewFields();
  stopped=true;lockEpoch++;lockPending=false;$('lock').disabled=false;$('inviteStatus').textContent='';
  viewMode='auto';videoMode='all';$('videoMode').value='all';refreshPinOptions();$('viewSettings').open=false;
  clearTimeout(timer);clearInterval(sessionWatchdog);sessionWatchdog=0;stopSpeakerTracking();stopVideoHealth();for(const id of peers.keys())removePeer(id);
  for(const t of [audio,camera,screen])t?.stop();audio=camera=screen=null;syncLocal();current=null;ack=0;store(null);updateTileLayout();resetHands();
  if(audioContext){void audioContext.close().catch(()=>{});audioContext=null;}mediaError('');$('messages').replaceChildren();$('meeting').hidden=true;$('lobby').hidden=false;$('play').hidden=true;
  if(clearHash){history.replaceState(null,'',location.pathname);}$('name').focus();configureLobby();
}
async function leave(){
  if(!current||stopped)return;
  const old=current,endsRoom=Boolean(old.host);
  if(endsRoom&&!window.confirm('Terminer la réunion pour tous les participants ?'))return;
  // Stop polling and disconnect local media immediately, even if the request fails.
  stopped=true;clearTimeout(timer);reset(endsRoom);
  try{await api('leave',{},old.token,true);}
  catch(e){if(!current&&e.status!==401)error(endsRoom?'Réunion quittée. Si le serveur n’a pas reçu la fermeture, le salon expirera après deux minutes sans activité de l’organisateur.':e.message);}
}
$('leave').onclick=()=>void leave();
// Keep the short-lived peer token in sessionStorage so a reload can replace its old session.
// The server closes the room when the organizer has been absent for 120 seconds.

// Local recording: the signalling server only receives the recording status.
let capture=null,recordPending=false,recordFinalizing=false,lastArchiveId=null;
let archiveDbPromise=null,archiveEpoch=0;
let interviewAvatarRevision=0;
const interviewAvatar=$('interviewAvatar');
function updateInterviewFields(){
  $('interviewFields').disabled=!$('interviewMode').checked||Boolean(capture)||recordPending||recordFinalizing;
  $('interviewMode').disabled=Boolean(capture)||recordPending||recordFinalizing;
}
$('interviewMode').addEventListener('change',updateInterviewFields);
$('interviewAvatarFile').addEventListener('change',async()=>{
  const revision=++interviewAvatarRevision;
  const file=$('interviewAvatarFile').files?.[0];
  if(!file)return;
  // No network access and no raw camera as a fallback, even when decoding fails.
  interviewAvatar.removeAttribute('src');interviewAvatar.hidden=true;
  $('interviewAvatarStatus').textContent='Chargement local…';
  try{
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>10*1024*1024)throw Error('Choisissez une image PNG, JPEG ou WebP de moins de 10 Mio.');
    const data=await new Promise((ok,fail)=>{const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=()=>fail(Error('Lecture impossible.'));reader.readAsDataURL(file);});
    if(revision!==interviewAvatarRevision)return;
    const image=new Image();image.src=data;await image.decode();
    if(revision!==interviewAvatarRevision)return;
    if(!image.naturalWidth||!image.naturalHeight)throw Error('Image non valide.');
    // Freeze the first decoded frame locally (animated WebP/PNG must not animate).
    const still=document.createElement('canvas'),scale=Math.min(1,640/Math.max(image.naturalWidth,image.naturalHeight));
    still.width=Math.max(1,Math.round(image.naturalWidth*scale));still.height=Math.max(1,Math.round(image.naturalHeight*scale));
    still.getContext('2d').drawImage(image,0,0,still.width,still.height);
    interviewAvatar.src=still.toDataURL('image/png');await interviewAvatar.decode();
    if(revision!==interviewAvatarRevision)return;
    interviewAvatar.hidden=false;$('interviewAvatarStatus').textContent='Avatar fixe prêt ; aucune image envoyée au serveur.';
  }catch(e){if(revision===interviewAvatarRevision)$('interviewAvatarStatus').textContent=e.message||'Image illisible.';}
});
function interviewOptions(session){
  if(!$('interviewMode').checked||!session.host)return null;
  if(peers.size!==1)throw Error('Le mode interview nécessite exactement un invité connecté.');
  if(interviewAvatar.hidden||!interviewAvatar.complete||!interviewAvatar.naturalWidth)throw Error('Sélectionnez un avatar valide avant de lancer le mode interview.');
  const peer=[...peers.values()][0];
  if(peer.closed||peer.remoteMedia?.source!=='camera'||peer.tile.video.readyState<2||!peer.tile.video.videoWidth)throw Error('Attendez que la caméra de l’invité soit visible, sans partage d’écran.');
  if(!audio||audio.readyState!=='live'||!audio.enabled||!peer.stream.getAudioTracks().some(t=>t.readyState==='live'&&!t.muted&&t.enabled))throw Error('Vérifiez que les deux microphones sont actifs avant de démarrer.');
  const name=$('interviewName').value.trim(),guest=$('interviewGuest').value.trim()||peer.info.name,brand=$('interviewBrand').value.trim();
  if(!name||!guest)throw Error('Renseignez les deux noms d’affichage.');
  if(screen)throw Error('Arrêtez votre partage d’écran avant l’interview.');
  const still=document.createElement('canvas');still.width=interviewAvatar.naturalWidth;still.height=interviewAvatar.naturalHeight;
  still.getContext('2d').drawImage(interviewAvatar,0,0);
  return Object.freeze({avatar:still,peer,name,guest,brand,quality:$('interviewQuality').value==='1080'?1080:720});
}
function containImage(c,image,iw,ih,x,y,w,h){
  const scale=Math.min(w/iw,h/ih),vw=iw*scale,vh=ih*scale;
  c.drawImage(image,x+(w-vw)/2,y+(h-vh)/2,vw,vh);
}
function drawInterviewFrame(c,canvas,options){
  // Separate, fixed compositor: never reference the local video, screen or DOM capture.
  const scale=canvas.height/720;
  c.save();c.scale(scale,scale);
  const W=1280,H=720;
  c.fillStyle='#15171b';c.fillRect(0,0,W,H);
  c.fillStyle='#b62237';c.fillRect(0,0,W,7);
  c.fillStyle='#ffffff';c.font='bold 27px sans-serif';c.fillText(options.brand||'Entretien',30,46,1220);
  const Y=68,h=576,x=30,w=310,gap=18,gx=x+w+gap,gw=W-gx-30;
  c.fillStyle='#252930';c.fillRect(x,Y,w,h);c.fillRect(gx,Y,gw,h);
  containImage(c,options.avatar,options.avatar.width,options.avatar.height,x+10,Y+10,w-20,h-66);
  const peer=options.peer,v=peer.tile.video;
  // Camera only. If the guest switches source or video becomes unavailable, show a blank card.
  if(!peer.closed&&peer.remoteMedia?.source==='camera'&&v.readyState>=2&&v.videoWidth&&v.srcObject?.getVideoTracks().some(t=>t.readyState==='live'&&!t.muted&&t.enabled)){
    containImage(c,v,v.videoWidth,v.videoHeight,gx+8,Y+8,gw-16,h-64);
  }else{
    c.fillStyle='#c9ccd0';c.font='22px sans-serif';c.textAlign='center';c.fillText('Image de l’invité indisponible',gx+gw/2,Y+h/2,gw-16);c.textAlign='left';
  }
  c.fillStyle='#111318';c.fillRect(x,Y+h-48,w,48);c.fillRect(gx,Y+h-48,gw,48);
  c.fillStyle='#fff';c.font='bold 23px sans-serif';c.fillText(options.name,x+12,Y+h-17,w-24);c.fillText(options.guest,gx+12,Y+h-17,gw-24);
  c.fillStyle='#b62237';c.fillRect(0,H-9,W,9);
  c.restore();
}

const archiveUrls=new Map();
function archiveDb(){
  if(!archiveDbPromise){
    archiveDbPromise=new Promise((resolve,reject)=>{
      if(!window.indexedDB){reject(Error('Stockage local indisponible.'));return;}
      const req=indexedDB.open('dendrila-visio-recordings',1);
      req.onupgradeneeded=()=>{req.result.createObjectStore('recordings',{keyPath:'id'});};
      req.onerror=()=>reject(req.error);
      req.onblocked=()=>reject(Error('Stockage local occupé.'));
      req.onsuccess=()=>{
        const db=req.result;
        db.onversionchange=()=>{db.close();archiveDbPromise=null;};
        resolve(db);
      };
    }).catch(e=>{archiveDbPromise=null;throw e;});
  }
  return archiveDbPromise;
}
async function archiveAction(mode,action){
  const db=await archiveDb();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('recordings',mode);
    let result;
    try{
      const req=action(tx.objectStore('recordings'));
      req.onsuccess=()=>{result=req.result;};
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error||Error('Stockage interrompu.'));
      tx.onerror=()=>reject(tx.error||req.error);
    }catch(e){tx.abort();reject(e);}
  });
}
function archiveSize(bytes){return bytes>=1024*1024?(bytes/(1024*1024)).toFixed(1)+' Mio':Math.max(1,Math.round(bytes/1024))+' Kio';}
function archiveDate(ms){return new Date(ms).toLocaleString();}
async function showArchive(){
  const panel=$('archivePanel');
  if(!panel.open)panel.showModal();
  const epoch=++archiveEpoch,list=$('archiveList'),status=$('archiveStatus');
  list.replaceChildren();status.textContent='Chargement…';
  try{
    const entries=await archiveAction('readonly',store=>store.getAll());
    if(epoch!==archiveEpoch||!panel.open)return;
    entries.sort((a,b)=>b.created-a.created);
    status.textContent=entries.length?'':'Aucun enregistrement conservé sur cet appareil.';
    for(const entry of entries){
      if(!entry.blob?.size)continue;
      let url=archiveUrls.get(entry.id);
      if(!url){url=URL.createObjectURL(entry.blob);archiveUrls.set(entry.id,url);}
      const card=document.createElement('article');card.className='archiveItem';
      const title=document.createElement('strong');title.textContent=(entry.interview?'Interview avec avatar du ':'Réunion du ')+archiveDate(entry.created);
      const details=document.createElement('p');details.className='muted';details.textContent=archiveSize(entry.blob.size)+' · '+(entry.blob.type.includes('mp4')?'MP4':'WebM');
      const actions=document.createElement('div');actions.className='archiveActions';
      const link=document.createElement('a');link.href=url;link.download=entry.filename;link.textContent='Télécharger';
      const del=document.createElement('button');del.type='button';del.className='danger';del.textContent='Supprimer';
      del.onclick=async()=>{
        if(!confirm('Supprimer cet enregistrement de cet appareil ? Les copies téléchargées ne seront pas supprimées.'))return;
        del.disabled=true;
        try{
          await archiveAction('readwrite',store=>store.delete(entry.id));
          URL.revokeObjectURL(url);archiveUrls.delete(entry.id);
          if(lastArchiveId===entry.id){
            const last=$('recordFile');if(last.href.startsWith('blob:'))URL.revokeObjectURL(last.href);
            last.removeAttribute('href');$('recordDownload').hidden=true;lastArchiveId=null;recordFeedback('Enregistrement supprimé de l’historique local.');
          }
          await showArchive();
        }catch(e){status.textContent='Impossible de supprimer cet enregistrement.';del.disabled=false;}
      };
      actions.append(link,del);card.append(title,details,actions);list.append(card);
    }
  }catch(e){if(epoch===archiveEpoch)status.textContent='Historique local indisponible sur cet appareil.';}
}
$('archiveOpen').onclick=()=>void showArchive();
$('archiveAfter').onclick=()=>void showArchive();
$('archiveClose').onclick=()=>$('archivePanel').close();
$('archivePanel').addEventListener('close',()=>{archiveEpoch++;});
window.addEventListener('beforeunload',e=>{if(capture||recordFinalizing){e.preventDefault();e.returnValue='';}});
function recordFeedback(message){$('recordFeedback').textContent=message;$('recordFeedback').hidden=!message;}
function recordingSupported(){
  return typeof MediaRecorder==='function'&&typeof HTMLCanvasElement.prototype.captureStream==='function'&&Boolean(window.AudioContext||window.webkitAudioContext);
}
function updateRecording(data){
  if(!current)return;
  current.recording=data.recording===true;
  $('record').hidden=!current.recording||!recordingSupported();
  $('interviewSettings').hidden=$('record').hidden||!current.host;
  updateInterviewFields();
  const names=Array.isArray(data.recorders)?data.recorders:[];
  $('recordNotice').hidden=!names.length&&!capture;
  $('recordNotice').textContent=capture?.interview?'● Interview en cours — avatar uniquement dans le fichier.':names.length?'● Enregistrement local en cours : '+names.join(', '):capture?'● Votre enregistrement local est en cours.':'';
}
function stopRecording(notify=true){
  const r=capture;if(!r)return;
  capture=null;clearInterval(r.timer);recordFinalizing=true;updateInterviewFields();$('record').disabled=true;recordFeedback('Finalisation de l’enregistrement…');
  setControlLabel($('record'),'Enregistrer');$('record').setAttribute('aria-pressed','false');
  if(r.recorder.state!=='inactive')r.recorder.stop();
  if(notify&&current===r.session)void api('record',{active:false},r.session.token).catch(()=>{});
}
function startLocalCapture(session,ctx,interview=null){
  const canvas=document.createElement('canvas');canvas.width=interview?.quality===1080?1920:1280;canvas.height=interview?.quality===1080?1080:720;
  const c=canvas.getContext('2d'),dest=ctx.createMediaStreamDestination(),nodes=new Map();
  const stream=canvas.captureStream(15);
  for(const track of dest.stream.getAudioTracks())stream.addTrack(track);
  const preferred=['video/webm;codecs=vp8,opus','video/webm','video/mp4'].find(t=>MediaRecorder.isTypeSupported(t));
  let recorder;
  try{recorder=new MediaRecorder(stream,{...(preferred?{mimeType:preferred}:{}),videoBitsPerSecond:interview?(interview.quality===1080?1200000:900000):1800000,audioBitsPerSecond:96000});}
  catch(e){stream.getTracks().forEach(t=>t.stop());throw e;}
  const r={session,recorder,ctx,nodes,stream,chunks:[],bytes:0,timer:0,interview,warned:false,interrupted:''};
  const mix=interview?ctx.createDynamicsCompressor():dest;
  if(interview){mix.threshold.value=-12;mix.ratio.value=3;mix.connect(dest);}
  function draw(){
    if(interview&&(peers.size!==1||peers.get(interview.peer.id)!==interview.peer||interview.peer.closed||interview.peer.remoteMedia?.source==='screen')){
      if(capture===r){r.interrupted='Le salon ou la source vidéo de l’invité a changé. Interview arrêtée pour protéger l’enregistrement.';stopRecording();}
      return;
    }
    const items=interview?[{tracks:audio?[audio]:[]},{tracks:interview.peer.stream.getAudioTracks()}]:[{name:session.name,video:localVideo,tracks:audio?[audio]:[]},...[...peers.values()].map(p=>({name:p.info.name,video:p.tile.video,tracks:p.stream.getAudioTracks()}))];
    const tracks=new Set(items.flatMap(i=>i.tracks).filter(t=>t.readyState==='live'));
    for(const [t,n] of nodes)if(!tracks.has(t)){n.disconnect();nodes.delete(t);}
    for(const t of tracks)if(!nodes.has(t)){try{const n=ctx.createMediaStreamSource(new MediaStream([t]));n.connect(mix);nodes.set(t,n);}catch{}}
    if(interview){drawInterviewFrame(c,canvas,interview);return;}
    const cols=Math.ceil(Math.sqrt(items.length)),rows=Math.ceil(items.length/cols),w=canvas.width/cols,h=canvas.height/rows;
    c.fillStyle='#18212b';c.fillRect(0,0,canvas.width,canvas.height);
    items.forEach((item,i)=>{
      const x=i%cols*w,y=Math.floor(i/cols)*h,v=item.video;
      c.fillStyle='#273644';c.fillRect(x+2,y+2,w-4,h-4);
      if(v.readyState>=2&&v.videoWidth&&v.srcObject?.getVideoTracks().some(t=>t.readyState==='live'&&!t.muted)){
        const scale=Math.min(w/v.videoWidth,(h-36)/v.videoHeight),vw=v.videoWidth*scale,vh=v.videoHeight*scale;
        c.drawImage(v,x+(w-vw)/2,y+(h-36-vh)/2,vw,vh);
      }
      c.fillStyle='#fff';c.font='20px sans-serif';c.fillText(item.name,x+12,y+h-12,w-24);
    });
  }
  recorder.ondataavailable=e=>{
    if(e.data.size){r.chunks.push(e.data);r.bytes+=e.data.size;}
    if(interview&&r.bytes>=420*1024*1024&&!r.warned&&capture===r){r.warned=true;recordFeedback('420 Mio : limite de 500 Mio bientôt atteinte. Préparez-vous à arrêter et enregistrer une deuxième partie.');}
    if(r.bytes>=500*1024*1024&&capture===r){r.interrupted='Limite de 500 Mio atteinte : enregistrement arrêté.';stopRecording();}
  };
  recorder.onstop=async()=>{
    if(capture===r){capture=null;recordFinalizing=true;setControlLabel($('record'),'Enregistrer');$('record').setAttribute('aria-pressed','false');if(current===session)void api('record',{active:false},session.token).catch(()=>{});}
    clearInterval(r.timer);if(interview){$('interviewCanvas').replaceChildren();$('interviewPreview').hidden=true;mix.disconnect();}for(const n of nodes.values())n.disconnect();stream.getTracks().forEach(t=>t.stop());void ctx.close().catch(()=>{});
    if(!r.bytes){recordFinalizing=false;$('record').disabled=false;updateInterviewFields();recordFeedback('L’enregistrement ne contient aucune donnée. Aucun nouveau fichier n’a été créé.');return;}
    const type=recorder.mimeType||r.chunks[0].type||'video/webm',blob=new Blob(r.chunks,{type});
    const link=$('recordFile');if(link.href.startsWith('blob:'))URL.revokeObjectURL(link.href);
    link.href=URL.createObjectURL(blob);link.download=(interview?'interview-avatar-':'dendrila-visio-')+new Date().toISOString().replace(/[:.]/g,'-')+(type.includes('mp4')?'.mp4':'.webm');
    $('recordDownload').hidden=false;lastArchiveId=null;
    const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join(''),created=Date.now();
    try{
      await archiveAction('readwrite',store=>store.add({id,created,filename:link.download,blob,interview:Boolean(interview)}));
      lastArchiveId=id;recordFeedback('Enregistrement conservé sur cet appareil ('+archiveSize(blob.size)+'). Retrouvez-le dans Mes enregistrements.');
      if($('archivePanel').open)void showArchive();
    }catch(e){
      recordFeedback('Enregistrement prêt ('+archiveSize(blob.size)+'), mais impossible de le conserver dans l’historique local. Téléchargez-le avant de fermer cette page.');
    }finally{
      recordFinalizing=false;$('record').disabled=false;updateInterviewFields();if(r.interrupted)recordFeedback(r.interrupted+' '+$('recordFeedback').textContent);link.click();
    }
  };
  recorder.onerror=()=>{r.interrupted='L’enregistrement a été interrompu.';if(capture===r)stopRecording();};
  try{draw();recorder.start(1000);}catch(e){for(const n of nodes.values())n.disconnect();if(interview)mix.disconnect();stream.getTracks().forEach(t=>t.stop());throw e;}
  r.timer=setInterval(draw,1000/15);capture=r;updateInterviewFields();
  if(interview){$('interviewCanvas').replaceChildren(canvas);$('interviewPreview').hidden=false;$('interviewSettings').open=true;}
  setControlLabel($('record'),'Arrêter l’enregistrement');$('record').setAttribute('aria-pressed','true');
  $('recordNotice').hidden=false;$('recordNotice').textContent=interview?'● Interview en cours — avatar uniquement dans le fichier.':'● Votre enregistrement local est en cours.';
}
$('record').onclick=async()=>{
  if(recordPending||recordFinalizing||!current?.recording)return;
  if(capture){stopRecording();return;}
  let interview;
  try{interview=interviewOptions(current);}catch(e){mediaError(e.message);recordFeedback(e.message);$('interviewSettings').open=true;return;}
  if(!confirm(interview?'Enregistrer l’interview avec avatar fixe, caméra de l’invité et les deux voix ? Votre caméra reste visible EN DIRECT pour l’invité. Confirmez son accord pour l’enregistrement et la diffusion. Le fichier reste sur cet appareil.':'Enregistrer les flux reçus et votre micro et les conserver sur cet appareil ? Informez les participants et assurez-vous de leur accord. Le fichier ne sera pas envoyé au serveur.'))return;
  if(navigator.storage?.persist)void navigator.storage.persist().catch(()=>{});
  if(!$('recordDownload').hidden&&!lastArchiveId&&!confirm('Le prochain fichier remplacera le lien de téléchargement précédent. Avez-vous sauvegardé ce fichier ?'))return;
  const session=current;recordPending=true;$('record').disabled=true;updateInterviewFields();let ctx;
  try{
    ctx=new (window.AudioContext||window.webkitAudioContext)();await ctx.resume();
    await api('record',{active:true},session.token);
    if(current!==session)throw Error('Réunion terminée.');
    if(interview&&(peers.size!==1||peers.get(interview.peer.id)!==interview.peer))throw Error('L’invité n’est plus disponible.');
    if(ctx.state!=='running')throw Error('Le mixage audio n’a pas pu démarrer.');
    startLocalCapture(session,ctx,interview);recordFeedback('');
  }catch(e){if(ctx)void ctx.close().catch(()=>{});if(current===session){void api('record',{active:false},session.token).catch(()=>{});mediaError(e.message||'Enregistrement indisponible.');}}
  finally{recordPending=false;$('record').disabled=false;updateInterviewFields();}
};

