<?php
declare(strict_types=1);
// CLI only; creates a bootstrap configuration with random organizer code.
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
if ($argc!==3 || !str_starts_with($argv[1],'/') || !preg_match('~^https://[a-z0-9.-]+$~D',$argv[2])) {
    fwrite(STDERR,"Usage: php install.php /absolute/private/directory https://canonical-host\n"); exit(2);
}
$dir=rtrim($argv[1],'/');
if (str_contains($dir,'/public_html') || $dir==='' || $dir==='/') throw new RuntimeException('Private directory required.');
umask(0077);
if (!is_dir($dir) && !mkdir($dir,0700,true)) throw new RuntimeException('Cannot create private directory.');
if (is_file($dir.'/config.php')) { echo "Configuration exists; unchanged.\n"; exit; }
$password=bin2hex(random_bytes(24));
$config=['origin'=>$argv[2],'password_hash'=>password_hash($password,PASSWORD_DEFAULT),'rate_secret'=>bin2hex(random_bytes(32)),'database'=>$dir.'/visio.sqlite','ice_servers'=>[]];
$code=$dir.'/organizer-bootstrap.txt';
if (file_exists($code)) throw new RuntimeException('Existing bootstrap file; inspect manually.');
if (file_put_contents($code,$password."\n",LOCK_EX)===false) throw new RuntimeException('Cannot create bootstrap file.');
if (!chmod($code,0600)) throw new RuntimeException('Cannot protect bootstrap file.');
$tmp=$dir.'/config.php.new';
if (file_put_contents($tmp,"<?php\nreturn ".var_export($config,true).";\n",LOCK_EX)===false || !chmod($tmp,0600) || !rename($tmp,$dir.'/config.php')) throw new RuntimeException('Cannot write configuration.');
echo "Private config created. Organizer code stored in organizer-bootstrap.txt (0600); retrieve securely and remove the bootstrap file. No password printed.\n";
