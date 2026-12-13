<?php
/**
 * 服务端状态存储
 * 使用单个 JSON 文件 + 文件锁，零数据库依赖，适合小型部署
 */

declare(strict_types=1);

final class DataStore
{
    private string $dir;
    private string $file;
    private int $maxDriverSize;
    private array $cache;

    public function __construct(array $config)
    {
        $this->dir = (string) $config['data_dir'];
        $this->file = (string) $config['state_file'];
        $this->maxDriverSize = (int) ($config['max_driver_size'] ?? 60000);
        $this->ensureDir();
    }

    /** 默认状态 */
    public static function defaults(): array
    {
        return [
            'devices'       => [],
            'customDrivers' => [],
            'templates'     => [],
            'deviceProfiles' => [],
            // 适配需求池：连过但驱动库没收录的设备，等 AI 生成驱动来补
            'requests'      => [],
            'settings'      => [
                'autoConnect'      => false,
                'confirmMacro'     => true,
                'keepLog'          => true,
                'logLimit'         => 200,
                'defaultTransport' => 'hid',
            ],
            'commandCount'  => 0,
            'updatedAt'     => null,
        ];
    }

    public function load(): array
    {
        if (isset($this->cache)) {
            return $this->cache;
        }
        if (!is_file($this->file)) {
            $this->cache = self::defaults();
            return $this->cache;
        }
        $raw = @file_get_contents($this->file);
        if ($raw === false || trim($raw) === '') {
            $this->cache = self::defaults();
            return $this->cache;
        }
        $parsed = json_decode($raw, true);
        if (!is_array($parsed)) {
            $this->cache = self::defaults();
            return $this->cache;
        }
        $this->cache = $this->normalize($parsed);
        return $this->cache;
    }

    /** 写回完整状态（带文件锁，先写临时文件再原子替换） */
    public function save(array $state): array
    {
        $state = $this->normalize($state);
        $state['updatedAt'] = date('c');

        $tmp = $this->file . '.tmp.' . getmypid();
        $json = json_encode($state, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
        if ($json === false) {
            throw new RuntimeException('状态序列化失败');
        }

        $fp = @fopen($tmp, 'wb');
        if ($fp === false) {
            throw new RuntimeException('无法写入数据文件，请检查 data 目录权限');
        }
        try {
            if (flock($fp, LOCK_EX)) {
                fwrite($fp, $json);
                fflush($fp);
                flock($fp, LOCK_UN);
            } else {
                throw new RuntimeException('获取文件锁失败');
            }
        } finally {
            fclose($fp);
        }

        if (!@rename($tmp, $this->file)) {
            @unlink($tmp);
            throw new RuntimeException('保存数据文件失败');
        }

        $this->cache = $state;
        return $state;
    }

    /** 保存单个自定义驱动 */
    public function putDriver(string $id, string $code, array $meta = []): array
    {
        $id = $this->sanitizeId($id);
        if ($code === '') {
            throw new InvalidArgumentException('驱动代码不能为空');
        }
        if (strlen($code) > $this->maxDriverSize) {
            throw new InvalidArgumentException('驱动代码超过大小限制');
        }
        if (stripos($code, 'DriverHost.register') === false) {
            throw new InvalidArgumentException('代码中未找到 DriverHost.register 调用');
        }

        $state = $this->load();
        $entry = [
            'id'        => $id,
            'code'      => $code,
            'meta'      => $this->cleanMeta($meta),
            'addedAt'   => time(),
        ];

        $replaced = false;
        foreach ($state['customDrivers'] as $i => $d) {
            if (($d['id'] ?? '') === $id) {
                $state['customDrivers'][$i] = $entry;
                $replaced = true;
                break;
            }
        }
        if (!$replaced) {
            $state['customDrivers'][] = $entry;
        }
        $this->save($state);
        return $entry;
    }

    public function deleteDriver(string $id): array
    {
        $state = $this->load();
        $state['customDrivers'] = array_values(array_filter(
            $state['customDrivers'],
            static fn(array $d): bool => ($d['id'] ?? '') !== $id
        ));
        return $this->save($state);
    }

    /** 累加指令计数 */
    public function bumpCommand(): array
    {
        $state = $this->load();
        $state['commandCount'] = (int) ($state['commandCount'] ?? 0) + 1;
        return $this->save($state);
    }

    public function reset(): array
    {
        return $this->save(self::defaults());
    }

    /* ---------------- 内部 ---------------- */

    private function ensureDir(): void
    {
        if (!is_dir($this->dir)) {
            @mkdir($this->dir, 0775, true);
        }
        if (!is_dir($this->dir)) {
            throw new RuntimeException('数据目录创建失败: ' . $this->dir);
        }
        // 阻止数据文件被直接访问
        $guard = $this->dir . '/index.html';
        if (!is_file($guard)) {
            @file_put_contents($guard, '<!doctype html><title>403</title>');
        }
        $htaccess = $this->dir . '/.htaccess';
        if (!is_file($htaccess)) {
            @file_put_contents($htaccess, "Require all denied\nDeny from all\n");
        }
    }

    private function normalize(array $state): array
    {
        $d = self::defaults();
        $state['devices'] = isset($state['devices']) && is_array($state['devices'])
            ? array_values(array_filter($state['devices'], [self::class, 'isDeviceRecord']))
            : [];
        $state['customDrivers'] = isset($state['customDrivers']) && is_array($state['customDrivers'])
            ? array_values(array_filter($state['customDrivers'], [self::class, 'isDriverRecord']))
            : [];
        $state['templates'] = isset($state['templates']) && is_array($state['templates'])
            ? array_slice(array_values($state['templates']), 0, 20)
            : [];

        // 设备画像：记录某台设备（VID:PID 或名称）平时用哪个驱动，连接时优先复用
        $state['deviceProfiles'] = isset($state['deviceProfiles']) && is_array($state['deviceProfiles'])
            ? array_slice(array_values(array_filter($state['deviceProfiles'], [self::class, 'isProfileRecord'])), 0, 40)
            : [];

        // 适配需求池
        $state['requests'] = isset($state['requests']) && is_array($state['requests'])
            ? array_slice(array_values(array_filter($state['requests'], [self::class, 'isRequestRecord'])), 0, 100)
            : [];

        $settings = isset($state['settings']) && is_array($state['settings']) ? $state['settings'] : [];
        $state['settings'] = [
            'autoConnect'      => (bool) ($settings['autoConnect'] ?? $d['settings']['autoConnect']),
            'confirmMacro'     => (bool) ($settings['confirmMacro'] ?? $d['settings']['confirmMacro']),
            'keepLog'          => (bool) ($settings['keepLog'] ?? $d['settings']['keepLog']),
            'logLimit'         => max(20, min(1000, (int) ($settings['logLimit'] ?? $d['settings']['logLimit']))),
            'defaultTransport' => in_array($settings['defaultTransport'] ?? '', ['hid', 'ble', 'serial', 'usb', 'demo'], true)
                ? $settings['defaultTransport']
                : 'hid',
        ];

        $state['commandCount'] = max(0, (int) ($state['commandCount'] ?? 0));
        $state['updatedAt'] = $state['updatedAt'] ?? null;

        return $state;
    }

    private static function isDeviceRecord($d): bool
    {
        return is_array($d) && isset($d['id']) && is_string($d['id']) && $d['id'] !== ''
            && isset($d['transport']) && is_string($d['transport']);
    }

    private static function isDriverRecord($d): bool
    {
        return is_array($d) && isset($d['id'], $d['code'])
            && is_string($d['id']) && is_string($d['code']) && $d['code'] !== '';
    }

    private static function isProfileRecord($p): bool
    {
        return is_array($p) && isset($p['key'], $p['driverId'])
            && is_string($p['key']) && $p['key'] !== ''
            && is_string($p['driverId']) && $p['driverId'] !== '';
    }

    private static function isRequestRecord($r): bool
    {
        return is_array($r) && isset($r['id'], $r['name'])
            && is_string($r['id']) && $r['id'] !== ''
            && is_string($r['name']) && $r['name'] !== '';
    }

    /** 登记一条适配需求（同名同 VID/PID 只保留一条，重复提交则刷新备注与时间） */
    public function putRequest(array $req): array
    {
        $name = trim((string) ($req['name'] ?? ''));
        if ($name === '') {
            throw new InvalidArgumentException('设备名称不能为空');
        }
        $entry = [
            'id'        => (string) ($req['id'] ?? ''),
            'name'      => mb_substr($name, 0, 120),
            'transport' => in_array($req['transport'] ?? '', ['hid', 'ble', 'serial', 'usb', 'demo'], true)
                ? (string) $req['transport'] : 'hid',
            'vendorId'  => self::toHexInt($req['vendorId'] ?? null),
            'productId' => self::toHexInt($req['productId'] ?? null),
            'note'      => mb_substr(trim((string) ($req['note'] ?? '')), 0, 400),
            'source'    => (($req['source'] ?? '') === 'auto') ? 'auto' : 'manual',
            'at'        => time(),
        ];
        $entry['id'] = preg_replace('/[^a-zA-Z0-9\-]/', '', $entry['id']) ?? '';
        if ($entry['id'] === '') {
            $entry['id'] = 'req-' . bin2hex(random_bytes(4));
        }

        $state = $this->load();
        $list = $state['requests'];
        $replaced = false;
        foreach ($list as $i => $old) {
            $sameId = ($old['id'] ?? '') === $entry['id'];
            $sameDevice = strcasecmp((string) ($old['name'] ?? ''), $entry['name']) === 0
                && ($old['transport'] ?? '') === $entry['transport']
                && (int) ($old['vendorId'] ?? 0) === (int) $entry['vendorId']
                && (int) ($old['productId'] ?? 0) === (int) $entry['productId'];
            if ($sameId || $sameDevice) {
                $entry['id'] = $old['id'] ?? $entry['id'];
                $entry['at'] = (int) ($old['at'] ?? $entry['at']);
                $list[$i] = $entry;
                $replaced = true;
                break;
            }
        }
        if (!$replaced) {
            array_unshift($list, $entry);
        }
        $state['requests'] = array_slice($list, 0, 100);
        $this->save($state);
        return $entry;
    }

    public function deleteRequest(string $id): array
    {
        $state = $this->load();
        $state['requests'] = array_values(array_filter(
            $state['requests'],
            static fn(array $r): bool => ($r['id'] ?? '') !== $id
        ));
        return $this->save($state);
    }

    private static function toHexInt($v): int
    {
        if ($v === null || $v === '') {
            return 0;
        }
        if (is_string($v)) {
            $v = trim($v);
            $v = preg_replace('/^0x/i', '', $v) ?? '';
            if ($v === '' || !preg_match('/^[0-9a-fA-F]{1,8}$/', $v)) {
                return 0;
            }
            return (int) hexdec($v);
        }
        return max(0, (int) $v);
    }

    private function cleanMeta(array $meta): array
    {
        $out = [];
        foreach (['name', 'transport', 'category', 'version', 'description'] as $k) {
            if (isset($meta[$k]) && is_scalar($meta[$k])) {
                $out[$k] = mb_substr((string) $meta[$k], 0, 200);
            }
        }
        // 保留驱动库匹配规则，供界面展示与自动匹配
        if (isset($meta['match']) && is_array($meta['match'])) {
            $m = [];
            foreach (['vendorIds', 'productIds'] as $k) {
                if (isset($meta['match'][$k]) && is_array($meta['match'][$k])) {
                    $m[$k] = array_slice(array_values(array_filter(
                        array_map('intval', $meta['match'][$k]),
                        static fn(int $v): bool => $v > 0
                    )), 0, 20);
                }
            }
            foreach (['namePatterns', 'usages', 'transports'] as $k) {
                if (isset($meta['match'][$k]) && is_array($meta['match'][$k])) {
                    $m[$k] = array_slice(array_values(array_filter(
                        array_map(static fn($v): string => (string) $v, $meta['match'][$k]),
                        static fn(string $v): bool => $v !== ''
                    )), 0, 10);
                }
            }
            if ($m !== []) {
                $out['match'] = $m;
            }
        }
        return $out;
    }

    private function sanitizeId(string $id): string
    {
        $id = preg_replace('/[^a-z0-9\-]/i', '', $id) ?? '';
        if ($id === '') {
            throw new InvalidArgumentException('驱动 ID 不合法');
        }
        return strtolower($id);
    }
}
