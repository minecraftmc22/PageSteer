/* ==========================================================================
   设备预览插画 — 按驱动 / 设备名 / 通信方式推断品类，画一张矢量产品图
   不依赖任何外部图片，离线可用；用户可以在界面上传真实照片覆盖

   画布 360×200，中轴线固定 x=180。所有形体都按“左右镜像”写坐标
   （左控制点与右控制点互为 360-x），投影压在形体正下方，
   这样无论卡片多宽、怎么裁切，图形都不会看着歪。
   ========================================================================== */
(function (global) {
  'use strict';

  const W = 360, H = 200;

  /** 驱动声明的图标 → 插画品类 */
  const ICON_ART = { mouse: 'mouse', keyboard: 'keyboard', gamepad: 'gamepad', headset: 'headset', bluetooth: 'ble', terminal: 'serial', usb: 'usb' };

  /** 判断这台设备该画什么：优先看驱动，其次看设备名关键词，最后按通信方式兜底 */
  function categoryOf(device) {
    const driverId = String(device.driverId || '').toLowerCase();
    const hay = [driverId, device.name || '', (device.meta && device.meta.name) || ''].join(' ').toLowerCase();

    // 演示设备优先，否则会被 gamepad 的 controller 关键词抢走
    if (/^demo/.test(driverId) || /演示/.test(hay)) return 'demo';
    // 驱动最清楚自己管的是什么设备（设备名可能是乱码或不含品类词）
    const meta = global.DriverHost && driverId ? global.DriverHost.getDriver(driverId) : null;
    const declared = meta && (meta.art || ICON_ART[meta.icon]);
    if (declared && PAINTERS[declared]) return declared;
    if (/hid-mouse|mouse|鼠标|rival|viper|deathadder|basilisk|g502|g pro|mx master|zowie/.test(hay)) return 'mouse';
    if (/hid-keyboard|keyboard|键盘|apex|huntsman|k70|g915|qk|y95|yd-/.test(hay)) return 'keyboard';
    if (/gamepad|joystick|手柄|xbox|dualsense|controller/.test(hay)) return 'gamepad';
    if (/headset|耳机|arctis|arctic|耳麦/.test(hay)) return 'headset';
    if (device.transport === 'ble') return 'ble';
    if (device.transport === 'serial') return 'serial';
    if (device.transport === 'usb') return 'usb';
    return 'board';
  }

  /* --------------------------- 各品类的画法 --------------------------- */
  /* 约定：所有坐标左右镜像于 x=180；投影压在形体正下方 */

  // 鼠标：前窄后宽，宽 72（144..216），高 110（46..156）
  function mouse() {
    return `
      <ellipse class="a-shadow" cx="180" cy="160" rx="38" ry="4.5"/>
      <path class="a-body" d="M180 46
        C196 46 204 60 204 80
        C204 108 212 128 216 140
        C210 152 196 156 180 156
        C164 156 150 152 144 140
        C148 128 156 108 156 80
        C156 60 164 46 180 46Z"/>
      <path class="a-line" d="M156 92c10 6 38 6 48 0"/>
      <rect class="a-line" x="176" y="56" width="8" height="26" rx="4"/>
      <rect class="a-soft" x="150" y="104" width="4" height="16" rx="2"/>
      <rect class="a-soft" x="206" y="104" width="4" height="16" rx="2"/>
      <circle class="a-soft" cx="180" cy="114" r="9"/>
      <path class="a-accent" d="M162 132c8 8 28 8 36 0"/>
      <path class="a-accent" d="M180 101v-5M180 127v5M167 114h-5M193 114h5" opacity=".6"/>`;
  }

  // 键盘：机身 55..305（中 180），11 列键帽，左右留白各 17/16
  function keyboard() {
    const keys = [];
    const startX = 78, kw = 15, gap = 4;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 11; c++) {
        keys.push(`<rect class="a-soft" x="${startX + c * (kw + gap)}" y="${70 + r * 22}" width="${kw}" height="17" rx="3"/>`);
      }
    }
    // 底排：Shift 34 / 空格 110 / Shift 34 / 键 15，合计 205，与上排等宽
    const y = 136;
    keys.push(`<rect class="a-soft" x="${startX}" y="${y}" width="34" height="17" rx="3"/>`);
    keys.push(`<rect class="a-accent" x="${startX + 38}" y="${y}" width="110" height="17" rx="3" opacity=".5"/>`);
    keys.push(`<rect class="a-soft" x="${startX + 152}" y="${y}" width="34" height="17" rx="3"/>`);
    keys.push(`<rect class="a-soft" x="${startX + 190}" y="${y}" width="15" height="17" rx="3"/>`);
    return `
      <ellipse class="a-shadow" cx="180" cy="162" rx="106" ry="4.5"/>
      <rect class="a-body" x="55" y="58" width="250" height="96" rx="8"/>
      ${keys.join('')}`;
  }

  // 手柄：经典轮廓，最宽 102..258，握把下探到 142
  function gamepad() {
    return `
      <ellipse class="a-shadow" cx="180" cy="156" rx="74" ry="5"/>
      <path class="a-body" d="M180 54
        Q214 54 232 64 Q250 74 254 96 Q258 120 248 134
        Q238 148 222 142 Q206 136 196 118
        L164 118
        Q154 136 138 142 Q122 148 112 134
        Q102 120 106 96 Q110 74 128 64 Q146 54 180 54Z"/>
      <path class="a-soft" d="M128 72v24M116 84h24"/>
      <circle class="a-soft" cx="154" cy="116" r="12"/>
      <circle class="a-soft" cx="206" cy="116" r="12"/>
      <circle class="a-soft" cx="234" cy="72" r="5"/>
      <circle class="a-soft" cx="246" cy="84" r="5"/>
      <circle class="a-soft" cx="234" cy="96" r="5"/>
      <circle class="a-soft" cx="222" cy="84" r="5"/>
      <path class="a-accent" d="M172 62c4 2 12 2 16 0" opacity=".55"/>`;
  }

  // 耳机：头梁 117..243（中 180），耳罩镜像，麦克风在右
  function headset() {
    return `
      <ellipse class="a-shadow" cx="180" cy="160" rx="58" ry="5"/>
      <path class="a-body" d="M117 124V104a58 58 0 0 1 116 0v20"/>
      <rect class="a-body" x="104" y="108" width="26" height="42" rx="10"/>
      <rect class="a-body" x="230" y="108" width="26" height="42" rx="10"/>
      <rect class="a-soft" x="111" y="114" width="12" height="30" rx="6"/>
      <rect class="a-soft" x="237" y="114" width="12" height="30" rx="6"/>
      <path class="a-line" d="M230 148c0 11-10 14-20 12"/>
      <circle class="a-accent" cx="207" cy="158" r="4"/>`;
  }

  // 通用 HID / 电路板：板体 84..276（中 180）
  function board() {
    return `
      <ellipse class="a-shadow" cx="180" cy="160" rx="70" ry="5"/>
      <rect class="a-body" x="84" y="58" width="192" height="90" rx="6"/>
      <rect class="a-soft" x="116" y="80" width="52" height="36" rx="4"/>
      <path class="a-soft" d="M116 88h-16M116 96h-16M116 104h-16M168 88h14M168 96h14M168 104h14"/>
      <path class="a-soft" d="M142 80v-10M142 116v10"/>
      <rect class="a-line" x="202" y="72" width="46" height="16" rx="3"/>
      <rect class="a-soft" x="202" y="98" width="20" height="12" rx="2"/>
      <rect class="a-soft" x="228" y="98" width="20" height="12" rx="2"/>
      <path class="a-accent" d="M202 122h46"/>`;
  }

  // 蓝牙：芯片 125..235（110 宽）居中，天线波纹左右镜像
  function ble() {
    return `
      <ellipse class="a-shadow" cx="180" cy="158" rx="62" ry="5"/>
      <rect class="a-body" x="125" y="60" width="110" height="88" rx="12"/>
      <path class="a-soft" d="M145 60v-9M165 60v-9M195 60v-9M215 60v-9M145 148v9M165 148v9M195 148v9M215 148v9"/>
      <path class="a-soft" d="M125 76h-9M125 94h-9M125 112h-9M125 130h-9M235 76h9M235 94h9M235 112h9M235 130h9"/>
      <path class="a-accent" d="M110 68a44 44 0 0 0 0 72M250 68a44 44 0 0 1 0 72" opacity=".75"/>
      <circle class="a-accent" cx="180" cy="104" r="13" opacity=".5"/>`;
  }

  // 串口：D 型接头 96..264（中 180），线缆从中轴垂下
  function serial() {
    return `
      <ellipse class="a-shadow" cx="180" cy="160" rx="64" ry="4.5"/>
      <path class="a-body" d="M96 56h168a10 10 0 0 1 10 10v30a10 10 0 0 1-10 10H96a10 10 0 0 1-10-10V66a10 10 0 0 1 10-10Z"/>
      <path class="a-soft" d="M96 106h168l-18 20H114Z"/>
      <g class="a-soft">
        <circle cx="136" cy="74" r="3"/><circle cx="158" cy="74" r="3"/><circle cx="180" cy="74" r="3"/>
        <circle cx="202" cy="74" r="3"/><circle cx="224" cy="74" r="3"/>
        <circle cx="147" cy="90" r="3"/><circle cx="169" cy="90" r="3"/><circle cx="191" cy="90" r="3"/><circle cx="213" cy="90" r="3"/>
      </g>
      <path class="a-line" d="M180 126v16"/>
      <path class="a-accent" d="M180 106v0" opacity="0"/>`;
  }

  // USB：USB-C 接头，居中 130..230，底部线缆在中轴
  function usb() {
    return `
      <ellipse class="a-shadow" cx="180" cy="160" rx="56" ry="5"/>
      <rect class="a-body" x="130" y="76" width="100" height="48" rx="22"/>
      <rect class="a-soft" x="138" y="86" width="84" height="28" rx="14"/>
      <path class="a-soft" d="M156 92v16M168 92v16M180 92v16M192 92v16M204 92v16"/>
      <path class="a-accent" d="M130 100h100" opacity=".4"/>
      <path class="a-line" d="M180 124v18"/>`;
  }

  // 演示设备：同心环，全部以 (180,100) 为心
  function demo() {
    return `
      <ellipse class="a-shadow" cx="180" cy="160" rx="46" ry="4.5"/>
      <circle class="a-body" cx="180" cy="100" r="50"/>
      <circle class="a-soft" cx="180" cy="100" r="34" stroke-dasharray="4 6"/>
      <circle class="a-accent" cx="180" cy="100" r="15"/>
      <path class="a-accent" d="M180 50v-9M180 150v9M130 100h-10M230 100h10"/>
      <path class="a-soft" d="M145 65l-6-6M215 65l6-6M145 135l-6 6M215 135l6 6"/>`;
  }

  const PAINTERS = { mouse, keyboard, gamepad, headset, board, ble, serial, usb, demo };

  /** 生成一张完整的 SVG 插画；fit=true 时整图完整显示（弹窗预览用），否则裁切铺满（卡片用） */
  function svg(device, options) {
    const cat = categoryOf(device);
    const paint = PAINTERS[cat] || PAINTERS.board;
    // 一律 meet：卡片再宽再窄都完整显示，绝不裁掉设备的一头一尾（裁切正是之前看着歪的元凶）
    const ratio = 'xMidYMid meet';
    return `<svg class="device-art" viewBox="0 28 ${W} 150" preserveAspectRatio="${ratio}" aria-hidden="true" data-art="${cat}">${paint()}</svg>`;
  }

  /** 设备卡片的预览层：有自定义图片就叠图片，没有就用插画 */
  function cover(device) {
    const src = device && device.preview && device.preview.src;
    const img = src
      ? `<img class="cover-photo" src="${escapeAttr(src)}" alt="" loading="lazy" onerror="this.classList.add('is-broken')">`
      : '';
    return `${svg(device)}${img}`;
  }

  function escapeAttr(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  global.DeviceArt = { categoryOf, svg, cover };
})(window);
