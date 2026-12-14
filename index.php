<?php
declare(strict_types=1);

$config = require __DIR__ . '/config.php';
require __DIR__ . '/lib/store.php';

$version = htmlspecialchars((string) $config['version'], ENT_QUOTES, 'UTF-8');
$appName = htmlspecialchars((string) $config['app_name'], ENT_QUOTES, 'UTF-8');
$appSub  = htmlspecialchars((string) $config['app_sub'], ENT_QUOTES, 'UTF-8');

$storeError = '';
$state = DataStore::defaults();
try {
    $store = new DataStore($config);
    $state = $store->load();
} catch (Throwable $e) {
    $storeError = $e->getMessage();
}

$deviceCount = count($state['devices']);
$driverCount = count($state['customDrivers']);
$commandCount = (int) $state['commandCount'];
$initialStateJson = json_encode(
    $state,
    JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT
);
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title><?= $appName ?> · <?= $appSub ?></title>
<link rel="icon" type="image/svg+xml" href="assets/brand/logo.svg">
<link rel="stylesheet" href="styles/fluent.css">
<link rel="stylesheet" href="styles/app.css">
</head>
<body>
<div class="mica-layer"></div>
<div class="mica-grain"></div>

<!-- ============ SVG 图标集 ============ -->
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <defs>
    <symbol id="i-logo" viewBox="0 0 24 24"><path d="M12 2.5 20 7v10l-8 4.5L4 17V7l8-4.5Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="currentColor" opacity=".9"/><path d="M12 2.5V9m0 6v6.5M4 7l5.5 3.2M20 7l-5.5 3.2" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".55"/></symbol>
    <symbol id="i-home" viewBox="0 0 24 24"><path d="M3.5 10.5 12 4l8.5 6.5V19a1 1 0 0 1-1 1h-5v-6h-5v6h-5a1 1 0 0 1-1-1v-8.5Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></symbol>
    <symbol id="i-devices" viewBox="0 0 24 24"><rect x="3" y="4.5" width="13" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 17.5h6M11 14.5v3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><rect x="15.5" y="11" width="5.5" height="8.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.5"/></symbol>
    <symbol id="i-cursor" viewBox="0 0 24 24"><path d="m5 3 14.5 8.8-6.6 1.3-2.7 6.4L5 3Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></symbol>
    <symbol id="i-puzzle" viewBox="0 0 24 24"><path d="M9.5 3.5h3.2v2.2a1.8 1.8 0 1 0 3.6 0V3.5h3.2v3.2h2.2v3.4h-2.2a1.8 1.8 0 1 0 0 3.6h2.2v3.4h-3.2v-2.2a1.8 1.8 0 1 0-3.6 0v2.2H9.5v-3.3H6.2v-3.4h3.3V6.7H6.2V3.5h3.3Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></symbol>
    <symbol id="i-code" viewBox="0 0 24 24"><path d="m8.5 7.5-4.5 4.5 4.5 4.5m7-9 4.5 4.5-4.5 4.5m-2.5-11.5-2 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-settings" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 2.8v2.4m0 13.6v2.4M21.2 12h-2.4M5.2 12H2.8m16.2-6.5-1.7 1.7M6.7 17.3l-1.7 1.7m13 0-1.7-1.7M6.7 6.7 5 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></symbol>
    <symbol id="i-mouse" viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 2.5v7" fill="none" stroke="currentColor" stroke-width="1.6"/></symbol>
    <symbol id="i-keyboard" viewBox="0 0 24 24"><rect x="2" y="5.5" width="20" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 9h1.5m3 0h1.5m3 0h1.5m3 0h1.5M5.5 12h1.5m3 0h1.5m3 0h1.5m3 0h1.5M8 15h8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
    <symbol id="i-gamepad" viewBox="0 0 24 24"><path d="M7.5 8h9a4.5 4.5 0 0 1 4.4 3.6l1 5.2a2.3 2.3 0 0 1-3.8 2l-2.4-2H8.3l-2.4 2a2.3 2.3 0 0 1-3.8-2l1-5.2A4.5 4.5 0 0 1 7.5 8Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 11v4m-2-2h4m6.5-1h.01m2.5 2h.01" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></symbol>
    <symbol id="i-bluetooth" viewBox="0 0 24 24"><path d="m7 7 10 10-5 4V3l5 4L7 17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-usb" viewBox="0 0 24 24"><path d="M12 2v13m0 0-3-3m3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><rect x="9" y="14" width="6" height="4" rx="1" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M11 18v4m2-4v4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
    <symbol id="i-refresh" viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-.7 4.3M20 5v6h-6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></symbol>
    <symbol id="i-copy" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" stroke-width="1.6"/></symbol>
    <symbol id="i-check" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-play" viewBox="0 0 24 24"><path d="M8 5.5 18 12 8 18.5v-13Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></symbol>
    <symbol id="i-stop" viewBox="0 0 24 24"><rect x="6.5" y="6.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/></symbol>
    <symbol id="i-trash" viewBox="0 0 24 24"><path d="M4.5 7h15M9 7V4.5h6V7m-9 0 .8 12.5a1.5 1.5 0 0 0 1.5 1.4h7.4a1.5 1.5 0 0 0 1.5-1.4L18 7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-download" viewBox="0 0 24 24"><path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-upload" viewBox="0 0 24 24"><path d="M12 15V3m0 0L8 7m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-search" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="m15.5 15.5 4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></symbol>
    <symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 11v6m0-9.5h.01" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></symbol>
    <symbol id="i-warning" viewBox="0 0 24 24"><path d="M12 3.5 21.5 20H2.5L12 3.5Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 9v5m0 3h.01" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></symbol>
    <symbol id="i-error" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m9 9 6 6m0-6-6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></symbol>
    <symbol id="i-success" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m8 12.3 2.7 2.7L16.5 9" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-close" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
    <symbol id="i-min" viewBox="0 0 24 24"><path d="M5 12h14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
    <symbol id="i-max" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1" fill="none" stroke="currentColor" stroke-width="1.5"/></symbol>
    <symbol id="i-link" viewBox="0 0 24 24"><path d="M9.5 14.5 14.5 9.5M8 11.5 6.2 13.3a3.4 3.4 0 0 0 4.8 4.8l1.8-1.8m3.2-3.2 1.8-1.8a3.4 3.4 0 0 0-4.8-4.8l-1.8 1.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></symbol>
    <symbol id="i-wifi" viewBox="0 0 24 24"><path d="M2.5 9a14 14 0 0 1 19 0M5.8 12.6a9.4 9.4 0 0 1 12.4 0M9 16.2a4.6 4.6 0 0 1 6 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="19.5" r="1" fill="currentColor"/></symbol>
    <symbol id="i-terminal" viewBox="0 0 24 24"><rect x="2.5" y="4" width="19" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="m6.5 9 2.5 2.5L6.5 14m5 0h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-send" viewBox="0 0 24 24"><path d="M21 3 10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5 21 3Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></symbol>
    <symbol id="i-sparkle" viewBox="0 0 24 24"><path d="m12 2 1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9L12 2Zm7 14 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></symbol>
    <symbol id="i-inventory" viewBox="0 0 24 24"><path d="M4 7.5 12 3.5l8 4v9l-8 4-8-4v-9Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M4 7.5 12 11.5l8-4M12 11.5V20" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 5.5 16 9.5" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".5"/></symbol>
    <symbol id="i-gauge" viewBox="0 0 24 24"><path d="M3.6 18a9 9 0 1 1 16.8 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="m12 14 4.2-4.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="14" r="1.6" fill="currentColor"/></symbol>
    <symbol id="i-flag" viewBox="0 0 24 24"><path d="M6 21V4m0 0 4.4 2.2L16 4l3 1.4v7.4L16 11.4 10.4 13.6 6 11.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="i-bulb" viewBox="0 0 24 24"><path d="M9 17.5a6.5 6.5 0 1 1 6 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M9.5 17.5h5M10 20.5h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
    <symbol id="i-headset" viewBox="0 0 24 24"><path d="M4 15v-3a8 8 0 0 1 16 0v3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><rect x="3" y="13" width="5" height="8" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="16" y="13" width="5" height="8" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.6"/></symbol>
    <symbol id="i-battery" viewBox="0 0 24 24"><rect x="2.5" y="7" width="17" height="10" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M21.5 10.5v3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M5.5 10.5h9v3h-9Z" fill="currentColor"/></symbol>
    <symbol id="i-mic" viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
    <symbol id="i-volume" viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
    <symbol id="i-power" viewBox="0 0 24 24"><path d="M12 3v8M6.6 6.6a8 8 0 1 0 10.8 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
    <symbol id="i-more" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/></symbol>
    <symbol id="i-list" viewBox="0 0 24 24"><path d="M9 6.5h11M9 12h11M9 17.5h11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="4.5" cy="6.5" r="1.1" fill="currentColor"/><circle cx="4.5" cy="12" r="1.1" fill="currentColor"/><circle cx="4.5" cy="17.5" r="1.1" fill="currentColor"/></symbol>
  </defs>
</svg>

<div class="app">
  <!-- ============ 标题栏 ============ -->
  <header class="titlebar">
    <span class="titlebar-mark"><svg width="18" height="18"><use href="#i-logo"/></svg></span>
    <span class="titlebar-name"><?= $appName ?></span>
    <span class="titlebar-sep"></span>
    <span class="titlebar-context" id="titleContext">概览</span>
    <span class="titlebar-spacer"></span>
    <button class="titlebar-btn" id="btnHelp" title="使用说明"><svg width="15" height="15"><use href="#i-info"/></svg></button>
    <button class="titlebar-btn" title="最小化"><svg width="15" height="15"><use href="#i-min"/></svg></button>
    <button class="titlebar-btn" title="最大化"><svg width="13" height="13"><use href="#i-max"/></svg></button>
    <button class="titlebar-btn close" title="关闭"><svg width="15" height="15"><use href="#i-close"/></svg></button>
  </header>

  <!-- ============ 导航 ============ -->
  <nav class="nav">
    <div class="nav-section">工作区</div>
    <button class="nav-item active" data-page="dashboard"><svg width="18" height="18"><use href="#i-home"/></svg>概览</button>
    <button class="nav-item" data-page="devices"><svg width="18" height="18"><use href="#i-devices"/></svg>设备管理<span class="nav-badge" id="navDeviceCount">0</span></button>
    <button class="nav-item" data-page="inventory"><svg width="18" height="18"><use href="#i-inventory"/></svg>设备库<span class="nav-badge" id="navRequestCount">0</span></button>
    <button class="nav-item" data-page="control"><svg width="18" height="18"><use href="#i-cursor"/></svg>实时控制台</button>
    <button class="nav-item" data-page="tester"><svg width="18" height="18"><use href="#i-gauge"/></svg>测试台</button>

    <div class="nav-section">扩展</div>
    <button class="nav-item" data-page="drivers"><svg width="18" height="18"><use href="#i-puzzle"/></svg>驱动库<span class="nav-badge" id="navDriverCount">0</span></button>
    <button class="nav-item" data-page="templates"><svg width="18" height="18"><use href="#i-sparkle"/></svg>模板工坊</button>

    <div class="nav-spacer"></div>
    <div class="nav-foot">
      <button class="nav-item" data-page="settings"><svg width="18" height="18"><use href="#i-settings"/></svg>设置</button>
    </div>
  </nav>

  <!-- ============ 主内容 ============ -->
  <main class="main">
    <!-- 概览 -->
    <section class="page" data-page="dashboard">
      <div class="page-head">
        <div class="page-title">概览</div>
        <p class="page-desc">统一管理无线输入设备与自定义驱动，一行命令即可接管你的硬件。</p>
      </div>

      <div class="hero hero-landing">
        <div class="hero-icon"><svg width="30" height="30"><use href="#i-logo"/></svg></div>
        <div style="min-width:0;flex:1">
          <h2>插上设备，打开网页就能调</h2>
          <p>WebHID / Web Bluetooth / Web Serial / WebUSB 在浏览器里直接读写硬件，不装驱动、不留后台进程。<br>
             驱动库里没有你的设备？描述一下，让 AI 现场写一个出来。</p>
          <div class="hero-metrics">
            <span><b id="heroDrivers">0</b> 个驱动</span>
            <span><b id="heroCovered">0</b> 台设备已适配</span>
            <span><b id="heroPending">0</b> 台待适配</span>
          </div>
        </div>
        <div class="hero-actions">
          <button class="btn btn-accent" id="dashConnect"><svg width="15" height="15"><use href="#i-plus"/></svg>连接设备</button>
          <button class="btn" id="dashDemo"><svg width="15" height="15"><use href="#i-play"/></svg>看演示</button>
          <button class="btn btn-subtle btn-icon" id="dashTest" title="能力检测"><svg width="15" height="15"><use href="#i-refresh"/></svg></button>
        </div>
      </div>

      <div class="section-title">三步开始 <span class="section-note">全程不需要下载安装包</span></div>
      <div class="grid grid-3">
        <div class="step-card">
          <div class="step-idx">01</div>
          <div class="step-title">用 Chrome 或 Edge 打开</div>
          <div class="step-desc">桌面端 Chromium 内核浏览器（89+）才提供 WebHID。Safari 与 Firefox 不支持设备接口。</div>
        </div>
        <div class="step-card">
          <div class="step-idx">02</div>
          <div class="step-title">点「连接设备」选中硬件</div>
          <div class="step-desc">鼠标、键盘、手柄、BLE 传感器、串口模块都能接。选中一次即完成授权，之后可反复连接。</div>
        </div>
        <div class="step-card">
          <div class="step-idx">03</div>
          <div class="step-title">自动匹配驱动</div>
          <div class="step-desc">平台按 VID/PID、设备名、HID 用途检索驱动库。命中即绑定，没命中就引导你生成一个。</div>
        </div>
      </div>

      <div class="section-title">能调什么 <span class="section-note">驱动声明能力，控制台自动生成控件</span></div>
      <div class="cap-matrix" id="capMatrix"></div>

      <div class="section-title">运行状况</div>
      <div class="grid grid-4">
        <div class="stat">
          <div class="stat-label"><svg width="14" height="14"><use href="#i-link"/></svg>浏览器设备 API</div>
          <div class="stat-value" id="statBridge" style="color:var(--c-warning)">检测中</div>
          <div class="stat-foot" id="statBridgeFoot">正在检测可用接口</div>
        </div>
        <div class="stat">
          <div class="stat-label"><svg width="14" height="14"><use href="#i-devices"/></svg>已绑定设备</div>
          <div class="stat-value" id="statDevices">0</div>
          <div class="stat-foot">支持鼠标 / 键盘 / 手柄</div>
        </div>
        <div class="stat">
          <div class="stat-label"><svg width="14" height="14"><use href="#i-puzzle"/></svg>已加载驱动</div>
          <div class="stat-value" id="statDrivers">0</div>
          <div class="stat-foot">含内置与自定义驱动</div>
        </div>
        <div class="stat">
          <div class="stat-label"><svg width="14" height="14"><use href="#i-terminal"/></svg>本会话指令</div>
          <div class="stat-value" id="statCommands">0</div>
          <div class="stat-foot">成功执行的控制指令</div>
        </div>
      </div>

      <div class="section-title">最近设备</div>
      <div id="recentDevices"></div>

      <div class="section-title">常见问题</div>
      <div class="faq">
        <details>
          <summary><span>为什么网页不能把鼠标当系统鼠标去移动光标？</span><svg width="14" height="14"><use href="#i-plus"/></svg></summary>
          <div class="faq-body">浏览器出于安全考虑，不允许网页劫持系统输入。PageSteer 操作的是「设备本身」——读写 HID 报告、GATT 特征值、串口字节流，以及设备上的宏、灯效、DPI 等配置，而不是模拟系统光标。</div>
        </details>
        <details>
          <summary><span>需要什么浏览器？</span><svg width="14" height="14"><use href="#i-plus"/></svg></summary>
          <div class="faq-body">桌面端 Chrome / Edge / Brave / Opera（Chromium 89+）。Safari 与 Firefox 未开放 WebHID，无法连接 HID 设备。页面必须运行在 HTTPS 或 localhost 下，否则所有设备接口都会被浏览器禁用。</div>
        </details>
        <details>
          <summary><span>我的设备没被收录怎么办？</span><svg width="14" height="14"><use href="#i-plus"/></svg></summary>
          <div class="faq-body">两种做法：在「模板工坊」里点「从浏览器选择设备」，平台自动读出名称与 VID/PID，生成一份提示词发给 AI，把返回代码粘回来即可；或者在「设备库」里把设备登记为适配需求，稍后统一处理。</div>
        </details>
        <details>
          <summary><span>改完的设置会保存吗？</span><svg width="14" height="14"><use href="#i-plus"/></svg></summary>
          <div class="faq-body">设备绑定、自定义驱动、模板与适配需求都会写入服务端 <span class="mono">data/state.json</span>，换个浏览器打开也还在。设备侧的改动是否持久，取决于厂商固件是否提供板载存储——大部分需要重新下发的配置会在驱动里明确标注。</div>
        </details>
        <details>
          <summary><span>关掉页面后台还会跑吗？</span><svg width="14" height="14"><use href="#i-plus"/></svg></summary>
          <div class="faq-body">不会。所有硬件通信都发生在当前标签页里，关闭即断开，没有任何常驻服务或开机自启项。</div>
        </details>
      </div>
    </section>

    <!-- 设备管理 -->
    <section class="page page-devices" data-page="devices" hidden>
      <div class="page-head">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap">
          <div>
            <div class="page-title">设备管理</div>
            <p class="page-desc">连接设备后平台按 VID/PID 自动匹配驱动；已适配的型号可以直接从下方「专用驱动」一键接入。</p>
          </div>
          <div class="page-actions">
            <button class="btn" id="btnMatchCheck"><svg width="15" height="15"><use href="#i-search"/></svg>查询驱动库</button>
            <button class="btn btn-accent" id="btnScan"><svg width="15" height="15"><use href="#i-plus"/></svg>连接新设备</button>
          </div>
        </div>
      </div>

      <div class="dev-toolbar">
        <div class="dev-seg">
          <button class="dev-chip active" data-dev-filter="all">全部<span class="dev-chip-count">0</span></button>
          <button class="dev-chip" data-dev-filter="online">在线<span class="dev-chip-count">0</span></button>
          <button class="dev-chip" data-dev-filter="offline">离线<span class="dev-chip-count">0</span></button>
          <button class="dev-chip" data-dev-filter="unbound">未绑定驱动<span class="dev-chip-count">0</span></button>
        </div>
        <label class="dev-search">
          <svg width="15" height="15"><use href="#i-search"/></svg>
          <input class="input" id="devSearch" placeholder="搜索设备、驱动或 VID/PID" autocomplete="off" spellcheck="false">
        </label>
      </div>

      <div class="section-title">我的设备 <span class="section-note" id="devListHint"></span></div>
      <div class="dev-grid" id="devGrid"></div>
      <div id="devAuthorized"></div>

      <div class="section-title">专用驱动 <span class="section-note" id="devCatalogHint"></span></div>
      <div class="dev-catalog" id="devCatalog"></div>

      <div class="section-title">接入方式 <span class="section-note" id="scanHint">选择一种方式接入设备</span></div>
      <div id="scanResults"></div>
    </section>

    <!-- 设备库 -->
    <section class="page" data-page="inventory" hidden>
      <div class="page-head">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap">
          <div>
            <div class="page-title">设备库</div>
            <p class="page-desc">记录你用浏览器遇到过的每一台设备、驱动库对它的覆盖情况，以及还没被收录、等待适配的缺口。</p>
          </div>
          <div class="page-actions">
            <button class="btn" id="btnInvRefresh"><svg width="15" height="15"><use href="#i-refresh"/></svg>刷新</button>
            <button class="btn btn-accent" id="btnInvProbe"><svg width="15" height="15"><use href="#i-devices"/></svg>读取一台设备</button>
          </div>
        </div>
      </div>

      <div class="grid grid-4">
        <div class="stat">
          <div class="stat-label"><svg width="14" height="14"><use href="#i-inventory"/></svg>已发现设备</div>
          <div class="stat-value" id="invTotal">0</div>
          <div class="stat-foot">连接过或登记过的设备</div>
        </div>
        <div class="stat">
          <div class="stat-label"><svg width="14" height="14"><use href="#i-check"/></svg>已有专用驱动</div>
          <div class="stat-value" id="invDedicated" style="color:var(--c-success)">0</div>
          <div class="stat-foot">能被设备级规则自动认领</div>
        </div>
        <div class="stat">
          <div class="stat-label"><svg width="14" height="14"><use href="#i-puzzle"/></svg>只有通用驱动</div>
          <div class="stat-value" id="invGeneric" style="color:var(--c-warning)">0</div>
          <div class="stat-foot">能用但不认识厂商指令</div>
        </div>
        <div class="stat">
          <div class="stat-label"><svg width="14" height="14"><use href="#i-flag"/></svg>待适配缺口</div>
          <div class="stat-value" id="invPending" style="color:var(--c-danger)">0</div>
          <div class="stat-foot">没有可用驱动，需要生成</div>
        </div>
      </div>

      <div class="section-title">已发现的设备 <span class="section-note" id="invListHint"></span></div>
      <div id="invList"></div>

      <div class="section-title">登记适配需求 <span class="section-note">手头没设备也可以手动填型号，方便以后补驱动</span></div>
      <div class="panel" style="max-width:920px">
        <div class="panel-head"><svg width="16" height="16"><use href="#i-flag"/></svg>新增需求</div>
        <div class="form-stack">
          <div class="form-row">
            <div class="field">
              <label class="field-label" for="invName">设备名称</label>
              <input class="input" id="invName" placeholder="例：罗技 MX Master 3S">
            </div>
            <div class="field">
              <label class="field-label" for="invTransport">通信方式</label>
              <select class="select" id="invTransport">
                <option value="hid">WebHID</option>
                <option value="ble">Web Bluetooth</option>
                <option value="serial">Web Serial</option>
                <option value="usb">WebUSB</option>
              </select>
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label class="field-label" for="invVid">Vendor ID（可选，十六进制）</label>
              <input class="input mono" id="invVid" placeholder="046d">
            </div>
            <div class="field">
              <label class="field-label" for="invPid">Product ID（可选，十六进制）</label>
              <input class="input mono" id="invPid" placeholder="c52b">
            </div>
          </div>
          <div class="field">
            <label class="field-label" for="invNote">期望能力 / 备注（可选）</label>
            <textarea class="textarea" id="invNote" style="min-height:70px" placeholder="例：要能改 DPI、切换滚轮模式、读电量"></textarea>
          </div>
          <div>
            <button class="btn btn-accent" id="btnInvAdd"><svg width="15" height="15"><use href="#i-plus"/></svg>登记需求</button>
          </div>
        </div>
      </div>

      <div class="section-title">需求池 <span class="section-note" id="invReqHint"></span></div>
      <div id="invRequests"></div>
    </section>

    <!-- 实时控制台 -->
    <section class="page" data-page="control" hidden>
      <div class="page-head">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap">
          <div>
            <div class="page-title">实时控制台</div>
            <p class="page-desc">选择已连接设备，界面根据它的驱动自动列出可用命令并生成对应控件。</p>
          </div>
          <div class="page-actions">
            <select class="select" id="ctrlDevice" style="min-width:220px"><option value="">未选择设备</option></select>
            <button class="btn btn-danger" id="btnDisconnect"><svg width="15" height="15"><use href="#i-stop"/></svg>断开</button>
          </div>
        </div>
      </div>

      <div class="infobar infobar-info" style="margin-bottom:18px" id="ctrlEmptyTip">
        <svg width="16" height="16"><use href="#i-info"/></svg>
        <span>还没有连接设备。请先在「设备管理」里连接一台设备并绑定驱动，控制台才会显示对应命令。</span>
      </div>

      <!-- 设备信息卡片：设备身份 + 驱动上报的当前配置 -->
      <div class="panel" id="ctrlSummary" style="margin-bottom:16px" hidden></div>

      <div class="control-layout">
        <div style="display:flex;flex-direction:column;gap:16px">
          <div class="panel">
            <div class="panel-head"><svg width="16" height="16"><use href="#i-sparkle"/></svg>驱动命令 <span class="sub" id="cmdCount">0 个可用命令</span></div>
            <div class="panel-body"><div id="commandPanels"></div></div>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:16px">
          <div class="panel">
            <div class="panel-head"><svg width="16" height="16"><use href="#i-terminal"/></svg>实时数据 <span class="sub">最近收到的数据包</span></div>
            <div class="panel-body">
              <pre class="prompt-view" id="dataView" style="min-height:130px;max-height:220px">暂无数据。</pre>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><svg width="16" height="16"><use href="#i-terminal"/></svg>指令日志 <span class="sub" id="logCount">0 条</span></div>
            <div class="panel-body">
              <div class="log-view" id="logView"></div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 测试台 -->
    <section class="page" data-page="tester" hidden>
      <div class="page-head">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap">
          <div>
            <div class="page-title">测试台</div>
            <p class="page-desc">不连设备也能先用：先在浏览器里验证按键、点击、滚轮是否正常，再接上驱动去排查硬件。</p>
          </div>
          <div class="page-actions">
            <button class="btn" id="btnTesterReset"><svg width="15" height="15"><use href="#i-refresh"/></svg>重置统计</button>
          </div>
        </div>
      </div>

      <div class="tabs" id="testerTabs">
        <button class="tab active" data-tab="keyboard"><svg width="15" height="15"><use href="#i-keyboard"/></svg>键盘测试</button>
        <button class="tab" data-tab="mouse"><svg width="15" height="15"><use href="#i-mouse"/></svg>鼠标测试</button>
        <button class="tab" data-tab="hid"><svg width="15" height="15"><use href="#i-terminal"/></svg>HID 报告监视</button>
      </div>

      <div class="tab-panel" data-tab-panel="keyboard">
        <div class="grid grid-4">
          <div class="stat">
            <div class="stat-label">按键次数</div>
            <div class="stat-value" id="kbPresses">0</div>
            <div class="stat-foot">本次统计内累计</div>
          </div>
          <div class="stat">
            <div class="stat-label">已触发键位</div>
            <div class="stat-value" id="kbDistinct">0</div>
            <div class="stat-foot">不同 code 数量</div>
          </div>
          <div class="stat">
            <div class="stat-label">疑似连击</div>
            <div class="stat-value" id="kbChatter" style="color:var(--c-success)">0</div>
            <div class="stat-foot">同键 60ms 内重复触发</div>
          </div>
          <div class="stat">
            <div class="stat-label">最近按键</div>
            <div class="stat-value mono" id="kbLast" style="font-size:18px">—</div>
            <div class="stat-foot" id="kbLastKey">等待输入</div>
          </div>
        </div>

        <div class="panel" style="margin-top:16px">
          <div class="panel-head"><svg width="16" height="16"><use href="#i-keyboard"/></svg>键位图 <span class="sub">按下的键会亮起并累计次数</span></div>
          <div class="panel-body">
            <div class="keyboard" id="kbBoard"></div>
            <div class="keyboard-hint">
              <span>提示：测的是浏览器收到的键盘事件，与设备是否绑定驱动无关。</span>
              <span id="kbFocusHint"></span>
            </div>
          </div>
        </div>

        <div class="panel" style="margin-top:16px">
          <div class="panel-head"><svg width="16" height="16"><use href="#i-terminal"/></svg>事件流 <span class="sub">code / key</span></div>
          <div class="panel-body"><div class="log-view" id="kbLog" style="height:150px"></div></div>
        </div>
      </div>

      <div class="tab-panel" data-tab-panel="mouse" hidden>
        <div class="mouse-layout">
          <div class="panel">
            <div class="panel-head"><svg width="16" height="16"><use href="#i-mouse"/></svg>画板 <span class="sub">在框内移动、点击、滚动</span></div>
            <div class="panel-body">
              <div class="mouse-pad" id="mousePad">
                <canvas id="mpCanvas"></canvas>
                <span class="mouse-pad-tip">把鼠标移到这里</span>
                <span class="mouse-pad-coords mono" id="mpCoords">0, 0</span>
              </div>
            </div>
          </div>
          <div class="panel">
            <div class="panel-head"><svg width="16" height="16"><use href="#i-gauge"/></svg>读数</div>
            <div class="panel-body"><div class="mouse-stats" id="mouseStats"></div></div>
          </div>
        </div>
      </div>

      <div class="tab-panel" data-tab-panel="hid" hidden>
        <div class="infobar infobar-info" style="margin-bottom:14px">
          <svg width="16" height="16"><use href="#i-info"/></svg>
          <span>这里显示已连接设备上报的原始 input report。需要先在「设备管理」里连接一台设备；没有设备时这里保持空白。</span>
        </div>
        <div class="panel">
          <div class="panel-head"><svg width="16" height="16"><use href="#i-terminal"/></svg>原始报告 <span class="sub" id="hidCount">0 包</span></div>
          <div class="panel-body"><pre class="prompt-view" id="hidStream" style="min-height:260px;max-height:420px">等待设备数据…</pre></div>
        </div>
      </div>
    </section>

    <!-- 驱动库 -->
    <section class="page" data-page="drivers" hidden>
      <div class="page-head">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap">
          <div>
            <div class="page-title">驱动库</div>
            <p class="page-desc">内置驱动开箱即用；自定义驱动由 AI 生成后导入。每张驱动卡片下面列出它适配的设备规则，连接设备时平台按这些规则自动认领设备。</p>
          </div>
          <div class="page-actions">
            <button class="btn" id="btnRefreshDrivers"><svg width="15" height="15"><use href="#i-refresh"/></svg>重载</button>
            <button class="btn btn-accent" data-goto="templates"><svg width="15" height="15"><use href="#i-plus"/></svg>新建驱动</button>
          </div>
        </div>
      </div>
      <div class="section-title">全部驱动 <span class="section-note" id="driverHint"></span></div>
      <div class="grid grid-3" id="driverGrid"></div>
    </section>

    <!-- 模板工坊 -->
    <section class="page" data-page="templates" hidden>
      <div class="page-head">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap">
          <div>
            <div class="page-title">模板工坊</div>
            <p class="page-desc">描述你的设备，生成一份让 AI 直接写出可用驱动的提示词，再把代码粘回来加载。</p>
          </div>
          <div class="page-actions">
            <button class="btn" id="btnPickDevice"><svg width="15" height="15"><use href="#i-devices"/></svg>从浏览器选择设备</button>
            <button class="btn btn-accent" id="btnGenPromptTop"><svg width="15" height="15"><use href="#i-sparkle"/></svg>生成提示词</button>
          </div>
        </div>
      </div>

      <div class="infobar infobar-info" style="margin-bottom:18px">
        <svg width="16" height="16"><use href="#i-info"/></svg>
        <span>点「从浏览器选择设备」，会在系统选择器里读到你设备的名称、VID/PID 和 HID 用途，并自动填好下面的模板——不用手打。</span>
      </div>

      <div class="stepper">
        <span class="step done"><span class="step-num">1</span>填写设备模板</span><span class="step-line"></span>
        <span class="step" id="step2"><span class="step-num">2</span>复制提示词给 AI</span><span class="step-line"></span>
        <span class="step" id="step3"><span class="step-num">3</span>导入驱动代码</span>
      </div>

      <div class="template-layout">
        <div class="panel">
          <div class="panel-head"><svg width="16" height="16"><use href="#i-sparkle"/></svg>设备模板</div>
          <div class="form-stack">
            <div class="form-row">
              <div class="field">
                <label class="field-label" for="tplName">设备名称</label>
                <input class="input" id="tplName" placeholder="例：罗技 MX Master 3S" value="我的无线设备">
              </div>
              <div class="field">
                <label class="field-label" for="tplId">驱动 ID</label>
                <input class="input mono" id="tplId" placeholder="小写字母与短横线" value="my-device">
              </div>
            </div>

            <div class="form-row">
              <div class="field">
                <label class="field-label" for="tplCategory">设备类别</label>
                <select class="select" id="tplCategory">
                  <option value="input">输入设备（鼠标 / 键盘 / 触控）</option>
                  <option value="game">游戏外设（手柄 / 方向盘 / 飞行摇杆）</option>
                  <option value="media">影音设备（音量 / 播放 / 灯光）</option>
                  <option value="smart">智能家居 / 物联网</option>
                  <option value="custom">其他自定义设备</option>
                </select>
              </div>
              <div class="field">
                <label class="field-label" for="tplTransport">通信方式</label>
                <select class="select" id="tplTransport">
                  <option value="hid">WebHID（读写 HID 报告）</option>
                  <option value="ble">Web Bluetooth（GATT 特征）</option>
                  <option value="serial">Web Serial（串口字节流）</option>
                  <option value="usb">WebUSB（USB 控制传输）</option>
                  <option value="http">HTTP / WebSocket 接口</option>
                </select>
              </div>
            </div>

            <div class="field">
              <label class="field-label" for="tplDesc">设备描述与期望行为</label>
              <textarea class="textarea" id="tplDesc" placeholder="尽量具体，例如：左边滚轮调节音量，侧键切换桌面，长按主键触发宏……">这是一个自定义无线设备，希望它能提供基础控制能力，并支持宏按键。</textarea>
              <span class="field-hint">描述越具体，AI 生成的驱动越贴合你的需求。</span>
            </div>

            <div class="field">
              <label class="field-label">需要的能力（可多选）</label>
              <div class="cap-list" id="capList">
                <label class="cap-chip on"><input type="checkbox" class="check" value="move" checked>光标移动</label>
                <label class="cap-chip on"><input type="checkbox" class="check" value="click" checked>鼠标点击</label>
                <label class="cap-chip"><input type="checkbox" class="check" value="scroll">滚轮</label>
                <label class="cap-chip on"><input type="checkbox" class="check" value="key" checked>键盘按键</label>
                <label class="cap-chip"><input type="checkbox" class="check" value="text">文本输入</label>
                <label class="cap-chip"><input type="checkbox" class="check" value="macro">组合宏</label>
                <label class="cap-chip"><input type="checkbox" class="check" value="media">媒体控制</label>
                <label class="cap-chip"><input type="checkbox" class="check" value="rgb">灯光 / RGB</label>
                <label class="cap-chip"><input type="checkbox" class="check" value="battery">电量状态</label>
                <label class="cap-chip"><input type="checkbox" class="check" value="custom">自定义指令</label>
              </div>
            </div>

            <div class="field">
              <label class="field-label" for="tplExtra">额外约束（可选）</label>
              <input class="input" id="tplExtra" placeholder="例：只使用 ctx.send 调用，不要引入外部依赖">
            </div>

            <div style="display:flex;gap:8px">
              <button class="btn btn-accent" id="btnGenPrompt" style="flex:1"><svg width="15" height="15"><use href="#i-sparkle"/></svg>生成提示词</button>
              <button class="btn" id="btnSaveTpl" title="保存模板到本地"><svg width="15" height="15"><use href="#i-download"/></svg></button>
            </div>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:16px;min-width:0">
          <div class="panel">
            <div class="panel-head">
              <svg width="16" height="16"><use href="#i-code"/></svg>AI 提示词
              <span class="sub"><span id="promptLen">0</span> 字符</span>
            </div>
            <div class="panel-body">
              <pre class="prompt-view" id="promptView">填写左侧设备模板后点击「生成提示词」。

生成的提示词包含：
  · 完整的驱动接口规范
  · 设备元数据与能力要求
  · 可参考的内置驱动示例
  · 明确的代码格式约束

复制后发给任意 AI，让它输出驱动代码即可。</pre>
              <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
                <button class="btn btn-accent" id="btnCopyPrompt"><svg width="15" height="15"><use href="#i-copy"/></svg>复制提示词</button>
                <button class="btn" id="btnDownloadPrompt"><svg width="15" height="15"><use href="#i-download"/></svg>下载 .txt</button>
              </div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><svg width="16" height="16"><use href="#i-upload"/></svg>导入 AI 生成的驱动</div>
            <div class="panel-body">
              <div class="infobar" style="margin-bottom:12px">
                <svg width="16" height="16"><use href="#i-info"/></svg>
                <span>把 AI 返回的完整 JavaScript 代码粘贴到下方（或选择 .js 文件）。加载前会做结构与安全检查。</span>
              </div>
              <textarea class="textarea mono" id="driverCode" style="min-height:130px" placeholder="在这里粘贴驱动 JavaScript 代码…"></textarea>
              <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
                <button class="btn btn-accent" id="btnImportDriver"><svg width="15" height="15"><use href="#i-plus"/></svg>校验并加载</button>
                <button class="btn" id="btnPickFile"><svg width="15" height="15"><use href="#i-upload"/></svg>选择 .js 文件</button>
                <input type="file" id="driverFile" accept=".js,text/javascript" hidden>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 设置 -->
    <section class="page" data-page="settings" hidden>
      <div class="page-head">
        <div class="page-title">设置</div>
        <p class="page-desc">连接首选项与本地数据存储配置。修改后点击应用。</p>
      </div>

      <div class="panel" style="max-width:760px">
        <div class="panel-head"><svg width="16" height="16"><use href="#i-link"/></svg>连接首选项</div>
        <div class="settings-row">
          <div class="settings-info">
            <div class="settings-title">默认传输层</div>
            <div class="settings-desc">连接设备时优先使用的浏览器 API，可在连接对话框里临时切换。</div>
          </div>
          <select class="select" id="setTransport" style="max-width:220px">
            <option value="hid">WebHID（鼠标 / 键盘 / HID）</option>
            <option value="ble">Web Bluetooth（BLE）</option>
            <option value="serial">Web Serial（串口）</option>
            <option value="usb">WebUSB（USB）</option>
          </select>
        </div>
        <div class="settings-row">
          <div class="settings-info">
            <div class="settings-title">启动时自动恢复设备</div>
            <div class="settings-desc">打开页面时自动重连上次已授权的设备（需浏览器允许）。</div>
          </div>
          <button class="switch" id="setAutoConnect" role="switch" aria-checked="false"></button>
        </div>
        <div class="settings-row">
          <div class="settings-info">
            <div class="settings-title">执行前确认高危操作</div>
            <div class="settings-desc">发送组合键与批量宏之前弹出确认对话框。</div>
          </div>
          <button class="switch" id="setConfirmMacro" role="switch" aria-checked="true"></button>
        </div>
        <div class="settings-row">
          <div class="settings-info">
            <div class="settings-title">保留指令日志</div>
            <div class="settings-desc">在控制台中保留最近 200 条指令记录。</div>
          </div>
          <button class="switch" id="setKeepLog" role="switch" aria-checked="true"></button>
        </div>
        <div class="panel-body" style="display:flex;gap:8px;border-top:1px solid var(--c-divider)">
          <button class="btn btn-accent" id="btnApplySettings"><svg width="15" height="15"><use href="#i-check"/></svg>应用设置</button>
          <button class="btn" id="btnReconnect"><svg width="15" height="15"><use href="#i-refresh"/></svg>检测能力</button>
        </div>
      </div>

      <div class="section-title">本地数据</div>
      <div class="panel" style="max-width:760px">
        <div class="settings-row">
          <div class="settings-info">
            <div class="settings-title">导入配置</div>
            <div class="settings-desc">从导出的 JSON 备份恢复设备绑定、自定义驱动、模板与适配需求。</div>
          </div>
          <button class="btn" id="btnImportAll"><svg width="15" height="15"><use href="#i-upload"/></svg>导入</button>
          <input type="file" id="importFile" accept=".json,application/json" hidden>
        </div>
        <div class="settings-row">
          <div class="settings-info">
            <div class="settings-title">导出全部配置</div>
            <div class="settings-desc">把设备绑定、自定义驱动和模板导出为 JSON 备份文件。</div>
          </div>
          <button class="btn" id="btnExportAll"><svg width="15" height="15"><use href="#i-download"/></svg>导出</button>
        </div>
        <div class="settings-row">
          <div class="settings-info">
            <div class="settings-title">恢复默认</div>
            <div class="settings-desc">清除全部本地配置与自定义驱动，恢复内置驱动。</div>
          </div>
          <button class="btn btn-danger" id="btnReset"><svg width="15" height="15"><use href="#i-trash"/></svg>重置</button>
        </div>
      </div>

      <div class="section-title">关于</div>
      <div class="panel" style="max-width:760px">
        <div class="panel-body sub" style="font-size:12.5px;line-height:1.8">
          <div><strong style="color:var(--c-text)"><?= $appName ?></strong> · <?= $appSub ?> &nbsp;<span class="badge">v<?= $version ?></span></div>
          <div>前端：原生 HTML / CSS / JavaScript，WinUI 3 Fluent 视觉风格</div>
          <div>连接：WebHID / Web Bluetooth / Web Serial / WebUSB，全部运行在浏览器内</div>
          <div>扩展：统一驱动接口，支持由 AI 生成并动态加载自定义驱动</div>
        </div>
      </div>
    </section>
  </main>

  <!-- ============ 状态栏 ============ -->
  <footer class="statusbar">
    <span class="status-item"><span class="dot off" id="statusDot"></span><span id="statusText">等待连接设备</span></span>
    <span class="status-item" id="statusLatency">设备 0</span>
    <span class="status-item">驱动引擎 v<?= $version ?></span>
    <span class="status-item" id="statusServer">服务端 —</span>
    <span class="spacer"></span>
    <span class="status-item"><button class="status-link btn-subtle" style="background:none;border:0;padding:0;font-size:11px;color:var(--c-accent)" id="statusHelp">使用说明</button></span>
  </footer>
</div>

<div class="dialog-root" id="dialogRoot"></div>
<div class="toast-host" id="toastHost"></div>

<script src="js/dialog.js"></script>
<script src="js/icons.js"></script>
<script>
window.__PAGESTEER__ = {
  initialState: <?= $initialStateJson ?: 'null' ?>,
  version: <?= json_encode($config['version']) ?>,
  storeError: <?= json_encode($storeError) ?>,
  deviceCount: <?= (int) $deviceCount ?>,
  driverCount: <?= (int) $driverCount ?>,
  commandCount: <?= (int) $commandCount ?>
};
</script>
<script src="js/store.js"></script>
<script src="js/device-api.js"></script>
<script src="js/driver-host.js"></script>
<script src="js/driver-matcher.js"></script>
<script src="js/drivers/hid-generic.js"></script>
<script src="js/drivers/mouse.js"></script>
<script src="js/drivers/keyboard.js"></script>
<script src="js/drivers/ble.js"></script>
<script src="js/drivers/serial.js"></script>
<script src="js/drivers/demo.js"></script>
<script src="js/drivers/steelseries-rival650.js"></script>
<script src="js/drivers/steelseries-arctis7.js"></script>
<script src="js/drivers/razer-basilisk-v3-pro.js"></script>
<script src="js/drivers/aula-sc580pro.js"></script>
<script src="js/drivers/yd-y95.js"></script>
<script src="js/device-art.js"></script>
<script src="js/template-engine.js"></script>
<script src="js/devices-page.js"></script>
<script src="js/app.js"></script>
</body>
</html>
