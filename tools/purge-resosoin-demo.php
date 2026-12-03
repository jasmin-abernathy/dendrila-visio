<?php
declare(strict_types=1);
// Run privately as the service account, e.g. every minute. Never use on a general instance.
if (PHP_SAPI!=='cli') exit(1);
$path=$argv[1]??'';
if ($path==='' || !is_file($path)) exit(2);
$config=require $path;
if (($config['mode']??'')!=='resosoin-demo' || basename($config['database']??'')!=='resosoin-demo.sqlite') exit(2);
if (!is_file($config['database'])) exit(0);
try {
    $db=new PDO('sqlite:'.$config['database'],null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON; BEGIN IMMEDIATE;');
    $now=time();
    foreach ([
        ['DELETE FROM rooms WHERE expires<=?',$now],
        ['DELETE FROM peers WHERE seen<?',$now-120],
        ['DELETE FROM signals WHERE created<?',$now-180],
        ['DELETE FROM demo_tickets WHERE expires<=?',$now],
        ['DELETE FROM attempts WHERE until<=?',$now],
    ] as [$sql,$arg]) {$s=$db->prepare($sql);$s->execute([$arg]);}
    $db->exec('DELETE FROM rooms WHERE NOT EXISTS (SELECT 1 FROM peers WHERE room=rooms.id AND host=1); COMMIT;');
} catch (Throwable $e) {fwrite(STDERR,"Demo purge failed.\n");exit(1);}
