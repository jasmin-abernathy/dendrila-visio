<?php
declare(strict_types=1);
// CLI only. Never pass permanent TURN secrets on the command line.
if(PHP_SAPI!=='cli'){http_response_code(404);exit;}
function ask(string $label,string $default='',bool $secret=false):string{
    fwrite(STDOUT,$label.($default!==''?' ['.$default.']':'').': ');
    $tty=$secret&&function_exists('stream_isatty')&&stream_isatty(STDIN);
    if($tty){
        if(!function_exists('system'))throw new RuntimeException('Secure terminal input unavailable.');
        system('stty -echo',$status);
        if($status!==0)throw new RuntimeException('Cannot hide terminal input.');
    }
    try{$line=fgets(STDIN,2048);}
    finally{if($tty){system('stty echo');fwrite(STDOUT,PHP_EOL);}}
    if($line===false)throw new RuntimeException('Installation cancelled.');
    $value=trim($line);return $value===''?$default:$value;
}
function urls(string $value,bool $turn):array{
    $items=array_values(array_unique(array_filter(array_map('trim',explode(',',$value)))));
    $scheme=$turn?'turns?':'stuns?';
    $query=$turn?'(?:\?transport=(?:tcp|udp))?':'';
    if(!$items||count($items)>8)throw new RuntimeException('Invalid ICE URL list.');
    foreach($items as $url)if(!preg_match('~^'.$scheme.':(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]{1,5})?'.$query.'$~iD',$url))throw new RuntimeException('Invalid ICE URL.');
    return $items;
}
function putPrivate(string $path,string $value,array &$created):void{
    $fp=fopen($path,'x');
    if($fp===false)throw new RuntimeException('A configuration file already exists or cannot be written.');
    $created[]=$path;
    try{if(fwrite($fp,$value)!==strlen($value)||!chmod($path,0600))throw new RuntimeException('Cannot protect configuration file.');}
    finally{fclose($fp);}
}
$created=[];
try{
    if(($argc!==3&&$argc!==4)||($argc===4&&$argv[3]!=='--interactive')||!str_starts_with($argv[1],'/')||!preg_match('~^https://[a-z0-9.-]+(?::[0-9]{1,5})?$~iD',$argv[2])){
        fwrite(STDERR,"Usage: php tools/install.php /absolute/private/directory https://canonical-host [--interactive]\n");exit(2);
    }
    $dir=rtrim($argv[1],'/');
    if($dir===''||str_contains($dir,'/public_html')||is_link($dir))throw new RuntimeException('Private directory required.');
    umask(0077);
    if(!is_dir($dir)&&!mkdir($dir,0700,true))throw new RuntimeException('Cannot create private directory.');
    $dir=realpath($dir);
    $public=realpath(dirname(__DIR__).'/public');
    if(!$dir||$dir==='/'||str_contains($dir,'/public_html')||$dir===$public||str_starts_with($dir,$public.DIRECTORY_SEPARATOR)||(fileperms($dir)&0077)!==0)throw new RuntimeException('Use a directory outside web roots with permissions 700.');
    if(is_file($dir.'/config.php')){echo "Configuration exists; unchanged.\n";exit;}
    foreach(['config.php','organizer-bootstrap.txt','cloudflare-turn.json'] as $name)if(file_exists($dir.'/'.$name)||is_link($dir.'/'.$name))throw new RuntimeException('Existing configuration or bootstrap; unchanged.');
    $password=bin2hex(random_bytes(24));
    $config=['origin'=>$argv[2],'password_hash'=>password_hash($password,PASSWORD_DEFAULT),'rate_secret'=>bin2hex(random_bytes(32)),'database'=>$dir.'/visio.sqlite','ice_servers'=>[],'max_participants'=>4,'turn_provider'=>'auto'];
    $identifier=trim(getenv('DENDRILA_VISIO_ORGANIZER_IDENTIFIER') ?: '');
    if ($identifier!=='') {
        if (!filter_var($identifier,FILTER_VALIDATE_EMAIL)||strlen($identifier)>254) throw new RuntimeException('Invalid organizer identifier.');
        $config['organizer_identifier']=$identifier;
    }
    $cloudflare=null;
    if($argc===4){
        echo "Dendrila Visio — installation\n1. Local / direct (no third party)\n2. STUN only\n3. Coturn / TURN REST (self-hosted or compatible)\n4. Custom TURN (existing username/password)\n5. Cloudflare TURN (optional account, usage charges may apply)\n";
        $mode=ask('Mode','1');
        if(!in_array($mode,['1','2','3','4','5'],true))throw new RuntimeException('Invalid mode.');
        $limit=ask('Participants (2–4 recommended, 5–8 experimental)','4');
        if(!preg_match('/^[2-8]$/D',$limit))throw new RuntimeException('Invalid participant limit.');
        $config['max_participants']=(int)$limit;
        $config['turn_provider']='none';
        if(in_array($mode,['2','3','4'],true)){
            $stun=ask('STUN URL(s), comma separated; empty if not needed');
            if($stun!=='')$config['ice_servers'][]=['urls'=>urls($stun,false)];
            elseif($mode==='2')throw new RuntimeException('A STUN URL is required.');
        }
        if($mode==='3'){
            $config['turn_provider']='coturn';
            $turn=urls(ask('TURN URL(s), comma separated'),true);
            $secret=ask('Coturn shared secret (at least 32 characters)','',true);
            if(strlen($secret)<32||strlen($secret)>512)throw new RuntimeException('Invalid shared secret.');
            $config['coturn']=['urls'=>$turn,'shared_secret'=>$secret];
        }elseif($mode==='4'){
            $turn=urls(ask('TURN URL(s), comma separated'),true);
            $username=ask('TURN username');
            $credential=ask('TURN password','',true);
            if($username===''||$credential===''||strlen($username)>512||strlen($credential)>512)throw new RuntimeException('Invalid TURN credentials.');
            $config['ice_servers'][]=['urls'=>$turn,'username'=>$username,'credential'=>$credential];
        }elseif($mode==='5'){
            if(!extension_loaded('curl'))throw new RuntimeException('PHP cURL required for Cloudflare.');
            if(strtolower(ask('Confirm provider terms and possible charges (yes/no)','no'))!=='yes')throw new RuntimeException('Cloudflare setup cancelled.');
            $id=ask('TURN Key ID');
            $secret=ask('TURN Key API Token','',true);
            if(!preg_match('/^[a-f0-9]{32}$/iD',$id)||!preg_match('/^[A-Za-z0-9._~-]{16,256}$/D',$secret))throw new RuntimeException('Invalid TURN key format.');
            $config['turn_provider']='cloudflare';
            $config['ice_servers']=[['urls'=>'stun:stun.cloudflare.com:3478']];
            $cloudflare=['key_id'=>$id,'secret'=>$secret];
        }
    }
    putPrivate($dir.'/organizer-bootstrap.txt',$password."\n",$created);
    if($cloudflare!==null)putPrivate($dir.'/cloudflare-turn.json',json_encode($cloudflare,JSON_THROW_ON_ERROR),$created);
    putPrivate($dir.'/config.php',"<?php\nreturn ".var_export($config,true).";\n",$created);
    echo "Private config created. Organizer code stored in organizer-bootstrap.txt (0600); retrieve securely and remove the bootstrap file. No password printed.\n";
    echo "Check HTTPS and test a call between two different networks. Use the in-room video diagnostics to verify media and the selected ICE route.\n";
}catch(Throwable $e){
    foreach(array_reverse($created)as $file)@unlink($file);
    fwrite(STDERR,"Installation stopped: ".$e->getMessage()."\n");exit(1);
}
