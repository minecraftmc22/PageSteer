/* ==========================================================================
   模板工坊：把设备表单翻译成一份可直接交给 AI 的驱动开发提示词
   ========================================================================== */
(function (global) {
  'use strict';

  const CATEGORY_LABELS = {
    input: '输入设备', game: '游戏外设', media: '影音设备', smart: '智能家居 / IoT', custom: '自定义设备'
  };
  const TRANSPORT_LABELS = {
    hid: 'WebHID — navigator.hid，通过 sendReport / sendFeatureReport 收发 HID 报告，监听 inputreport',
    ble: 'Web Bluetooth — navigator.bluetooth，通过 GATT 特征值 readValue / writeValue / startNotifications',
    serial: 'Web Serial — navigator.serial，通过 port.readable / port.writable 收发字节流',
    usb: 'WebUSB — navigator.usb，通过 controlTransferOut / transferOut 收发数据',
    http: 'HTTP / WebSocket — 由驱动内部自行管理连接（注意浏览器安全策略）'
  };
  const CAP_LABELS = {
    move: '光标 / 位移数据解析', click: '按键状态解析', scroll: '滚轮数据解析',
    key: '键盘按键与修饰键解析', text: '文本数据收发', macro: '组合宏与报告序列',
    media: '媒体控制指令', rgb: '灯光 / RGB 控制', battery: '电量状态读取',
    custom: '设备私有指令'
  };

  /* ---------------- 接口规范（提示词正文） ---------------- */
  const CONTRACT = `【驱动接口规范 — 必须严格遵守】

驱动代码必须是单个自执行函数，内部调用 DriverHost.register(...)。完整骨架：

(function () {
  'use strict';

  DriverHost.register({
    meta: {
      id: '驱动唯一ID',              // 小写字母、数字、短横线
      name: '驱动显示名称',
      icon: 'puzzle',               // 可选：puzzle/mouse/keyboard/gamepad/bluetooth/usb/code/sparkle/terminal
      category: 'custom',           // input / game / media / smart / custom
      transport: 'TRANSPORT',       // 与设备通信方式一致
      version: '1.0.0',
      builtin: false,
      description: '一句话说明驱动用途',
      capabilities: [],             // 能力标签数组
      match: {                      // 适配规则：平台连接设备时据此自动匹配到这个驱动
        vendorIds: [],              // 可选，数字数组，如 [0x046d]
        productIds: [],             // 可选，数字数组，如 [0xc52b]
        namePatterns: [],           // 设备名关键词（不区分大小写），如 ['mx master', '鼠标']
        usages: []                  // 可选，HID 用途，如 ['mouse'] / ['keyboard'] / ['gamepad']
      },
      commands: [                   // 命令声明；平台会自动渲染成界面控件
        {
          id: '命令ID',             // 唯一英文标识
          label: '按钮显示文字',
          icon: 'send',             // 可选图标
          kind: 'action',           // action(默认) 或 query(只读查询)
          requireConfirm: false,    // 高危操作设为 true
          params: [                 // 控件的参数列表
            { name: '参数名', label: '显示标签', type: 'TYPE', default: '默认值',
              options: [{value:'v', label:'显示'}] }
          ]
        }
      ]
    },

    create(ctx) {
      // 这里初始化你的设备状态
      return {
        async init() {},                       // 驱动加载后调用
        async onData(packet) {},               // 收到设备数据时调用
        async handle(command, params) {        // 用户点击命令时调用
          switch (command) {
            case '命令ID':
              // 处理逻辑，必须 return 结果对象
              return { ok: true };
            default:
              throw new Error('不支持的命令: ' + command);
          }
        },
        async destroy() {}                     // 卸载时清理
      };
    }
  });
})();`;

  const CTX_DOC = `【ctx 对象可用方法】

ctx.device             当前设备对象（含 name / id / meta / baudRate 等）
ctx.connection         底层连接对象
ctx.config             设备配置
ctx.send(payload)      向设备发送数据 → 返回 { ok: true, bytes }
ctx.read(payload)      读取 BLE 特征值 → 返回 Uint8Array（仅 BLE）
ctx.subscribe(payload) 订阅 BLE 通知（仅 BLE）
ctx.log(message, type) 写日志，type 为 info / ok / warning / err / cmd
ctx.emit(event, data)  向界面推送自定义事件

send(payload) 在各传输层的参数：
  HID     { reportId: 0, data: Uint8Array|string|number[], feature: false }
  BLE     { characteristic: 'UUID', data: ..., response: false }
  Serial  { data: ... }  — 字符串或字节数组
  USB     { endpoint: 1, data: ... } 或 { recipient:'device', request:0x09, value:0, index:0, data }

数据转换工具（全局 DeviceAPI）：
  DeviceAPI.toBytes(value)        把字符串/数组/Uint8Array 统一转成 Uint8Array
  DeviceAPI.bytesToHex(bytes)     转成 "0a 1b 2c" 形式的十六进制字符串
  DeviceAPI.parseHid(data, 'mouse'|'keyboard')  解析 boot protocol 报告

命令参数支持的表单类型 TYPE：
  text / textarea / number / bytes / toggle / select（select 需提供 options 数组）`;

  const RULES = `【输出硬性要求】

1. 只输出完整的 JavaScript 代码，不要任何解释、注释说明性文字或 Markdown 代码块围栏。
2. 代码必须能被浏览器直接执行，不依赖任何第三方库、import 或 Node.js API。
3. 不要使用 alert / confirm / prompt，不要操作 DOM，不要访问 localStorage。
4. 每个 handle 分支都必须 return 一个可序列化的结果对象；失败时 throw Error。
5. meta.commands 必须覆盖上面列出的全部能力，命令的 params 要给出合理默认值。
6. onData 中通过 ctx.emit('state', 你的状态对象) 推送设备状态，界面会实时显示。
7. 处理字节数据时做好长度校验，避免越界；报告序列最多 64 步。
8. 代码总量控制在 200 行以内。
9. meta.match 必须声明：namePatterns 至少给一个能匹配设备名的关键词；已知 VID/PID 时填 vendorIds / productIds；输入类 HID 设备按用途填 usages。这决定平台下次连接同一设备时能否自动选中这个驱动。`;

  function exampleFor(transport) {
    if (transport === 'ble') {
      return `【参考示例 — BLE 设备】

DriverHost.register({
  meta: {
    id: 'my-ble-device', name: '我的 BLE 设备', icon: 'bluetooth',
    category: 'smart', transport: 'ble', version: '1.0.0', builtin: false,
    description: '读写特征值示例', capabilities: ['custom'],
    match: { namePatterns: ['my ble device'] },
    commands: [
      { id: 'write', label: '写入指令', params: [
        { name: 'characteristic', label: '特征值 UUID', type: 'text', default: '' },
        { name: 'data', label: '十六进制数据', type: 'bytes', default: '01' }
      ]}
    ]
  },
  create(ctx) {
    return {
      async init() { ctx.log('BLE 驱动就绪'); },
      async onData(packet) { ctx.emit('state', { hex: packet.hex }); },
      async handle(command, params) {
        if (command === 'write') return ctx.send({ characteristic: params.characteristic || undefined, data: DeviceAPI.toBytes(params.data) });
        throw new Error('不支持的命令: ' + command);
      },
      async destroy() {}
    };
  }
});`;
    }
    if (transport === 'serial') {
      return `【参考示例 — 串口设备】

DriverHost.register({
  meta: {
    id: 'my-serial-device', name: '我的串口设备', icon: 'terminal',
    category: 'custom', transport: 'serial', version: '1.0.0', builtin: false,
    description: '发送文本指令', capabilities: ['text'],
    match: { namePatterns: ['my device', '串口'] },
    commands: [
      { id: 'send', label: '发送文本', params: [
        { name: 'text', label: '文本', type: 'text', default: 'AT' },
        { name: 'newline', label: '追加换行', type: 'toggle', default: true }
      ]}
    ]
  },
  create(ctx) {
    return {
      async init() { ctx.log('串口驱动就绪'); },
      async onData(packet) { ctx.emit('state', { text: packet.text, hex: packet.hex }); },
      async handle(command, params) {
        if (command === 'send') return ctx.send({ data: params.text + (params.newline ? '\\n' : '') });
        throw new Error('不支持的命令: ' + command);
      },
      async destroy() {}
    };
  }
});`;
    }
    return `【参考示例 — HID 设备】

DriverHost.register({
  meta: {
    id: 'my-hid-device', name: '我的 HID 设备', icon: 'mouse',
    category: 'input', transport: 'hid', version: '1.0.0', builtin: false,
    description: '解析报告并发送自定义指令', capabilities: ['custom'],
    match: { namePatterns: ['my device', '鼠标'], usages: ['mouse'] },
    commands: [
      { id: 'status', label: '读取状态', kind: 'query', params: [] },
      { id: 'send', label: '发送报告', params: [
        { name: 'reportId', label: 'Report ID', type: 'number', default: 0 },
        { name: 'data', label: '十六进制数据', type: 'bytes', default: '00' }
      ]}
    ]
  },
  create(ctx) {
    let latest = null;
    return {
      async init() { ctx.log('HID 驱动就绪'); },
      async onData(packet) { latest = packet.hex; ctx.emit('state', { hex: packet.hex, reportId: packet.reportId }); },
      async handle(command, params) {
        if (command === 'status') return { latest };
        if (command === 'send') return ctx.send({ reportId: Number(params.reportId || 0), data: DeviceAPI.toBytes(params.data) });
        throw new Error('不支持的命令: ' + command);
      },
      async destroy() {}
    };
  }
});`;
  }

  function generate(cfg) {
    const caps = (cfg.capabilities || []).map(c => CAP_LABELS[c] || c);
    const contract = CONTRACT.replace('TRANSPORT', cfg.transport || 'hid');

    return [
      `你是一名资深 Web 设备驱动工程师。请为下面这台设备编写一个 PageSteer 平台可直接加载的驱动插件。`,
      '',
      '【设备需求】',
      `- 设备名称：${cfg.name || '未命名设备'}`,
      `- 驱动 ID：${cfg.id || 'my-device'}`,
      `- 设备类别：${CATEGORY_LABELS[cfg.category] || cfg.category || '自定义设备'}`,
      `- 通信方式：${TRANSPORT_LABELS[cfg.transport] || cfg.transport || 'WebHID'}`,
      `- 设备描述与期望行为：${cfg.desc || '未提供，请按常规输入设备处理'}`,
      `- 需要支持的能力：${caps.length ? caps.join('、') : '基础数据收发'}`,
      cfg.extra ? `- 额外约束：${cfg.extra}` : '',
      '',
      '【平台说明】',
      'PageSteer 是一个纯浏览器运行的通用设备控制台，界面采用 WinUI 3 视觉风格。驱动以插件形式动态加载，平台根据驱动 meta.commands 自动生成控制面板，因此命令声明必须准确、完整、可直接操作设备。\nPageSteer 还带驱动库自动匹配：连接设备时平台会用 meta.match 里的 vendorIds / productIds / namePatterns / usages 与设备身份比对，命中就自动绑定驱动。所以 meta.match 是让这个驱动「下次能自动认领设备」的唯一途径，必须认真填写。',
      '',
      contract,
      '',
      CTX_DOC,
      '',
      exampleFor(cfg.transport),
      '',
      RULES
    ].filter(line => line !== '').join('\n');
  }

  function downloadText(text, filename) {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  global.TemplateEngine = { generate, downloadText, CATEGORY_LABELS, TRANSPORT_LABELS, CAP_LABELS };
})(window);
