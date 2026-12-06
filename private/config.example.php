<?php
// Copy to config.php OUTSIDE the public webroot. Never commit config.php.
// Generate password_hash with PHP password_hash($password,PASSWORD_DEFAULT).
return [
    'origin' => 'https://visio.example.org',
    // Optional isolated, fictional-only profile. Use a separate config, database
    // named resosoin-demo.sqlite and HTTPS origin on visio-demo.* (loopback for tests).
    'mode' => 'general',
    'password_hash' => '',
    'rate_secret' => '',
    'database' => __DIR__.'/visio.sqlite',
    // Empty = local/direct ICE only. Set STUN and optionally TURN explicitly.
    // TURN credentials included here are given to authorized room participants.
    // For internet use prefer a dedicated, time-limited credential service.
    'ice_servers' => [],
];
