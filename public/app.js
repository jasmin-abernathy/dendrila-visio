'use strict';
const $=id=>document.getElementById(id);
const invitePattern=/^[a-f0-9]{64}$/;
let current=null, peers=new Map(), ack=0, polling=false, stopped=true, timer=0, failures=0;
let audio=null, camera=null, screen=null;
let demoMode=false,profileReady=false,pendingKey='',demoWatchdog=0,lastDemoPoll=0;
const localVideo=$('localVideo');
localVideo.muted=true;localVideo.defaultMuted=true;localVideo.playsInline=true;
let previewTrack=null, audioContext=null, micSource=null, analyser=null, meterTimer=0;
let featuredId='local', candidateId=null, candidateSince=0, lastSpeakerSwitch=0, speakerTimer=0;
let layoutMode='grid', silenceSince=null;
const SPEECH_RMS=0.008, SPEECH_CONFIRM_MS=450, SPEAKER_HOLD_MS=1200, SPEAKER_DOMINANCE=1.35, SILENCE_GRID_MS=1500;
function mediaError(message){$('mediaError').textContent=message||'';$('mediaError').hidden=!message;}
function screenAvailable(){return typeof navigator.mediaDevices?.getDisplayMedia==='function';}
function screenControl(){
  $('screen').disabled=demoMode||!screenAvailable();
  $('screenHint').hidden=demoMode||screenAvailable();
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
    return kind==='screen'?'Partage d’écran refusé ou annulé par le navigateur. Le micro et la caméra restent inchangés. Essayez depuis un ordinateur si nécessaire.':'Accès '+(kind==='audio'?'au micro':'à la caméra')+' refusé. Vérifiez les autorisations du site et du navigateur dans les paramètres de l’appareil.';
  }
  if(e?.name==='NotFoundError')return kind==='screen'?'Aucune source de partage disponible.':kind==='audio'?'Aucun microphone disponible.':'Aucune caméra disponible.';
  if(e?.name==='NotReadableError')return 'Périphérique indisponible : vérifiez qu’une autre application ne l’utilise pas.';
  if(e?.name==='InvalidStateError')return 'Gardez cette page au premier plan puis réessayez.';
  return 'Impossible d’activer '+(kind==='audio'?'le micro':kind==='video'?'la caméra':'le partage d’écran')+'. Réessayez ou utilisez un autre navigateur.';
}
function refreshPlayback(){
  $('play').hidden=![...peers.values()].some(p=>!p.closed&&p.stream.getTracks().length&&p.tile.video.paused);
}
function playPeer(p){
  if(p.closed||!p.stream.getTracks().length)return Promise.resolve();
  let attempt;
  try{attempt=p.tile.video.play();}catch{refreshPlayback();return Promise.resolve();}
  return Promise.resolve(attempt).catch(()=>{}).finally(refreshPlayback);
}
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
  $('enter').textContent=demoMode?(guest?'Entrer en salle d’attente':'Créer une consultation fictive'):(guest?'Rejoindre le salon':'Créer une réunion');
  if(demoMode){$('name').value=guest?'Patient fictif':'Praticien fictif';$('welcome').textContent=guest?'Consultation fictive — invitation':'RésoSoin — démonstration';}
}
configureLobby();
$('enter').disabled=true;
async function loadProfile(){
  try{
    const p=await api('profile',{},null);
    if(!['general','resosoin-demo'].includes(p.mode))throw Error('Profil inconnu.');
    demoMode=p.mode==='resosoin-demo';profileReady=true;
    $('demoNotice').hidden=!demoMode;$('demoConsent').hidden=!demoMode;$('acknowledgeDemo').required=demoMode;
    $('name').readOnly=demoMode;
    if(demoMode){$('intro').textContent='Test à deux personnes avec des identités fictives. Ne transmettez aucune information de santé.';store(null);}
    configureLobby();$('enter').disabled=false;
  }catch{error('Impossible de vérifier le mode du service. Rechargez la page.');}
}
void loadProfile();
function checkDemoLifetime(){
  if(!demoMode||!current)return;
  if(Date.now()>=current.expires*1000||Date.now()-lastDemoPoll>25000){
    reset(true);error('Session fictive terminée ou connexion perdue. Demandez une nouvelle invitation.');
  }
}
document.addEventListener('visibilitychange',checkDemoLifetime);
function updateDemoWaiting(data){
  if(!demoMode||!current)return;
  current.waiting=Boolean(data.waiting);
  if(!current.waiting&&Array.isArray(data.iceServers))current.iceServers=data.iceServers;
  $('waitingNotice').hidden=!current.waiting;
  $('tiles').hidden=current.waiting;
  $('mic').hidden=current.waiting;$('cam').hidden=current.waiting;
  document.querySelector('.micCheck').hidden=current.waiting;
  $('screen').hidden=true;document.querySelector('.chat').hidden=true;
  $('copy').hidden=!current.host;
  const list=data.pending||[],key=list.map(p=>p.id).join(',');
  $('admission').hidden=!current.host||!list.length;
  if(key!==pendingKey){
    pendingKey=key;$('pendingGuests').replaceChildren();
    for(const p of list){
      const row=document.createElement('div');row.className='admissionRow';
      const label=document.createElement('span');label.textContent='Patient fictif en attente';row.append(label);
      for(const [action,title] of [['admit','Admettre'],['reject','Refuser']]){
        const button=document.createElement('button');button.type='button';button.textContent=title;
        button.onclick=async()=>{if(!current?.host)return;button.disabled=true;try{await api(action,{peer:p.id});}catch(e){error(e.message);}finally{button.disabled=false;}};
        row.append(button);
      }
      $('pendingGuests').append(row);
    }
  }
}
$('joinForm').addEventListener('submit',e=>{e.preventDefault();try{const u=new URL($('joinLink').value,location.href);const key=new URLSearchParams(u.hash.slice(1)).get('join');if(u.origin!==location.origin||!invitePattern.test(key||''))throw Error();location.hash='join='+key;configureLobby();$('name').focus();}catch{error('Lien d’invitation invalide pour ce serveur.');}});
window.addEventListener('hashchange',()=>{if(!current)configureLobby();});
$('entry').addEventListener('submit',async e=>{
  e.preventDefault();error('');
  if(!profileReady)return;
  if(demoMode&&!$('acknowledgeDemo').checked){error('Confirmez que cette consultation est fictive.');return;}
  if(!window.isSecureContext||!window.RTCPeerConnection){error('Un navigateur compatible WebRTC et HTTPS est requis.');return;}
  $('enter').disabled=true;
  // Start the local analysis context during a user gesture, including for listeners with mic off.
  prepareAudioContext();
  const name=$('name').value.trim(),key=invitation(),prior=stored();
  try{
    current=invitePattern.test(key)?await api('join',{name,invite:key,previous:demoMode?'':prior?.invite===key?prior.token:'',demoAcknowledged:demoMode},null):await api('create',{name,password:$('password').value,demoAcknowledged:demoMode},null);
    current.name=name;
    if(demoMode){store(null);history.replaceState(null,'',location.pathname);}
    else{store({invite:current.invite,token:current.token});history.replaceState(null,'',inviteUrl(current.invite));}
    $('password').value='';mediaError('');screenControl();$('lobby').hidden=true;$('meeting').hidden=false;$('localName').textContent=name+' (vous)';$('close').hidden=!current.host;
    if(demoMode){updateDemoWaiting(current);lastDemoPoll=Date.now();clearInterval(demoWatchdog);demoWatchdog=setInterval(checkDemoLifetime,1000);}
    stopped=false;ack=0;failures=0;updateTileLayout();startSpeakerTracking();status('Recherche des participants…');poll();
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
function createTile(info){
  const article=document.createElement('article');article.className='tile peerTile';
  const video=document.createElement('video');video.autoplay=true;video.playsInline=true;
  const label=document.createElement('div');label.className='tileLabel';
  const name=document.createElement('span');name.className='tileName';name.textContent=info.name;name.title=info.name;
  const state=document.createElement('span');state.className='tileState';state.textContent='Connexion…';
  label.append(name,state);article.append(video,label);$('tiles').append(article);
  return {article,video,state,name};
}
function activeVideo(){return screen||camera;}
function currentTrack(kind){return kind==='audio'?audio:activeVideo();}
async function attachTracks(p){
  for(const t of p.pc.getTransceivers()){
    const kind=t.receiver.track.kind;
    if(kind==='audio'||kind==='video')await t.sender.replaceTrack(currentTrack(kind));
  }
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
  channel.onmessage=e=>{refreshChat();if(typeof e.data==='string'&&e.data.length<=1000)addChat(p.info.name,e.data);};refreshChat();
}
// Only the deterministic offerer creates a restart offer. Bounded retries,
 // no simultaneous offers, no new tracks. A remote answerer can request recovery.
function scheduleDemoRecovery(p,delay=5000,requested=false){
  if(!demoMode||p.closed||p.recoveryTimer||p.restarts>=3)return;
  p.recoveryTimer=setTimeout(()=>{
    p.recoveryTimer=0;
    p.queue=p.queue.catch(()=>{}).then(async()=>{
      if(!current||p.closed||current.waiting||p.restarts>=3)return;
      if(!requested&&['connected','completed'].includes(p.pc.iceConnectionState))return;
      p.restarts++;
      p.tile.state.textContent='Reconnexion vidéo — tentative '+p.restarts+'/3';
      if(current.peer<p.id){
        if(p.pc.signalingState==='have-local-offer')await p.pc.setLocalDescription({type:'rollback'});
        if(p.pc.signalingState!=='stable')return;
        await p.pc.setLocalDescription(await p.pc.createOffer({iceRestart:true}));
        await transmit(p,'offer',p.pc.localDescription.toJSON());
      }else if(!requested){
        await transmit(p,'restart',{});
      }
    }).catch(()=>{if(!p.closed)p.tile.state.textContent='Reconnexion vidéo indisponible.';})
      .finally(()=>{if(!p.closed&&!['connected','completed'].includes(p.pc.iceConnectionState))scheduleDemoRecovery(p,15000);});
  },delay);
}
function remoteCandidateMatches(p,candidate){
  const u=candidate.usernameFragment;
  if(!u)return true;
  return (p.pc.remoteDescription?.sdp||'').split(/\r?\n/).some(line=>line==='a=ice-ufrag:'+u);
}
function createPeer(info){
  const pc=new RTCPeerConnection({iceServers:current.iceServers||[]});
  const p={id:info.id,info,pc,tile:createTile(info),stream:new MediaStream(),pending:[],queue:Promise.resolve(),out:Promise.resolve(),closed:false,recoveryTimer:0,restarts:0};
  peers.set(info.id,p);updateTileLayout();p.tile.video.srcObject=p.stream;
  for(const event of ['playing','pause','loadeddata','emptied'])p.tile.video.addEventListener(event,refreshPlayback);
  pc.ontrack=e=>{if(p.closed)return;if(!p.stream.getTracks().includes(e.track))p.stream.addTrack(e.track);if(e.track.kind==='audio')ensurePeerAnalysis(p);refreshPlayback();void playPeer(p);};
  pc.onicecandidate=e=>{if(e.candidate)transmit(p,'ice',e.candidate.toJSON());};
  pc.onconnectionstatechange=()=>{const states={new:'Connexion…',connecting:'Connexion…',connected:'Connecté',disconnected:'Connexion interrompue',failed:'Connexion impossible — relais TURN peut-être nécessaire',closed:'Déconnecté'};p.tile.state.textContent=states[pc.connectionState]||pc.connectionState;};
  pc.oniceconnectionstatechange=()=>{
    if(!demoMode)return;
    const state=pc.iceConnectionState;
    if(['connected','completed'].includes(state)){clearTimeout(p.recoveryTimer);p.recoveryTimer=0;p.restarts=0;}
    else if(state==='disconnected'||state==='failed')scheduleDemoRecovery(p,state==='failed'?1000:5000);
  };
  pc.ondatachannel=e=>{if(!demoMode&&e.channel.label==='chat')bindChannel(p,e.channel);else e.channel.close();};
  if(current.peer<info.id){
    p.queue=p.queue.then(async()=>{
      pc.addTransceiver('audio',{direction:'sendrecv'});pc.addTransceiver('video',{direction:'sendrecv'});
      await attachTracks(p);if(!demoMode)bindChannel(p,pc.createDataChannel('chat'));
      await pc.setLocalDescription(await pc.createOffer());await transmit(p,'offer',pc.localDescription.toJSON());
    }).catch(e=>{p.tile.state.textContent='Impossible de préparer la connexion.';});
  }
  return p;
}
function removePeer(id){const p=peers.get(id);if(!p)return;p.closed=true;clearTimeout(p.recoveryTimer);stopPeerAnalysis(p);p.pc.close();p.tile.article.remove();peers.delete(id);updateTileLayout();refreshChat();refreshPlayback();}
async function handleSignal(p,s){
  if(p.closed)return;
  if(s.kind==='restart'){
    if(demoMode&&current.peer<p.id)scheduleDemoRecovery(p,1000,true);
    return;
  }
  if(s.kind==='ice'){
    if(!p.pc.remoteDescription||(demoMode&&!remoteCandidateMatches(p,s.payload))){if(p.pending.length<160)p.pending.push(s.payload);return;}
    await p.pc.addIceCandidate(s.payload);return;
  }
  if(s.kind==='offer'&&current.peer<p.id)return;
  if(s.kind==='answer'&&current.peer>p.id)return;
  await p.pc.setRemoteDescription(s.payload);
  for(const c of p.pending.splice(0)){try{if(!demoMode||remoteCandidateMatches(p,c))await p.pc.addIceCandidate(c);}catch{}}
  if(s.kind==='offer'){
    for(const t of p.pc.getTransceivers())t.direction='sendrecv';
    await attachTracks(p);await p.pc.setLocalDescription(await p.pc.createAnswer());await transmit(p,'answer',p.pc.localDescription.toJSON());
  }
}
async function poll(){
  if(stopped||polling||!current)return;polling=true;const session=current;
  try{
    const data=await api('poll',{ack},session.token);if(stopped||current!==session)return;
    if(demoMode){lastDemoPoll=Date.now();current.expires=data.expires;updateDemoWaiting(data);}
    const ids=new Set(data.peers.filter(p=>p.id!==current.peer).map(p=>p.id));
    for(const id of peers.keys())if(!ids.has(id))removePeer(id);
    for(const info of data.peers)if(info.id!==current.peer&&!peers.has(info.id))createPeer(info);
    for(const s of data.signals){
      const p=peers.get(s.src);
      if(p){p.queue=p.queue.then(()=>handleSignal(p,s)).catch(()=>{p.tile.state.textContent='Erreur de négociation. Quittez puis rejoignez si nécessaire.';});await p.queue;}
      if(current!==session||stopped)return;
      ack=Math.max(ack,s.id);
    }
    if(!demoMode)refreshChat();
    failures=0;status(current.waiting?'En attente de l’admission par le praticien fictif':data.peers.length+(demoMode?' / 2':' / 4')+' participants · '+(peers.size?'Salon ouvert':'En attente d’un invité'));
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
  if(!current||current.waiting)return;const session=current;mediaError('');button.disabled=true;
  try{
    const old=kind==='audio'?audio:camera;
    if(old){old.stop();if(kind==='audio')audio=null;else camera=null;}
    else{
      if(!navigator.mediaDevices?.getUserMedia)throw Error('Accès au média indisponible.');
      if(kind==='audio')prepareAudioContext();
      const stream=await navigator.mediaDevices.getUserMedia(kind==='audio'?{audio:true}:{video:{width:{ideal:640},height:{ideal:360},frameRate:{ideal:20,max:30}}});
      const t=kind==='audio'?stream.getAudioTracks()[0]:stream.getVideoTracks()[0];if(current!==session){stream.getTracks().forEach(x=>x.stop());return;}
      if(!t||t.readyState!=='live'){stream.getTracks().forEach(x=>x.stop());throw new DOMException('No live track','NotFoundError');}
      if(kind==='audio'){audio=t;startMicMeter();}else camera=t;
      t.onended=()=>{if(kind==='audio'&&audio===t)audio=null;if(kind==='video'&&camera===t)camera=null;syncLocal();};
    }syncLocal();
  }catch(e){if(current===session)mediaError(friendlyMediaError(e,kind));}finally{button.disabled=false;}
}
$('mic').onclick=()=>media('audio',$('mic'));$('cam').onclick=()=>media('video',$('cam'));
$('screen').onclick=async()=>{
  if(!current||demoMode)return;const session=current;mediaError('');$('screen').disabled=true;
  try{
    if(screen){screen.stop();screen=null;}
    else{
      if(!navigator.mediaDevices?.getDisplayMedia)throw Error('Partage d’écran non pris en charge par ce navigateur.');
      const s=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});
      if(current!==session){s.getTracks().forEach(x=>x.stop());return;}
      const t=s.getVideoTracks()[0];if(!t||t.readyState!=='live'){s.getTracks().forEach(x=>x.stop());throw new DOMException('No live track','NotFoundError');}
      screen=t;t.onended=()=>{if(screen===t){screen=null;syncLocal();}};
    }syncLocal();
  }catch(e){if(current===session)mediaError(friendlyMediaError(e,'screen'));}finally{screenControl();}
};
$('play').onclick=()=>{prepareAudioContext();for(const p of peers.values())void playPeer(p);};
$('copy').onclick=async()=>{
  if(!current)return;const button=$('copy');button.disabled=true;
  try{
    if(demoMode){if(!current.host)return;const ticket=await api('invite');current.invite=ticket.invite;}
    const link=inviteUrl(current.invite);
    try{await navigator.clipboard.writeText(link);status(demoMode?'Invitation unique copiée (10 min maximum).':'Invitation copiée. Partagez-la uniquement avec vos invités.');}
    catch{window.prompt('Copiez le lien d’invitation :',link);}
  }catch(e){error(e.message);}finally{button.disabled=false;}
};
$('chatForm').addEventListener('submit',e=>{e.preventDefault();if(demoMode)return;const text=$('message').value.trim();if(!text||text.length>1000)return;let sent=0;for(const p of peers.values()){if(p.channel?.readyState==='open'&&p.channel.bufferedAmount<65536){try{p.channel.send(text);sent++;}catch{}}}if(sent){addChat('Vous',text);$('message').value='';}else error('Aucun participant connecté pour recevoir le message.');});
function reset(clearHash){
  stopped=true;clearTimeout(timer);clearInterval(demoWatchdog);demoWatchdog=0;stopSpeakerTracking();for(const id of peers.keys())removePeer(id);
  for(const t of [audio,camera,screen])t?.stop();audio=camera=screen=null;syncLocal();current=null;ack=0;store(null);updateTileLayout();
  if(audioContext){void audioContext.close().catch(()=>{});audioContext=null;}mediaError('');$('messages').replaceChildren();$('meeting').hidden=true;$('lobby').hidden=false;$('play').hidden=true;
  if(demoMode){clearHash=true;$('waitingNotice').hidden=true;$('admission').hidden=true;$('pendingGuests').replaceChildren();pendingKey='';$('acknowledgeDemo').checked=false;}
  if(clearHash){history.replaceState(null,'',location.pathname);}$('name').focus();configureLobby();
}
async function leave(close=false){
  if(!current)return;if(close&&!window.confirm('Fermer la réunion pour tous les participants ?'))return;
  const old=current;try{await api(close?'close':'leave',{},old.token);}catch(e){error(e.message);if(close)return;}reset(close);
}
$('leave').onclick=()=>leave();$('close').onclick=()=>leave(true);
// Keep the short-lived peer token in sessionStorage so a reload can replace its old session.
// Abandoned peers and all associated queued signals expire automatically on the server.
