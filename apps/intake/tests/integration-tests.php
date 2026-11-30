<?php
// Endpoint tests against php -S. Grok is not called. A missing key is an error.
$PRIV = getenv('PRIVATE_DIR');
$base = getenv('BASE'); $data = getenv('DATA_DIR'); $secret = getenv('TEST_HMAC');
$O = 'https://intake.vishalmathur.org';
function req(string $method, string $url, $body = null, array $hdr = [], bool $raw = false): array {
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_CUSTOMREQUEST => $method, CURLOPT_RETURNTRANSFER => true, CURLOPT_HEADER => true, CURLOPT_HTTPHEADER => $hdr]);
    if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, $raw ? $body : json_encode($body));
    $r = curl_exec($ch); $c = curl_getinfo($ch, CURLINFO_HTTP_CODE); $hs = curl_getinfo($ch, CURLINFO_HEADER_SIZE); curl_close($ch);
    return [$c, json_decode(substr($r, $hs), true), substr($r, 0, $hs) . substr($r, $hs)];
}
function signed(string $url, array $body, string $secret, ?int $ts = null): array {
    $raw = json_encode($body); $ts = (string)($ts ?? time());
    $key = hash_hmac('sha256', 'releasedesk-intake/lead-to-site/v1', $secret, true);
    $sig = hash_hmac('sha256', "lead-to-site.v1.$ts.$raw", $key);
    return req('POST', $url, $raw, ['Content-Type: application/json', "X-Intake-Timestamp: $ts", 'X-Intake-Signature: ' . $sig], true);
}
$J = ['Content-Type: application/json', 'Origin: https://intake.vishalmathur.org'];
$er = ['route' => 'er', 'pid' => 'PID-ER', 'catalogueOptionId' => 'ER-KYC-LABELS', 'addOns' => [],
    'contactName' => 'Jane Doe', 'email' => 'jane@example.com', 'company' => 'Acme', 'customerId' => 'cust_1042', 'projectRef' => 'PRJ-ONB-7',
    'changeType' => 'enhancement', 'title' => 'Rename two labels', 'description' => 'Rename two labels on the onboarding screen for clarity.', 'urgency' => 'standard',
    'artifactLinks' => ['https://example.com/shot.png'], 'website' => '', 'consent' => true];
$R = [];
function t(string $n, callable $f) { global $R; try { $f(); $R[] = "PASS  $n"; } catch (Throwable $e) { $R[] = "FAIL  $n  " . $e->getMessage(); } }
function ok($c, string $m = 'assert') { if (!$c) throw new Exception($m); }

t('catalogue endpoint returns EXAMPLE services, enhancements and new applications', function () use ($base) {
    [$c, $j] = req('GET', "$base/api/catalogue.php");
    ok($c === 200 && count($j['services']) === 13 && str_contains($j['label'], 'EXAMPLE DATA - illustrative prices only'), "c=$c");
    ok(isset($j['enhancements'][0]['options'][0]['billOfMaterials']) && isset($j['newApplications'][0]['billOfMaterials']), 'shape');
    $ids = [];
    foreach ($j['enhancements'] as $app) foreach ($app['options'] as $opt) $ids[] = $opt['id'];
    foreach ($j['newApplications'] as $app) { $ids[] = $app['id']; foreach ($app['addOns'] as $add) $ids[] = $add['id']; }
    ok(in_array('ER-KYC-LABELS', $ids, true) && in_array('NC-KYC', $ids, true) && count($ids) === count(array_unique($ids)), 'ids');
});
t('chat without GROK_API_KEY is a configuration error', function () use ($base, $J) {
    [$c, $j] = req('POST', "$base/api/chat.php", ['route' => 'er', 'messages' => [['role' => 'user', 'content' => 'Rename two labels']]], $J);
    ok($c === 503 && ($j['error'] ?? '') === 'grok_unavailable' && ($j['message'] ?? '') === 'This service is temporarily unavailable. Please try again later.', json_encode($j));
    ok(!str_contains($j['message'] ?? '', 'GROK'), 'no config text');
    ok(!isset($j['reply']), 'no invented reply');
});
t('POST and GET /api/intake.php are gone and store nothing', function () use ($base, $J, $er, $data) {
    $before = count(glob("$data/submissions/REQ-*.json") ?: []);
    [$c, $j] = req('POST', "$base/api/intake.php", $er, $J);
    ok($c === 410 && ($j['ok'] ?? true) === false && ($j['error'] ?? '') === 'gone', json_encode($j));
    [$c, $j] = req('GET', "$base/api/intake.php");
    ok($c === 410 && ($j['error'] ?? '') === 'gone', json_encode($j));
    [$c, $j] = req('POST', "$base/api/intake.php", ['website' => 'x'] + $er, $J);
    ok($c === 410, "honeypot also gone c=$c");
    [$c] = req('POST', "$base/api/intake.php", $er, ['Content-Type: application/json', 'Origin: https://evil.example']);
    ok($c === 410, "origin also gone c=$c");
    ok(count(glob("$data/submissions/REQ-*.json") ?: []) === $before, 'nothing stored');
});
t('showcase options are priced on the catalogue; intake.php does not accept a submission', function () use ($base, $J, $er, $data) {
    [$c, $j] = req('GET', "$base/api/catalogue.php");
    $found = [];
    foreach ($j['enhancements'] as $app) foreach ($app['options'] as $opt) $found[$opt['id']] = $opt;
    foreach ($j['newApplications'] as $app) $found[$app['id']] = $app;
    ok(($found['SX-HELPDESK-BOT']['exampleEstimate']['totalInr'] ?? 0) === 1286850, 'helpdesk');
    ok(($found['SX-LIVE-REVIEW']['exampleEstimate']['totalInr'] ?? 0) === 385000, 'review');
    ok(($found['SX-LANDING-PAGE']['exampleEstimate']['totalInr'] ?? 0) === 836000, 'landing');
    ok($found['SX-HELPDESK-BOT']['showcase45'] === true && $found['SX-LIVE-REVIEW']['showcase45'] === true && $found['SX-LANDING-PAGE']['showcase45'] === true, 'badge');
    $before = count(glob("$data/submissions/REQ-*.json") ?: []);
    [$c, $j] = req('POST', "$base/api/intake.php", ['catalogueOptionId' => 'SX-HELPDESK-BOT'] + $er, $J);
    ok($c === 410 && ($j['error'] ?? '') === 'gone', json_encode($j));
    ok(count(glob("$data/submissions/REQ-*.json") ?: []) === $before, 'nothing stored');
});
t('website creation: catalogue lists it first; intake.php does not store a brief', function () use ($base, $J, $data) {
    [$c, $j] = req('GET', "$base/api/catalogue.php");
    ok($j['newApplications'][0]['id'] === 'NC-WEBSITE' && $j['newApplications'][0]['name'] === 'Website creation' && count($j['newApplications'][0]['addOns']) === 3, 'catalogue order');
    $est = $j['newApplications'][0]['exampleEstimate']['totalInr'] ?? 0;
    ok($est > 0 && str_contains($j['label'], 'EXAMPLE DATA - illustrative prices only'), 'example estimate');
    $web = ['route' => 'website', 'pid' => 'PID-NC', 'catalogueOptionId' => 'NC-WEBSITE', 'addOns' => ['ADD-NC-WEB-FORMS'],
        'contactName' => 'Jane Doe', 'email' => 'jane@example.com', 'company' => 'Acme', 'legalName' => 'Acme Pvt Ltd', 'jurisdiction' => 'India', 'sponsor' => 'R. Rao, CFO',
        'siteName' => 'Acme Lending', 'purpose' => 'Explain our lending products and collect enquiries.', 'audience' => 'Small business owners',
        'pages' => 'Home, Products, About, Contact', 'mustHaveFeatures' => 'Contact form', 'brandAssets' => 'Logo exists', 'domainHosting' => 'We own the domain',
        'budgetBand' => '300k_plus', 'desiredBy' => '2027-01-31', 'urgency' => 'standard', 'artifactLinks' => [], 'website' => '', 'consent' => true];
    $before = count(glob("$data/submissions/REQ-*.json") ?: []);
    [$c, $j] = req('POST', "$base/api/intake.php", $web, $J);
    ok($c === 410 && ($j['error'] ?? '') === 'gone', json_encode($j));
    ok(count(glob("$data/submissions/REQ-*.json") ?: []) === $before, 'nothing stored');
});

t('lead-update and status use a seeded record, not a Grok result', function () use ($base, $secret, $data) {
    $requestId = 'REQ-20261122-000777';
    $token = '0123456789abcdef0123456789abcdef';
    if (!is_dir("$data/status")) mkdir("$data/status", 0700, true);
    file_put_contents("$data/status/$requestId.json", json_encode([
        'requestId' => $requestId, 'pid' => 'PID-ER', 'tokenHash' => hash('sha256', $token), 'status' => 'received',
        'nextGate' => null, 'quote' => null, 'updateIds' => [],
        'history' => [['at' => '2026-11-22T12:00:00Z', 'status' => 'received', 'from' => 'site', 'message' => 'Request received and sent to Release Desk Lead.']],
    ]));
    chmod("$data/status/$requestId.json", 0600);
    [$c, $j] = req('POST', "$base/api/status.php", ['ref' => $requestId, 'token' => $token], ['Content-Type: application/json', 'Origin: https://intake.vishalmathur.org']);
    ok($c === 200 && $j['status'] === 'received', json_encode($j));
    [$c] = req('GET', "$base/api/status.php?ref=$requestId&token=$token"); ok($c === 405, 'no query token');
    [$c] = req('POST', "$base/api/status.php", ['ref' => $requestId, 'token' => str_repeat('0', 32)], ['Content-Type: application/json', 'Origin: https://intake.vishalmathur.org']); ok($c === 404, 'token');
    $u = ['requestId' => $requestId, 'updateId' => 'lead-u-1', 'from' => 'lead', 'stage' => 'finance-approval', 'message' => 'Estimate ready. Finance review is next.',
        'nextGate' => ['gate' => 'finance-approval', 'owner' => 'change-analyst'], 'quote' => ['totalInr' => 187000, 'budgetBandsInr' => ['low' => 159000, 'expected' => 187000, 'high' => 234000],
        'lines' => [['serviceId' => 'SVC-UI-S', 'name' => 'UI change - small', 'qty' => 2, 'lineTotalInr' => 90000]]]];
    [$c] = req('POST', "$base/api/lead-update.php", $u, ['Content-Type: application/json']); ok($c === 401, "unsigned $c");
    [$c, $j] = signed("$base/api/lead-update.php", $u, $secret); ok($c === 200 && $j['status'] === 'finance-approval', json_encode($j));
    [$c, $j] = req('POST', "$base/api/status.php", ['ref' => $requestId, 'token' => $token], ['Content-Type: application/json', 'Origin: https://intake.vishalmathur.org']);
    ok($j['status'] === 'finance-approval' && $j['quote']['totalInr'] === 187000 && $j['nextGate']['owner'] === 'change-analyst', json_encode($j));
});
t('finance-estimate endpoint uses explicit lines and does not call Grok', function () use ($base, $secret) {
    $b = ['requestId' => 'REQ-20261122-000001', 'pid' => 'PID-ER', 'text' => '', 'lines' => [['serviceId' => 'SVC-SEC', 'qty' => 1]], 'urgency' => 'expedited'];
    [$c] = req('POST', "$base/api/finance-estimate.php", $b, ['Content-Type: application/json']); ok($c === 401, 'unsigned');
    [$c, $j] = signed("$base/api/finance-estimate.php", $b, $secret);
    ok($c === 200 && $j['assessment']['estimate']['totalInr'] === 253000 && $j['assessment']['source'] === 'explicit-lines', json_encode($j['assessment']['estimate']['totalInr'] ?? $j));
});
t('finance-estimate without lines or a key is a configuration error', function () use ($base, $secret) {
    $b = ['pid' => 'PID-ER', 'text' => 'Rename two labels'];
    [$c, $j] = signed("$base/api/finance-estimate.php", $b, $secret);
    ok($c === 503 && ($j['message'] ?? '') === 'This service is temporarily unavailable. Please try again later.', json_encode($j));
});
t('responses do not echo a key', function () use ($base, $J, $er) {
    [, , $all] = req('POST', "$base/api/chat.php", ['route' => 'er', 'messages' => [['role' => 'user', 'content' => 'Hello']]], $J);
    ok(!str_contains($all, 'test-key-not-real') && !str_contains($all, getenv('TEST_HMAC') ?: 'no-hmac'), 'leak');
});
foreach ($R as $r) echo $r, "\n";
$f = count(array_filter($R, fn($r) => str_starts_with($r, 'FAIL')));
echo '[integration] ', count($R) - $f, '/', count($R), " passed\n";
exit($f ? 1 : 0);
