<?php
declare(strict_types=1);
// PHP development server equivalent of the Apache application route. Never deploy this file.
$path=parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH);
if (in_array($path, ['/api', '/api/'], true)) {
    require dirname(__DIR__).'/public/api.php';
    return true;
}
// On some PHP versions, an unknown nested URI falls back to the root index.
if ($path!=='/') {
    $root=realpath(dirname(__DIR__).'/public');
    $file=is_string($path)?realpath($root.'/'.rawurldecode($path)):false;
    if (!$file||!str_starts_with($file,$root.DIRECTORY_SEPARATOR)||!is_file($file)) {
        http_response_code(404);
        return true;
    }
}
// Exercise the exact production CSP on the HTML document, including blob downloads.
if ($path==='/' || $path==='/index.html') {
    $htaccess=file_get_contents(dirname(__DIR__).'/public/.htaccess');
    if (!preg_match('/Header always set Content-Security-Policy "([^"]+)"/', $htaccess, $match)) throw new RuntimeException('Production CSP missing');
    header('Content-Security-Policy: '.$match[1]);
    header('Content-Type: text/html; charset=utf-8');
    readfile(dirname(__DIR__).'/public/index.html');
    return true;
}
return false;
