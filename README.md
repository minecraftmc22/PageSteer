<p align="center"><img src="assets/brand/logo.png" width="112" alt="PageSteer"></p>

<h1 align="center">PageSteer · 通用设备驱动中心</h1>

<p align="center">在浏览器里管理鼠标、键盘、手柄和串口设备——连接、匹配驱动、调参数，不用装驱动。</p>

<p align="center">
  <img alt="" src="https://img.shields.io/badge/PHP-8.0%2B-777bb4?logo=php&logoColor=white">
  <img alt="" src="https://img.shields.io/badge/WebHID-浏览器直连-60cdff">
  <img alt="" src="https://img.shields.io/badge/前端-原生%20JS%20·%20零依赖-1f2a38">
  <img alt="" src="https://img.shields.io/badge/数据-本地存储-6ecc8a">
</p>

PageSteer 把 **WebHID / Web Bluetooth / Web Serial / WebUSB** 包装成统一的设备连接层，
按 VID/PID、设备名和 HID 用途自动匹配驱动，并在网页里生成对应的控制面板。
它既是常用外设的驱动中心，也是一个“设备驱动可以现场写出来”的实验场。

## 截图

| 概览 | 实时控制台 |
|:---:|:---:|
| [![概览](docs/screenshots/dashboard.png)](docs/screenshots/dashboard.png) | [![实时控制台](docs/screenshots/control.png)](docs/screenshots/control.png) |
| **设备管理** | **驱动库** |
| [![设备管理](docs/screenshots/devices.png)](docs/screenshots/devices.png) | [![驱动库](docs/screenshots/drivers.png)](docs/screenshots/drivers.png) |

## 能做什么

- **设备管理**：连接 / 断开、自动匹配驱动、绑定与更换驱动、设备画像、离线设备记录
- **内置驱动**：YD-Y95（灯效 + 四层改键，协议逆向自官方软件）、Razer Basilisk V3 Pro、
  SteelSeries Arctis 7 / Rival 650、通用 HID / 键盘 / 鼠标、BLE 与串口
- **实时控制台**：按驱动声明的命令自动生成控件；顶部设备卡片显示驱动上报的当前配置（比如灯效、速度、亮度、颜色）；
  实时数据流和指令日志（原始 JSON 也留在日志里）
- **驱动库 / 模板工坊**：内置驱动 + 自定义驱动，用自然语言描述需求就能生成一个可用的驱动，保存到本地
- **测试台**：键盘按键、鼠标点击/滚轮、HID 报告监视，不连设备也能先验证
- **本地优先**：设备记录、设置、自定义驱动全部保存在本地 PHP 服务的 `data/state.json`，不上传任何服务器

## 已适配设备

| 设备 | VID:PID | 能力 | 说明 |
|---|---|---|---|
| YD-Y95 机械键盘 | `258A:0150`（2.4G）<br>`258A:010C` / `019D`（有线） | 灯效、速度/亮度/多彩、四层改键、多媒体键解析 | 协议逆向自官方 `OemDrv.exe`，见 [YD-Y95 逆向笔记](https://github.com/minecraftmc22/YD-Y95) |
| Razer Basilisk V3 Pro | `1532:00AA`（有线）<br>`1532:00AB`（2.4G） | DPI、轮询率、电量、原始命令 | 内置 |
| SteelSeries Arctis 7 | `1038:1260` / `1038:12AD` | 电量、ChatMix | 内置 |
| SteelSeries Rival 650 | `1038:1726`（2.4G）<br>`1038:172B`（有线） | DPI、电量、灯效 | 内置 |
| 通用 HID / 键盘 / 鼠标 | 任意 | 报告映射、按键解析、原始读写 | 内置兜底 |
| BLE / 串口 / 演示设备 | — | 自定义指令、文本/十六进制收发 | 内置 |

## 快速开始

**在线体验**：<https://minecraftmc22.github.io/PageSteer/>——纯静态版（GitHub Pages），数据存浏览器 localStorage，开箱即用。

本地运行（带 PHP 服务端持久化）：

环境：

- **PHP 8.0+**（只用来存数据，不需要数据库）
- **Chrome / Edge 89+**（WebHID 需要；Web Bluetooth 需要 HTTPS 或 localhost）

Windows 双击 `start.bat`，或手动：

```bash
php -S 127.0.0.1:8080 -t .
```

打开 <http://localhost:8080>，点「连接设备」或「看演示」。

> 浏览器只允许在 **HTTPS 或 localhost** 下访问设备接口；局域网/远程访问时请配好 HTTPS。

## 工作原理

```
浏览器                                      PHP（可选，仅存储）
┌──────────────────────────────┐           ┌────────────────────┐
│ 设备管理 / 控制台 / 测试台   │  fetch    │ api.php            │
│ DeviceAPI 统一连接层         │ ────────▶ │ lib/store.php      │
│  · WebHID / BLE / Serial/USB │           │ data/state.json    │
│ DriverMatcher 驱动匹配        │           └────────────────────┘
│ DriverHost 驱动运行时         │
│  · 内置驱动 js/drivers/*.js  │
│  · 自定义驱动（可导入/生成） │
└──────────────────────────────┘
```

驱动契约很简单，声明命令即可自动生成界面：

```js
DriverHost.register({
  meta: {
    id: 'demo-controller', name: '演示控制器', transport: 'demo',
    models: [{ vendorId: 0x1234, productId: 0x0001, label: '演示设备' }],
    commands: [
      { id: 'status', label: '读取设备状态', icon: 'info', kind: 'query', params: [] },
      { id: 'setColor', label: '设置灯光颜色', icon: 'sparkle',
        params: [{ name: 'color', label: '颜色', type: 'select', options: [...] }] }
    ]
  },
  create(ctx) {
    return {
      async init() {},
      async onData(packet) {},                       // 设备数据
      async handle(command, params) { /* 返回结果对象 */ },
      async destroy() {}
    };
  }
});
```

## 目录结构

```
index.php              单页界面（含全部 SVG 图标）
js/app.js              主应用：页面渲染、连接流程、控制台、驱动库、模板工坊
js/device-api.js       浏览器设备连接层（HID / BLE / Serial / USB / 演示）
js/driver-host.js      驱动运行时：注册、绑定、命令路由、自定义驱动加载
js/driver-matcher.js   驱动匹配（VID/PID、名称、HID 用途）
js/devices-page.js     设备管理页（含设备库 / 设备画像）
js/drivers/*.js        内置驱动
lib/store.php          JSON 文件存储
data/                  运行时数据（state.json 默认不提交）
docs/screenshots/      README 截图
assets/                品牌图标与设备素材
```

## 隐私与安全

- **数据只在本地**：设备记录、设置、自定义驱动都写在本机 `data/state.json`，页面不会上传到第三方
- **设备访问需要你授权**：WebHID 每次连接都弹系统选择器，一次授权后仍可随时断开
- **自定义驱动受控执行**：导入的驱动代码在受限作用域运行，`eval`、远程 `fetch` 等调用会被拒绝
- **内置驱动是可信实现**：内置驱动不接受用户输入拼进协议层之外的地方

## 路线图

- YD-Y95：宏编辑、单色颜色组、有线模式（另一套 Feature 报告协议）
- 更多内置驱动与设备画像
- 驱动导入 / 导出、模板分享
- 浅色主题

## 说明

- 这是个人项目，非商用；开源协议待定，正式公开前会补 `LICENSE`
- 仓库里不含任何厂商安装包或反编译产物；设备图片素材仅作本地展示