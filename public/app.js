'use strict';
const $=id=>document.getElementById(id);
const invitePattern=/^[a-f0-9]{64}$/;
let current=null, peers=new Map(), ack=0, polling=false, stopped=true, timer=0, failures=0;
let audio=null, camera=null, screen=null;
const localVideo=$('localVideo');
localVideo.muted=true;localVideo.defaultMuted=true;localVideo.playsInline=true;
let previewTrack=null, audioContext=null, micSource=null, analyser=null, meterTimer=0;
let featuredId='local', candidateId=null, candidateSince=0, lastSpeakerSwitch=0, speakerTimer=0;
let layoutMode='grid', silenceSince=null;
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
  clearInterval(meterTimer);meterTimer=0;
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
    const samples=new Float32Array(analyser.fftSize);
    const measure=()=>{
      if(ctx.state!=='running'){$('micLevel').value=0;$('meterStatus').textContent='Mesure en pause — touchez Activer le test micro.';$('resumeMeter').hidden=false;return;}
      $('resumeMeter').hidden=true;
      analyser.getFloatTimeDomainData(samples);
      let sum=0;for(const n of samples)sum+=n*n;
      const rms=Math.sqrt(sum/samples.length);
      const db=20*Math.log10(Math.max(rms,0.001));
      const level=Math.max(0,Math.min(100,Math.round((db+60)*100/60)));
      $('micLevel').value=level;
      const label=level>90?'Signal très fort':level>20?'Signal détecté':'Parlez pour tester votre micro';
      if($('meterStatus').textContent!==label)$('meterStatus').textContent=label;
    };
    meterTimer=setInterval(measure,125);measure();
  }catch{stopMicMeter();$('meterStatus').textContent='Mesure du niveau indisponible.';}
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
function configureLobby(){
  const guest=invitePattern.test(invitation());
  $('hostFields').hidden=guest;$('password').required=!guest;$('joinManual').hidden=guest;
  $('welcome').textContent=guest?'Vous êtes invité à une réunion.':'Votre réunion, simplement.';
  $('enter').textContent=guest?'Rejoindre le salon':'Créer une réunion';
}
configureLobby();
$('joinForm').addEventListener('submit',e=>{e.preventDefault();try{const u=new URL($('joinLink').value,location.href);const key=new URLSearchParams(u.hash.slice(1)).get('join');if(u.origin!==location.origin||!invitePattern.test(key||''))throw Error();location.hash='join='+key;configureLobby();$('name').focus();}catch{error('Lien d’invitation invalide pour ce serveur.');}});
window.addEventListener('hashchange',()=>{if(!current)configureLobby();});
$('entry').addEventListener('submit',async e=>{
  e.preventDefault();error('');
  if(!window.isSecureContext||!window.RTCPeerConnection){error('Un navigateur compatible WebRTC et HTTPS est requis.');return;}
  $('enter').disabled=true;
  // Start the local analysis context during a user gesture, including for listeners with mic off.
  prepareAudioContext();
  const name=$('name').value.trim(),key=invitation(),prior=stored();
  try{
    current=invitePattern.test(key)?await api('join',{name,invite:key,previous:prior?.invite===key?prior.token:''},null):await api('create',{name,password:$('password').value},null);
    current.name=name;resetHands();store({invite:current.invite,token:current.token});history.replaceState(null,'',inviteUrl(current.invite));
    $('password').value='';mediaError('');screenControl();$('lobby').hidden=true;$('meeting').hidden=false;$('localName').textContent=name+' (vous)';$('close').hidden=!current.host;$('leave').textContent=current.host?'Terminer la réunion':'Quitter';
    stopped=false;ack=0;failures=0;startSessionWatchdog();updateTileLayout();startSpeakerTracking();startVideoHealth();status('Recherche des participants…');poll();
  }catch(e){error(e.message);}finally{$('enter').disabled=false;}
});
// Keep all video elements and their MediaStreams mounted; only the layout changes.
function updateTileLayout(){
  const stage=$('tiles'),count=peers.size,previousCount=Number(stage.dataset.peerCount||0);
  if(!count){
    featuredId='local';layoutMode='grid';silenceSince=null;
  }else if(previousCount===0||(featuredId!=='local'&&!peers.has(featuredId))){
    // New group or departed speaker: start from an equal grid until speech is confirmed.
    featuredId='local';layoutMode='grid';silenceSince=null;
  }
  if(previousCount!==count){candidateId=null;candidateSince=0;}
  stage.dataset.peerCount=String(count);
  stage.dataset.layoutMode=layoutMode;
  stage.classList.toggle('has-peers',count>0);
  stage.classList.toggle('large-group',count>=4);
  let slot=0,index=0;
  for(const [id,tile] of [['local',$('localTile')],...[...peers].map(([id,p])=>[id,p.tile.article])]){
    const main=!count||(layoutMode==='speaker'&&id===featuredId);
    const stacked=count>0&&layoutMode==='speaker'&&!main;
    const grid=count>0&&layoutMode==='grid';
    tile.classList.toggle('featured',main);
    tile.classList.toggle('stacked',stacked);
    tile.classList.toggle('gridTile',grid);
    if(stacked)tile.dataset.stackIndex=String(slot++);else delete tile.dataset.stackIndex;
    if(grid)tile.dataset.gridIndex=String(index++);else delete tile.dataset.gridIndex;
  }
  const showingSpeaker=count>0&&layoutMode==='speaker';
  $('speakerName').textContent=showingSpeaker?(featuredId==='local'?'Vous':peers.get(featuredId).info.name):'';
  $('speakerInfo').hidden=!showingSpeaker;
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
function sampleRms(node,track,samples){
  if(!node||!track||track.readyState!=='live'||track.muted||!track.enabled)return 0;
  try{
    node.getFloatTimeDomainData(samples);
    let sum=0;for(const x of samples)sum+=x*x;
    const value=Math.sqrt(sum/samples.length);
    return Number.isFinite(value)?value:0;
  }catch{return 0;}
}
const localSpeakerSamples=new Float32Array(1024);
function sampleActiveSpeaker(){
  if(!current||stopped||!peers.size){$('speakerResume').hidden=true;return;}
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
function renderHands(){
  const numbered=peers.size>=2;
  const rank=id=>handQueue.indexOf(id)+1;
  const localRank=current?rank(current.peer):0;
  handBadge($('localHand'),localRank,numbered);
  for(const [id,p] of peers)handBadge(p.tile.hand,rank(id),numbered);
  const button=$('hand');
  button.disabled=!current||handPending;
  button.setAttribute('aria-pressed',String(localRank>0));
  button.textContent=localRank?'Baisser la main':'Lever la main';
  const names=handQueue.map(id=>id===current?.peer?'Vous':peers.get(id)?.info.name).filter(Boolean);
  const announcement=names.length?'Mains levées : '+names.map((name,i)=>numbered?(i+1)+'. '+name:name).join(', '):'';
  if($('handStatus').textContent!==announcement)$('handStatus').textContent=announcement;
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
function currentTrack(kind){return kind==='audio'?audio:activeVideo();}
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
  const tracks=[audio,activeVideo()].filter(t=>t&&t.readyState==='live');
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
  // Preserve order of outbound messages, including candidates generated during setLocalDescription.
  const token=current.token;
  p.out=p.out.catch(()=>{}).then(()=>p.closed?undefined:api('signal',{to:p.id,kind,payload},token)).catch(e=>{if(!p.closed){p.tile.state.textContent=e.message;}});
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
function metric(report,type,key){
  const values=[...report.values()].filter(r=>r.type===type&&(r.kind||r.mediaType)==='video'&&Number.isFinite(r[key])).map(r=>r[key]);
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
  try{p.control.send(JSON.stringify({video:!!activeVideo(),sent:count,sendProblem:!!p.sendProblem}));}catch{}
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
      p.remoteMedia={video:data.video,sent,sendProblem:data.sendProblem};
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
  const expected=track&&p.pc.connectionState==='connected'&&p.remoteMedia?.video!==false&&(p.remoteMedia?.video===true||!track.muted||decodedAdvances);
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
    const health={sent:metric(report,'outbound-rtp','framesEncoded'),received:metric(report,'inbound-rtp','bytesReceived'),decoded:metric(report,'inbound-rtp','framesDecoded'),rendered:player.getVideoPlaybackQuality?.().totalVideoFrames??null,route:candidateKind(report)};
    p.health=health;
    recoverVideo(p,health,previous);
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
  videoHealthTimer=setInterval(()=>{if(!document.hidden)for(const p of peers.values())void inspectVideo(p);},2000);
}
function stopVideoHealth(){clearInterval(videoHealthTimer);videoHealthTimer=0;$('videoReport').textContent='Aucun autre participant connecté.';$('videoHelp').open=false;}
$('repairVideo').onclick=()=>{
  for(const p of peers.values()){p.videoRepairAttempts=0;p.videoStallSince=null;p.videoLastRepair=null;repairRemoteVideo(p);void inspectVideo(p);}
  resumeRemoteMedia();
};
function createPeer(info){
  const pc=new RTCPeerConnection({iceServers:current.iceServers||[]});
  const p={id:info.id,info,pc,tile:createTile(info),stream:new MediaStream(),sendStream:new MediaStream(),associated:new WeakSet(),pending:[],queue:Promise.resolve(),out:Promise.resolve(),closed:false};
  peers.set(info.id,p);updateTileLayout();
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
  pc.onicecandidate=e=>{if(e.candidate)transmit(p,'ice',e.candidate.toJSON());};
  pc.onconnectionstatechange=()=>{const states={new:'Connexion…',connecting:'Connexion…',connected:'Connecté',disconnected:'Connexion interrompue',failed:'Connexion impossible — relais TURN peut-être nécessaire',closed:'Déconnecté'};p.tile.state.textContent=states[pc.connectionState]||pc.connectionState;if(pc.connectionState==='connected')p.queue=p.queue.then(()=>tuneVideoSender(p)).catch(()=>{});};
  pc.ondatachannel=e=>{if(e.channel.label==='chat')bindChannel(p,e.channel);else if(e.channel.label==='media-state')bindMediaControl(p,e.channel);else e.channel.close();};
  if(current.peer<info.id){
    p.queue=p.queue.then(async()=>{
      for(const kind of ['audio','video']){
        const t=pc.addTransceiver(kind,{direction:'sendrecv',streams:[p.sendStream]});p.associated.add(t.sender);
      }
      await attachTracks(p);bindChannel(p,pc.createDataChannel('chat'));bindMediaControl(p,pc.createDataChannel('media-state'));
      await pc.setLocalDescription(await pc.createOffer());await transmit(p,'offer',pc.localDescription.toJSON());
    }).catch(e=>{p.tile.state.textContent='Impossible de préparer la connexion.';});
  }
  return p;
}
function removePeer(id){const p=peers.get(id);if(!p)return;p.closed=true;stopPeerAnalysis(p);p.pc.close();for(const player of [p.tile.video,p.tile.sound]){player.pause();player.srcObject=null;}p.tile.article.remove();peers.delete(id);updateTileLayout();refreshChat();refreshPlayback();}
async function handleSignal(p,s){
  if(p.closed)return;
  if(s.kind==='ice'){
    if(!p.pc.remoteDescription){if(p.pending.length<160)p.pending.push(s.payload);return;}
    await p.pc.addIceCandidate(s.payload);return;
  }
  if(s.kind==='offer'&&current.peer<p.id)return;
  if(s.kind==='answer'&&current.peer>p.id)return;
  await p.pc.setRemoteDescription(s.payload);
  for(const c of p.pending.splice(0)){try{await p.pc.addIceCandidate(c);}catch{}}
  if(s.kind==='offer'){
    for(const t of p.pc.getTransceivers())t.direction='sendrecv';
    await attachTracks(p);await p.pc.setLocalDescription(await p.pc.createAnswer());await transmit(p,'answer',p.pc.localDescription.toJSON());
  }
}
async function poll(){
  if(stopped||polling||!current)return;polling=true;const session=current,epoch=handEpoch;
  try{
    const data=await api('poll',{ack},session.token);if(stopped||current!==session)return;
    lastServerContact=Date.now();
    const oldCount=peers.size;
    const ids=new Set(data.peers.filter(p=>p.id!==current.peer).map(p=>p.id));
    for(const id of peers.keys())if(!ids.has(id))removePeer(id);
    for(const info of data.peers)if(info.id!==current.peer&&!peers.has(info.id))createPeer(info);
    // A poll begun before a hand action must never overwrite its newer result.
    if(!handPending&&epoch===handEpoch)setHands(data.hands);
    else renderHands();
    for(const s of data.signals){
      const p=peers.get(s.src);
      if(p){p.queue=p.queue.then(()=>handleSignal(p,s)).catch(()=>{p.tile.state.textContent='Erreur de négociation. Quittez puis rejoignez si nécessaire.';});await p.queue;}
      if(current!==session||stopped)return;
      ack=Math.max(ack,s.id);
    }
    if(oldCount!==peers.size)tuneGroup();
    const capacity=Number.isInteger(data.maxParticipants)&&data.maxParticipants>=2&&data.maxParticipants<=8?data.maxParticipants:4;
    failures=0;status(data.peers.length+' / '+capacity+' participants · '+(peers.size?'Salon ouvert':'En attente d’un invité')+(current.turnStatus==='unavailable'?' · Relais indisponible':''));
  }catch(e){
    if(current!==session||stopped)return;
    if(e.status===401){error(e.message);reset(true);return;}
    failures++;status('Serveur temporairement inaccessible — nouvelle tentative…');
  }finally{polling=false;if(!stopped&&current)timer=setTimeout(poll,Math.min(8000,1000*Math.max(1,failures)));}
}
function syncLocal(){
  const next=activeVideo();
  // Mirror the local camera visually only; never mirror outgoing tracks or shared screens.
  localVideo.classList.toggle('mirrored',Boolean(next&&next===camera&&!screen));
  if(next!==previewTrack){
    previewTrack=next;
    localVideo.srcObject=next?new MediaStream([next]):null;
    localVideo.muted=true;
    if(next)playPreview();else updatePreviewControl();
  }
  if(!audio)stopMicMeter();
  $('mic').setAttribute('aria-pressed',String(!!audio));$('mic').textContent=audio?'Micro activé':'Micro désactivé';
  $('cam').setAttribute('aria-pressed',String(!!camera));$('cam').textContent=camera?'Caméra activée':'Caméra désactivée';
  $('screen').setAttribute('aria-pressed',String(!!screen));$('screen').textContent=screen?'Arrêter le partage':'Partager l’écran';
  $('localState').textContent=[audio?'Micro activé':'Micro coupé',screen?'Écran partagé':camera?'Caméra activée':'Caméra coupée'].join(' · ');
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
      const stream=await navigator.mediaDevices.getUserMedia(kind==='audio'?{audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}}:{video:{width:{ideal:640},height:{ideal:360},frameRate:{ideal:20,max:30}}});
      const t=kind==='audio'?stream.getAudioTracks()[0]:stream.getVideoTracks()[0];if(current!==session){stream.getTracks().forEach(x=>x.stop());return;}
      if(!t||t.readyState!=='live'){stream.getTracks().forEach(x=>x.stop());throw new DOMException('No live track','NotFoundError');}
      if(kind==='audio'){audio=t;startMicMeter();}else camera=t;
      t.onended=()=>{if(kind==='audio'&&audio===t)audio=null;if(kind==='video'&&camera===t)camera=null;syncLocal();};
    }syncLocal();
  }catch(e){if(current===session)mediaError(friendlyMediaError(e,kind));}finally{button.disabled=false;}
}
$('mic').onclick=()=>{resumeRemoteMedia();void media('audio',$('mic'));};$('cam').onclick=()=>{resumeRemoteMedia();void media('video',$('cam'));};
$('screen').onclick=async()=>{
  if(!current)return;const session=current;mediaError('');$('screen').disabled=true;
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
$('copy').onclick=async()=>{if(!current)return;const link=inviteUrl(current.invite);try{await navigator.clipboard.writeText(link);status('Invitation copiée. Partagez-la uniquement avec vos invités.');}catch{window.prompt('Copiez le lien d’invitation :',link);}};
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
  stopped=true;clearTimeout(timer);clearInterval(sessionWatchdog);sessionWatchdog=0;stopSpeakerTracking();stopVideoHealth();for(const id of peers.keys())removePeer(id);
  for(const t of [audio,camera,screen])t?.stop();audio=camera=screen=null;syncLocal();current=null;ack=0;store(null);updateTileLayout();resetHands();
  if(audioContext){void audioContext.close().catch(()=>{});audioContext=null;}mediaError('');$('messages').replaceChildren();$('meeting').hidden=true;$('lobby').hidden=false;$('play').hidden=true;
  if(clearHash){history.replaceState(null,'',location.pathname);}$('name').focus();configureLobby();
}
async function leave(close=false){
  if(!current||stopped)return;
  const old=current,endsRoom=Boolean(old.host);
  if(endsRoom&&!window.confirm('Terminer la réunion pour tous les participants ?'))return;
  // Stop polling and disconnect local media immediately, even if the request fails.
  stopped=true;clearTimeout(timer);reset(endsRoom);
  try{await api(close?'close':'leave',{},old.token,true);}
  catch(e){if(!current&&e.status!==401)error(endsRoom?'Réunion quittée. Si le serveur n’a pas reçu la fermeture, le salon expirera après deux minutes sans activité de l’organisateur.':e.message);}
}
$('leave').onclick=()=>leave();$('close').onclick=()=>leave(true);
// Keep the short-lived peer token in sessionStorage so a reload can replace its old session.
// The server closes the room when the organizer has been absent for 120 seconds.
