<?php
declare(strict_types=1);
// Dendrila Visio 0.1.0-alpha.2 - API HTTP/JSON, no persistent worker.
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header('X-Robots-Tag: noindex, nofollow');
final class ApiError extends RuntimeException {
    public function __construct(public int $status, string $message) { parent::__construct($message); }
}
function reject(int $code, string $msg): never { throw new ApiError($code,$msg); }
function respond(int $code, array $data): never {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR);
    exit;
}
function secret(): string { return bin2hex(random_bytes(32)); }
function digest(string $s): string { return hash('sha256',$s); }
function field(array $a,string $k,int $max=128): string {
    $s=$a[$k]??'';
    if (!is_string($s) || strlen($s)>$max) reject(400,'Champ invalide.');
    return $s;
}
function keyfield(array $a,string $k,int $n=64): string {
    $s=field($a,$k,$n);
    if (strlen($s)!==$n || !ctype_xdigit($s)) reject(400,'Identifiant invalide.');
    return strtolower($s);
}
function stmt(PDO $db,string $sql,array $args=[]): PDOStatement {
    $q=$db->prepare($sql); $q->execute($args); return $q;
}
function row(PDO $db,string $sql,array $args=[]): array|false { return stmt($db,$sql,$args)->fetch(PDO::FETCH_ASSOC); }
function namefield(array $a): string {
    $s=trim(field($a,'name',80));
    if ($s==='' || !preg_match('//u',$s) || preg_match('/[\x00-\x1f\x7f]/',$s)) reject(400,'Indiquez un prénom ou un pseudonyme.');
    return $s;
}
function addPeer(PDO $db,string $room,string $name,int $host,int $now): array {
    $id=bin2hex(random_bytes(16)); $token=secret();
    stmt($db,'INSERT INTO peers(id,room,auth,name,host,seen) VALUES(?,?,?,?,?,?)',[$id,$room,digest($token),$name,$host,$now]);
    return ['peer'=>$id,'token'=>$token,'room'=>$room,'host'=>(bool)$host];
}
// The database serializes requests, so simultaneous raised hands have a stable order.
function handQueue(PDO $db,string $room): array {
    return stmt($db,'SELECT q.peer FROM hand_queue q JOIN peers p ON p.id=q.peer WHERE p.room=? ORDER BY q.seq',[$room])->fetchAll(PDO::FETCH_COLUMN);
}
function authenticate(PDO $db,int $now): array {
    $auth=$_SERVER['HTTP_AUTHORIZATION']??$_SERVER['REDIRECT_HTTP_AUTHORIZATION']??'';
    if (!preg_match('/^Bearer ([a-f0-9]{64})$/D',$auth,$m)) reject(401,'Session manquante.');
    $digest=digest($m[1]);
    $p=row($db,'SELECT p.*,r.expires FROM peers p JOIN rooms r ON r.id=p.room WHERE p.auth=? AND r.expires>?',[$digest,$now]);
    if (!$p) {
        if (row($db,'SELECT auth FROM ended_sessions WHERE auth=? AND expires>?',[$digest,$now]))
            reject(401,'L’organisateur a terminé la réunion.');
        reject(401,'Session expirée ou salon fermé.');
    }
    return $p;
}
function endRoom(PDO $db,string $room,int $now): void {
    // Let connected guests distinguish a deliberate end from a lost connection.
    stmt($db,'INSERT INTO ended_sessions(auth,expires) SELECT auth,? FROM peers WHERE room=? AND host=0',[$now+120,$room]);
    stmt($db,'DELETE FROM rooms WHERE id=?',[$room]);
}
// Coturn REST authentication: temporary timestamp:user and base64 HMAC-SHA1.
// No permanent shared secret is returned to the browser.
function coturnIceServers(array $config,array $base): array {
    try {
        $turn=$config['coturn']??null;
        $secret=$turn['shared_secret']??null;
        $urls=$turn['urls']??null;
        if (!is_string($secret)||strlen($secret)<32||strlen($secret)>512||!is_array($urls)||!array_is_list($urls)||!$urls||count($urls)>8)
            throw new RuntimeException('Invalid Coturn configuration');
        foreach($urls as $url){
            if(!is_string($url)||!preg_match('~^turns?:(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]{1,5})?(?:\?transport=(?:udp|tcp))?$~iD',$url))
                throw new RuntimeException('Invalid Coturn URL');
        }
        $username=(time()+18000).':'.bin2hex(random_bytes(16));
        return ['iceServers'=>array_merge($base,[['urls'=>$urls,'username'=>$username,'credential'=>base64_encode(hash_hmac('sha1',$username,$secret,true))]]),'turnStatus'=>'ready'];
    } catch (Throwable $e) {
        error_log('Dendrila Visio: Coturn configuration unavailable');
        return ['iceServers'=>$base,'turnStatus'=>'unavailable'];
    }
}
// Optional managed TURN. A private key file explicitly opts this instance in.
// Never expose or log the permanent key. Request credentials only after valid entry
// and after releasing the SQLite write transaction.
function entryIceServers(array $config,string $configReal): array {
    $base=$config['ice_servers']??[];
    $provider=$config['turn_provider']??'auto';
    if($provider==='coturn')return coturnIceServers($config,$base);
    if($provider==='none')return ['iceServers'=>$base];
    if(!in_array($provider,['auto','cloudflare'],true))return ['iceServers'=>$base,'turnStatus'=>'unavailable'];
    $file=dirname($configReal).'/cloudflare-turn.json';
    if (!file_exists($file) && !is_link($file)) return $provider==='cloudflare'?['iceServers'=>$base,'turnStatus'=>'unavailable']:['iceServers'=>$base];
    try {
        if (!is_file($file) || is_link($file) || realpath($file)!==$file || (fileperms($file)&0077)!==0 || filesize($file)>4096)
            throw new RuntimeException('Invalid private TURN file');
        $keys=json_decode(file_get_contents($file),true,8,JSON_THROW_ON_ERROR);
        $id=$keys['key_id']??null; $secret=$keys['secret']??null;
        if (!is_string($id) || !preg_match('/^[a-f0-9]{32}$/iD',$id) || !is_string($secret) || !preg_match('/^[A-Za-z0-9._~-]{16,256}$/D',$secret) || !extension_loaded('curl'))
            throw new RuntimeException('Invalid TURN configuration');
        $body='';
        $curl=curl_init('https://rtc.live.cloudflare.com/v1/turn/keys/'.$id.'/credentials/generate-ice-servers');
        if ($curl===false) throw new RuntimeException('TURN connection unavailable');
        try {
            $options=[
                CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>'{"ttl":18000}',
                CURLOPT_HTTPHEADER=>['Authorization: Bearer '.$secret,'Content-Type: application/json'],
                CURLOPT_CONNECTTIMEOUT=>3,CURLOPT_TIMEOUT=>6,CURLOPT_FOLLOWLOCATION=>false,
                CURLOPT_SSL_VERIFYPEER=>true,CURLOPT_SSL_VERIFYHOST=>2,
                CURLOPT_WRITEFUNCTION=>static function($ch,string $chunk) use (&$body): int {
                    if (strlen($body)+strlen($chunk)>32768) return 0;
                    $body.=$chunk;return strlen($chunk);
                }
            ];
            // Fixed HTTPS endpoint, no redirects; prefer the modern protocol option where available.
            if (defined('CURLOPT_PROTOCOLS_STR')) $options[CURLOPT_PROTOCOLS_STR]='https';
            else $options[CURLOPT_PROTOCOLS]=CURLPROTO_HTTPS;
            if (!curl_setopt_array($curl,$options)) throw new RuntimeException('TURN connection setup failed');
            $ok=curl_exec($curl);$status=curl_getinfo($curl,CURLINFO_RESPONSE_CODE);
        } finally {unset($curl);}
        if ($ok===false || $status!==201) throw new RuntimeException('TURN credential request failed');
        $response=json_decode($body,true,16,JSON_THROW_ON_ERROR);
        $allowed=[
            'turn:turn.cloudflare.com:3478?transport=udp',
            'turn:turn.cloudflare.com:3478?transport=tcp',
            'turn:turn.cloudflare.com:443?transport=udp',
            'turn:turn.cloudflare.com:80?transport=tcp',
            'turns:turn.cloudflare.com:5349?transport=tcp',
            'turns:turn.cloudflare.com:443?transport=tcp'
        ];
        $relays=[];
        foreach (($response['iceServers']??[]) as $item) {
            if (!is_array($item)) continue;
            $urls=array_values(array_intersect($allowed,array_filter((array)($item['urls']??[]),'is_string')));
            $user=$item['username']??null;$credential=$item['credential']??null;
            if ($urls && is_string($user) && $user!=='' && strlen($user)<=1024 && is_string($credential) && $credential!=='' && strlen($credential)<=1024) {
                $relays[]=['urls'=>$urls,'username'=>$user,'credential'=>$credential];
            }
        }
        if (!$relays) throw new RuntimeException('No usable TURN endpoints');
        // Keep configured STUN; add the provider's STUN only when none is configured.
        if (!$base) $base=[['urls'=>'stun:stun.cloudflare.com:3478']];
        return ['iceServers'=>array_merge($base,$relays),'turnStatus'=>'ready'];
    } catch (Throwable $e) {
        // Never log provider response bodies, credentials or URLs containing the key.
        error_log('Dendrila Visio: managed TURN unavailable');
        return ['iceServers'=>$base,'turnStatus'=>'unavailable'];
    }
}
$db=null; $tx=false;
try {
    if (($_SERVER['REQUEST_METHOD']??'')!=='POST') reject(405,'Utilisez POST.');
    if (strtolower(trim(explode(';',$_SERVER['CONTENT_TYPE']??'')[0]))!=='application/json') reject(415,'JSON requis.');
    if (isset($_SERVER['HTTP_SEC_FETCH_SITE']) && !in_array($_SERVER['HTTP_SEC_FETCH_SITE'],['same-origin','none'],true)) reject(403,'Origine refusée.');
    $path=getenv('DENDRILA_VISIO_CONFIG') ?: getenv('REDIRECT_DENDRILA_VISIO_CONFIG') ?: dirname(__DIR__).'/private/config.php';
    if (!is_file($path)) reject(503,'Service en cours de configuration.');
    $config=require $path;
    if (!is_array($config) || empty($config['password_hash']) || empty($config['rate_secret']) || empty($config['database'])) reject(503,'Configuration incomplète.');
    $capacity=$config['max_participants']??4;
    if(!is_int($capacity)||$capacity<2||$capacity>8)reject(503,'Capacité de salon incorrecte.');
    // Both config and database must be outside the public directory.
    $public=realpath(__DIR__);
    $private=realpath(dirname($config['database']));
    $configReal=realpath($path);
    if (!$private || !$configReal || $private===$public || str_starts_with($private,$public.DIRECTORY_SEPARATOR) || str_starts_with($configReal,$public.DIRECTORY_SEPARATOR)) reject(503,'Stockage privé incorrect.');
    if (!empty($_SERVER['DOCUMENT_ROOT'])) {
        $root=realpath($_SERVER['DOCUMENT_ROOT']);
        if ($root && ($private===$root || str_starts_with($private,$root.DIRECTORY_SEPARATOR) || str_starts_with($configReal,$root.DIRECTORY_SEPARATOR))) reject(503,'Stockage privé incorrect.');
    }
    $origin=$_SERVER['HTTP_ORIGIN']??'';
    if ($origin!=='' && $origin!==($config['origin']??'')) reject(403,'Origine refusée.');
    $raw=file_get_contents('php://input',false,null,0,131073);
    if ($raw===false || strlen($raw)>131072) reject(413,'Requête trop volumineuse.');
    try { $a=json_decode($raw,true,32,JSON_THROW_ON_ERROR); } catch (JsonException) { reject(400,'JSON invalide.'); }
    if (!is_array($a)) reject(400,'Requête invalide.');
    $action=field($a,'action',24);
    umask(0077);
    $db=new PDO('sqlite:'.$config['database'],null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    $db->exec("CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,invite TEXT UNIQUE NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS room_invite_aliases(invite TEXT PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS peers(id TEXT PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,auth TEXT UNIQUE NOT NULL,name TEXT NOT NULL,host INTEGER NOT NULL,seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS peers_room ON peers(room);
CREATE TABLE IF NOT EXISTS hand_queue(seq INTEGER PRIMARY KEY AUTOINCREMENT,peer TEXT UNIQUE NOT NULL REFERENCES peers(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS signals(id INTEGER PRIMARY KEY AUTOINCREMENT,src TEXT NOT NULL REFERENCES peers(id) ON DELETE CASCADE,dst TEXT NOT NULL REFERENCES peers(id) ON DELETE CASCADE,kind TEXT NOT NULL,payload TEXT NOT NULL,created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS signals_dst ON signals(dst,id);
CREATE TABLE IF NOT EXISTS recording_rooms(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS recorders(peer TEXT PRIMARY KEY REFERENCES peers(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS scheduled_rooms(invite TEXT PRIMARY KEY,host_key TEXT UNIQUE NOT NULL,starts INTEGER NOT NULL,expires INTEGER NOT NULL,recording INTEGER NOT NULL,title TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS schedule_creation_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,created INTEGER NOT NULL,starts INTEGER NOT NULL,source TEXT NOT NULL CHECK(source IN ('android-paired','android-webview','web-password')),fingerprint TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scheduled_creation_refs(invite TEXT PRIMARY KEY REFERENCES scheduled_rooms(invite) ON DELETE CASCADE,event INTEGER NOT NULL REFERENCES schedule_creation_audit(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS schedule_creation_audit_created ON schedule_creation_audit(created);
CREATE TABLE IF NOT EXISTS scheduled_access(invite TEXT NOT NULL,code TEXT NOT NULL,peer TEXT REFERENCES peers(id) ON DELETE SET NULL,PRIMARY KEY(invite,code));
CREATE TABLE IF NOT EXISTS scheduled_manual(invite TEXT NOT NULL,token TEXT NOT NULL,code TEXT NOT NULL,PRIMARY KEY(invite,token));
CREATE TABLE IF NOT EXISTS scheduled_recipients(invite TEXT NOT NULL REFERENCES scheduled_rooms(invite) ON DELETE CASCADE,email TEXT NOT NULL,code TEXT NOT NULL,sent INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(invite,email));
CREATE TABLE IF NOT EXISTS locked_rooms(room TEXT PRIMARY KEY NOT NULL REFERENCES rooms(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS ended_sessions(auth TEXT PRIMARY KEY NOT NULL,expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ended_sessions_expires ON ended_sessions(expires);
CREATE TABLE IF NOT EXISTS organizer_password(config_key TEXT PRIMARY KEY,hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS organizer_recovery(token TEXT PRIMARY KEY,config_key TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS attempts(bucket TEXT PRIMARY KEY,until INTEGER NOT NULL,n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS organizer_pair_codes(hash TEXT PRIMARY KEY,config_key TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS organizer_devices(id TEXT PRIMARY KEY,hash TEXT UNIQUE NOT NULL,config_key TEXT NOT NULL,label TEXT NOT NULL,created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS organizer_management(hash TEXT PRIMARY KEY,config_key TEXT NOT NULL,expires INTEGER NOT NULL);");
    $db->exec('BEGIN IMMEDIATE'); $tx=true;
    $now=time();
    // Expire the entire room if its organizer has been inactive for 120 seconds.
    // Preserve the host token during that grace period so a reload can restore it.
    stmt($db,'DELETE FROM rooms WHERE expires<=? OR NOT EXISTS (SELECT 1 FROM peers WHERE peers.room=rooms.id AND host=1 AND seen>?)',[$now,$now-120]);
    stmt($db,'DELETE FROM peers WHERE host=0 AND seen<=?',[$now-120]);
    stmt($db,'DELETE FROM signals WHERE created<?',[$now-180]);
    stmt($db,'DELETE FROM scheduled_rooms WHERE expires<=?',[$now]);
    // Retain creation metadata for pending meetings; otherwise purge after 30 days.
    stmt($db,'DELETE FROM schedule_creation_audit WHERE created<=? AND NOT EXISTS (SELECT 1 FROM scheduled_creation_refs r WHERE r.event=schedule_creation_audit.id)',[$now-30*86400]);
    $db->exec('DELETE FROM scheduled_access WHERE invite NOT IN (SELECT invite FROM scheduled_rooms UNION SELECT invite FROM rooms)');
    $db->exec('DELETE FROM scheduled_manual WHERE invite NOT IN (SELECT invite FROM scheduled_rooms UNION SELECT invite FROM rooms)');
    stmt($db,'DELETE FROM attempts WHERE until<=?',[$now]);
    stmt($db,'DELETE FROM organizer_recovery WHERE expires<=?',[$now]);
    // A deliberate change to the private config restores administrator control.
    $organizerEmail=strtolower(trim((string)($config['organizer_identifier']??'')));
    $configKey=digest($organizerEmail."\n".$config['password_hash']);
    stmt($db,'DELETE FROM organizer_recovery WHERE config_key<>?',[$configKey]);
    stmt($db,'DELETE FROM organizer_password WHERE config_key<>?',[$configKey]);
    $effectiveHash=row($db,'SELECT hash FROM organizer_password WHERE config_key=?',[$configKey])['hash']??$config['password_hash'];
    $pairKey=digest($configKey."\n".$effectiveHash);
    stmt($db,'DELETE FROM organizer_pair_codes WHERE expires<=? OR config_key<>?',[$now,$pairKey]);
    stmt($db,'DELETE FROM organizer_devices WHERE config_key<>?',[$pairKey]);
    stmt($db,'DELETE FROM organizer_management WHERE expires<=? OR config_key<>?',[$now,$pairKey]);
    stmt($db,'DELETE FROM ended_sessions WHERE expires<=?',[$now]);
    // Expiration must survive an invalid/expired poll or join that rolls back the action.
    $db->exec('COMMIT'); $tx=false;
    $db->exec('BEGIN IMMEDIATE'); $tx=true;
    if ($action==='requestRecovery') {
        $email=strtolower(trim(field($a,'email',254)));
        $result=['ok'=>true];
        // Generic response for all inputs; only the configured mailbox can receive a link.
        if(filter_var($organizerEmail,FILTER_VALIDATE_EMAIL)&&hash_equals($organizerEmail,$email)){
            $bucket=hash_hmac('sha256','organizer-recovery:'.$organizerEmail,$config['rate_secret']);
            $lim=row($db,'SELECT n FROM attempts WHERE bucket=?',[$bucket]);
            if(!$lim||(int)$lim['n']<3){
                stmt($db,'INSERT INTO attempts(bucket,until,n) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET n=n+1',[$bucket,$now+1800]);
                $recoveryToken=secret();
                stmt($db,'INSERT INTO organizer_recovery VALUES(?,?,?)',[digest($recoveryToken),$configKey,$now+1800]);
            }
        }
    } elseif ($action==='resetPassword') {
        $token=keyfield($a,'resetToken');$password=field($a,'password',72);
        if(strlen($password)<12||!preg_match('//u',$password)||str_contains($password,"\0"))reject(400,'Choisissez au moins 12 caractères (72 octets maximum).');
        if(!row($db,'SELECT token FROM organizer_recovery WHERE token=? AND config_key=? AND expires>?',[digest($token),$configKey,$now]))reject(400,'Lien de récupération invalide ou expiré.');
        stmt($db,'INSERT INTO organizer_password(config_key,hash) VALUES(?,?) ON CONFLICT(config_key) DO UPDATE SET hash=excluded.hash',[$configKey,password_hash($password,PASSWORD_DEFAULT)]);
        stmt($db,'DELETE FROM organizer_recovery WHERE config_key=?',[$configKey]);
        // Password recovery revokes every outstanding device authorization and pairing code.
        $db->exec('DELETE FROM organizer_pair_codes; DELETE FROM organizer_devices; DELETE FROM organizer_management');
        // Reset the normal login throttle only for the browser that completed recovery.
        $bucket=hash_hmac('sha256',$_SERVER['REMOTE_ADDR']??'unknown',$config['rate_secret']);
        stmt($db,'DELETE FROM attempts WHERE bucket=?',[$bucket]);
        $result=['ok'=>true];
    } elseif ($action==='pairRedeem') {
        // Dedicated throttle; commit the attempt before verifying the one-time code.
        $bucket=hash_hmac('sha256','pair-redeem:'.($_SERVER['REMOTE_ADDR']??'unknown'),$config['rate_secret']);
        $lim=row($db,'SELECT n FROM attempts WHERE bucket=?',[$bucket]);
        if($lim&&(int)$lim['n']>=8)reject(429,'Trop de tentatives. Réessayez dans quelques minutes.');
        stmt($db,'INSERT INTO attempts(bucket,until,n) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET n=n+1',[$bucket,$now+600]);
        $db->exec('COMMIT');$tx=false;
        $code=strtoupper(str_replace(['-',' '],'',trim(field($a,'code',40))));
        $label=trim(field($a,'label',80));
        if(!preg_match('/^[A-F0-9]{16}$/D',$code))reject(403,'Code de synchronisation invalide ou expiré.');
        if($label===''||!preg_match('//u',$label)||preg_match('/[\x00-\x1f\x7f]/',$label))reject(400,'Nom de l’appareil invalide.');
        $db->exec('BEGIN IMMEDIATE');$tx=true;
        $effectiveHash=row($db,'SELECT hash FROM organizer_password WHERE config_key=?',[$configKey])['hash']??$config['password_hash'];
        $pairKey=digest($configKey."\n".$effectiveHash);
        if(!row($db,'SELECT hash FROM organizer_pair_codes WHERE hash=? AND config_key=? AND expires>?',[digest($code),$pairKey,$now]))reject(403,'Code de synchronisation invalide ou expiré.');
        if((int)row($db,'SELECT COUNT(*) AS n FROM organizer_devices WHERE config_key=?',[$pairKey])['n']>=20)reject(409,'Limite de 20 appareils associés. Révoquez un appareil sur le site.');
        $deviceToken=secret();$deviceId=bin2hex(random_bytes(16));
        stmt($db,'INSERT INTO organizer_devices(id,hash,config_key,label,created) VALUES(?,?,?,?,?)',[$deviceId,digest($deviceToken),$pairKey,$label,$now]);
        stmt($db,'DELETE FROM organizer_pair_codes WHERE hash=?',[digest($code)]);
        $result=['deviceToken'=>$deviceToken,'deviceId'=>$deviceId];
    } elseif (in_array($action,['pairCreate','pairList','pairRevoke','organizerLogout'],true)) {
        $effectiveHash=row($db,'SELECT hash FROM organizer_password WHERE config_key=?',[$configKey])['hash']??$config['password_hash'];
        $pairKey=digest($configKey."\n".$effectiveHash);
        $auth=$_SERVER['HTTP_AUTHORIZATION']??$_SERVER['REDIRECT_HTTP_AUTHORIZATION']??'';
        if(!preg_match('/^Bearer ([a-f0-9]{64})$/D',$auth,$m)||!row($db,'SELECT hash FROM organizer_management WHERE hash=? AND config_key=? AND expires>?',[digest($m[1]),$pairKey,$now]))reject(401,'Session de gestion expirée ou absente. Connectez-vous.');
        $managementHash=digest($m[1]);
        if($action==='organizerLogout'){
            stmt($db,'DELETE FROM organizer_management WHERE hash=?',[$managementHash]);
            $result=['ok'=>true];
        }else{
            // Cap management requests separately from password and pairing-code attempts.
            $bucket=hash_hmac('sha256','management:'.$managementHash,$config['rate_secret']);
            $lim=row($db,'SELECT n FROM attempts WHERE bucket=?',[$bucket]);
            if($lim&&(int)$lim['n']>=40)reject(429,'Trop de demandes. Réessayez dans quelques minutes.');
            stmt($db,'INSERT INTO attempts(bucket,until,n) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET n=n+1',[$bucket,$now+600]);
        if($action==='pairCreate'){
            if((int)row($db,'SELECT COUNT(*) AS n FROM organizer_devices WHERE config_key=?',[$pairKey])['n']>=20)reject(409,'Limite de 20 appareils associés. Révoquez un appareil.');
            // One active pairing code per organizer, 64 bits of entropy, 10 minutes, single use.
            $code=strtoupper(bin2hex(random_bytes(8)));
            stmt($db,'DELETE FROM organizer_pair_codes WHERE config_key=?',[$pairKey]);
            stmt($db,'INSERT INTO organizer_pair_codes(hash,config_key,expires) VALUES(?,?,?)',[digest($code),$pairKey,$now+600]);
            $result=['code'=>implode('-',str_split($code,4)),'expires'=>$now+600];
        }elseif($action==='pairList'){
            $devices=stmt($db,'SELECT id,label,created FROM organizer_devices WHERE config_key=? ORDER BY created DESC,id',[$pairKey])->fetchAll(PDO::FETCH_ASSOC);
            $result=['devices'=>$devices];
        }elseif($action==='pairRevoke'){
            $deviceId=keyfield($a,'deviceId',32);
            stmt($db,'DELETE FROM organizer_devices WHERE id=? AND config_key=?',[$deviceId,$pairKey]);
            $result=['ok'=>true];
        }
        }
    } elseif (in_array($action,['plannedList','plannedStart'],true)) {
        // An Android device may organize meetings, but cannot manage other devices.
        $deviceToken=field($a,'deviceToken',64);
        if($deviceToken!==''){
            if(!preg_match('/^[a-f0-9]{64}$/D',$deviceToken)||!row($db,'SELECT id FROM organizer_devices WHERE hash=? AND config_key=?',[digest($deviceToken),$pairKey]))reject(403,'Autorisation de l’appareil invalide ou révoquée. Associez-le à nouveau.');
        }else{
            $auth=$_SERVER['HTTP_AUTHORIZATION']??$_SERVER['REDIRECT_HTTP_AUTHORIZATION']??'';
            if(!preg_match('/^Bearer ([a-f0-9]{64})$/D',$auth,$m)||!row($db,'SELECT hash FROM organizer_management WHERE hash=? AND config_key=? AND expires>?',[digest($m[1]),$pairKey,$now]))reject(401,'Session de gestion expirée ou absente. Connectez-vous.');
        }
        if($action==='plannedList'){
            $items=stmt($db,'SELECT s.invite AS id,s.title,s.starts,s.expires,a.created,a.source FROM scheduled_rooms s LEFT JOIN scheduled_creation_refs r ON r.invite=s.invite LEFT JOIN schedule_creation_audit a ON a.id=r.event ORDER BY s.starts,id')->fetchAll(PDO::FETCH_ASSOC);
            $result=['meetings'=>array_map(static fn($r)=>['id'=>$r['id'],'title'=>$r['title'],'starts'=>(int)$r['starts'],'expires'=>(int)$r['expires'],'canStart'=>$now>=(int)$r['starts']-900,'created'=>$r['created']===null?null:(int)$r['created'],'source'=>$r['source']],$items),'serverTime'=>$now];
        }else{
            $id=keyfield($a,'meetingId');$name=namefield($a);
            $planned=row($db,'SELECT * FROM scheduled_rooms WHERE invite=?',[$id]);
            if(!$planned)reject(404,'Réunion introuvable, expirée ou déjà ouverte.');
            if($now<(int)$planned['starts']-900)reject(409,'Vous pourrez ouvrir le salon 15 minutes avant la réunion.');
            if((int)$db->query('SELECT COUNT(*) FROM rooms')->fetchColumn()>=100)reject(503,'Capacité de salons atteinte.');
            $room=bin2hex(random_bytes(16));$expires=$now+14400;
            // The existing invite is stored as a hash. Preserve that hash so every
            // previously sent link and individual access code still resolves.
            // Issue a second, random link for the organizer to use during the room.
            $invite=secret();
            stmt($db,'INSERT INTO rooms(id,invite,expires) VALUES(?,?,?)',[$room,$id,$expires]);
            stmt($db,'INSERT INTO room_invite_aliases(invite,room) VALUES(?,?)',[digest($invite),$room]);
            if($planned['recording'])stmt($db,'INSERT INTO recording_rooms VALUES(?)',[$room]);
            stmt($db,'DELETE FROM scheduled_rooms WHERE invite=?',[$id]);
            $result=addPeer($db,$room,$name,1,$now)+['invite'=>$invite,'expires'=>$expires,'iceServers'=>$config['ice_servers']??[]];
        }
    } elseif (in_array($action,['create','schedule','organizerLogin'],true)) {

        // Count all organizer attempts; commit before verification so rejected guesses count.
        $bucket=hash_hmac('sha256',$_SERVER['REMOTE_ADDR']??'unknown',$config['rate_secret']);
        $lim=row($db,'SELECT n FROM attempts WHERE bucket=?',[$bucket]);
        if ($lim && (int)$lim['n']>=8) reject(429,'Trop de tentatives. Réessayez dans quelques minutes.');
        stmt($db,'INSERT INTO attempts(bucket,until,n) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET n=n+1',[$bucket,$now+600]);
        $db->exec('COMMIT'); $tx=false;
        $db->exec('BEGIN IMMEDIATE'); $tx=true;
        $effectiveHash=row($db,'SELECT hash FROM organizer_password WHERE config_key=?',[$configKey])['hash']??$config['password_hash'];
        $pairKey=digest($configKey."\n".$effectiveHash);
        $deviceToken=field($a,'deviceToken',64);
        if(in_array($action,['create','schedule'],true)&&$deviceToken!==''){
            if(!preg_match('/^[a-f0-9]{64}$/D',$deviceToken)||!row($db,'SELECT id FROM organizer_devices WHERE hash=? AND config_key=?',[digest($deviceToken),$pairKey]))reject(403,'Autorisation de l’appareil invalide ou révoquée. Associez-le à nouveau.');
        }else{
            $password=field($a,'password',256);
            $identifier=trim(field($a,'identifier',254));
            if (!empty($config['organizer_identifier']) && !hash_equals(strtolower((string)$config['organizer_identifier']),strtolower($identifier))) reject(403,'Identifiant ou code organisateur incorrect.');
            if (!password_verify($password,$effectiveHash)) reject(403,'Code organisateur incorrect.');
        }
        if($action==='organizerLogin'){
            // Only the real organizer password can open a management session.
            if((int)row($db,'SELECT COUNT(*) AS n FROM organizer_management WHERE config_key=?',[$pairKey])['n']>=20)reject(409,'Trop de sessions ouvertes. Réessayez plus tard.');
            $managementToken=secret();
            stmt($db,'INSERT INTO organizer_management(hash,config_key,expires) VALUES(?,?,?)',[digest($managementToken),$pairKey,$now+1800]);
            $result=['managementToken'=>$managementToken,'expiresIn'=>1800];
        }else{
        $name=namefield($a);
        if ((int)$db->query('SELECT COUNT(*) FROM rooms')->fetchColumn()>=100) reject(503,'Capacité de salons atteinte.');
        $recording=$a['recording']??false;
        if (!is_bool($recording)) reject(400,'Autorisation invalide.');
        if ($action==='schedule') {
            $starts=$a['starts']??null; $title=trim(field($a,'title',160));
            if (!is_int($starts)||$starts<=$now||$starts>$now+366*86400||$title===''||preg_match('/[\x00-\x1f\x7f]/',$title)) reject(400,'Date ou titre invalide.');
            if ((int)$db->query('SELECT COUNT(*) FROM scheduled_rooms')->fetchColumn()>=1000) reject(503,'Capacité de programmation atteinte.');
            $invite=secret(); $hostKey=secret();
            stmt($db,'INSERT INTO scheduled_rooms VALUES(?,?,?,?,?,?)',[digest($invite),digest($hostKey),$starts,$starts+86400,(int)$recording,$title]);
            $emails=$a['participants']??[];
            if (!is_array($emails)||!array_is_list($emails)||count($emails)>$capacity-1) reject(400,'Nombre de participants supérieur à la capacité du salon.');
            $invitations=[]; $seen=[];
            foreach($emails as $email){
                if (!is_string($email)||strlen($email)>254||!filter_var($email,FILTER_VALIDATE_EMAIL)||preg_match('/[\r\n]/',$email)) reject(400,'Adresse e-mail invalide.');
                $email=trim($email); $normalized=strtolower($email);
                if(isset($seen[$normalized])) reject(400,'Adresse e-mail en double.');
                $seen[$normalized]=true;
                $code=bin2hex(random_bytes(16));
                stmt($db,'INSERT INTO scheduled_access(invite,code) VALUES(?,?)',[digest($invite),digest($code)]);
                stmt($db,'INSERT INTO scheduled_recipients(invite,email,code) VALUES(?,?,?)',[digest($invite),$email,digest($code)]);
                $invitations[]=['email'=>$email,'sent'=>false];
            }
            // Auditable origin, not an HTTP request log: no IP, raw user agent,
            // organizer credentials, device token/ID, invite, email or plain title.
            // Paired Android is authenticated by its device token; legacy WebView
            // detection is only a client hint, never used for authorization.
            $ua=$_SERVER['HTTP_USER_AGENT']??'';
            $source=$deviceToken!==''?'android-paired':(stripos($ua,'Android')!==false&&preg_match('/;\s*wv(?:[;) ]|$)/i',$ua)?'android-webview':'web-password');
            $fingerprint=hash_hmac('sha256','schedule-audit-v1:'.$title."\n".$starts,$config['rate_secret']);
            stmt($db,'INSERT INTO schedule_creation_audit(created,starts,source,fingerprint) VALUES(?,?,?,?)',[$now,$starts,$source,$fingerprint]);
            $event=(int)$db->lastInsertId();
            stmt($db,'INSERT INTO scheduled_creation_refs(invite,event) VALUES(?,?)',[digest($invite),$event]);
            $result=['invite'=>$invite,'hostKey'=>$hostKey,'starts'=>$starts,'title'=>$title,'invitations'=>$invitations];
        } else {
        $room=bin2hex(random_bytes(16)); $invite=secret(); $expires=$now+14400;
        stmt($db,'INSERT INTO rooms(id,invite,expires) VALUES(?,?,?)',[$room,digest($invite),$expires]);
        if ($recording) stmt($db,'INSERT INTO recording_rooms VALUES(?)',[$room]);
        $result=addPeer($db,$room,$name,1,$now)+['invite'=>$invite,'expires'=>$expires,'iceServers'=>$config['ice_servers']??[]];
        }
        }
    } elseif (in_array($action,['inviteList','notify','manualLink'],true)) {
        $invite=keyfield($a,'invite');$hostKey=keyfield($a,'hostKey');$hash=digest($invite);
        $planned=row($db,'SELECT * FROM scheduled_rooms WHERE invite=? AND host_key=?',[$hash,digest($hostKey)]);
        if(!$planned) reject(404,'Invitation organisateur invalide ou réunion déjà ouverte.');
        $recipients=stmt($db,'SELECT email,sent FROM scheduled_recipients WHERE invite=? ORDER BY email',[$hash])->fetchAll(PDO::FETCH_ASSOC);
        $result=['invitations'=>array_map(static fn($r)=>['email'=>$r['email'],'sent'=>(int)$r['sent']===1],$recipients)];
        if($action==='manualLink'){
            $email=field($a,'email',254);
            $recipient=row($db,'SELECT code FROM scheduled_recipients WHERE invite=? AND email=?',[$hash,$email]);
            if(!$recipient)reject(404,'Destinataire inconnu.');
            // Stable opaque link credential distinct from the participant's typed code.
            $manual=hash_hmac('sha256','manual:'.$hash.':'.$email,$config['rate_secret']);
            stmt($db,'INSERT INTO scheduled_manual(invite,token,code) VALUES(?,?,?) ON CONFLICT(invite,token) DO UPDATE SET code=excluded.code',[$hash,digest($manual),$recipient['code']]);
            $result=['access'=>$manual];
        }
        if($action==='notify'){
            $selection=$a['recipients']??null;$message=trim(field($a,'message',4000));$subject=trim(field($a,'subject',160));
            if(!is_array($selection)||!array_is_list($selection)||!$selection||count($selection)>$capacity-1) reject(400,'Sélectionnez les destinataires.');
            if($subject===''||!preg_match('//u',$subject)||preg_match('/[\x00-\x1f\x7f]/',$subject)||!preg_match('//u',$message)) reject(400,'Texte du courriel invalide.');
            $pendingMail=[];
            foreach($selection as $email){
                if(!is_string($email)||isset($pendingMail[$email])) reject(400,'Destinataire invalide.');
                $recipient=row($db,'SELECT * FROM scheduled_recipients WHERE invite=? AND email=?',[$hash,$email]);
                if(!$recipient||((int)$recipient['sent']===1||(int)$recipient['sent']>$now-120)) reject(409,'Destinataire déjà notifié ou indisponible.');
                $code=bin2hex(random_bytes(16));
                stmt($db,'UPDATE scheduled_access SET code=? WHERE invite=? AND code=?',[digest($code),$hash,$recipient['code']]);
                stmt($db,'UPDATE scheduled_manual SET code=? WHERE invite=? AND code=?',[digest($code),$hash,$recipient['code']]);
                stmt($db,'UPDATE scheduled_recipients SET code=?,sent=? WHERE invite=? AND email=?',[digest($code),$now,$hash,$email]);
                $pendingMail[$email]=$code;
            }
        }
    } elseif ($action==='lobby') {
        $invite=keyfield($a,'invite'); $hash=digest($invite);
        $planned=row($db,'SELECT starts,title FROM scheduled_rooms WHERE invite=?',[$hash]);
        $active=row($db,'SELECT id,invite FROM rooms WHERE invite=? OR id=(SELECT room FROM room_invite_aliases WHERE invite=?)',[$hash,$hash]);
        if($active)$hash=$active['invite'];
        if(!$planned&&!$active) reject(404,'Invitation invalide ou expirée.');
        $result=['state'=>$planned?'waiting':'open','starts'=>$planned?(int)$planned['starts']:null,'title'=>$planned?$planned['title']:null,'requiresCode'=>(bool)row($db,'SELECT code FROM scheduled_access WHERE invite=?',[$hash])];
    } elseif ($action==='start') {
        $invite=keyfield($a,'invite'); $hostKey=keyfield($a,'hostKey'); $name=namefield($a);
        $planned=row($db,'SELECT * FROM scheduled_rooms WHERE invite=? AND host_key=?',[digest($invite),digest($hostKey)]);
        if (!$planned) reject(404,'Invitation organisateur invalide ou déjà utilisée.');
        if ($now<(int)$planned['starts']-900) reject(409,'Vous pourrez ouvrir le salon 15 minutes avant la réunion.');
        if ((int)$db->query('SELECT COUNT(*) FROM rooms')->fetchColumn()>=100) reject(503,'Capacité de salons atteinte.');
        $room=bin2hex(random_bytes(16)); $expires=$now+14400;
        stmt($db,'INSERT INTO rooms VALUES(?,?,?)',[$room,digest($invite),$expires]);
        if ($planned['recording']) stmt($db,'INSERT INTO recording_rooms VALUES(?)',[$room]);
        stmt($db,'DELETE FROM scheduled_rooms WHERE invite=?',[digest($invite)]);
        $result=addPeer($db,$room,$name,1,$now)+['invite'=>$invite,'expires'=>$expires];
    } elseif ($action==='join') {
        $invite=keyfield($a,'invite'); $name=namefield($a);
        $hash=digest($invite);
        $r=row($db,'SELECT id,invite,expires FROM rooms WHERE (invite=? OR id=(SELECT room FROM room_invite_aliases WHERE invite=?)) AND expires>?',[$hash,$hash,$now]);
        if (!$r) {
            $planned=row($db,'SELECT starts FROM scheduled_rooms WHERE invite=?',[$hash]);
            if ($planned) reject(409,'Réunion prévue le '.gmdate('d/m/Y à H:i',(int)$planned['starts']).' UTC. Attendez l’ouverture par l’organisateur.');
            reject(404,'Invitation invalide ou expirée.');
        }
        $hash=$r['invite'];
        // Bound to the old authenticated peer in this room, never to a user-supplied ID.
        $previous=field($a,'previous',64);
        $old=false;
        if (preg_match('/^[a-f0-9]{64}$/D',$previous)) {
            $old=row($db,'SELECT id,host FROM peers WHERE room=? AND auth=?',[$r['id'],digest($previous)]);
        }
        $access=false;
        if (row($db,'SELECT code FROM scheduled_access WHERE invite=?',[$hash]) && !($old&&(int)$old['host'])) {
            if($old) $access=row($db,'SELECT * FROM scheduled_access WHERE invite=? AND peer=?',[$hash,$old['id']]);
            if(!$access){
                $manual=field($a,'access',64);
                if(preg_match('/^[a-f0-9]{64}$/D',$manual)){
                    $access=row($db,'SELECT a.* FROM scheduled_manual m JOIN scheduled_access a ON a.invite=m.invite AND a.code=m.code WHERE m.invite=? AND m.token=?',[$hash,digest($manual)]);
                    if(!$access)reject(403,'Lien individuel invalide.');
                    if($access['peer']!==null)reject(409,'Ce lien est déjà utilisé par un participant connecté.');
                }
            }
            if(!$access) {
                $code=strtolower(trim(field($a,'code',64)));
                if(!preg_match('/^[a-f0-9]{32}$/D',$code)) reject(403,'Code individuel requis.');
                $access=row($db,'SELECT * FROM scheduled_access WHERE invite=? AND code=?',[$hash,digest($code)]);
                if(!$access) reject(403,'Code individuel invalide.');
                if($access['peer']!==null) reject(409,'Ce code est déjà utilisé par un participant connecté.');
            }
        }
        if ($old) stmt($db,'DELETE FROM peers WHERE id=?',[$old['id']]);
        if (!$old && row($db,'SELECT room FROM locked_rooms WHERE room=?',[$r['id']]))
            reject(409,'L’organisateur a verrouillé les entrées.');
        if ((int)stmt($db,'SELECT COUNT(*) FROM peers WHERE room=?',[$r['id']])->fetchColumn()>=$capacity) reject(409,'Salon complet ('.$capacity.' personnes).');
        $result=addPeer($db,$r['id'],$name,$old?(int)$old['host']:0,$now)+['invite'=>$invite,'expires'=>(int)$r['expires'],'iceServers'=>$config['ice_servers']??[]];
        if($access) stmt($db,'UPDATE scheduled_access SET peer=? WHERE invite=? AND code=?',[$result['peer'],$hash,$access['code']]);
    } else {
        $p=authenticate($db,$now);
        $id=$p['id']; $room=$p['room'];
        stmt($db,'UPDATE peers SET seen=? WHERE id=?',[$now,$id]);
        if ($action==='poll') {
            $ack=$a['ack']??0;
            if (!is_int($ack) || $ack<0) reject(400,'Curseur invalide.');
            stmt($db,'DELETE FROM signals WHERE dst=? AND id<=?',[$id,$ack]);
            $peers=stmt($db,'SELECT id,name,host FROM peers WHERE room=? ORDER BY id',[$room])->fetchAll(PDO::FETCH_ASSOC);
            $signals=stmt($db,'SELECT id,src,kind,payload FROM signals WHERE dst=? ORDER BY id LIMIT 100',[$id])->fetchAll(PDO::FETCH_ASSOC);
            foreach ($signals as &$s) { $s['id']=(int)$s['id']; $s['payload']=json_decode($s['payload'],true,16,JSON_THROW_ON_ERROR); }
            unset($s);
            $result=['peers'=>$peers,'signals'=>$signals,'hands'=>handQueue($db,$room),'expires'=>(int)$p['expires']];
        } elseif ($action==='record') {
            $active=$a['active']??null;
            if (!is_bool($active)) reject(400,'État invalide.');
            if ($active && !row($db,'SELECT room FROM recording_rooms WHERE room=?',[$room])) reject(403,'Enregistrement non autorisé.');
            if ($active) stmt($db,'INSERT OR IGNORE INTO recorders VALUES(?)',[$id]);
            else stmt($db,'DELETE FROM recorders WHERE peer=?',[$id]);
            $result=['ok'=>true];
        } elseif ($action==='hand') {
            $raised=$a['raised']??null;
            if (!is_bool($raised)) reject(400,'État de la main invalide.');
            // Only the authenticated participant may change their own hand.
            // Repeated raises are idempotent and do not change the existing position.
            if ($raised) stmt($db,'INSERT OR IGNORE INTO hand_queue(peer) VALUES(?)',[$id]);
            else stmt($db,'DELETE FROM hand_queue WHERE peer=?',[$id]);
            $result=['hands'=>handQueue($db,$room)];
        } elseif ($action==='signal') {
            $dst=keyfield($a,'to',32); $kind=field($a,'kind',12); $payload=$a['payload']??null;
            if ($dst===$id || !row($db,'SELECT id FROM peers WHERE id=? AND room=?',[$dst,$room])) reject(404,'Participant absent.');
            if (!is_array($payload) || !in_array($kind,['offer','answer','ice','restart'],true)) reject(400,'Signal invalide.');
            if ($kind==='offer' || $kind==='answer') {
                if (($payload['type']??null)!==$kind || !is_string($payload['sdp']??null) || strlen($payload['sdp'])>60000) reject(400,'Description invalide.');
                $offerUfrag=$payload['offerUfrag']??null;
                $payload=['type'=>$kind,'sdp'=>$payload['sdp']];
                if ($kind==='answer' && is_string($offerUfrag) && preg_match('~^[a-zA-Z0-9+/]{4,256}$~D',$offerUfrag))
                    $payload['offerUfrag']=$offerUfrag;
            } elseif ($kind==='restart') {
                // Only the peer that does not make offers may request a new offer.
                if (strcmp($id,$dst)<=0) reject(400,'Demande de reprise invalide.');
                $payload=[];
            } else {
                if (!is_string($payload['candidate']??null) || strlen($payload['candidate'])>4096) reject(400,'Candidat invalide.');
                $payload=array_intersect_key($payload,array_flip(['candidate','sdpMid','sdpMLineIndex','usernameFragment']));
            }
            if ((int)stmt($db,'SELECT COUNT(*) FROM signals WHERE src=? AND dst=?',[$id,$dst])->fetchColumn()>=160) reject(429,'Trop de signaux en attente.');
            stmt($db,'INSERT INTO signals(src,dst,kind,payload,created) VALUES(?,?,?,?,?)',[$id,$dst,$kind,json_encode($payload,JSON_THROW_ON_ERROR),$now]);
            $result=['ok'=>true];
        } elseif ($action==='lock') {
            if (!(int)$p['host']) reject(403,'Action réservée à l’organisateur.');
            $locked=$a['locked']??null;
            if (!is_bool($locked)) reject(400,'État de verrouillage invalide.');
            if ($locked) stmt($db,'INSERT OR IGNORE INTO locked_rooms(room) VALUES(?)',[$room]);
            else stmt($db,'DELETE FROM locked_rooms WHERE room=?',[$room]);
            $result=['locked'=>$locked];
        } elseif ($action==='leave') {
            if ((int)$p['host']) endRoom($db,$room,$now);
            else stmt($db,'DELETE FROM peers WHERE id=?',[$id]);
            $result=['ok'=>true];
        } elseif ($action==='close') {
            if (!(int)$p['host']) reject(403,'Action réservée à l’organisateur.');
            endRoom($db,$room,$now); $result=['ok'=>true];
        } else reject(400,'Action inconnue.');
    }
    if (in_array($action,['create','start','plannedStart','join','poll'],true)) {
        $roomId=$result['room']??$room;
        $result['recording']=(bool)row($db,'SELECT room FROM recording_rooms WHERE room=?',[$roomId]);
        $result['recorders']=stmt($db,'SELECT p.name FROM recorders r JOIN peers p ON p.id=r.peer WHERE p.room=? ORDER BY p.id',[$roomId])->fetchAll(PDO::FETCH_COLUMN);
        $result['locked']=(bool)row($db,'SELECT room FROM locked_rooms WHERE room=?',[$roomId]);
    }
    $db->exec('COMMIT'); $tx=false;
    // Only the configured organizer receives this one-time link; never return it via JSON.
    if($action==='requestRecovery'&&isset($recoveryToken)){
        $origin=rtrim((string)($config['origin']??''),'/');
        $sender=$config['invitation_from']??$organizerEmail;
        if(filter_var($sender,FILTER_VALIDATE_EMAIL)&&function_exists('mail')){
            $subject='=?UTF-8?B?'.base64_encode('Dendrila Visio — récupération organisateur').'?=';
            $body="Identifiant organisateur : ".$organizerEmail."\n\nPour choisir un nouveau code, ouvrez ce lien valable 30 minutes :\n".$origin."/#reset=".$recoveryToken."\n\nSi vous n’avez pas demandé cette récupération, ignorez ce message.";
            try{@mail($organizerEmail,$subject,$body,['From'=>$sender,'Content-Type'=>'text/plain; charset=UTF-8']);}catch(Throwable $e){}
        }
    }
    // Notification is an explicit organizer action. Codes never leave the server
    // except in the corresponding recipient's email; even the organizer sees only status.
    if($action==='notify'){
        $origin=rtrim((string)($config['origin']??''),'/');
        $sender=$config['invitation_from']??('visio@'.parse_url($origin,PHP_URL_HOST));
        $validSender=is_string($sender)&&filter_var($sender,FILTER_VALIDATE_EMAIL)&&!preg_match('/[\r\n]/',$sender);
        $link=$origin.'/#join='.$invite;
        $mailSubject='=?UTF-8?B?'.base64_encode($subject).'?=';
        $when=gmdate('d/m/Y à H:i',(int)$planned['starts']).' UTC';
        foreach($pendingMail as $email=>$code){
            $body=($message!==''?$message."\n\n":'')."Réunion : ".$planned['title']."\nDate : ".$when."\nLien : ".$link."\nVotre code individuel : ".$code."\n\nOuvrez le lien pour tester votre caméra et votre audio et ajouter la réunion à votre agenda (.ics). Conservez votre code privé.\n";
            $sent=false;
            if($validSender&&($config['send_invitation_mail']??true)===true&&function_exists('mail')){
                try{$sent=@mail($email,$mailSubject,$body,['From'=>$sender,'Content-Type'=>'text/plain; charset=UTF-8']);}catch(Throwable $e){}
            }
            stmt($db,'UPDATE scheduled_recipients SET sent=? WHERE invite=? AND email=? AND code=?',[$sent?1:0,$hash,$email,digest($code)]);
        }
        $result=['invitations'=>array_map(static fn($r)=>['email'=>$r['email'],'sent'=>(int)$r['sent']===1],stmt($db,'SELECT email,sent FROM scheduled_recipients WHERE invite=? ORDER BY email',[$hash])->fetchAll(PDO::FETCH_ASSOC))];
    }
    if (in_array($action,['create','start','join'],true)) $result=array_replace($result,entryIceServers($config,$configReal));
    if (in_array($action,['create','start','join','poll'],true)) $result['maxParticipants']=$capacity;
    respond(200,$result);
} catch (ApiError $e) {
    if ($tx && $db) $db->exec('ROLLBACK');
    respond($e->status,['error'=>$e->getMessage()]);
} catch (Throwable $e) {
    if ($tx && $db) { try {$db->exec('ROLLBACK');} catch (Throwable) {} }
    // No SDP, authorization tokens, passwords or database paths in response/logs.
    error_log('Dendrila Visio: backend failure ('.get_class($e).')');
    respond(503,['error'=>'Service momentanément indisponible.']);
}
