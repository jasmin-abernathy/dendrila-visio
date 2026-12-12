<?php
declare(strict_types=1);
// Provision on a trusted terminal. This file must stay outside the web root.
if(PHP_SAPI!=='cli')exit;
function stopSetup(string $why): never {fwrite(STDERR,$why."\n");exit(1);}
umask(0077);
$path=realpath($argv[1]??'');
if(!$path||!is_file($path)||basename($path)!=='config.php'||str_starts_with($path,realpath(dirname(__DIR__).'/public').'/'))
    stopSetup('Usage : php tools/organizer-mfa.php /chemin/prive/config.php [--rotate]');
if(!stream_isatty(STDIN)||!stream_isatty(STDOUT))stopSetup('Terminal interactif privé requis.');
define('VISIO_ENROLL_CONFIG',$path);
require dirname(__DIR__).'/public/api.php';
if(!is_array($config)||!str_starts_with($config['origin']??'','https://')||empty($config['database']))stopSetup('Configuration HTTPS attendue.');
$file=dirname($path).'/organizer-mfa.json';
$rotate=($argv[2]??'')==='--rotate';
if(is_link($file)||is_file($file)!==$rotate)stopSetup('Vérifiez la présence du fichier. Utilisez --rotate uniquement pour remplacer un facteur existant.');
$key=random_bytes(20);
$bits='';
for($i=0;$i<20;$i++)$bits.=sprintf('%08b',ord($key[$i]));
$seed='';
foreach(str_split($bits,5) as $part)$seed.='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[bindec($part)];
echo "Compte Dendrila Visio • ".parse_url($config['origin'],PHP_URL_HOST)."\nAjoutez une clé manuellement dans votre application (TOTP, SHA-1, 6 chiffres, 30 s).\nClé : $seed\nCode à six chiffres : ";
$answer=trim((string)fgets(STDIN));
$step=intdiv(time(),30);
if(!hash_equals(otpForStep($key,$step),$answer))stopSetup('Code incorrect. Aucun changement.');
$codes=[];
echo "Conservez les codes de secours hors ligne. Chacun remplace une seule fois le second facteur.\n";
for($i=0;$i<10;$i++){
    $code=bin2hex(random_bytes(12));
    $codes[]=hash_hmac('sha256','backup:'.$code,$key);
    echo implode('-',str_split($code,6))."\n";
}
echo "Cette opération ferme les réunions actives et invalide les liens de récupération. Les réunions programmées restent disponibles avec le nouveau facteur.\nSaisissez ACTIVER pour confirmer : ";
if(trim((string)fgets(STDIN))!=='ACTIVER')stopSetup('Annulé. Aucun changement.');
$tmp=tempnam(dirname($file),'.mfa-');
if(!$tmp||dirname($tmp)!==dirname($file))stopSetup('Répertoire privé indisponible.');
try{
    $serialized=json_encode(['key'=>base64_encode($key),'recovery'=>$codes],JSON_THROW_ON_ERROR);
    if(file_put_contents($tmp,$serialized)!==strlen($serialized)||!chmod($tmp,0600))throw new RuntimeException();
    $db->exec('BEGIN IMMEDIATE');
    foreach($db->query('SELECT id FROM rooms')->fetchAll(PDO::FETCH_COLUMN) as $room)endRoom($db,$room,time());
    $db->exec('DELETE FROM organizer_recovery; DELETE FROM plan_grants;');
    stmt($db,'INSERT INTO mfa_used VALUES(?,?)',[hash_hmac('sha256','otp-counter',$key),$step]);
    if($rotate?!rename($tmp,$file):!link($tmp,$file))throw new RuntimeException();
    $db->exec('COMMIT');
    echo "Double authentification activée. Attendez le prochain code pour vous connecter.\n";
} catch(Throwable $e){
    fwrite(STDERR,"Échec de l’activation. Vérifiez le fichier privé et la base avant toute utilisation.\n");
    $failed=true;
}finally{if(is_file($tmp))unlink($tmp);}
exit(isset($failed)?1:0);
