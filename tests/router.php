<?php
declare(strict_types=1);
// PHP development server equivalent of the Apache application route. Never deploy this file.
if (in_array(parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH), ['/api', '/api/'], true)) {
    require dirname(__DIR__).'/public/api.php';
    return true;
}
return false;
