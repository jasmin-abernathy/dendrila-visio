<?php
// Copy to config.php OUTSIDE the public webroot. Never commit config.php.
// Generate password_hash with PHP password_hash($password,PASSWORD_DEFAULT).
return [
    'origin' => 'https://visio.advarp.org',
    'password_hash' => '',
    'rate_secret' => '',
    'database' => __DIR__.'/visio.sqlite',
    // Empty = local/direct ICE only. Set STUN and optionally TURN explicitly.
    // TURN credentials included here are given to authorized room participants.
    // For internet use prefer a dedicated, time-limited credential service.
    'ice_servers' => [],
    // Optional Cloudflare TURN: see README; create cloudflare-turn.json privately
    // beside this file (0600) only after accepting the provider's terms and costs.
];
