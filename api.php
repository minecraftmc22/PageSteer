<?php
/**
 * PageSteer 服务端 API
 * 统一入口： api.php?action=xxx
 *
 *  action=state          GET  读取全部状态
 *  action=state          POST 覆盖保存状态（body 为完整 JSON）
 *  action=driver         POST 保存自定义驱动  { id, code, meta }
 *  action=driverDelete   POST 删除自定义驱动  { id }
 *  action=template       POST 保存模板       { template }
 *  action=request        POST 登记适配需求   { name, transport, vendorId, productId, note, source }
 *  action=requestDelete  POST 删除适配需求   { id }
 *  action=settings       POST 保存设置       { settings }
 *  action=command        POST 指令计数 +1
 *  action=reset          POST 恢复默认
 *  action=health         GET  健康检查
 */

declare(strict_types=1);

$config = require __DIR__ . '/config.php';
require __DIR__ . '/lib/store.php';

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

function respond(bool $ok, $data = null, string $error = '', int $code = 200): void
{
    http_response_code($code);
    echo json_encode(
        ['ok' => $ok, 'data' => $data, 'error' => $error],
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
    exit;
}

function read_body(): array
{
    $raw = file_get_contents('php://input');
    if ($raw === false || trim($raw) === '') {
        return [];
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : [];
}

$action = isset($_GET['action']) ? (string) $_GET['action'] : 'state';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    $store = new DataStore($config);
} catch (Throwable $e) {
    respond(false, null, '存储初始化失败: ' . $e->getMessage(), 500);
}

try {
    switch ($action) {
        case 'health':
            respond(true, [
                'php'     => PHP_VERSION,
                'version' => $config['version'],
                'writable' => is_writable($config['data_dir']),
                'time'    => date('c'),
            ]);
            break;

        case 'state':
            if ($method === 'GET') {
                respond(true, $store->load());
            }
            // POST：整份覆盖
            $body = read_body();
            if (!$body) {
                respond(false, null, '请求体为空', 400);
            }
            respond(true, $store->save($body));
            break;

        case 'driver':
            if ($method !== 'POST') {
                respond(false, null, '该操作仅接受 POST', 405);
            }
            $body = read_body();
            $id = trim((string) ($body['id'] ?? ''));
            $code = (string) ($body['code'] ?? '');
            $meta = isset($body['meta']) && is_array($body['meta']) ? $body['meta'] : [];
            if ($id === '') {
                respond(false, null, '缺少驱动 ID', 400);
            }
            respond(true, $store->putDriver($id, $code, $meta));
            break;

        case 'driverDelete':
            if ($method !== 'POST') {
                respond(false, null, '该操作仅接受 POST', 405);
            }
            $body = read_body();
            $id = trim((string) ($body['id'] ?? ''));
            if ($id === '') {
                respond(false, null, '缺少驱动 ID', 400);
            }
            respond(true, $store->deleteDriver($id));
            break;

        case 'template':
            if ($method !== 'POST') {
                respond(false, null, '该操作仅接受 POST', 405);
            }
            $body = read_body();
            $tpl = $body['template'] ?? null;
            if (!is_array($tpl)) {
                respond(false, null, '模板数据不合法', 400);
            }
            $state = $store->load();
            $id = (string) ($tpl['id'] ?? '');
            $list = array_values(array_filter(
                $state['templates'],
                static fn($t): bool => is_array($t) && (string) ($t['id'] ?? '') !== $id
            ));
            array_unshift($list, $tpl);
            $state['templates'] = array_slice($list, 0, 20);
            respond(true, $store->save($state)['templates']);
            break;

        case 'request':
            if ($method !== 'POST') {
                respond(false, null, '该操作仅接受 POST', 405);
            }
            $body = read_body();
            $req = isset($body['request']) && is_array($body['request']) ? $body['request'] : $body;
            respond(true, $store->putRequest($req));
            break;

        case 'requestDelete':
            if ($method !== 'POST') {
                respond(false, null, '该操作仅接受 POST', 405);
            }
            $body = read_body();
            $id = trim((string) ($body['id'] ?? ''));
            if ($id === '') {
                respond(false, null, '缺少需求 ID', 400);
            }
            respond(true, $store->deleteRequest($id));
            break;

        case 'settings':
            if ($method !== 'POST') {
                respond(false, null, '该操作仅接受 POST', 405);
            }
            $body = read_body();
            $settings = $body['settings'] ?? null;
            if (!is_array($settings)) {
                respond(false, null, '设置数据不合法', 400);
            }
            $state = $store->load();
            $state['settings'] = array_merge($state['settings'], $settings);
            respond(true, $store->save($state)['settings']);
            break;

        case 'command':
            if ($method !== 'POST') {
                respond(false, null, '该操作仅接受 POST', 405);
            }
            $state = $store->bumpCommand();
            respond(true, ['commandCount' => $state['commandCount']]);
            break;

        case 'reset':
            if ($method !== 'POST') {
                respond(false, null, '该操作仅接受 POST', 405);
            }
            respond(true, $store->reset());
            break;

        default:
            respond(false, null, '未知操作: ' . $action, 404);
    }
} catch (InvalidArgumentException $e) {
    respond(false, null, $e->getMessage(), 422);
} catch (Throwable $e) {
    respond(false, null, ($config['debug'] ?? false) ? $e->getMessage() : '服务端错误', 500);
}
