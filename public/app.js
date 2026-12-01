'use strict';
const $=id=>document.getElementById(id);
const invitePattern=/^[a-f0-9]{64}$/;
let current=null, peers=new Map(), ack=0, polling=false, stopped=true, timer=0, failures=0;
let audio=null, camera=null, screen=null;
const localVideo=$('localVideo');
localVideo.muted=true;localVideo.defaultMuted=true;localVideo.playsInline=true;
let previewTrack=null, audioContext=null, micSource=null, analyser=null, monitorGain=null, meterTimer=0, monitoring=false;
function mediaError(message){$('mediaError').textContent=message||'';$('mediaError').hidden=!message;}
function screenAvailable(){return typeof navigator.mediaDevices?.getDisplayMedia==='function';}
function screenControl(){
  $('screen').disabled=!screenAvailable();
  $('screenHint').hidden=screenAvailable();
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
function audioControl(){
  $('listen').disabled=!audio||!monitorGain;
  $('listen').setAttribute('aria-pressed',String(monitoring));
  $('listen').textContent=monitoring?'Couper mon retour son':'Écouter mon micro (casque)';
}
function stopMicMeter(){
  clearInterval(meterTimer);meterTimer=0;monitoring=false;
  if(monitorGain){monitorGain.gain.value=0;monitorGain.disconnect();}
  if(micSource)micSource.disconnect();
  if(analyser)analyser.disconnect();
  micSource=analyser=monitorGain=null;
  $('micLevel').value=0;
  $('meterStatus').textContent='Micro coupé';
  audioControl();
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
    monitorGain=ctx.createGain();monitorGain.gain.value=0;
    micSource.connect(analyser);analyser.connect(monitorGain);monitorGain.connect(ctx.destination);
    const samples=new Float32Array(analyser.fftSize);
    const measure=()=>{
      if(ctx.state!=='running'){$('micLevel').value=0;$('meterStatus').textContent='Mesure en pause — touchez Activer le test micro.';$('resumeMeter').hidden=false;return;}
      $('resumeMeter').hidden=true;
      analyser.getFloatTimeDomainData(samples);
      let sum=0;for(const n of samples)sum+=n*n;
      const rms=Math.sqrt(sum/samples.length);
      const level=Math.min(100,Math.round(rms*260));
      $('micLevel').value=level;
      const label=level>75?'Signal fort':level>5?'Signal détecté':'Parlez pour tester votre micro';
      if($('meterStatus').textContent!==label)$('meterStatus').textContent=label;
    };
    meterTimer=setInterval(measure,125);measure();
  }catch{stopMicMeter();$('meterStatus').textContent='Mesure du niveau indisponible.';}
  audioControl();
}
$('resumeMeter').onclick=()=>{if(audio){prepareAudioContext();if(!monitorGain)startMicMeter();}};
$('listen').onclick=async()=>{
  if(!audio||!monitorGain||!audioContext)return;
  mediaError('');
  if(monitoring){monitorGain.gain.value=0;monitoring=false;audioControl();return;}
  const gain=monitorGain,ctx=audioContext;
  try{
    if(ctx.state!=='running')await ctx.resume();
    if(monitorGain!==gain||!audio||ctx.state!=='running')return;
    gain.gain.value=0.25;monitoring=true;audioControl();
  }catch{mediaError('Retour son indisponible. Vérifiez les réglages audio de votre navigateur.');}
};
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
  const name=$('name').value.trim(),key=invitation(),prior=stored();
  try{
    current=invitePattern.test(key)?await api('join',{name,invite:key,previous:prior?.invite===key?prior.token:''},null):await api('create',{name,password:$('password').value},null);
    current.name=name;store({invite:current.invite,token:current.token});history.replaceState(null,'',inviteUrl(current.invite));
    $('password').value='';mediaError('');screenControl();$('lobby').hidden=true;$('meeting').hidden=false;$('localName').textContent=name+' (vous)';$('close').hidden=!current.host;
    stopped=false;ack=0;failures=0;status('Recherche des participants…');poll();
  }catch(e){error(e.message);}finally{$('enter').disabled=false;}
});
function createTile(info){
  const article=document.createElement('article');article.className='tile';
  const video=document.createElement('video');video.autoplay=true;video.playsInline=true;
  const label=document.createElement('div');label.className='tileLabel';
  const name=document.createElement('span');name.textContent=info.name;
  const state=document.createElement('span');state.textContent='Connexion…';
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
  channel.onmessage=e=>{if(typeof e.data==='string'&&e.data.length<=1000)addChat(p.info.name,e.data);};refreshChat();
}
function createPeer(info){
  const pc=new RTCPeerConnection({iceServers:current.iceServers||[]});
  const p={id:info.id,info,pc,tile:createTile(info),stream:new MediaStream(),pending:[],queue:Promise.resolve(),out:Promise.resolve(),closed:false};
  peers.set(info.id,p);p.tile.video.srcObject=p.stream;
  for(const event of ['playing','pause','loadeddata','emptied'])p.tile.video.addEventListener(event,refreshPlayback);
  pc.ontrack=e=>{if(!p.stream.getTracks().includes(e.track))p.stream.addTrack(e.track);refreshPlayback();void playPeer(p);};
  pc.onicecandidate=e=>{if(e.candidate)transmit(p,'ice',e.candidate.toJSON());};
  pc.onconnectionstatechange=()=>{const states={new:'Connexion…',connecting:'Connexion…',connected:'Connecté',disconnected:'Connexion interrompue',failed:'Connexion impossible — relais TURN peut-être nécessaire',closed:'Déconnecté'};p.tile.state.textContent=states[pc.connectionState]||pc.connectionState;};
  pc.ondatachannel=e=>{if(e.channel.label==='chat')bindChannel(p,e.channel);else e.channel.close();};
  if(current.peer<info.id){
    p.queue=p.queue.then(async()=>{
      pc.addTransceiver('audio',{direction:'sendrecv'});pc.addTransceiver('video',{direction:'sendrecv'});
      await attachTracks(p);bindChannel(p,pc.createDataChannel('chat'));
      await pc.setLocalDescription(await pc.createOffer());await transmit(p,'offer',pc.localDescription.toJSON());
    }).catch(e=>{p.tile.state.textContent='Impossible de préparer la connexion.';});
  }
  return p;
}
function removePeer(id){const p=peers.get(id);if(!p)return;p.closed=true;p.pc.close();p.tile.article.remove();peers.delete(id);refreshChat();refreshPlayback();}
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
  if(stopped||polling||!current)return;polling=true;const session=current;
  try{
    const data=await api('poll',{ack},session.token);if(stopped||current!==session)return;
    const ids=new Set(data.peers.filter(p=>p.id!==current.peer).map(p=>p.id));
    for(const id of peers.keys())if(!ids.has(id))removePeer(id);
    for(const info of data.peers)if(info.id!==current.peer&&!peers.has(info.id))createPeer(info);
    for(const s of data.signals){
      const p=peers.get(s.src);
      if(p){p.queue=p.queue.then(()=>handleSignal(p,s)).catch(()=>{p.tile.state.textContent='Erreur de négociation. Quittez puis rejoignez si nécessaire.';});await p.queue;}
      if(current!==session||stopped)return;
      ack=Math.max(ack,s.id);
    }
    failures=0;status(data.peers.length+' / 4 participants · '+(peers.size?'Salon ouvert':'En attente d’un invité'));
  }catch(e){
    if(current!==session||stopped)return;
    if(e.status===401){error(e.message);reset(true);return;}
    failures++;status('Serveur temporairement inaccessible — nouvelle tentative…');
  }finally{polling=false;if(!stopped&&current)timer=setTimeout(poll,Math.min(8000,1000*Math.max(1,failures)));}
}
function syncLocal(){
  const next=activeVideo();
  if(next!==previewTrack){
    previewTrack=next;
    localVideo.srcObject=next?new MediaStream([next]):null;
    localVideo.muted=true;
    if(next)playPreview();else updatePreviewControl();
  }
  if(!audio){stopMicMeter();$('resumeMeter').hidden=true;}
  audioControl();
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
  if(!current)return;const session=current;mediaError('');$('screen').disabled=true;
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
$('play').onclick=()=>{for(const p of peers.values())void playPeer(p);};
$('copy').onclick=async()=>{if(!current)return;const link=inviteUrl(current.invite);try{await navigator.clipboard.writeText(link);status('Invitation copiée. Partagez-la uniquement avec vos invités.');}catch{window.prompt('Copiez le lien d’invitation :',link);}};
$('chatForm').addEventListener('submit',e=>{e.preventDefault();const text=$('message').value.trim();if(!text||text.length>1000)return;let sent=0;for(const p of peers.values()){if(p.channel?.readyState==='open'&&p.channel.bufferedAmount<65536){try{p.channel.send(text);sent++;}catch{}}}if(sent){addChat('Vous',text);$('message').value='';}else error('Aucun participant connecté pour recevoir le message.');});
function reset(clearHash){
  stopped=true;clearTimeout(timer);for(const id of peers.keys())removePeer(id);
  for(const t of [audio,camera,screen])t?.stop();audio=camera=screen=null;syncLocal();current=null;ack=0;store(null);
  if(audioContext){void audioContext.close().catch(()=>{});audioContext=null;}mediaError('');$('messages').replaceChildren();$('meeting').hidden=true;$('lobby').hidden=false;$('play').hidden=true;
  if(clearHash){history.replaceState(null,'',location.pathname);}$('name').focus();configureLobby();
}
async function leave(close=false){
  if(!current)return;if(close&&!window.confirm('Fermer la réunion pour tous les participants ?'))return;
  const old=current;try{await api(close?'close':'leave',{},old.token);}catch(e){error(e.message);if(close)return;}reset(close);
}
$('leave').onclick=()=>leave();$('close').onclick=()=>leave(true);
// Keep the short-lived peer token in sessionStorage so a reload can replace its old session.
// Abandoned peers and all associated queued signals expire automatically on the server.
