<?php
// Copy to config.php OUTSIDE the public webroot. Never commit config.php.
// Generate password_hash with PHP password_hash($password,PASSWORD_DEFAULT).
return [
    'origin' => 'https://visio.example.org',
    'password_hash' => '',
    // Optional organizer email; guests never need an account.
    'organizer_identifier' => '',
    // Use an authorized sender on your mail server for scheduled invitations.
    // 'invitation_from' => 'visio@example.org',
    // 'send_invitation_mail' => false, // disable server sending; codes remain private
    'rate_secret' => '',
    'database' => __DIR__.'/visio.sqlite',
    // Empty = local/direct ICE only. Set STUN and optionally TURN explicitly.
    // TURN credentials included here are given to authorized room participants.
    // For internet use prefer a dedicated, time-limited credential service.
    'ice_servers' => [],
    // 2–4 recommended; 5–8 experimental, never enabled by default.
    'max_participants' => 4,
    // 'auto' preserves compatibility with the optional Cloudflare key file.
    // 'none' uses ice_servers only, 'coturn' uses temporary HMAC credentials.
    'turn_provider' => 'auto',
    // Only after private Coturn and independent testing; disabled by default.
    'confidential_enabled' => false,
    // Enroll locally with tools/organizer-mfa.php. Private mode always requires MFA.
    'mfa_required' => false,
    // 'coturn' => ['urls'=>['turn:turn.example.org:3478?transport=udp','turns:turn.example.org:5349?transport=tcp'],'shared_secret'=>''],
    // To keep the current classic provider, set a separate private relay instead.
    // 'private_coturn' => ['urls'=>['turn:turn.example.org:3478?transport=udp','turns:turn.example.org:5349?transport=tcp'],'shared_secret'=>''],
    // Optional Cloudflare TURN: see README; create cloudflare-turn.json privately
    // beside this file (0600) only after accepting the provider's terms and costs.
];
