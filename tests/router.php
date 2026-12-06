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
return false;
