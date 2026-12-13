/* 专用驱动：SteelSeries Rival 650 Wireless（双传感器无线鼠标）
   · 协议依据：rivalcfg 逆向出的钢厂配置协议，1038:1726（2.4G 无线）/ 1038:172b（有线），走接口 0 的 Output Report
   · 所有配置写进固件后还要发 0x09 才会真正落到板载内存，所以每条设置执行完都会自动补一次保存
   · 报文为小端；DPI 与回报率的换算表照官方定义，不自行推测 */
(function () {
  'use strict';

  const VID = 0x1038;
  const PIDS = { 0x1726: '2.4 GHz 无线模式', 0x172b: '有线模式' };

  const CMD = {
    DPI: 0x15,
    POLLING: 0x17,
    LIFT_OFF: 0x20,
    SLEEP: 0x2b,
    BATTERY: 0xaa,
    SAVE: 0x09
  };

  // 回报率 → 设备值
  const POLLING = [
    { hz: 1000, value: 0x01 },
    { hz: 500, value: 0x02 },
    { hz: 250, value: 0x03 },
    { hz: 125, value: 0x04 }
  ];

  // 抬起高度 1（最低）~ 8（最高）→ 设备值（两字节，小端）
  const LIFT_OFF = {
    1: 0x7874, 2: 0x736f, 3: 0x6e6a, 4: 0x6965,
    5: 0x6460, 6: 0x5f5b, 7: 0x5a56, 8: 0x5551
  };

  const DPI_MIN = 100, DPI_MAX = 12000, DPI_STEP = 100;
  const CMD_GAP = 60;   // 命令间隔：钢厂设备发太快会卡死，协议要求 ≥50ms

  const hex = (bytes) => Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();

  function clampDpi(v) {
    const n = Math.round(Number(v) / DPI_STEP) * DPI_STEP;
    if (!Number.isFinite(n)) return 800;
    return Math.min(DPI_MAX, Math.max(DPI_MIN, n));
  }

  function u16le(n) {
    return [n & 0xff, (n >> 8) & 0xff];
  }

  /** 从 HID 集合里取 Output Report 的字节长度（WebHID 要求发送长度与描述符一致） */
  function outputReportLength(raw) {
    const reports = [];
    for (const c of (raw && raw.collections) || []) {
      for (const r of c.outputReports || []) {
        const len = (r.items || []).reduce((n, it) => n + ((it.reportSize || 0) * (it.reportCount || 0)) / 8, 0);
        if (len > 0) reports.push({ id: r.reportId == null ? 0 : Number(r.reportId), len });
      }
    }
    // 我们只用 report id 0，优先按 id 0 的那份报告算长度，没有才退回最长的一份
    const zero = reports.filter(r => r.id === 0);
    return (zero.length ? zero : reports).reduce((max, r) => Math.max(max, r.len), 0);
  }

  DriverHost.register({
    meta: {
      id: 'steelseries-rival650',
      name: 'SteelSeries Rival 650 Wireless',
      icon: 'mouse',
      category: 'input',
      transport: 'hid',
      version: '1.0.0',
      builtin: true,
      description: '钢厂 Rival 650 无线双传感器鼠标：双档 DPI、回报率、抬起距离、休眠时间与电量读取，全部按官方配置协议写入板载内存。',
      capabilities: ['move', 'click', 'scroll', 'battery', 'custom'],
      match: {
        transports: ['hid'],
        vendorIds: [VID],
        productIds: Object.keys(PIDS).map(Number),
        namePatterns: ['rival 650', 'rival650']
      },
      commands: [
        {
          id: 'info', label: '设备信息与电量', icon: 'info', kind: 'query',
          params: []
        },
        {
          id: 'setDpi', label: '设置 DPI（双档）', icon: 'gauge',
          params: [
            { name: 'preset', label: '档位', type: 'select', default: '1',
              options: [{ value: '1', label: '预设 1' }, { value: '2', label: '预设 2' }] },
            { name: 'dpi', label: 'DPI（100 - 12000，步进 100）', type: 'number', default: 800 }
          ]
        },
        {
          id: 'setPollingRate', label: '设置回报率', icon: 'gauge',
          params: [
            { name: 'hz', label: '回报率 (Hz)', type: 'select', default: '1000',
              options: POLLING.map(p => ({ value: String(p.hz), label: p.hz + ' Hz' })) }
          ]
        },
        {
          id: 'setLiftOffDistance', label: '设置抬起距离', icon: 'gauge',
          params: [
            { name: 'level', label: '抬起高度', type: 'select', default: '8',
              options: [
                { value: '1', label: '1 · 最低（最跟手）' },
                { value: '2', label: '2 · 很低' },
                { value: '3', label: '3 · 低' },
                { value: '4', label: '4 · 偏低' },
                { value: '5', label: '5 · 中等' },
                { value: '6', label: '6 · 偏高' },
                { value: '7', label: '7 · 高' },
                { value: '8', label: '8 · 最高（出厂）' }
              ] }
          ]
        },
        {
          id: 'setSleepTimer', label: '设置休眠时间', icon: 'refresh',
          params: [
            { name: 'minutes', label: '空闲后休眠（分钟，1 - 20）', type: 'number', default: 5 }
          ]
        },
        {
          id: 'save', label: '保存当前配置到板载内存', icon: 'check',
          params: []
        },
        {
          id: 'rawCommand', label: '发送原始命令（实验用）', icon: 'terminal', requireConfirm: true,
          params: [
            { name: 'data', label: '命令字节（十六进制，空格分隔）', type: 'bytes', default: '15 01 02' }
          ]
        }
      ]
    },

    create(ctx) {
      const raw = (ctx.connection && ctx.connection.raw) || null;
      const conn = ctx.connection;
      const model = raw && PIDS[Number(raw.productId)] ? PIDS[Number(raw.productId)] : '';

      let lastInput = null;
      const waiters = [];

      // 厂商接口的应答直接从连接层拿，避免和鼠标位移报文混在一起
      if (conn && typeof conn.on === 'function') {
        conn.on('data', (packet) => {
          lastInput = packet;
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].match(packet)) {
              const w = waiters.splice(i, 1)[0];
              w.resolve(packet);
            }
          }
        });
      }

      /** 等待一条应答；电量查询的回复固定 3 字节，用它把位移报文过滤掉 */
      function waitInput(ms = 600, match = (p) => p && p.data && p.data.length === 3) {
        return new Promise(resolve => {
          const waiter = {
            match,
            resolve: (packet) => { clearTimeout(timer); resolve(packet); }
          };
          const timer = setTimeout(() => {
            const i = waiters.indexOf(waiter);
            if (i >= 0) waiters.splice(i, 1);
            resolve(null);
          }, ms);
          waiters.push(waiter);
        });
      }

      function padTo(bytes, len) {
        if (!len || len < bytes.length) return Uint8Array.from(bytes);
        const out = new Uint8Array(len);
        out.set(bytes);
        return out;
      }

      /** 发送一条命令；长度按描述符补齐，失败时按常见的 32 / 64 字节再试 */
      async function write(bytes) {
        const payload = Uint8Array.from(bytes);
        const len = outputReportLength(raw);
        try {
          await ctx.send({ reportId: 0, data: padTo(payload, len) });
        } catch (e) {
          for (const guess of [32, 64]) {
            try {
              await ctx.send({ reportId: 0, data: padTo(payload, guess) });
              return { ok: true, bytes: payload, padded: guess };
            } catch (_) { /* 继续尝试下一种长度 */ }
          }
          throw e;
        }
        return { ok: true, bytes: payload, padded: len || payload.length };
      }

      /** 写入一条设置并落盘（设备需要显式 0x09 才存进板载内存） */
      async function apply(command, label) {
        await write(command);
        await new Promise(r => setTimeout(r, CMD_GAP));
        await write([CMD.SAVE]);
        await new Promise(r => setTimeout(r, CMD_GAP));
        ctx.log(`${label} · 已写入并保存（${hex(command)}）`, 'ok');
        return { command: hex(command), saved: true };
      }

      return {
        async init() {
          ctx.log(`Rival 650 驱动已就绪${model ? '（' + model + '）' : ''}`, 'ok');
        },

        async onData(packet) {
          // 厂商接口的回复由 waitInput 处理，这里只留一份最近报文备查
          if (packet && packet.data && packet.data.length === 3) lastInput = packet;
        },

        async handle(command, params) {
          switch (command) {
            case 'info': {
              const battery = await readBattery();
              return {
                device: 'SteelSeries Rival 650 Wireless',
                mode: model || '未知（请确认是通过 USB 线还是无线接收器连接）',
                vendorId: '0x' + VID.toString(16).toUpperCase(),
                productId: raw && raw.productId ? '0x' + Number(raw.productId).toString(16).toUpperCase() : '—',
                battery,
                notes: [
                  'DPI / 回报率 / 抬起距离 / 休眠时间均可直接写入固件',
                  '灯效未包含在公开逆向出的配置协议里，需要时可走「发送原始命令」摸索'
                ]
              };
            }

            case 'setDpi': {
              const preset = String(params.preset || '1') === '2' ? 2 : 1;
              const dpi = clampDpi(params.dpi);
              const value = dpi / DPI_STEP - 1;          // 协议：100 DPI → 0x00，12000 DPI → 0x77
              const res = await apply([CMD.DPI, preset, value], `DPI 预设 ${preset} = ${dpi}`);
              return { preset, dpi, ...res };
            }

            case 'setPollingRate': {
              const hz = Number(params.hz || 1000);
              const hit = POLLING.find(p => p.hz === hz) || POLLING[0];
              const res = await apply([CMD.POLLING, hit.value], `回报率 = ${hit.hz} Hz`);
              return { hz: hit.hz, ...res };
            }

            case 'setLiftOffDistance': {
              const level = Math.min(8, Math.max(1, Number(params.level || 8)));
              const res = await apply([CMD.LIFT_OFF, 0x01, ...u16le(LIFT_OFF[level])],
                `抬起距离 = ${level}`);
              return { level, ...res };
            }

            case 'setSleepTimer': {
              const minutes = Math.min(20, Math.max(1, Math.round(Number(params.minutes || 5))));
              const seconds = minutes * 60;
              const res = await apply([CMD.SLEEP, 0x01, 0x01, 0x00, 0x00, 0x00, ...u16le(seconds)],
                `休眠时间 = ${minutes} 分钟`);
              return { minutes, seconds, ...res };
            }

            case 'save': {
              await write([CMD.SAVE]);
              ctx.log('已发送保存指令 0x09', 'ok');
              return { saved: true, command: '09' };
            }

            case 'rawCommand': {
              const bytes = DeviceAPI.parseBytes(params.data || '');
              if (!bytes.length) throw new Error('命令字节为空');
              const res = await write(bytes);
              return { sent: hex(bytes), paddedTo: res.padded };
            }

            default:
              throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() {
          ctx.log('Rival 650 驱动已卸载');
        }
      };

      /** 电量查询：0xAA 0x01 → 回复 3 字节 [电量, ?, 是否充电] */
      async function readBattery() {
        await write([CMD.BATTERY, 0x01]);
        const packet = await waitInput(700);
        if (!packet) {
          return { level: null, charging: null, note: '设备没有回电量：无线鼠标休眠、接收器断连或当前为有线模式时都可能如此' };
        }
        const d = Array.from(packet.data);
        const level = Number(d[0]);
        const result = {
          level: Number.isFinite(level) && level >= 0 && level <= 100 ? level : null,
          charging: d.length > 2 ? !!d[2] : null,
          raw: hex(packet.data)
        };
        if (result.level === null) result.note = '回复格式与预期不符，原始报文见 raw';
        return result;
      }
    }
  });
})();
