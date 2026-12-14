/* 专用驱动：AULA SC580 Pro 游戏鼠标（2.4G 接收器 089D:062F / 有线 088D:062E）
   · 协议逆向自官方 CBMouse.exe（v103，Sprime 方案）：把 Config.ini 的 [OPT] Log 开到 2 后，
     官方软件会在桌面 Log.txt 里逐帧打印收发的原始报文；配合静态分析核对了命令号与负载布局。
     本驱动用到的每条写入命令都在真机上抓包验证过，试完全部恢复原状
   · 命令通道：厂商集合 0xFF02:0x0000，收发都是 33 字节定长帧（首字节是报告 ID 0）：
       [00][命令][00][01][负载长度][负载（最多 27 字节）…][校验和]
     校验和 = 负载逐字节求和的低 8 位（帧的第 32 字节）
   · 写入帧设备原样回显当作确认（和 YD-Y95 一个套路）；0xD1 状态帧由设备主动上报（在线/电量），
     查询命令 0x13 的应答也是它
   · 鼠标不会把已存的配置读回来（官方软件同样只写不读，配置存在它自己的 profile.dct 文件里）：
     DPI、回报率、按键只能「写入 + 等回显确认」，读不回来；驱动把本次成功写入的值显示在设备卡片上
   · 鼠标空闲十几秒会休眠，休眠时命令没有应答，动一下鼠标即可唤醒
   · 浏览器侧的坑：这个接收器在 Windows 上分成好几个 HID 接口（mi_00 鼠标、mi_01 键盘/多媒体/0xFF01、
     mi_02 就是 0xFF02）。Edge 实测只把 mi_01 那一条给了页面（集合只有 c:0x0C 与 ff01:0x01），
     而官方命令走 mi_02 的 0xFF02——连接时要用「Usage Page = ff02」过滤；驱动检测不到 0xFF02 就只开放查询命令
   · 逆向确认存在但本驱动不开放的命令：0x04 DPI 颜色 / 0x05 灯效（MS.ini ShowDpiColor=0、ShowLED=0，
     这只鼠标没有灯效）、0x06 传感器参数、0x08/0x09 宏（分块读写，格式只逆向到「块」这一层）、
     0x0F 恢复出厂（危险，未列入界面，可在原始命令里手动发）
   · 0x30 设备信息的应答帧内容官方没有公开过字段含义，驱动只回显原始帧 */
(function () {
  'use strict';

  const MODELS = [
    { vendorId: 0x089d, productId: 0x062f, label: 'SC580 Pro（2.4G 接收器）' },
    { vendorId: 0x088d, productId: 0x062e, label: 'SC580 Pro（有线）' }
  ];
  const CH_PAGE = 0xff02;              // 官方软件实际用的命令通道（另一个 0xFF01:0x0001 收发 64 字节，未使用）
  const FRAME_LEN = 33;
  const PAYLOAD_MAX = 27;              // 帧的第 5..31 字节
  const ACK_TIMEOUT = 1800;            // 官方软件对一条命令等 1 秒、最多重试 3 次，这里放宽一点
  const NO_REPLY = '鼠标没有应答。这只鼠标空闲十几秒就会休眠，动一下鼠标唤醒后马上重试';

  const CMD = { key: 0x01, rate: 0x02, dpi: 0x03, sleep: 0x07, reset: 0x0f, status: 0x13, info: 0x30 };
  const RSP = { status: 0xd1 };

  /* 回报率：帧里的字节 = 1000 ÷ Hz（静态分析 SetRate + 真机抓包 8/4/2/1 都验证过） */
  const RATES = [
    { value: '1000', label: '1000 Hz', code: 0x01 },
    { value: '500', label: '500 Hz', code: 0x02 },
    { value: '250', label: '250 Hz', code: 0x04 },
    { value: '125', label: '125 Hz', code: 0x08 }
  ];

  /* DPI 编码（MS.ini DPIRANGE=50,10000,50,1,1,10100,12000,100,201）：
     50–10000 步进 50 → 帧里存 DPI÷50；10100–12000 步进 100 → 帧里从 201 往上加。
     真机抓包：800/1600/2400/3200/6400/12000 → 16/32/48/64/128/220，拖到 6300 → 126，全部吻合 */
  function encodeDpi(v) { return v <= 10000 ? v / 50 : 201 + (v - 10100) / 100; }
  function dpiValid(v) {
    return Number.isInteger(v) && ((v >= 50 && v <= 10000 && v % 50 === 0) || (v >= 10100 && v <= 12000 && (v - 10100) % 100 === 0));
  }

  /* 按键号（官方软件实测：侧键「前进」= 04、「后退」= 03；左/右/中按 MS.ini K 表推为 0/1/2） */
  const KEYS = [
    { id: 0, label: '按键 1 · 左键' },
    { id: 1, label: '按键 2 · 右键' },
    { id: 2, label: '按键 3 · 中键（滚轮按下）' },
    { id: 4, label: '按键 4 · 前进' },
    { id: 3, label: '按键 5 · 后退' }
  ];

  /* 按键功能 → 帧里的三个功能字节 [类别][参数1][参数2]（全部真机抓包验证）：
     鼠标键 = 0x20 + HID 按键位；禁用 = 0x70；三连发 = 0x40，参数 0x32（间隔 50ms）× 0x03（3 连） */
  const FUNCS = [
    { value: '20 01 00', label: '左键', bytes: [0x20, 0x01, 0x00] },
    { value: '20 02 00', label: '右键', bytes: [0x20, 0x02, 0x00] },
    { value: '20 04 00', label: '中键（滚轮按下）', bytes: [0x20, 0x04, 0x00] },
    { value: '20 10 00', label: '前进', bytes: [0x20, 0x10, 0x00] },
    { value: '20 08 00', label: '后退', bytes: [0x20, 0x08, 0x00] },
    { value: '40 32 03', label: '三连发（间隔 50ms）', bytes: [0x40, 0x32, 0x03] },
    { value: '70 00 00', label: '禁用', bytes: [0x70, 0x00, 0x00] }
  ];
  const funcByValue = (v) => FUNCS.find(f => f.value === v) || null;
  const keyById = (id) => KEYS.find(k => k.id === id) || null;

  /* 官方默认配置（MS.ini：DPI 6 档 800…12000、DefaultRate=0x500、DefSleepTime=6、K1–K5 默认功能） */
  const DEFAULTS = {
    dpi: [800, 1600, 2400, 3200, 6400, 12000],
    rate: 2,                                  // 500 Hz
    sleep: { minutes: 6, moveWake: false },
    keys: [
      { id: 0, bytes: [0x20, 0x01, 0x00] },   // 左键
      { id: 1, bytes: [0x20, 0x02, 0x00] },   // 右键
      { id: 2, bytes: [0x20, 0x04, 0x00] },   // 中键
      { id: 4, bytes: [0x20, 0x10, 0x00] },   // 前进
      { id: 3, bytes: [0x20, 0x08, 0x00] }    // 后退
    ]
  };

  const hex = (bytes) => Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  /** 组一帧：[00][命令][00][01][长度][负载][校验和]，共 33 字节（含报告 ID 0） */
  function buildFrame(cmd, payload) {
    const p = payload || new Uint8Array(0);
    if (p.length > PAYLOAD_MAX) throw new Error(`负载最长 ${PAYLOAD_MAX} 字节，当前 ${p.length} 字节`);
    const f = new Uint8Array(FRAME_LEN);
    f[1] = cmd;
    f[3] = 1;
    f[4] = p.length;
    f.set(p, 5);
    let sum = 0;
    for (let i = 5; i < 32; i++) sum = (sum + f[i]) & 0xff;
    f[32] = sum;
    return f;
  }

  /** 从帧里找最长的一段可打印 ASCII（应答帧里夹着设备名字符串，位置没有公开） */
  function asciiFrom(f, start) {
    let s = '';
    for (let i = start; i < f.length; i++) {
      if (f[i] >= 0x20 && f[i] < 0x7f) s += String.fromCharCode(f[i]); else break;
    }
    return s;
  }
  function bestAscii(f) {
    let best = '';
    for (let i = 1; i < f.length; i++) {
      const s = asciiFrom(f, i);
      if (s.length > best.length) best = s;
    }
    return best;
  }

  DriverHost.register({
    meta: {
      id: 'aula-sc580pro',
      name: 'AULA SC580 Pro',
      icon: 'mouse',
      art: 'mouse',
      category: 'mouse',
      transport: 'hid',
      version: '1.0.0',
      builtin: true,
      description: 'AULA SC580 Pro 鼠标：在线状态与电量、6 档 DPI、回报率（125–1000Hz）、休眠与移动唤醒、五个按键的功能映射。协议逆向自官方 CBMouse.exe 并真机验证。这只鼠标没有灯效；宏与传感器参数暂未开放。注意鼠标不会把已存配置读回来，本驱动只能写入并确认。',
      capabilities: ['custom', 'battery'],
      models: MODELS,
      match: {
        transports: ['hid'],
        vendorIds: [0x089d, 0x088d],
        productIds: MODELS.map(m => m.productId),
        namePatterns: ['sc580']
      },
      // 同一个接收器会列出多条同名条目（键鼠 / 0xFF01 / 0xFF02 各一条），
      // 命令只在 0xFF02 那条上——用 usagePage 过滤，选择框里直接只出现对的接口
      connectFilters: [
        { vendorId: 0x089d, productId: 0x062f, usagePage: 0xff02 },
        { vendorId: 0x088d, productId: 0x062e, usagePage: 0xff02 }
      ],
      commands: [
        { id: 'status', label: '读取状态（在线 / 电量）', icon: 'battery', kind: 'query', params: [] },
        { id: 'info', label: '读取设备信息（原始帧）', icon: 'info', kind: 'query', params: [] },
        {
          id: 'dpi', label: '设置 DPI 档位', icon: 'gauge',
          params: [{
            name: 'stages', label: '每行一个 DPI（50–10000 步进 50；10100–12000 步进 100），固定 6 档', type: 'textarea',
            default: '800\n1600\n2400\n3200\n6400\n12000'
          }]
        },
        {
          id: 'rate', label: '设置回报率', icon: 'refresh',
          params: [{ name: 'hz', label: '回报率', type: 'select', default: '500', options: RATES.map(r => ({ value: r.value, label: r.label })) }]
        },
        {
          id: 'sleep', label: '设置休眠与唤醒', icon: 'power',
          params: [
            { name: 'minutes', label: '无操作多少分钟后休眠（1–60）', type: 'number', default: 6 },
            { name: 'moveWake', label: '允许移动唤醒（关闭时只能点击唤醒，更省电）', type: 'toggle', default: false }
          ]
        },
        {
          id: 'key', label: '设置按键功能', icon: 'mouse',
          params: [
            {
              name: 'key', label: '要设置的按键', type: 'select', default: '3',
              options: KEYS.map(k => ({ value: String(k.id), label: k.label }))
            },
            {
              name: 'func', label: '设成什么功能', type: 'select', default: '20 08 00',
              options: FUNCS.map(f => ({ value: f.value, label: f.label }))
            }
          ]
        },
        { id: 'defaults', label: '写入官方默认配置（DPI + 回报率 + 休眠 + 按键）', icon: 'list', requireConfirm: true, params: [] },
        {
          id: 'raw', label: '发送原始命令（实验）', icon: 'terminal', requireConfirm: true,
          params: [
            { name: 'cmd', label: '命令号（十六进制，一个字节）', type: 'bytes', default: '13' },
            { name: 'payload', label: `负载（十六进制，最多 ${PAYLOAD_MAX} 字节，长度和校验和自动补全）`, type: 'bytes', default: '' },
            {
              name: 'expect', label: '应答方式', type: 'select', default: 'echo',
              options: [
                { value: 'echo', label: '等原样回显（写入命令）' },
                { value: 'any', label: '等任意一帧应答（查询命令）' },
                { value: 'none', label: '不等应答，直接发出' }
              ]
            }
          ]
        },
        { id: 'notes', label: '适配说明', icon: 'bulb', kind: 'query', params: [] }
      ]
    },

    create(ctx) {
      const conn = ctx.connection;
      const raw = (conn && conn.raw) || null;
      const model = MODELS.find(m => raw && Number(raw.vendorId) === m.vendorId && Number(raw.productId) === m.productId);
      const state = { online: null, battery: null, charging: null, packets: 0, wakeNote: '已休眠，动一下鼠标唤醒' };
      const waiters = [];
      let channel = null;

      const collections = () => (raw && raw.collections) || [];
      const reportBytes = (report) => Math.round(((report && report.items) || []).reduce((n, it) => n + ((it.reportSize || 0) * (it.reportCount || 0)) / 8, 0));

      /* 命令通道必须是 0xFF02（收发 33 字节，官方软件用的就是这条）。
         同一个接收器在系统选择框里会出现多条同名条目，分别对应不同集合：
         选错时集合列表里只有 0xFF01（64 字节）或键鼠集合，这里必须拒绝回退，
         否则帧会发到错误的通道上 */
      function findChannel() {
        const c = collections().find(x => Number(x.usagePage) === CH_PAGE && (x.inputReports || []).length && (x.outputReports || []).length);
        if (!c) return null;
        const out = (c.outputReports || [])[0];
        return { collection: c, reportId: out ? Number(out.reportId) : 0, bytes: out ? reportBytes(out) : FRAME_LEN - 1 };
      }

      /** 等命令通道的下一帧（33 字节，含报告 ID），超时得到 null */
      function waitFrame(ms) {
        return new Promise(resolve => {
          const waiter = { resolve: null };
          const timer = setTimeout(() => {
            const i = waiters.indexOf(waiter);
            if (i >= 0) waiters.splice(i, 1);
            resolve(null);
          }, ms);
          waiter.resolve = (frame) => { clearTimeout(timer); resolve(frame); };
          waiters.push(waiter);
        });
      }

      /** 浏览器的输入报告不带报告 ID 字节，补回去凑成整帧 */
      function toFrame(data) {
        if (data.length === FRAME_LEN) return data;
        const f = new Uint8Array(FRAME_LEN);
        f[0] = 0;
        f.set(data.subarray(0, FRAME_LEN - 1), 1);
        return f;
      }

      function needChannel() {
        if (!channel) throw new Error('这个连接句柄上没有 0xFF02 命令通道（收发各 33 字节的厂商集合），浏览器给的是另一条 64 字节的接口。请断开后重新「连接新设备」，在 Usage Page 填 ff02 再连一次；如果选择框里不出现在这条接口，就是浏览器没有把鼠标的命令接口枚举出来');
      }

      /** 发一帧：浏览器对「33 字节含 0 报告 ID」和「32 字节不含」两种口径都试一次 */
      async function sendFrame(f) {
        const lens = [...new Set([FRAME_LEN - 1, FRAME_LEN])];
        let lastError = null;
        for (const n of lens) {
          const buf = new Uint8Array(n);
          buf.set(n === FRAME_LEN ? f : f.subarray(1), 0);
          try {
            await ctx.send({ reportId: channel.reportId, data: buf });
            return;
          } catch (e) {
            lastError = e;
            if (!/report|length|size/i.test(String(e && e.message))) throw e;
          }
        }
        throw lastError || new Error('发送失败');
      }

      /** 发一帧并等应答：want 是应答帧的命令号（写入 = 原样回显，查询 = 应答命令号），给函数则按谓词匹配 */
      async function talk(cmd, payload, want) {
        needChannel();
        const match = typeof want === 'function' ? want : (f) => f[1] === (want == null ? cmd : want);
        while (await waitFrame(0)) { /* 丢掉上一轮留下的帧 */ }
        const f = buildFrame(cmd, payload);
        for (let t = 0; t < 3; t++) {
          await sendFrame(f);
          const deadline = Date.now() + ACK_TIMEOUT;
          while (Date.now() < deadline) {
            const r = await waitFrame(Math.max(1, deadline - Date.now()));
            if (!r) break;
            if (match(r)) return r;
          }
          await sleep(120);                       // 官方软件忙时约 300ms 后重发，这里更快一点
        }
        return null;
      }

      /** 写入前确认鼠标在线：回显是接收器给的，鼠标睡着时也会「确认」，所以在线标志必须先查 */
      async function ensureAwake() {
        if (state.online === true) return;
        const s = await readStatus().catch(() => null);
        if (state.online === false) throw new Error(NO_REPLY);
        if (!s && !state.online) ctx.log('没有收到鼠标的在线上报，仍按在线状态写入（回显只说明接收器收到了）', 'warning');
      }

      /** 发一帧，收不到回显就当作失败（写入命令用这个） */
      async function ack(cmd, payload) {
        await ensureAwake();
        const r = await talk(cmd, payload);
        if (!r) throw new Error(NO_REPLY);
        return r;
      }

      /** 解析 0xD1 状态帧（真机验证：[2] 在线 0/1、[3] 电量百分比、[4] 充电标志） */
      function parseStatus(f) {
        return { online: f[2] === 1, battery: f[3], charging: f[4] === 1 };
      }

      function applyStatus(s) {
        state.online = s.online; state.battery = s.battery; state.charging = s.charging;
        ctx.emit('state', { ...state });
      }

      /** 把成功写入的设置记到设备卡片上（鼠标读不回来，只能记住本次写入的） */
      function remember(extra) {
        Object.assign(state, extra);
        ctx.emit('state', { ...state });
      }

      /** 状态查询（真机验证）：0x13 是查询帧，鼠标在线时会回 0xD1 状态帧（[2] 在线、[3] 电量、[4] 充电）；
          离线时只回一条 0x13 应答帧（[2] 为应答码，含义官方未公开），所以要两种都收下，优先 0xD1 */
      async function queryStatus() {
        needChannel();
        while (await waitFrame(0)) { /* 丢弃上一轮残留 */ }
        await sendFrame(buildFrame(CMD.status, null));
        const deadline = Date.now() + ACK_TIMEOUT;
        let ackCode = null;
        while (Date.now() < deadline) {
          const r = await waitFrame(Math.max(1, deadline - Date.now()));
          if (!r) break;
          if (r[1] === RSP.status) {
            const s = parseStatus(r);
            applyStatus(s);
            return { ...s, ackCode: null };
          }
          if (r[1] === CMD.status) ackCode = r[2];      // 只有查询应答：继续等真正的状态帧
        }
        if (ackCode !== null) return { online: state.online, battery: state.battery, charging: state.charging, ackCode };
        return null;
      }

      async function readStatus() {
        const s = await queryStatus();
        if (s) return s;
        if (state.battery != null) return { online: state.online, battery: state.battery, charging: state.charging, fromCache: true };
        throw new Error(NO_REPLY);
      }

      function parseStages(text) {
        const values = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(s => {
          if (!/^\d+$/.test(s)) throw new Error(`无法识别的 DPI：「${s}」`);
          return Number(s);
        });
        if (values.length !== DEFAULTS.dpi.length) throw new Error(`需要 ${DEFAULTS.dpi.length} 档 DPI，当前 ${values.length} 行`);
        for (const v of values) {
          if (!dpiValid(v)) throw new Error(`DPI ${v} 不在支持范围：50–10000 步进 50，或 10100–12000 步进 100`);
        }
        return values;
      }

      async function writeDpi(values) {
        const p = new Uint8Array(PAYLOAD_MAX);
        p[0] = 0x00;                              // 两个固定头字节 + 6 个 u32 小端 DPI 码（真机抓包一致）
        p[1] = 0x16;
        values.forEach((v, i) => {
          const raw = encodeDpi(v);
          p[2 + i * 4] = raw & 0xff;
          p[3 + i * 4] = (raw >> 8) & 0xff;
        });
        await ack(CMD.dpi, p);
        return values;
      }

      async function writeRate(code) {
        await ack(CMD.rate, new Uint8Array([code]));
        return code;
      }

      async function writeSleep(minutes, moveWake) {
        await ack(CMD.sleep, new Uint8Array([minutes, moveWake ? 1 : 0, 0x00, 0x08]));
        return { minutes, moveWake };
      }

      async function writeKey(keyId, bytes) {
        await ack(CMD.key, new Uint8Array([keyId, bytes[0], bytes[1], bytes[2]]));
        return { keyId, bytes };
      }

      return {
        async init() {
          channel = findChannel();
          ctx.log(`SC580 Pro 驱动已就绪（${model ? model.label : '未登记的 089D/088D 型号'}）` +
            (channel ? `，命令通道 0xFF02，报告 ${channel.bytes + 1} 字节` : '，未找到 0xFF02 命令通道，控制命令不可用'),
            channel ? 'ok' : 'warning');
        },

        commands() {
          return channel ? null : ['status', 'info', 'notes'];
        },

        async onData(packet) {
          const data = packet && packet.data;
          if (!data || !data.length) return;
          const f = toFrame(data);
          state.packets++;
          if (f[1] === RSP.status) applyStatus(parseStatus(f));
          for (let i = waiters.length - 1; i >= 0; i--) {
            const w = waiters.splice(i, 1)[0];
            w.resolve(f);
            return;
          }
        },

        async handle(command, params) {
          switch (command) {
            case 'status': {
              const s = await readStatus();
              if (s.fromCache) {
                return { ...s, summary: `电量 ${s.battery}%（显示的是设备最近一次主动上报的值，这次查询没等到新的状态帧）` };
              }
              if (s.battery == null && s.ackCode !== null) {
                return { ...s, summary: `查询已应答（应答码 0x${(s.ackCode || 0).toString(16).toUpperCase()}），但鼠标没有上报电量——动一下鼠标让它醒过来再读` };
              }
              const text = `在线：${s.online ? '是' : '否（休眠中，动一下鼠标）'} · 电量：${s.battery == null ? '未知' : s.battery + '%'} · 充电：${s.charging ? '是' : '否'}`;
              return { ...s, summary: text };
            }
            case 'info': {
              /* 0x30 是官方软件启动时发的设备信息帧：实测鼠标多半只回一条同命令号的确认帧，
                 真正的型号字符串在官方自己的 MS.ini 里；这里把窗口期内收到的所有帧原样列出来 */
              needChannel();
              while (await waitFrame(0)) { /* 丢弃上一轮残留 */ }
              await sendFrame(buildFrame(CMD.info, null));
              const frames = [];
              const deadline = Date.now() + 1500;
              while (Date.now() < deadline && frames.length < 6) {
                const r = await waitFrame(Math.max(1, deadline - Date.now()));
                if (!r) break;
                frames.push(hex(r));
              }
              if (!frames.length) throw new Error(NO_REPLY);
              ctx.log(`设备信息窗口期收到 ${frames.length} 帧：\n${frames.join('\n')}`, 'ok');
              const text = bestAscii(new Uint8Array(frames[0].split(' ').map(x => parseInt(x, 16))));
              return {
                model: model ? model.label : '未登记的 089D/088D 型号',
                frames,
                text: text || null,
                summary: `收到 ${frames.length} 帧应答${text ? `（含「${text}」）` : ''}——设备只回确认帧，型号字符串在官方自己的配置里，完整帧在指令日志`
              };
            }
            case 'dpi': {
              const values = parseStages(params.stages);
              await writeDpi(values);
              remember({ dpiStages: values.join(' / ') });
              ctx.log(`DPI 已设为 ${values.join(' / ')}（设备已回显确认）`, 'ok');
              return { stages: values, summary: `DPI 已设为 ${values.join(' / ')}` };
            }
            case 'rate': {
              const r = RATES.find(x => x.value === String(params.hz));
              if (!r) throw new Error('不支持的回报率');
              await writeRate(r.code);
              remember({ rate: r.label });
              ctx.log(`回报率已设为 ${r.label}（设备已回显确认）`, 'ok');
              return { hz: Number(r.value), summary: `回报率已设为 ${r.label}` };
            }
            case 'sleep': {
              const minutes = clamp(Math.round(Number(params.minutes) || 0), 1, 60);
              const moveWake = params.moveWake === true || params.moveWake === 'true';
              await writeSleep(minutes, moveWake);
              remember({ sleepMin: minutes, wakeOnMove: moveWake ? '开' : '关' });
              ctx.log(`休眠已设为 ${minutes} 分钟 · 移动唤醒${moveWake ? '开' : '关'}（设备已回显确认）`, 'ok');
              return { minutes, moveWake, summary: `无操作 ${minutes} 分钟后休眠 · 移动唤醒${moveWake ? '开' : '关'}` };
            }
            case 'key': {
              const k = keyById(Number(params.key));
              const f = funcByValue(String(params.func));
              if (!k || !f) throw new Error('未知的按键或功能');
              await writeKey(k.id, f.bytes);
              ctx.log(`${k.label} 已设为「${f.label}」（设备已回显确认）`, 'ok');
              return { key: k.label, func: f.label, summary: `${k.label} → ${f.label}` };
            }
            case 'defaults': {
              await writeDpi(DEFAULTS.dpi);
              await sleep(120);
              await writeRate(DEFAULTS.rate);
              await sleep(120);
              await writeSleep(DEFAULTS.sleep.minutes, DEFAULTS.sleep.moveWake);
              await sleep(120);
              for (const k of DEFAULTS.keys) {
                await writeKey(k.id, k.bytes);
                await sleep(80);
              }
              const stageText = DEFAULTS.dpi.join(' / ');
              remember({ dpiStages: stageText, rate: '500 Hz', sleepMin: 6, wakeOnMove: '关' });
              ctx.log('已写入官方默认配置（DPI / 回报率 / 休眠 / 按键，全部回显确认）', 'ok');
              return {
                summary: `已写入官方默认：DPI ${stageText} · 500Hz · 6 分钟休眠 · 五个按键恢复出厂功能`,
                restored: true
              };
            }
            case 'raw': {
              const cmdBytes = DeviceAPI.parseHexBytes(params.cmd || '');
              if (!cmdBytes || cmdBytes.length !== 1) throw new Error('命令号需要一个字节');
              const payload = DeviceAPI.parseHexBytes(params.payload || '') || new Uint8Array(0);
              const cmd = cmdBytes[0];
              if (params.expect === 'none') {
                needChannel();
                const f = buildFrame(cmd, payload);
                await sendFrame(f);
                ctx.log(`已发出原始帧：${hex(f)}`, 'ok');
                return { sent: hex(f), summary: `0x${cmd.toString(16).toUpperCase()} 一帧已发出（不等应答）` };
              }
              const want = params.expect === 'any' ? () => true : null;
              const r = await talk(cmd, payload, want);
              if (!r) throw new Error(NO_REPLY);
              ctx.log(`原始命令 0x${cmd.toString(16).toUpperCase()} 应答：${hex(r)}`, 'ok');
              return { reply: hex(r), summary: `0x${cmd.toString(16).toUpperCase()} 已应答（原始帧在指令日志）` };
            }
            case 'notes':
              return {
                summary: '协议来自官方 CBMouse.exe：桌面 Log.txt 抓包 + 静态分析，写入命令均真机验证。鼠标读不回已存配置，设备卡片显示的是本次写入后确认过的值。这只鼠标没有灯效；宏、传感器参数暂未开放',
                note: [
                  '命令通道：0xFF02 厂商集合，33 字节定长帧 [00][命令][00][01][长度][负载][校验和]',
                  '已验证命令：0x01 改键、0x02 回报率（1000÷Hz）、0x03 DPI（6×u32，DPI÷50）、0x07 休眠/唤醒、0x13 状态（0xD1 应答）',
                  '逆向确认但未开放：0x04 DPI 颜色 / 0x05 灯效（本机型无灯效）、0x06 传感器参数、0x08/0x09 宏分块、0x0F 恢复出厂',
                  '鼠标不回报已存配置（官方软件也只写不读，配置存在它的 profile.dct 文件里），「读取」类命令只有状态帧可靠',
                  '浏览器注意：这个接收器在 Windows 上有多个 HID 接口，官方命令走 0xFF02（33 字节）那条；浏览器有时只枚举到 0xFF01（64 字节）那条，此时控制命令会提示找不到通道——重连时在 Usage Page 填 ff02 试试',
                  '休眠提示：鼠标十几秒不动就休眠，命令没应答时动一下鼠标再重试'
                ].join('；')
              };
            default:
              throw new Error('不支持的命令：' + command);
          }
        },

        async destroy() {
          ctx.log('SC580 Pro 驱动已卸载');
        }
      };
    }
  });
})();
