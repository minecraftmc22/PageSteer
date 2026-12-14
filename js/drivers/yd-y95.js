/* 专用驱动：YD-Y95 机械键盘（Sino Wealth 258A 主控）
   · 识别依据：本机键盘 258A:0150 的描述符实测，以及官方驱动目录「Y95 Keyboard」里 KB.ini 登记的型号
     （KB.ini 写的是 258A:010C 有线、3554:FA09 三模接收器，所以三个 PID 一起认）
   · 固件把 ASCII 的 “Gaming K” 按 UTF-16 上报，系统里看到的名字是乱码「慇業杮䬠」，匹配规则里把它也算上
   · 浏览器只开放了非键鼠的集合（接口 1）：多媒体键 0x0C，以及三个厂商集合 0xFF00 / 0xFF01 / 0xFF02
   · 灯效：协议逆向自官方 OemDrv.exe（CDev3632 类），并开着官方软件的调试日志实测对照过。
     键盘经 2.4G 接收器通信时走一条 20 字节的命令通道，灯效号、速度、亮度、多彩都存在一个 128 字节的
     配置块里，做法和官方软件一样：先读出来，只改要动的字节，再写回去。格式见文件末尾的「协议笔记」
   · 改键、宏、单色颜色只有静态分析的结果，没有在真机上对照过：单色颜色和数据块读写放在「实验」命令里，
     改键和宏暂不提供 */
(function () {
  'use strict';

  const MODELS = [
    { vendorId: 0x258a, productId: 0x0150, label: 'YD-Y95（2.4G 接收器）' },
    { vendorId: 0x258a, productId: 0x010c, label: 'Y95 Keyboard（官方驱动登记的有线型号）' },
    { vendorId: 0x3554, productId: 0xfa09, label: 'YD-Y95（官方驱动登记的三模接收器）' }
  ];
  const TAG_REPORT = 0x05;                      // Feature 报告：厂商标签（UTF-16LE 文本）
  const KNOWN_FEATURES = { 5: 5, 6: 1031, 10: 7 };   // reportId → 数据字节数（不含报告 ID），描述符读不到时兜底
  const REPLY_TIMEOUT = 800;

  /* ---- 2.4G 接收器命令通道 ----
     集合 0xFF02:0x0002，报告 0x13，收发都是 20 字节定长帧：
       [13][命令][总包数][包序号][类型<<4 | 本包字节数][数据，最多 14 字节][校验和]
     校验和是前 19 字节之和的低 8 位。
     读数据块：命令置上 0x40，只发 1 包请求，键盘按同样的格式分包回传
     写数据块：逐包发送，键盘把收到的每一包原样回显，当作这一包的确认 */
  const CH_PAGE = 0xff02;
  const CH_USAGE = 0x0002;
  const CH_REPORT = 0x13;
  const FRAME_LEN = 20;
  const CHUNK = 14;
  const READ_FLAG = 0x40;
  const CFG_LEN = 128;
  const LED_COUNT = 126;
  // 灯效配置块里的偏移
  const CFG = {
    gaoshou: 9,     // 1 = 高手模式（官方软件里的隐藏灯效，不在下面的灯效表里）
    effect: 10,     // 当前灯效号
    group: 11,      // 0x20 + 单色颜色组的序号
    pair: 0x3a      // 从这里起每个灯效一对字节：[亮度][速度档<<4 | 低 4 位]，按 LedOpt 序号排
  };
  const SPEED_HW = [0, 1, 2, 3, 4];        // 速度档 0–4 → 写进配置块的值（KB.ini 的 SpeedHW）
  const LIGHT_HW = [1, 5, 10, 15, 20];     // 亮度档 0–4 → 写进配置块的值（KB.ini 的 LightHW）
  const RAINBOW_VAL = 7;                   // 「多彩」打开时写在速度字节低 4 位的值，关闭时是 0
  const NO_REPLY = '键盘没有应答。这把键盘空闲几秒就会休眠，请按任意键唤醒后马上重试';

  /* 灯效表。hw 是写给键盘的灯效号 = 官方 text.xml 的 tc_kb_ledN 序号（也是 KB.ini LedOptN 的首列），
     opt 是同一序号，配置块里每个灯效的参数对按它索引（0x3A + 2*(opt-1)）。
     彩虹轮盘 / 左右扫描 / 旋转风暴是官方界面隐藏的灯效号，键盘固件仍然认识，一并提供 */
  const EFFECTS = [
    { id: 'steady', name: '常亮模式', hw: 1, opt: 1 },
    { id: 'breath', name: '呼吸模式', hw: 2, opt: 2 },
    { id: 'rainbow', name: '梦幻彩虹', hw: 3, opt: 3 },
    { id: 'trigger', name: '一触即发', hw: 4, opt: 4 },
    { id: 'rain', name: '雨中漫步', hw: 5, opt: 5 },
    { id: 'wheel', name: '彩虹轮盘（官方隐藏）', hw: 6, opt: 6 },
    { id: 'ripple', name: '涟漪扩散', hw: 7, opt: 7 },
    { id: 'stars', name: '繁星点点', hw: 8, opt: 8 },
    { id: 'snow', name: '踏雪无痕', hw: 9, opt: 9 },
    { id: 'flow', name: '川流不息', hw: 10, opt: 10 },
    { id: 'wave', name: '随波逐流', hw: 11, opt: 11 },
    { id: 'shadow', name: '如影随形', hw: 12, opt: 12 },
    { id: 'sine', name: '正弦光波', hw: 13, opt: 13 },
    { id: 'scan', name: '左右扫描（官方隐藏）', hw: 14, opt: 14 },
    { id: 'windmill', name: '旋转风车', hw: 15, opt: 15 },
    { id: 'falls', name: '七彩瀑布', hw: 16, opt: 16 },
    { id: 'bloom', name: '花开富贵', hw: 17, opt: 17 },
    { id: 'storm', name: '旋转风暴（官方隐藏）', hw: 18, opt: 18 },
    { id: 'custom', name: '自定义模式', hw: 21, opt: 19 },
    { id: 'off', name: '关闭', hw: 0, opt: 20 }
  ];

  /* 可整块读写的数据块。type 为 true 的块用「子块编号」区分：颜色组 0–4、按键层 0–3 */
  /* 键位表：来自官方软件 Dev/kb/Screen/KB.ini 的 [KEY] 段（键帽矩形、VK 码、按键映射层里的记录序号），
     矩形坐标以 assets/yd-y95/keyboard.png 的 659×248 为准，直接当热区用。
     每项：[标签, x, y, 宽, 高, VK 码, 矩阵索引] */
  const KEYBOARD_KEYS = [
    ['Esc', 20, 21, 31, 32, 0x1b, 0],
    ['F1', 59, 21, 31, 32, 0x70, 6],
    ['F2', 92, 21, 31, 32, 0x71, 12],
    ['F3', 123, 21, 31, 32, 0x72, 18],
    ['F4', 156, 21, 31, 32, 0x73, 24],
    ['F5', 196, 21, 31, 32, 0x74, 30],
    ['F6', 228, 21, 31, 32, 0x75, 36],
    ['F7', 259, 21, 31, 32, 0x76, 42],
    ['F8', 292, 21, 31, 32, 0x77, 48],
    ['F9', 332, 21, 31, 32, 0x78, 54],
    ['F10', 363, 21, 31, 32, 0x79, 60],
    ['F11', 396, 21, 31, 32, 0x7a, 66],
    ['F12', 428, 21, 31, 32, 0x7b, 72],
    ['`', 19, 60, 31, 32, 0xc0, 1],
    ['1', 52, 60, 31, 32, 0x31, 7],
    ['2', 84, 60, 31, 32, 0x32, 13],
    ['3', 116, 60, 31, 32, 0x33, 19],
    ['4', 147, 60, 31, 32, 0x34, 25],
    ['5', 179, 60, 31, 32, 0x35, 31],
    ['6', 211, 60, 31, 32, 0x36, 37],
    ['7', 244, 60, 31, 32, 0x37, 43],
    ['8', 276, 60, 31, 32, 0x38, 49],
    ['9', 308, 60, 31, 32, 0x39, 55],
    ['0', 339, 60, 31, 32, 0x30, 61],
    ['-', 372, 60, 31, 32, 0xbd, 67],
    ['=', 404, 60, 31, 32, 0xbb, 73],
    ['Backspace', 436, 60, 63, 32, 0x08, 79],
    ['NumLock', 513, 60, 31, 32, 0x90, 91],
    ['Num /', 545, 60, 31, 32, 0x6f, 97],
    ['Num*', 577, 60, 31, 32, 0x6a, 103],
    ['Num-', 609, 60, 31, 32, 0x6d, 109],
    ['Tab', 19, 92, 47, 32, 0x09, 2],
    ['Q', 68, 92, 31, 32, 0x51, 8],
    ['W', 100, 92, 31, 32, 0x57, 14],
    ['E', 132, 92, 31, 32, 0x45, 20],
    ['R', 164, 92, 31, 32, 0x52, 26],
    ['T', 196, 92, 31, 32, 0x54, 32],
    ['Y', 228, 92, 31, 32, 0x59, 38],
    ['U', 260, 92, 31, 32, 0x55, 44],
    ['I', 292, 92, 31, 32, 0x49, 50],
    ['O', 324, 92, 31, 32, 0x4f, 56],
    ['P', 356, 92, 31, 32, 0x50, 62],
    ['[', 388, 92, 31, 32, 0xdb, 68],
    [']', 420, 92, 31, 32, 0xdd, 74],
    ['\\', 452, 92, 47, 32, 0xdc, 80],
    ['Num7', 513, 92, 31, 32, 0x67, 92],
    ['Num8', 545, 92, 31, 32, 0x68, 98],
    ['Num9', 577, 92, 31, 32, 0x69, 104],
    ['Num+', 609, 92, 31, 64, 0x6b, 110],
    ['CapsLock', 19, 124, 55, 32, 0x14, 3],
    ['A', 76, 124, 31, 32, 0x41, 9],
    ['S', 108, 124, 31, 32, 0x53, 15],
    ['D', 140, 124, 31, 32, 0x44, 21],
    ['F', 172, 124, 31, 32, 0x46, 27],
    ['G', 204, 124, 31, 32, 0x47, 33],
    ['H', 236, 124, 31, 32, 0x48, 39],
    ['J', 268, 124, 31, 32, 0x4a, 45],
    ['K', 300, 124, 31, 32, 0x4b, 51],
    ['L', 332, 124, 31, 32, 0x4c, 57],
    [';', 364, 124, 31, 32, 0xba, 63],
    ['\'', 396, 124, 31, 32, 0xde, 69],
    ['Enter', 427, 124, 72, 32, 0x0d, 81],
    ['Num4', 513, 124, 31, 32, 0x64, 93],
    ['Num5', 545, 124, 31, 32, 0x65, 99],
    ['Num6', 577, 124, 31, 32, 0x66, 105],
    ['LShift', 19, 156, 71, 32, 0xa0, 4],
    ['Z', 92, 156, 31, 32, 0x5a, 16],
    ['X', 124, 156, 31, 32, 0x58, 22],
    ['C', 156, 156, 31, 32, 0x43, 28],
    ['V', 188, 156, 31, 32, 0x56, 34],
    ['B', 220, 156, 31, 32, 0x42, 40],
    ['N', 252, 156, 31, 32, 0x4e, 46],
    ['M', 284, 156, 31, 32, 0x4d, 52],
    [',', 316, 156, 31, 32, 0xbc, 58],
    ['.', 348, 156, 31, 32, 0xbe, 64],
    ['/', 380, 156, 31, 32, 0xbf, 70],
    ['RShift', 412, 156, 55, 32, 0xa1, 82],
    ['Up', 475, 162, 31, 32, 0x26, 88],
    ['Num1', 513, 156, 31, 32, 0x61, 94],
    ['Num2', 545, 156, 31, 32, 0x62, 100],
    ['Num3', 577, 156, 31, 32, 0x63, 106],
    ['LCtrl', 19, 188, 39, 32, 0xa2, 5],
    ['LWin', 59, 188, 39, 32, 0x5b, 11],
    ['LAlt', 98, 188, 39, 32, 0xa4, 17],
    ['Space', 138, 188, 201, 32, 0x20, 35],
    ['FN', 372, 188, 31, 32, 0xfa, 59],
    ['RCtrl', 404, 188, 31, 32, 0xa3, 65],
    ['Left', 443, 194, 31, 32, 0x25, 83],
    ['Down', 475, 194, 31, 32, 0x28, 89],
    ['Right', 507, 194, 31, 32, 0x27, 95],
    ['Num0', 545, 188, 31, 32, 0x60, 101],
    ['Num .', 577, 188, 31, 32, 0x6e, 107],
    ['Enter', 609, 156, 31, 63, 0xfd, 112],
    ['Delete', 468, 21, 31, 32, 0x2e, 78],
    ['RAlt', 340, 188, 31, 32, 0xa5, 53]
];

  const BLOCKS = {
    cfg: { name: '灯效配置块', cmd: 0x04, size: CFG_LEN, type: false },
    rgbTab: { name: '灯效调色板', cmd: 0x09, size: 512, type: false },
    group: { name: '单色颜色组', cmd: 0x02, size: LED_COUNT * 3, type: true },
    keys: { name: '按键映射层', cmd: 0x01, size: 512, type: true }
  };

  /* 默认层的每条记录是 4 字节：普通按键是 [00 00 00 HID 用量]，
     官方软件 [FN1] 段里的多媒体功能写成 [02 00 用量高字节 用量低字节]，禁用是全 0。
     下面把官方 [KEY] 段的 VK 码换算成 HID 用量，得到每个索引的出厂记录，用来判断「键被改过」 */
  const VK_TO_USAGE = {
    0x1b: 0x29,
    0x70: 0x3a, 0x71: 0x3b, 0x72: 0x3c, 0x73: 0x3d, 0x74: 0x3e, 0x75: 0x3f,
    0x76: 0x40, 0x77: 0x41, 0x78: 0x42, 0x79: 0x43, 0x7a: 0x44, 0x7b: 0x45,
    0xc0: 0x35, 0x31: 0x1e, 0x32: 0x1f, 0x33: 0x20, 0x34: 0x21, 0x35: 0x22,
    0x36: 0x23, 0x37: 0x24, 0x38: 0x25, 0x39: 0x26, 0x30: 0x27, 0xbd: 0x2d, 0xbb: 0x2e,
    0x08: 0x2a, 0x09: 0x2b, 0x51: 0x14, 0x57: 0x1a, 0x45: 0x08, 0x52: 0x15, 0x54: 0x17,
    0x59: 0x1c, 0x55: 0x18, 0x49: 0x0c, 0x4f: 0x12, 0x50: 0x13,
    0xdb: 0x2f, 0xdd: 0x30, 0xdc: 0x31, 0x14: 0x39,
    0x41: 0x04, 0x53: 0x16, 0x44: 0x07, 0x46: 0x09, 0x47: 0x0a, 0x48: 0x0b,
    0x4a: 0x0d, 0x4b: 0x0e, 0x4c: 0x0f, 0xba: 0x33, 0xde: 0x34, 0x0d: 0x28,
    0xa0: 0xe1, 0x5a: 0x1d, 0x58: 0x1b, 0x43: 0x06, 0x56: 0x19, 0x42: 0x05,
    0x4e: 0x11, 0x4d: 0x10, 0xbc: 0x36, 0xbe: 0x37, 0xbf: 0x38, 0xa1: 0xe5, 0x26: 0x52,
    0xa2: 0xe0, 0x5b: 0xe3, 0xa4: 0xe2, 0x20: 0x2c, 0xa3: 0xe4,
    0x25: 0x50, 0x28: 0x51, 0x27: 0x4f, 0xa5: 0xe6, 0x2e: 0x4c,
    0x90: 0x53, 0x60: 0x62, 0x61: 0x59, 0x62: 0x5a, 0x63: 0x5b, 0x64: 0x5c,
    0x65: 0x5d, 0x66: 0x5e, 0x67: 0x5f, 0x68: 0x60, 0x69: 0x61,
    0x6a: 0x55, 0x6b: 0x57, 0x6d: 0x56, 0x6e: 0x63, 0x6f: 0x54, 0xfd: 0x58
  };

  /* 可改成的功能。value 格式：off / key:HID 用量 / media:多媒体用量 */
  const REMAP_FUNCS = [
    ['off', '禁用（不发送任何按键）'],
    ['key:28', '键盘 · Enter 回车'],
    ['key:29', '键盘 · Esc'],
    ['key:2b', '键盘 · Tab'],
    ['key:2c', '键盘 · Space 空格'],
    ['key:2a', '键盘 · Backspace 退格'],
    ['key:4c', '键盘 · Delete'],
    ['key:49', '键盘 · Insert'],
    ['key:4a', '键盘 · Home'],
    ['key:4d', '键盘 · End'],
    ['key:4b', '键盘 · Page Up'],
    ['key:4e', '键盘 · Page Down'],
    ['key:50', '键盘 · 方向键 ←'],
    ['key:52', '键盘 · 方向键 ↑'],
    ['key:51', '键盘 · 方向键 ↓'],
    ['key:4f', '键盘 · 方向键 →'],
    ['key:39', '键盘 · Caps Lock'],
    ['key:46', '键盘 · Print Screen'],
    ['key:47', '键盘 · Scroll Lock'],
    ['key:48', '键盘 · Pause'],
    ['key:04', '键盘 · A'], ['key:05', '键盘 · B'], ['key:06', '键盘 · C'], ['key:07', '键盘 · D'],
    ['key:08', '键盘 · E'], ['key:09', '键盘 · F'], ['key:0a', '键盘 · G'], ['key:0b', '键盘 · H'],
    ['key:0c', '键盘 · I'], ['key:0d', '键盘 · J'], ['key:0e', '键盘 · K'], ['key:0f', '键盘 · L'],
    ['key:10', '键盘 · M'], ['key:11', '键盘 · N'], ['key:12', '键盘 · O'], ['key:13', '键盘 · P'],
    ['key:14', '键盘 · Q'], ['key:15', '键盘 · R'], ['key:16', '键盘 · S'], ['key:17', '键盘 · T'],
    ['key:18', '键盘 · U'], ['key:19', '键盘 · V'], ['key:1a', '键盘 · W'], ['key:1b', '键盘 · X'],
    ['key:1c', '键盘 · Y'], ['key:1d', '键盘 · Z'],
    ['key:1e', '键盘 · 1'], ['key:1f', '键盘 · 2'], ['key:20', '键盘 · 3'], ['key:21', '键盘 · 4'],
    ['key:22', '键盘 · 5'], ['key:23', '键盘 · 6'], ['key:24', '键盘 · 7'], ['key:25', '键盘 · 8'],
    ['key:26', '键盘 · 9'], ['key:27', '键盘 · 0'],
    ['key:3a', '键盘 · F1'], ['key:3b', '键盘 · F2'], ['key:3c', '键盘 · F3'], ['key:3d', '键盘 · F4'],
    ['key:3e', '键盘 · F5'], ['key:3f', '键盘 · F6'], ['key:40', '键盘 · F7'], ['key:41', '键盘 · F8'],
    ['key:42', '键盘 · F9'], ['key:43', '键盘 · F10'], ['key:44', '键盘 · F11'], ['key:45', '键盘 · F12'],
    ['key:2d', '键盘 · - _'], ['key:2e', '键盘 · = +'], ['key:2f', '键盘 · [ {'], ['key:30', '键盘 · ] }'],
    ['key:31', '键盘 · \\ |'], ['key:33', '键盘 · ; :'], ['key:34', "键盘 · ' \""], ['key:35', '键盘 · ` ~'],
    ['key:36', '键盘 · , <'], ['key:37', '键盘 · . >'], ['key:38', '键盘 · / ?'],
    ['key:59', '小键盘 · 1'], ['key:5a', '小键盘 · 2'], ['key:5b', '小键盘 · 3'], ['key:5c', '小键盘 · 4'],
    ['key:5d', '小键盘 · 5'], ['key:5e', '小键盘 · 6'], ['key:5f', '小键盘 · 7'], ['key:60', '小键盘 · 8'],
    ['key:61', '小键盘 · 9'], ['key:62', '小键盘 · 0'], ['key:54', '小键盘 · /'], ['key:55', '小键盘 · *'],
    ['key:56', '小键盘 · -'], ['key:57', '小键盘 · +'], ['key:58', '小键盘 · Enter'], ['key:63', '小键盘 · .'],
    ['media:00cd', '多媒体 · 播放 / 暂停'],
    ['media:00b5', '多媒体 · 下一曲'],
    ['media:00b6', '多媒体 · 上一曲'],
    ['media:00b7', '多媒体 · 停止'],
    ['media:00e2', '多媒体 · 静音'],
    ['media:00e9', '多媒体 · 音量 +'],
    ['media:00ea', '多媒体 · 音量 -'],
    ['media:006f', '多媒体 · 亮度 +'],
    ['media:0070', '多媒体 · 亮度 -'],
    ['media:0223', '多媒体 · 浏览器主页'],
    ['media:018a', '多媒体 · 邮件'],
    ['media:0192', '多媒体 · 计算器'],
    ['media:0221', '多媒体 · 搜索'],
    ['media:0194', '多媒体 · 我的电脑'],
    ['media:0224', '多媒体 · 浏览器后退'],
    ['media:0225', '多媒体 · 浏览器前进']
  ];
  const FUNC_LABELS = Object.fromEntries(REMAP_FUNCS.map(([value, label]) => [value, label]));

  /* 每个索引的出厂记录，用来判断某个键是否被改过（FN 键没有标准 HID 用量，不参与比较） */
  const DEFAULT_RECORDS = {};
  for (const k of KEYBOARD_KEYS) {
    const usage = VK_TO_USAGE[k[5]];
    if (usage) DEFAULT_RECORDS[k[6]] = [0, 0, 0, usage];
  }

  /* 按键映射层：0 默认层、1 FN1、2 FN2、3 Tap */
  const LAYERS = [
    { value: '0', label: '默认层' },
    { value: '1', label: 'FN1 层' },
    { value: '2', label: 'FN2 层' },
    { value: '3', label: 'Tap 层' }
  ];

  /* FN1 层的出厂功能（官方 KB.ini 的 [FN1] 段；FN2 / Tap 段在这把键盘上是空的），
     键是矩阵索引，值是 4 字节记录。用来在「读取改键」里判断 FN1 层哪些键被改过 */
  const FN1_DEFAULTS = {
    0: [8, 255, 0, 0],
    6: [2, 0, 1, 148],
    12: [2, 0, 1, 138],
    18: [2, 0, 2, 35],
    24: [2, 0, 2, 33],
    30: [2, 0, 2, 39],
    36: [2, 0, 1, 131],
    42: [2, 0, 0, 182],
    48: [2, 0, 0, 205],
    54: [2, 0, 0, 181],
    60: [2, 0, 0, 226],
    66: [2, 0, 0, 234],
    72: [2, 0, 0, 233],
    78: [8, 2, 0, 0],
    7: [8, 9, 19, 0],
    55: [0, 0, 0, 70],
    61: [0, 0, 0, 71],
    67: [0, 0, 0, 72],
    2: [7, 0, 0, 14],
    8: [7, 0, 0, 5],
    14: [7, 0, 0, 6],
    20: [7, 0, 0, 7],
    26: [7, 0, 0, 8],
    80: [8, 0, 0, 0],
    33: [7, 0, 0, 10],
    63: [0, 0, 0, 74],
    64: [0, 0, 0, 77],
    88: [8, 3, 1, 0],
    11: [7, 0, 0, 1],
    65: [8, 7, 0, 0],
    83: [8, 4, 2, 0],
    89: [8, 3, 2, 0],
    95: [8, 4, 1, 0]
};
  const LAYER_DEFAULTS = { 0: DEFAULT_RECORDS, 1: FN1_DEFAULTS };

  /** 4 字节记录 → 功能标识（off / key:xx / media:xxxx），看不懂的返回 null */
  function recordValue(rec) {
    if (rec.every(b => b === 0)) return 'off';
    if (rec[0] === 0x02 && rec[1] === 0x00) return 'media:' + (((rec[2] << 8) | rec[3]) >>> 0).toString(16).padStart(4, '0');
    if (rec[0] === 0x00 && rec[1] === 0x00 && rec[2] === 0x00) return 'key:' + rec[3].toString(16).padStart(2, '0');
    return null;
  }

  function recordLabel(rec) {
    const value = recordValue(rec);
    if (value && FUNC_LABELS[value]) return FUNC_LABELS[value];
    return '自定义 0x' + rec.map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  function encodeFunc(value) {
    const [kind, hex] = String(value || '').split(':');
    if (kind === 'off') return [0, 0, 0, 0];
    const usage = parseInt(hex || '', 16);
    if (!Number.isFinite(usage)) throw new Error('未知的功能');
    if (kind === 'key') return [0, 0, 0, usage & 0xff];
    if (kind === 'media') return [0x02, 0x00, (usage >> 8) & 0xff, usage & 0xff];
    throw new Error('未知的功能类型');
  }

  const recordAt = (layer, idx) => Array.from(layer.subarray(idx * 4, idx * 4 + 4));

  const PAGE_NAMES = { 0x01: '通用桌面', 0x07: '键盘按键', 0x08: 'LED 指示', 0x09: '按键', 0x0c: '消费者控制', 0x84: 'USB HID' };
  const DESKTOP_USAGES = { 1: '指针', 2: '鼠标', 6: '键盘', 0x80: '系统控制（电源 / 睡眠）' };
  const MEDIA = {
    0xb5: '下一曲', 0xb6: '上一曲', 0xb7: '停止', 0xcd: '播放 / 暂停', 0xe2: '静音',
    0xe9: '音量 +', 0xea: '音量 -', 0x6f: '亮度 +', 0x70: '亮度 -',
    0x18e: '邮件', 0x194: '我的电脑 / 文件浏览', 0x223: '浏览器主页'
  };

  const hex4 = (v) => '0x' + Number(v).toString(16).padStart(4, '0').toUpperCase();

  function reportBytes(report) {
    return Math.round(((report && report.items) || []).reduce((n, it) => n + ((it.reportSize || 0) * (it.reportCount || 0)) / 8, 0));
  }

  function usageName(page, usage) {
    if (page >= 0xff00) return `厂商自定义 ${hex4(page)}:${hex4(usage)}`;
    if (page === 0x01 && DESKTOP_USAGES[usage]) return DESKTOP_USAGES[usage];
    if (page === 0x0c) return '消费者控制（多媒体键）';
    return PAGE_NAMES[page] || `用途页 ${hex4(page)} : ${hex4(usage)}`;
  }

  function reportsOf(list) {
    return (list || []).map(r => ({ reportId: Number(r.reportId), bytes: reportBytes(r) }));
  }

  function parseHex(value) {
    const bytes = DeviceAPI.parseHexBytes(value);
    if (!bytes) throw new Error('十六进制格式不对，示例：01 A0 00 FF');
    return bytes;
  }

  function buildFrame(cmd, total, index, type, chunk) {
    const f = new Uint8Array(FRAME_LEN);
    f[0] = CH_REPORT;
    f[1] = cmd;
    f[2] = total;
    f[3] = index;
    f[4] = ((type & 0x0f) << 4) | chunk.length;
    f.set(chunk, 5);
    f[FRAME_LEN - 1] = f.subarray(0, FRAME_LEN - 1).reduce((n, b) => (n + b) & 0xff, 0);
    return f;
  }

  const effectByHw = (hw) => EFFECTS.find(e => e.hw === hw) || null;

  /** 某个灯效在配置块里的速度 / 亮度 / 多彩 */
  function readSlot(cfg, opt) {
    const i = CFG.pair + 2 * (opt - 1);
    const light = LIGHT_HW.indexOf(cfg[i]);
    return { speed: cfg[i + 1] >> 4, brightness: light < 0 ? cfg[i] : light, rainbow: (cfg[i + 1] & 0x0f) === RAINBOW_VAL };
  }

  function describeCfg(cfg) {
    const effect = effectByHw(cfg[CFG.effect]);
    if (!effect) return { effect: `未登记（${hex4(cfg[CFG.effect]).slice(-2)}）`, speed: null, brightness: null, rainbow: null };
    return { effect: effect.name, ...readSlot(cfg, effect.opt) };
  }

  function levelOf(value, what) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > 4) throw new Error(`${what}档应为 0–4`);
    return n;
  }

  const KEEP = { value: '', label: '保持当前' };
  const levels = (fast, slow) => [KEEP, ...[4, 3, 2, 1, 0].map(n => ({ value: String(n), label: n === 4 ? `4 · ${fast}` : n === 0 ? `0 · ${slow}` : String(n) }))];
  const blockOptions = Object.entries(BLOCKS).map(([id, b]) => ({ value: id, label: `${b.name}（${b.size} 字节）` }));

  DriverHost.register({
    meta: {
      id: 'yd-y95',
      name: 'YD-Y95 机械键盘',
      icon: 'keyboard',
      art: 'keyboard',
      category: 'keyboard',
      transport: 'hid',
      version: '1.3.0',
      builtin: true,
      // 早期模板工坊为同一把键盘生成过这个 ID 的自定义驱动，内置驱动接管后不再加载旧代码
      supersedes: ['hid-258a-0150'],
      description: 'YD-Y95 机械键盘（258A 主控）：识别型号、解析多媒体键；灯效控制（切换灯效、调速、调亮度、多彩）和改键（设备图点选、可多选）走逆向得到的 2.4G 接收器命令通道；另提供厂商通道、Feature 报告和数据块的原始读写。',
      capabilities: ['media', 'rgb', 'custom'],
      models: MODELS,
      match: {
        transports: ['hid'],
        vendorIds: MODELS.map(m => m.vendorId),
        productIds: MODELS.map(m => m.productId),
        namePatterns: ['y95', 'yd-y95', '银雕', '慇業杮䬠']
      },
      commands: [
        { id: 'map', label: '报告映射', icon: 'list', kind: 'query', params: [] },
        { id: 'tag', label: '读取厂商识别标签', icon: 'keyboard', kind: 'query', params: [] },
        { id: 'status', label: '读取实时状态', icon: 'info', kind: 'query', params: [] },
        { id: 'light', label: '读取灯效配置', icon: 'bulb', kind: 'query', params: [] },
        {
          id: 'effect', label: '设置灯效', icon: 'bulb', requireConfirm: true,
          params: [
            { name: 'preview', label: '设备预览', type: 'image', src: 'assets/yd-y95/keyboard.png', alt: 'YD-Y95 键盘' },
            { name: 'effect', label: '灯效', type: 'select', default: '', options: [KEEP, ...EFFECTS.map(e => ({ value: e.id, label: e.name }))] },
            { name: 'speed', label: '速度', type: 'select', default: '', options: levels('最快', '最慢') },
            { name: 'brightness', label: '亮度', type: 'select', default: '', options: levels('最亮', '最暗') },
            {
              name: 'rainbow', label: '多彩（随机彩色）', type: 'select', default: '',
              options: [KEEP, { value: 'on', label: '开启' }, { value: 'off', label: '关闭（单色）' }]
            }
          ]
        },
        { id: 'restore', label: '恢复写入前的灯效配置', icon: 'refresh', requireConfirm: true, params: [] },
        {
          id: 'color', label: '设置单色颜色（实验）', icon: 'sparkle', requireConfirm: true,
          params: [
            { name: 'preview', label: '设备预览', type: 'image', src: 'assets/yd-y95/keyboard.png', alt: 'YD-Y95 键盘' },
            { name: 'color', label: '颜色（RRGGBB）', type: 'text', default: 'FF0000' },
            { name: 'effect', label: '灯效', type: 'select', default: '', options: [KEEP, ...EFFECTS.map(e => ({ value: e.id, label: e.name }))] }
          ]
        },
        {
          id: 'readKeys', label: '读取改键', icon: 'keyboard', kind: 'query',
          params: [{ name: 'layer', label: '按键层', type: 'select', default: '0', options: LAYERS }]
        },
        {
          id: 'remap', label: '改键', icon: 'keyboard', requireConfirm: true,
          params: [
            { name: 'layer', label: '按键层', type: 'select', default: '0', options: LAYERS },
            {
              name: 'keys', label: '在键盘图上点选要改的键（可多选）', type: 'keyboard',
              image: 'assets/yd-y95/keyboard.png', width: 659, height: 248,
              keys: KEYBOARD_KEYS.map(k => [k[0], k[1], k[2], k[3], k[4], k[6]])
            },
            { name: 'func', label: '改成什么', type: 'select', default: '', options: [{ value: '', label: '请选择功能…' }, ...REMAP_FUNCS.map(([value, label]) => ({ value, label }))] }
          ]
        },
        {
          id: 'restoreKeys', label: '恢复改键前的按键表', icon: 'refresh', requireConfirm: true,
          params: [{ name: 'layer', label: '按键层', type: 'select', default: '0', options: LAYERS }]
        },
        {
          id: 'blockRead', label: '读取数据块（实验）', icon: 'download', kind: 'query',
          params: [
            { name: 'block', label: '数据块', type: 'select', default: 'cfg', options: blockOptions },
            { name: 'type', label: '子块编号（颜色组 / 按键层）', type: 'number', default: 0 }
          ]
        },
        {
          id: 'blockWrite', label: '写入数据块（实验）', icon: 'upload', requireConfirm: true,
          params: [
            { name: 'block', label: '数据块', type: 'select', default: 'cfg', options: blockOptions },
            { name: 'type', label: '子块编号（颜色组 / 按键层）', type: 'number', default: 0 },
            { name: 'data', label: '整块数据（十六进制）', type: 'textarea', default: '' }
          ]
        },
        {
          id: 'readFeature', label: '读取 Feature 报告', icon: 'download', kind: 'query',
          params: [
            {
              name: 'reportId', label: 'Feature 报告 ID', type: 'select', default: '5',
              options: [
                { value: '5', label: '0x05 · 厂商标签（5 字节）' },
                { value: '6', label: '0x06 · 数据块（1031 字节）' },
                { value: '10', label: '0x0A · 配置（7 字节）' }
              ]
            }
          ]
        },
        {
          id: 'channel', label: '厂商命令通道：发一帧（实验）', icon: 'terminal', requireConfirm: true,
          params: [{ name: 'data', label: '数据（不含 Report ID，最多 19 字节，十六进制；校验和留空或填错会自动改正）', type: 'bytes', default: '44 01 00 00' }]
        },
        {
          id: 'sendReport', label: '发送原始报告（实验）', icon: 'send', requireConfirm: true,
          params: [
            { name: 'reportId', label: 'Report ID（十进制）', type: 'number', default: 5 },
            {
              name: 'kind', label: '报告类型', type: 'select', default: 'feature',
              options: [{ value: 'feature', label: 'Feature 报告' }, { value: 'output', label: 'Output 报告' }]
            },
            { name: 'data', label: '数据（不含 Report ID，十六进制）', type: 'bytes', default: '00' }
          ]
        },
        { id: 'notes', label: '适配说明', icon: 'bulb', kind: 'query', params: [] }
      ]
    },

    create(ctx) {
      const conn = ctx.connection;
      const raw = (conn && conn.raw) || null;
      const model = MODELS.find(m => raw && Number(raw.vendorId) === m.vendorId && Number(raw.productId) === m.productId);
      const state = { media: null, vendor: null, packets: 0, light: null, online: null };
      const waiters = [];
      let channel = null;      // 2.4G 接收器命令通道
      let backup = null;       // 本次连接里驱动改灯效之前的配置块，供「恢复」用
      let keyBackups = new Map();   // 按键层 → 本次连接里改键之前的整层备份，供「恢复改键前」用

      const collections = () => (raw && raw.collections) || [];

      /** 某个报告 ID 属于哪个集合的哪一类报告，顺带拿到它的长度 */
      function locate(reportId, kind) {
        const key = kind === 'input' ? 'inputReports' : kind === 'feature' ? 'featureReports' : 'outputReports';
        for (const c of collections()) {
          const report = (c[key] || []).find(r => Number(r.reportId) === reportId);
          if (report) return { collection: c, report, bytes: reportBytes(report) };
        }
        return null;
      }

      /** 收发都有的那个厂商集合，应该就是官方驱动走 WriteFile 的命令通道 */
      function findChannel() {
        let c = collections().find(x => Number(x.usagePage) === CH_PAGE && Number(x.usage) === CH_USAGE);
        if (!c) c = collections().find(x => Number(x.usagePage) >= 0xff00 && (x.inputReports || []).length && (x.outputReports || []).length);
        if (!c) return null;
        const out = (c.outputReports || [])[0];
        const ins = (c.inputReports || []).map(r => Number(r.reportId));
        // 报告明细要等设备打开后才有；拿不到时按实测的通道兜底（报告 0x13，19 字节）
        return out
          ? { collection: c, reportId: Number(out.reportId), bytes: reportBytes(out), inputs: ins }
          : { collection: c, reportId: CH_REPORT, bytes: FRAME_LEN - 1, inputs: ins };
      }

      function describe() {
        return collections().map(c => ({
          usagePage: Number(c.usagePage),
          usage: Number(c.usage),
          name: usageName(Number(c.usagePage), Number(c.usage)),
          input: reportsOf(c.inputReports),
          output: reportsOf(c.outputReports),
          feature: reportsOf(c.featureReports)
        }));
      }

      const sleep = (ms) => new Promise(r => setTimeout(r, ms));

      /** 按描述符给的长度补齐后发送；浏览器对长度差一个报告 ID 字节的报错时换个长度再试 */
      async function sendPadded(reportId, data, bytes, feature) {
        const lens = [...new Set([bytes, bytes - 1, bytes + 1].filter(n => n > 0))];
        let lastError = null;
        for (const n of lens) {
          const buf = new Uint8Array(n);
          buf.set(data.slice(0, n));
          try {
            await ctx.send(feature ? { reportId, data: buf, feature: true } : { reportId, data: buf });
            return n;
          } catch (e) {
            lastError = e;
            if (!/report|length|size/i.test(String(e && e.message))) break;
          }
        }
        throw lastError || new Error('发送失败');
      }

      /** 等命令通道的下一帧（20 字节，含报告 ID），超时得到 null */
      function waitFrame(ms) {
        return new Promise(resolve => {
          const waiter = { frame: true, resolve: null };
          const timer = setTimeout(() => {
            const i = waiters.indexOf(waiter);
            if (i >= 0) waiters.splice(i, 1);
            resolve(null);
          }, ms);
          waiter.resolve = (packet) => { clearTimeout(timer); resolve(packet.frame); };
          waiters.push(waiter);
        });
      }

      /** 浏览器的输入报告不带报告 ID 字节，补回去凑成整帧 */
      function toFrame(reportId, data) {
        if (data.length === FRAME_LEN && data[0] === reportId) return data;
        const f = new Uint8Array(FRAME_LEN);
        f[0] = reportId;
        f.set(data.subarray(0, FRAME_LEN - 1), 1);
        return f;
      }

      const sendFrame = (f) => ctx.send({ reportId: f[0], data: f.subarray(1) });

      function readHex(view) {
        const bytes = view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
        const body = bytes.length > 1 && bytes[0] === TAG_REPORT ? bytes.slice(1) : bytes;
        let text = '';
        // 厂商标签是 UTF-16LE 文本，读到 0 为止
        for (let i = 0; i + 1 < body.length; i += 2) {
          const code = body[i] | (body[i + 1] << 8);
          if (!code) break;
          text += String.fromCharCode(code);
        }
        return { hex: DeviceAPI.bytesToHex(bytes), text };
      }

      /** 读一个数据块：cmd 是写入用的命令号，读的时候置上 0x40。键盘不应答时返回 null。
          按键层有 512 字节（37 包），比配置块长得多，所以总时限放宽到 2.6 秒；
          中途 350ms 没收到新包就补发一次读请求（已收到的包保留，重发的应答按包序号去重） */
      async function readBlock(cmd, type) {
        for (let attempt = 0; attempt < 2; attempt++) {
          while (await waitFrame(0)) { /* 丢掉上一轮留下的回包 */ }
          const parts = [];
          let total = -1, got = 0;
          const overall = Date.now() + 2600;
          let nextRequest = 0;
          while (Date.now() < overall) {
            if (Date.now() >= nextRequest) {
              await sendFrame(buildFrame(READ_FLAG | cmd, 1, 0, type, new Uint8Array(0)));
              nextRequest = Date.now() + 350;
            }
            const f = await waitFrame(120);
            if (!f) continue;
            // 唤醒 / 休眠通知之类的其它帧跳过；最高位是 1 表示键盘报校验错。
            // 应答帧带着读标志（命令 0x04 的应答是 0x44），按带标志的命令号比对
            if ((f[1] & 0x7f) !== (READ_FLAG | cmd) || (f[1] & 0x80)) continue;
            if (total < 0) total = f[2] & 0x7f;
            const i = f[3], n = f[4] & 0x0f;
            if (i >= total || parts[i]) continue;
            parts[i] = f.slice(5, 5 + n);
            nextRequest = Date.now() + 350;
            if (++got === total) {
              const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
              parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
              return out;
            }
          }
        }
        return null;
      }

      /** 写一个数据块：逐包发送，每一包都要等到键盘原样回显才发下一包 */
      async function writeBlock(cmd, type, data) {
        const total = Math.ceil(data.length / CHUNK);
        for (let i = 0; i < total; i++) {
          const f = buildFrame(cmd, total, i, type, data.subarray(i * CHUNK, Math.min(data.length, (i + 1) * CHUNK)));
          let ok = false;
          // 官方软件每包等 1 秒、超时重发最多 5 次
          for (let t = 0; t < 3 && !ok; t++) {
            await sleep(15);
            await sendFrame(f);
            const deadline = Date.now() + REPLY_TIMEOUT;
            while (!ok && Date.now() < deadline) {
              const r = await waitFrame(Math.max(1, deadline - Date.now()));
              ok = !!r && (r[1] & 0x7f) === cmd && r[3] === i;
            }
          }
          if (!ok) throw new Error(`${NO_REPLY}（第 ${i + 1}/${total} 包没有收到回显）`);
        }
      }

      async function readCfg() {
        const cfg = await readBlock(BLOCKS.cfg.cmd, 0);
        if (!cfg) throw new Error(NO_REPLY);
        if (cfg.length !== CFG_LEN) throw new Error(`灯效配置块的长度不对：收到 ${cfg.length} 字节，应为 ${CFG_LEN} 字节`);
        state.light = describeCfg(cfg);
        ctx.emit('state', { ...state });     // 让控制台的设备卡片同步显示刚读到的配置
        return cfg;
      }

      /** 读按键映射层：layer 0–3（默认层 / FN1 / FN2 / Tap），512 字节，每键 4 字节 */
      async function readKeyLayer(layer) {
        const data = await readBlock(BLOCKS.keys.cmd, layer);
        if (!data) throw new Error(NO_REPLY);
        if (data.length !== BLOCKS.keys.size) throw new Error(`按键映射层长度不对：收到 ${data.length} 字节，应为 ${BLOCKS.keys.size} 字节`);
        return data;
      }

      /** 参数里的层号（0–3），和对应的名字 */
      function layerOf(params) {
        const n = Number(params.layer == null || params.layer === '' ? 0 : params.layer);
        if (!Number.isInteger(n) || n < 0 || n > 3) throw new Error('按键层应为 0–3');
        return n;
      }
      const layerNameOf = (n) => (LAYERS.find(l => l.value === String(n)) || LAYERS[0]).label;

      /** 改完配置块后写回去并回读；返回回读到的设置 */
      async function commitCfg(next, expected) {
        await writeBlock(BLOCKS.cfg.cmd, 0, next);
        const after = describeCfg(await readCfg());
        const same = Object.keys(expected).every(k => after[k] === expected[k]);
        if (!same) ctx.log('回读结果与写入的不一致，键盘可能还没应用完，可以再读一次确认', 'warning');
        return after;
      }

      function pickBlock(params) {
        const b = BLOCKS[params.block];
        if (!b) throw new Error('未知的数据块');
        const type = Math.max(0, Math.min(b.type ? 15 : 0, Math.round(Number(params.type) || 0)));
        return { ...b, type };
      }

      function parseColor(value) {
        const bytes = DeviceAPI.parseHexBytes(value);
        if (!bytes || bytes.length !== 3) throw new Error('颜色应写成 RRGGBB，例如 FF0000');
        return bytes;
      }

      function needChannel() {
        if (!channel) throw new Error('当前连接上找不到 2.4G 接收器的命令通道（集合 0xFF02:0x0002，收发各 20 字节）。灯效控制只在键盘经接收器连接时可用，请连接列表里带厂商自定义集合的那一项');
      }

      return {
        commands() {
          return ['map', 'tag', 'status', 'readFeature', 'sendReport', 'notes', ...(channel ? ['light', 'effect', 'restore', 'color', 'readKeys', 'remap', 'restoreKeys', 'blockRead', 'blockWrite', 'channel'] : [])];
        },

        async init() {
          channel = findChannel();
          ctx.log(`YD-Y95 驱动已就绪（${model ? model.label : '未登记的 258A/3554 型号'} · 可达集合 ${collections().length} 个` +
            (channel ? `，命令通道为报告 0x${channel.reportId.toString(16).padStart(2, '0').toUpperCase()}` : '，未找到命令通道，灯效控制不可用') + '）', channel ? 'ok' : 'warning');
        },

        async onData(packet) {
          const data = packet && packet.data;
          if (!data || !data.length) return;
          state.packets++;
          const reportId = Number(packet.reportId);
          const owner = collections().find(c => (c.inputReports || []).some(r => Number(r.reportId) === reportId));
          const page = owner ? Number(owner.usagePage) : null;

          if (page === 0x0c) {
            const usage = data.length >= 2 ? (data[0] | (data[1] << 8)) : data[0];
            state.media = { usage, name: MEDIA[usage] || '', hex: packet.hex };
          } else if (page !== null && page >= 0xff00) {
            state.vendor = { reportId, hex: packet.hex };
          }

          const frame = channel && reportId === channel.reportId ? toFrame(channel.reportId, data) : null;
          if (frame && frame[1] === 0x0a && frame[5] === 0x02) state.online = frame[6] === 1;   // 键盘唤醒 / 休眠时主动上报

          for (let i = waiters.length - 1; i >= 0; i--) {
            const vendor = page !== null && page >= 0xff00;
            if (waiters[i].frame ? frame : (vendor && waiters[i].match(reportId))) {
              waiters.splice(i, 1)[0].resolve({ reportId, hex: packet.hex, bytes: Array.from(frame || data), frame });
            }
          }
          ctx.emit('state', { ...state });
        },

        async handle(command, params) {
          switch (command) {
            case 'map':
              return {
                model: model ? model.label : '未登记的型号',
                collections: describe(),
                note: '键盘本体（接口 0）和鼠标集合被浏览器屏蔽，这里列出的就是驱动能用的全部通道。',
                summary: `型号：${model ? model.label : '未登记'} · 可达集合 ${collections().length} 个`
              };

            case 'tag': {
              const known = locate(TAG_REPORT, 'feature');
              let view = null;
              try { view = await raw.receiveFeatureReport(TAG_REPORT); } catch (e) { /* 这把键盘读不回 Feature 报告 */ }
              if (!view) {
                const note = '这台键盘的厂商 Feature 集合只接受写入，读请求会被设备拒绝（HidD_GetFeature 全部返回失败），所以读不回标签。';
                ctx.log(note, 'warning');
                return { supported: false, bytes: known ? known.bytes : KNOWN_FEATURES[TAG_REPORT], note, summary: '读不回：这台键盘的 Feature 集合只接受写入' };
              }
              const tag = readHex(view);
              ctx.log(`厂商标签：${tag.text || '（空）'} [${tag.hex}]`, 'ok');
              return { bytes: known ? known.bytes : KNOWN_FEATURES[TAG_REPORT], ...tag, summary: `厂商标签：${tag.text || '（空）'}` };
            }

            case 'readFeature': {
              const reportId = Math.max(0, Math.min(255, Math.round(Number(params.reportId) || 0)));
              const known = locate(reportId, 'feature');
              if (!known && !KNOWN_FEATURES[reportId]) throw new Error(`描述符里没有 ID 为 ${reportId} 的 Feature 报告`);
              const name = '0x' + reportId.toString(16).padStart(2, '0').toUpperCase();
              let view = null;
              try { view = await raw.receiveFeatureReport(reportId); } catch (e) { /* 设备拒绝读请求 */ }
              if (!view) {
                const note = `这台键盘的厂商 Feature 集合只接受写入，读 ${name} 会被设备拒绝（HidD_GetFeature 全部返回失败）。灯效和改键都走 20 字节命令通道，不依赖 Feature 报告。`;
                ctx.log(note, 'warning');
                return { supported: false, reportId, note, summary: `读不回 Feature ${name}：设备只接受写入` };
              }
              const hex = DeviceAPI.bytesToHex(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
              ctx.log(`Feature ${name} 回读 ${view.byteLength} 字节`, 'ok');
              return { reportId, bytes: view.byteLength, hex, summary: `Feature ${name}：${hex.slice(0, 48)}${hex.length > 48 ? '…' : ''}` };
            }

            case 'status': {
              const l = state.light;
              const text = l
                ? `灯效：${l.effect} · 速度：${l.speed} · 亮度：${l.brightness} · 多彩：${l.rainbow ? '是' : '否'}`
                : '还没有读取过灯效配置（先点「读取灯效配置」）';
              return { ...state, backup: backup ? describeCfg(backup) : null, summary: text };
            }

            case 'light': {
              needChannel();
              const cfg = await readCfg();
              const info = state.light;
              ctx.log(`灯效配置：${info.effect} · 速度 ${info.speed} · 亮度 ${info.brightness} · 多彩${info.rainbow ? '开' : '关'}`, 'ok');
              ctx.log(`配置块 ${DeviceAPI.bytesToHex(cfg).toUpperCase()}`);
              return { ...info, backup: backup ? describeCfg(backup) : null };
            }

            case 'effect': {
              needChannel();
              // 页面上的下拉框一律传字符串，缺省项是空串；直接调驱动时参数可能缺项，先补齐
              params = { effect: params.effect || '', speed: params.speed ?? '', brightness: params.brightness ?? '', rainbow: params.rainbow ?? '' };
              const cfg = await readCfg();
              const before = state.light;
              const next = Uint8Array.from(cfg);
              const expected = { ...before };
              const changed = [];

              let opt = (effectByHw(next[CFG.effect]) || {}).opt || 0;
              if (params.effect) {
                const target = EFFECTS.find(e => e.id === params.effect);
                if (!target) throw new Error('未知的灯效');
                expected.effect = target.name;
                if (next[CFG.effect] !== target.hw) changed.push(`灯效 ${before.effect} → ${target.name}`);
                next[CFG.effect] = target.hw;
                next[CFG.gaoshou] = 0;      // 选了登记表里的灯效，就不再是高手模式
                opt = target.opt;
              }
              // 关闭（opt 20）没有灯光参数可调，只写灯效号
              if (opt && opt <= 19) {
                const i = CFG.pair + 2 * (opt - 1);
                if (params.speed !== '') {
                  const n = levelOf(params.speed, '速度');
                  next[i + 1] = (next[i + 1] & 0x0f) | (SPEED_HW[n] << 4);
                  expected.speed = n;
                  changed.push(`速度 ${n}`);
                }
                if (params.brightness !== '') {
                  const n = levelOf(params.brightness, '亮度');
                  next[i] = LIGHT_HW[n];
                  expected.brightness = n;
                  changed.push(`亮度 ${n}`);
                }
                if (params.rainbow === 'on' || params.rainbow === 'off') {
                  next[i + 1] = params.rainbow === 'on' ? (next[i + 1] & 0xf0) | RAINBOW_VAL : (next[i + 1] & 0xf0);
                  expected.rainbow = params.rainbow === 'on';
                  changed.push(`多彩${params.rainbow === 'on' ? '开' : '关'}`);
                }
              } else if (params.speed !== '' || params.brightness !== '' || params.rainbow) {
                throw new Error(opt === 20 ? '「关闭」灯效没有速度和亮度可调' : '键盘当前的灯效号不在登记表里，请先选一个灯效，再调速度 / 亮度');
              }

              if (!changed.length) return { note: '要写的设置和键盘里的一样，没有写入', ...before };
              if (!backup) backup = cfg;
              const after = await commitCfg(next, expected);
              ctx.log(`已写入灯效配置：${changed.join('，')}`, 'ok');
              return { ...after, changed };
            }

            case 'restore': {
              needChannel();
              if (!backup) throw new Error('本次连接里驱动还没有改过灯效配置，没有可恢复的备份');
              const expected = describeCfg(backup);
              const after = await commitCfg(backup, expected);
              ctx.log(`已恢复写入前的灯效配置：${after.effect}`, 'ok');
              return { restored: true, ...after };
            }

            case 'color': {
              needChannel();
              const rgb = parseColor(params.color);
              const cfg = await readCfg();
              const next = Uint8Array.from(cfg);
              if (params.effect) {
                const target = EFFECTS.find(e => e.id === params.effect);
                if (!target) throw new Error('未知的灯效');
                next[CFG.effect] = target.hw;
                next[CFG.gaoshou] = 0;
              }
              const effect = effectByHw(next[CFG.effect]);
              if (effect) {
                // 单色：关掉这个灯效的多彩
                const i = CFG.pair + 2 * (effect.opt - 1);
                next[i + 1] &= 0xf0;
              }
              next[CFG.group] = 0x20;       // 用 0 号颜色组
              const group = new Uint8Array(LED_COUNT * 3);
              group.fill(rgb[0], 0, LED_COUNT);
              group.fill(rgb[1], LED_COUNT, LED_COUNT * 2);
              group.fill(rgb[2], LED_COUNT * 2);
              if (!backup) backup = cfg;
              await writeBlock(BLOCKS.group.cmd, 0, group);
              await writeBlock(BLOCKS.cfg.cmd, 0, next);
              const after = await readCfg();
              state.light = describeCfg(after);
              const name = `#${[...rgb].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
              ctx.log(`已把 126 颗灯的颜色组写成 ${name}，灯效：${state.light.effect} · 多彩关`, 'ok');
              return { color: name, ...state.light };
            }

            case 'readKeys': {
              needChannel();
              const layerId = layerOf(params);
              const layerName = layerNameOf(layerId);
              const layer = await readKeyLayer(layerId);
              const defaults = LAYER_DEFAULTS[layerId];
              const changed = [];
              for (const k of KEYBOARD_KEYS) {
                const idx = k[6];
                const rec = recordAt(layer, idx);
                if (defaults) {
                  const def = defaults[idx];
                  if (!def) continue;          // 这层没有对照记录的键跳过
                  if (rec.some((b, i) => b !== def[i])) changed.push(`${k[0]} → ${recordLabel(rec)}`);
                } else if (rec.some(b => b)) {
                  changed.push(`${k[0]} → ${recordLabel(rec)}`);
                }
              }
              const note = defaults ? '' : '（这一层没有出厂对照表，列出的是所有已设置功能的键）';
              const head = `${layerName}：${changed.length ? changed.length + ' 个键有改动' : '全部是出厂状态'}${note}`;
              ctx.log(head, changed.length ? 'ok' : 'info');
              return { layer: layerName, changed: changed.length, remapped: changed.slice(0, 24), more: Math.max(0, changed.length - 24), summary: changed.length ? `${head}（${changed.slice(0, 2).join('；')}${changed.length > 2 ? '…' : ''}）` : head };
            }

            case 'remap': {
              needChannel();
              const layerId = layerOf(params);
              const layerName = layerNameOf(layerId);
              const idxs = String(params.keys || '').split(',').map(s => parseInt(s, 10)).filter(n => Number.isInteger(n));
              if (!idxs.length) throw new Error('先在键盘图上点选要改的键（可以多选）');
              if (!params.func) throw new Error('先在「改成什么」里选择目标功能');
              const rec = encodeFunc(params.func);
              const labelOf = new Map(KEYBOARD_KEYS.map(k => [k[6], k[0]]));
              const unknown = idxs.filter(i => !labelOf.has(i));
              if (unknown.length) throw new Error(`键盘图上没有这些键：${unknown.join('、')}`);
              const layer = await readKeyLayer(layerId);
              const next = Uint8Array.from(layer);
              const changed = [];
              for (const idx of idxs) {
                const before = recordAt(next, idx);
                if (before.every((b, i) => b === rec[i])) continue;
                next.set(rec, idx * 4);
                changed.push(`${labelOf.get(idx)}：${recordLabel(before)} → ${recordLabel(rec)}`);
              }
              if (!changed.length) return { note: '选中的键已经是目标功能，没有写入', summary: `${layerName}：选中的键已经是目标功能，没有写入` };
              if (!keyBackups.has(layerId)) keyBackups.set(layerId, layer);
              await writeBlock(BLOCKS.keys.cmd, layerId, next);
              const back = await readKeyLayer(layerId);
              const failed = idxs.filter(idx => !recordAt(back, idx).every((b, i) => b === rec[i]));
              if (failed.length) throw new Error(`写入后回读不一致：${failed.map(i => labelOf.get(i)).join('、')}；可以执行「恢复改键前的按键表」还原`);
              ctx.log(`已改键（${layerName}）：${changed.join('；')}`, 'ok');
              return { layer: layerName, changed, count: changed.length, summary: `${layerName}：已改 ${changed.length} 个键（${changed.slice(0, 2).join('；')}${changed.length > 2 ? '…' : ''}）` };
            }

            case 'restoreKeys': {
              needChannel();
              const layerId = layerOf(params);
              const layerName = layerNameOf(layerId);
              const backupLayer = keyBackups.get(layerId);
              if (!backupLayer) throw new Error(`${layerName}还没有改过键，没有可恢复的备份`);
              await writeBlock(BLOCKS.keys.cmd, layerId, backupLayer);
              const back = await readKeyLayer(layerId);
              if (!back.every((b, i) => b === backupLayer[i])) throw new Error('回读与备份不一致，可以再执行一次');
              ctx.log(`已恢复改键前的${layerName}按键表`, 'ok');
              return { layer: layerName, restored: true, bytes: backupLayer.length, summary: `${layerName}：已恢复改键前的按键表` };
            }

            case 'blockRead': {
              needChannel();
              const b = pickBlock(params);
              const data = await readBlock(b.cmd, b.type);
              if (!data) throw new Error(NO_REPLY);
              ctx.log(`读出${b.name}${b.type ? ` ${b.type}` : ''}：${data.length} 字节`, 'ok');
              return { block: b.name, type: b.type ? b.type : undefined, bytes: data.length, hex: DeviceAPI.bytesToHex(data).toUpperCase() };
            }

            case 'blockWrite': {
              needChannel();
              const b = pickBlock(params);
              const data = parseHex(params.data);
              if (data.length !== b.size) throw new Error(`${b.name}应正好 ${b.size} 字节，现在是 ${data.length} 字节`);
              await writeBlock(b.cmd, b.type, data);
              ctx.log(`已写入${b.name}${b.type ? ` ${b.type}` : ''}（${data.length} 字节，每包都收到回显）`, 'ok');
              return { block: b.name, type: b.type ? b.type : undefined, bytes: data.length };
            }

            case 'channel': {
              needChannel();
              const data = parseHex(params.data);
              if (data.length > FRAME_LEN - 1) throw new Error(`这条通道每帧最多 ${FRAME_LEN - 1} 字节（不含 Report ID）`);
              const f = new Uint8Array(FRAME_LEN);
              f[0] = channel.reportId;
              f.set(data, 1);
              f[FRAME_LEN - 1] = f.subarray(0, FRAME_LEN - 1).reduce((n, b) => (n + b) & 0xff, 0);   // 校验和以计算结果为准
              await sendFrame(f);
              const reply = await waitFrame(REPLY_TIMEOUT);
              const hex = DeviceAPI.bytesToHex(f.subarray(1)).toUpperCase();
              if (!reply) {
                ctx.log(`已发出 ${hex}，键盘没有回包（${NO_REPLY}；这条命令也可能本来就没有应答）`, 'warning');
                return { sent: hex, reply: null };
              }
              ctx.log(`回包 ${DeviceAPI.bytesToHex(reply).toUpperCase()}`, 'ok');
              return { sent: hex, reply: DeviceAPI.bytesToHex(reply).toUpperCase() };
            }

            case 'sendReport': {
              const reportId = Math.max(0, Math.min(255, Math.round(Number(params.reportId) || 0)));
              const feature = params.kind !== 'output';
              const data = parseHex(params.data);
              const known = locate(reportId, feature ? 'feature' : 'output');
              if (!known) throw new Error(`描述符里没有 ID 为 ${reportId} 的${feature ? ' Feature' : ' Output'} 报告`);
              if (data.length > known.bytes) throw new Error(`这份报告最多 ${known.bytes} 字节`);
              const sent = await sendPadded(reportId, data, known.bytes, feature);
              ctx.log(`已写入 ${feature ? 'Feature' : 'Output'} 报告 0x${reportId.toString(16).padStart(2, '0').toUpperCase()}：${DeviceAPI.bytesToHex(data).toUpperCase()}`, 'ok');
              return { reportId, kind: feature ? 'feature' : 'output', sentBytes: sent };
            }

            case 'notes': {
              const notes = [
                  '识别：258A:0150 是本机实测型号；官方驱动（Y95 Keyboard）的 KB.ini 另登记了 258A:010C（有线）和 3554:FA09（三模接收器），已一并纳入匹配。',
                  '浏览器限制：键盘本体（接口 0）和鼠标集合被 WebHID 屏蔽，驱动只能访问接口 1 上的多媒体键与三个厂商集合。',
                  `灯效控制：逆向官方 OemDrv.exe 得到，并用开着调试日志的官方软件抓包对照过。键盘经 2.4G 接收器通信时走集合 0xFF02:0x0002 的 20 字节命令通道（报告 0x${CH_REPORT.toString(16).padStart(2, '0').toUpperCase()}），灯效号、速度、亮度、多彩存在一个 128 字节的配置块里，驱动先读出来、只改要动的字节、再写回去并回读。`,
                  '休眠：键盘空闲几秒就休眠，休眠后收不到任何命令（官方软件也一样，会提示按一下按键）。命令超时时按任意键唤醒键盘，马上重试即可；建议同时退出官方软件，免得两边同时下发。',
                  '改键：设备图和键位表取自官方软件（Dev/kb/Screen/keyimg.png 与 KB.ini 的 [KEY] 段），键帽矩形就是图上的热区；默认层和 FN1 层有官方对照表，FN2 / Tap 层没有（读取时列出所有已设置功能的键）。每条记录 4 字节：普通按键 [00 00 00 HID 用量]、多媒体 [02 00 用量高 用量低]、禁用全 0。驱动改键前会先备份整层，可用「恢复改键前的按键表」一键还原。',
                  'Feature 报告：这台键盘的厂商 Feature 集合经实测只接受写入，读请求会被设备拒绝，所以「读取厂商识别标签 / 读取 Feature 报告」读不回数据；灯效和改键都走 20 字节命令通道，不受影响。',
                  '未验证：单色颜色（命令「设置单色颜色（实验）」）和各数据块的读写只有逆向出的格式，没有在真机上对照过；改键写入的是按键映射层，改错了会影响实际按键，建议先用「读取改键」确认当前状态。',
                  '未实现：宏的编辑，以及有线模式（有线时官方软件走的是另一套 520 字节的 Feature 报告，格式不同）。',
                  '设备名乱码：固件把 ASCII 的 “Gaming K” 按 UTF-16 上报，系统里显示为「慇業杮䬠」，属正常现象。'
                ];
              notes.forEach(n => ctx.log(n));
              return { notes, summary: `共 ${notes.length} 条说明，详情见指令日志` };
            }

            default:
              throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() {
          waiters.length = 0;
          ctx.log('YD-Y95 驱动已卸载');
        }
      };
    }
  });

  /* ==========================================================================
     协议笔记（逆向 OemDrv.exe 的 CDev3632 类，2.4G 接收器路径）
     · 帧固定 20 字节：[13][命令][总包数][包序号][类型<<4 | 长度][数据 ≤14][校验和]
       校验和 = 前 19 字节之和 & 0xFF；键盘的回包校验和算法相同
     · 数据块超过 14 字节就拆包。写：每发一包，键盘原样回显这一帧作为确认（间隔约 10 ms）。
       读：命令号置上 0x40 发 1 包，键盘按同样格式分包回传，[4] 的低 4 位是本包字节数
     · 命令号：0x01 按键映射层（类型 = 层号 0–3）、0x02 单色颜色组（类型 = 组号，126 R + 126 G + 126 B）、
       0x03 宏、0x04 灯效配置块（128 字节）、0x09 灯效调色板（512 字节，每个灯效 21 字节 = 7 色）、
       0x0A 单字节命令（SetOnBoard 等）
     · 键盘唤醒 / 休眠时主动上报：13 0A 01 00 04 02 01 …（唤醒）/ 13 0A 01 00 04 02 00 …（休眠）
     · 灯效配置块 128 字节：[9] 高手模式标志、[10] 当前灯效号、[11] 0x20 + 单色颜色组号、
       [0x38..0x39] = FF FF、[0x3A + 2n] 灯效 n 的亮度（1/5/10/15/20）、[0x3B + 2n] = 速度档<<4 | 低 4 位
       （多彩开 = 7，关 = 0），末尾 5A A5
     · 灯效号取自官方 text.xml 的 tc_kb_ledN 序号（也是 KB.ini LedOptN 的首列）：常亮 1、呼吸 2、梦幻彩虹 3、
       一触即发 4、雨中漫步 5、彩虹轮盘 6、涟漪 7、繁星 8、踏雪 9、川流 10、随波逐流 11、如影随形 12、正弦 13、
       左右扫描 14、旋转风车 15、七彩瀑布 16、花开富贵 17、旋转风暴 18、自定义模式 21、关闭 0
       （6 / 14 / 18 在官方界面里是隐藏灯效，键盘固件照常认识；18 也就是官方软件的高手模式）
     · 改键：按键映射层（命令 0x01，类型 = 层号）512 字节 = 128 条 × 4 字节记录。
       键位与索引来自官方 KB.ini 的 [KEY] 段（K1..K96 = 图上的键帽矩形 + VK + 索引），
       普通按键记录 [00 00 00 HID 用量]，多媒体 [02 00 用量高 用量低]，禁用全 0。
       驱动按索引改记录、整层写回并回读校验，改键前备份整层
     ========================================================================== */
})();
