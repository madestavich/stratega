<?php
// Тимчасова сторінка діагностики таймера раунду. Паролів і секретів не показує.
// Видаліть цей файл після перевірки.
require_once 'auth/config.php';
header('Content-Type: text/plain; charset=utf-8');

echo "PHP version: " . PHP_VERSION . "\n";
echo "PHP timezone: " . date_default_timezone_get() . "\n";
echo "PHP time: " . date('Y-m-d H:i:s P') . "\n";
$room_php = @file_get_contents(__DIR__ . '/room.php');
echo "room.php has SQL timer fix: " . (strpos((string)$room_php, 'round_elapsed') !== false ? 'yes' : 'NO (old code deployed)') . "\n\n";

try {
    $conn = new mysqli(DB_HOST, DB_USER, DB_PASS, DB_NAME);
    $conn->set_charset("utf8");
    $r = $conn->query("SELECT NOW() AS now_before, @@session.time_zone AS session_tz, @@global.time_zone AS global_tz, @@system_time_zone AS system_tz, VERSION() AS version")->fetch_assoc();
    echo "MySQL version: {$r['version']}\n";
    echo "MySQL NOW() (default zone): {$r['now_before']}\n";
    echo "MySQL session/global/system zone: {$r['session_tz']} / {$r['global_tz']} / {$r['system_tz']}\n";
    $conn->query("SET time_zone = '" . (new DateTime())->format('P') . "'");
    $r = $conn->query("SELECT NOW() AS n, @@session.time_zone AS tz")->fetch_assoc();
    echo "MySQL NOW() after SET time_zone {$r['tz']}: {$r['n']}\n\n";

    $res = $conn->query("SELECT id, game_status, current_round, round_time, round_start_time, round_paused_time,
        TIMESTAMPDIFF(SECOND, round_start_time, NOW()) AS seconds_since_start,
        player1_ready, player2_ready, battle_started, player1_in_battle, player2_in_battle,
        winner_id, host_ready, guest_ready
        FROM game_rooms ORDER BY id DESC LIMIT 3");
    echo "Latest rooms:\n";
    while ($row = $res->fetch_assoc()) {
        foreach ($row as $k => $v) echo "  $k: " . ($v === null ? 'NULL' : $v) . "\n";
        echo "  ---\n";
    }
} catch (Throwable $e) {
    echo "DB error: " . $e->getMessage() . "\n";
}
