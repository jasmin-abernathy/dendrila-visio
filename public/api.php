<?php
declare(strict_types=1);
// Dendrila Visio 0.1.0-alpha.1 - API HTTP/JSON, no persistent worker.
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
function authenticate(PDO $db,int $now): array {
    $auth=$_SERVER['HTTP_AUTHORIZATION']??$_SERVER['REDIRECT_HTTP_AUTHORIZATION']??'';
    if (!preg_match('/^Bearer ([a-f0-9]{64})$/D',$auth,$m)) reject(401,'Session manquante.');
    $p=row($db,'SELECT p.*,r.expires FROM peers p JOIN rooms r ON r.id=p.room WHERE p.auth=? AND r.expires>?',[digest($m[1]),$now]);
    if (!$p) reject(401,'Session expirée ou salon fermé.');
    return $p;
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
    $mode=$config['mode']??'general';
    if (!in_array($mode,['general','resosoin-demo'],true)) reject(503,'Mode non autorisé.');
    $demo=$mode==='resosoin-demo';
    if ($demo) {
        $configuredOrigin=parse_url($config['origin']??'');
        $demoHost=$configuredOrigin['host']??'';
        $loopback=($configuredOrigin['scheme']??'')==='http' && in_array($demoHost,['localhost','127.0.0.1'],true);
        if ((!$loopback && (($configuredOrigin['scheme']??'')!=='https' || !str_starts_with($demoHost,'visio-demo.'))) ||
            basename($config['database'])!=='resosoin-demo.sqlite') reject(503,'Instance de démonstration isolée requise.');
        // Demo may never use the live health or advarP database; aliases only, no patient records.
    }
    if ($action==='profile') respond(200,['mode'=>$mode,'maxParticipants'=>$demo?2:4]);

    umask(0077);
    $db=new PDO('sqlite:'.$config['database'],null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    $db->exec("CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,invite TEXT UNIQUE NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS peers(id TEXT PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,auth TEXT UNIQUE NOT NULL,name TEXT NOT NULL,host INTEGER NOT NULL,seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS peers_room ON peers(room);
CREATE TABLE IF NOT EXISTS signals(id INTEGER PRIMARY KEY AUTOINCREMENT,src TEXT NOT NULL REFERENCES peers(id) ON DELETE CASCADE,dst TEXT NOT NULL REFERENCES peers(id) ON DELETE CASCADE,kind TEXT NOT NULL,payload TEXT NOT NULL,created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS signals_dst ON signals(dst,id);
CREATE TABLE IF NOT EXISTS attempts(bucket TEXT PRIMARY KEY,until INTEGER NOT NULL,n INTEGER NOT NULL);");
    if ($demo) {
        $db->exec("PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS demo_tickets(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS demo_waiting(peer TEXT PRIMARY KEY REFERENCES peers(id) ON DELETE CASCADE);");
    }
    $now=time();
    $db->exec('BEGIN IMMEDIATE'); $tx=true;
    stmt($db,'DELETE FROM rooms WHERE expires<=?',[$now]);
    stmt($db,'DELETE FROM peers WHERE seen<?',[$now-120]);
    stmt($db,'DELETE FROM signals WHERE created<?',[$now-180]);
    stmt($db,'DELETE FROM attempts WHERE until<=?',[$now]);
    if ($demo) {
        stmt($db,'DELETE FROM demo_tickets WHERE expires<=?',[$now]);
        $db->exec('DELETE FROM rooms WHERE NOT EXISTS (SELECT 1 FROM peers WHERE room=rooms.id AND host=1)');
    }
    if ($demo) {
        $db->exec('COMMIT'); $tx=false;
        $db->exec('BEGIN IMMEDIATE'); $tx=true;
    }
    if ($action==='create') {
        // Count all creation attempts, committing before password verification.
        $bucket=hash_hmac('sha256',$_SERVER['REMOTE_ADDR']??'unknown',$config['rate_secret']);
        $lim=row($db,'SELECT n FROM attempts WHERE bucket=?',[$bucket]);
        if ($lim && (int)$lim['n']>=8) reject(429,'Trop de tentatives. Réessayez dans quelques minutes.');
        stmt($db,'INSERT INTO attempts(bucket,until,n) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET n=n+1',[$bucket,$now+600]);
        $db->exec('COMMIT'); $tx=false;
        $password=field($a,'password',256);
        if (!password_verify($password,$config['password_hash'])) reject(403,'Code organisateur incorrect.');
        if ($demo && ($a['demoAcknowledged']??false)!==true) reject(400,'Confirmez le mode fictif.');
        $name=$demo?'Praticien fictif':namefield($a);
        $db->exec('BEGIN IMMEDIATE'); $tx=true;
        if ((int)$db->query('SELECT COUNT(*) FROM rooms')->fetchColumn()>=100) reject(503,'Capacité de salons atteinte.');
        $room=bin2hex(random_bytes(16)); $invite=secret(); $expires=$now+($demo?1800:14400);
        stmt($db,'INSERT INTO rooms(id,invite,expires) VALUES(?,?,?)',[$room,digest($invite),$expires]);
        if ($demo) stmt($db,'INSERT INTO demo_tickets(room,expires) VALUES(?,?)',[$room,$now+600]);
        $result=addPeer($db,$room,$name,1,$now)+['invite'=>$invite,'expires'=>$expires,'iceServers'=>$config['ice_servers']??[],'demo'=>$demo,'waiting'=>false];
    } elseif ($action==='join') {
        $invite=keyfield($a,'invite');
        if ($demo && ($a['demoAcknowledged']??false)!==true) reject(400,'Confirmez le mode fictif.');
        $name=$demo?'Patient fictif':namefield($a);
        $r=row($db,'SELECT id,expires FROM rooms WHERE invite=? AND expires>?',[digest($invite),$now]);
        if (!$r) reject(404,'Invitation invalide ou expirée.');
        if ($demo) {
            if (!row($db,'SELECT room FROM demo_tickets WHERE room=? AND expires>?',[$r['id'],$now])) reject(404,'Invitation invalide ou expirée.');
            if ((int)stmt($db,'SELECT COUNT(*) FROM peers WHERE room=?',[$r['id']])->fetchColumn()>=2) reject(409,'Salle complète.');
            // Consume atomically. No invitation or peer identity is reusable to bypass admission.
            stmt($db,'DELETE FROM demo_tickets WHERE room=?',[$r['id']]);
            stmt($db,'UPDATE rooms SET invite=? WHERE id=?',[digest(secret()),$r['id']]);
            $result=addPeer($db,$r['id'],$name,0,$now)+['expires'=>(int)$r['expires'],'iceServers'=>[],'demo'=>true,'waiting'=>true];
            stmt($db,'INSERT INTO demo_waiting(peer) VALUES(?)',[$result['peer']]);
            $db->exec('COMMIT'); $tx=false;
            respond(200,$result);
        }
        // Bound to the old authenticated peer in this room, never to a user-supplied ID.
        $previous=field($a,'previous',64);
        $old=false;
        if (preg_match('/^[a-f0-9]{64}$/D',$previous)) {
            $old=row($db,'SELECT id,host FROM peers WHERE room=? AND auth=?',[$r['id'],digest($previous)]);
            if ($old) stmt($db,'DELETE FROM peers WHERE id=?',[$old['id']]);
        }
        if ((int)stmt($db,'SELECT COUNT(*) FROM peers WHERE room=?',[$r['id']])->fetchColumn()>=4) reject(409,'Salon complet (4 personnes).');
        $result=addPeer($db,$r['id'],$name,$old?(int)$old['host']:0,$now)+['invite'=>$invite,'expires'=>(int)$r['expires'],'iceServers'=>$config['ice_servers']??[]];
    } else {
        $p=authenticate($db,$now);
        $id=$p['id']; $room=$p['room'];
        stmt($db,'UPDATE peers SET seen=? WHERE id=?',[$now,$id]);
        $waiting=$demo && (bool)row($db,'SELECT peer FROM demo_waiting WHERE peer=?',[$id]);
        if ($waiting && !in_array($action,['poll','leave'],true)) reject(403,'Admission nécessaire.');
        if ($demo && $action==='invite') {
            if (!(int)$p['host']) reject(403,'Action réservée au praticien fictif.');
            if ((int)stmt($db,'SELECT COUNT(*) FROM peers WHERE room=?',[$room])->fetchColumn()>=2) reject(409,'Un invité est déjà présent.');
            $invite=secret();
            stmt($db,'UPDATE rooms SET invite=? WHERE id=?',[digest($invite),$room]);
            stmt($db,'INSERT INTO demo_tickets(room,expires) VALUES(?,?) ON CONFLICT(room) DO UPDATE SET expires=excluded.expires',[$room,min($now+600,(int)$p['expires'])]);
            $result=['invite'=>$invite];
        } elseif ($demo && in_array($action,['admit','reject'],true)) {
            if (!(int)$p['host']) reject(403,'Action réservée au praticien fictif.');
            $target=keyfield($a,'peer',32);
            if (!row($db,'SELECT p.id FROM peers p JOIN demo_waiting w ON w.peer=p.id WHERE p.id=? AND p.room=? AND p.host=0',[$target,$room])) reject(404,'Invité absent.');
            if ($action==='admit') stmt($db,'DELETE FROM demo_waiting WHERE peer=?',[$target]);
            else stmt($db,'DELETE FROM peers WHERE id=?',[$target]);
            $result=['ok'=>true];
        } elseif ($action==='poll') {
            $ack=$a['ack']??0;
            if (!is_int($ack) || $ack<0) reject(400,'Curseur invalide.');
            stmt($db,'DELETE FROM signals WHERE dst=? AND id<=?',[$id,$ack]);
            $peers=$waiting?[]:stmt($db,$demo?'SELECT id,name,host FROM peers WHERE room=? AND id NOT IN (SELECT peer FROM demo_waiting) ORDER BY id':'SELECT id,name,host FROM peers WHERE room=? ORDER BY id',[$room])->fetchAll(PDO::FETCH_ASSOC);
            $signals=$waiting?[]:stmt($db,'SELECT id,src,kind,payload FROM signals WHERE dst=? ORDER BY id LIMIT 100',[$id])->fetchAll(PDO::FETCH_ASSOC);
            foreach ($signals as &$s) { $s['id']=(int)$s['id']; $s['payload']=json_decode($s['payload'],true,16,JSON_THROW_ON_ERROR); }
            unset($s);
            $result=['peers'=>$peers,'signals'=>$signals,'expires'=>(int)$p['expires']];
            if ($demo) {
                $result['waiting']=$waiting;
                $result['iceServers']=$waiting?[]:($config['ice_servers']??[]);
                $result['pending']=(int)$p['host']?stmt($db,'SELECT p.id,p.name FROM peers p JOIN demo_waiting w ON w.peer=p.id WHERE p.room=?',[$room])->fetchAll(PDO::FETCH_ASSOC):[];
            }
        } elseif ($action==='signal') {
            $dst=keyfield($a,'to',32); $kind=field($a,'kind',12); $payload=$a['payload']??null;
            if ($dst===$id || !row($db,'SELECT id FROM peers WHERE id=? AND room=?',[$dst,$room])) reject(404,'Participant absent.');
            if ($demo && row($db,'SELECT peer FROM demo_waiting WHERE peer=?',[$dst])) reject(403,'Admission nécessaire.');
            if (!is_array($payload) || !in_array($kind,$demo?['offer','answer','ice','restart']:['offer','answer','ice'],true)) reject(400,'Signal invalide.');
            if ($kind==='offer' || $kind==='answer') {
                if (($payload['type']??null)!==$kind || !is_string($payload['sdp']??null) || strlen($payload['sdp'])>60000) reject(400,'Description invalide.');
                $payload=['type'=>$kind,'sdp'=>$payload['sdp']];
            } elseif ($kind==='restart') {
                $payload=[];
            } else {
                if (!is_string($payload['candidate']??null) || strlen($payload['candidate'])>4096) reject(400,'Candidat invalide.');
                $payload=array_intersect_key($payload,array_flip(['candidate','sdpMid','sdpMLineIndex','usernameFragment']));
            }
            if ((int)stmt($db,'SELECT COUNT(*) FROM signals WHERE src=? AND dst=?',[$id,$dst])->fetchColumn()>=160) reject(429,'Trop de signaux en attente.');
            stmt($db,'INSERT INTO signals(src,dst,kind,payload,created) VALUES(?,?,?,?,?)',[$id,$dst,$kind,json_encode($payload,JSON_THROW_ON_ERROR),$now]);
            $result=['ok'=>true];
        } elseif ($action==='leave') {
            if ($demo && (int)$p['host']) stmt($db,'DELETE FROM rooms WHERE id=?',[$room]);
            else stmt($db,'DELETE FROM peers WHERE id=?',[$id]);
            $result=['ok'=>true];
        } elseif ($action==='close') {
            if (!(int)$p['host']) reject(403,'Action réservée à l’organisateur.');
            stmt($db,'DELETE FROM rooms WHERE id=?',[$room]); $result=['ok'=>true];
        } else reject(400,'Action inconnue.');
    }
    $db->exec('COMMIT'); $tx=false;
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
