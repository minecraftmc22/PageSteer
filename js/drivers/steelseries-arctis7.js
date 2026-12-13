/* 专用驱动：SteelSeries Arctis 7 / Arctis 7 2019 无线耳机（经 USB 接收器）
   · 协议依据：HeadsetControl 里 Arctis 7/Pro 一族的实现，并用本机接收器（1038:12AD）实测过应答格式
   · 控制通道在接收器接口 5 的厂商集合 0xFF43:0x0202：报告 ID 0x06，收发都是 31 字节（含报告 ID），
     第 1 字节是命令码，设备回显同一个命令码并带数据——发 06 18 回 06 18 <电量>
   · 改设置的指令发完要补一条 06 09 保存，否则耳机重启后回到原样
   · 同一接口另有 0xFF00:0x0001 的 64 字节通道（报告 ID 0x90 / 0xC4 / 0xE2 / 0xFF），没有公开资料，本驱动不碰
   · ChatMix 的两个值落在 191–255：255 为居中，0 表示该通道已拉到最大；两个都是 0 通常是耳机没开机 */
(function () {
  'use strict';

  const MODELS = [
    { vendorId: 0x1038, productId: 0x1260, label: 'Arctis 7' },
    { vendorId: 0x1038, productId: 0x12ad, label: 'Arctis 7 2019' }
  ];
  const USAGE_PAGE = 0xff43, USAGE = 0x0202;
  const REPORT_ID = 0x06;
  const DATA_LEN = 30;                    // 31 字节报告去掉报告 ID
  const CMD = {
    SAVE: 0x09,
    BATTERY: 0x18,
    CHATMIX: 0x24,
    SIDETONE: 0x35,
    AUTO_OFF: 0x51,
    LIGHTS: 0x55
  };
  const SIDETONE_LEVELS = 18;             // 设备侧取值 0x00–0x12
  const REPLY_TIMEOUT = 900;
  const SAVE_GAP = 60;

  const hex = (bytes) => Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();

  function reportBytes(report) {
    return Math.round(((report && report.items) || []).reduce((n, it) => n + ((it.reportSize || 0) * (it.reportCount || 0)) / 8, 0));
  }

  /** 在描述符里找控制通道：优先 Output 报告，没有再退到 Feature 报告 */
  function findChannel(raw) {
    const miss = '当前打开的接口里没有 0xFF43:0x0202 厂商集合。接收器会列出不止一项，请断开后重新连接，选名字里带 Arctis 的那一项。';
    const vendor = ((raw && raw.collections) || [])
      .find(c => Number(c.usagePage) === USAGE_PAGE && Number(c.usage) === USAGE);
    if (!vendor) return { ok: false, via: 'output', dataLen: DATA_LEN, note: miss };
    const out = (vendor.outputReports || []).find(r => Number(r.reportId) === REPORT_ID);
    const feat = (vendor.featureReports || []).find(r => Number(r.reportId) === REPORT_ID);
    if (!out && !feat) return { ok: false, via: 'output', dataLen: DATA_LEN, note: '厂商集合里没有可写的 0x06 报告' };
    const bytes = reportBytes(out || feat);
    // 浏览器按描述符算出的长度可能连报告 ID 一起算进去，统一成去掉报告 ID 之后的数据长度
    return {
      ok: true,
      via: out ? 'output' : 'feature',
      dataLen: bytes === DATA_LEN + 1 ? DATA_LEN : (bytes || DATA_LEN),
      note: ''
    };
  }

  /** 191–255 → 0–100%，0 表示该通道拉满 */
  function channelPercent(value) {
    if (value === 0) return 100;
    return Math.max(0, Math.min(100, Math.round((value - 191) * 100 / 64)));
  }

  function toChatmix(data) {
    const game = Number(data[2]) & 0xff;
    const chat = Number(data[3]) & 0xff;
    // 0–128，64 为居中：偏向游戏时小于 64，偏向聊天时大于 64
    const level = game === 0 && chat === 0 ? 64 : game === 0 ? 64 - (255 - chat) : 64 + (255 - game);
    return {
      level,
      game,
      chat,
      gamePercent: channelPercent(game),
      chatPercent: channelPercent(chat),
      idle: game === 0 && chat === 0
    };
  }

  DriverHost.register({
    meta: {
      id: 'steelseries-arctis7',
      name: 'SteelSeries Arctis 7',
      icon: 'headset',
      art: 'headset',
      category: 'media',
      transport: 'hid',
      version: '1.0.0',
      builtin: true,
      description: 'Arctis 7 / 7 2019 无线耳机：读取电量与 ChatMix 旋钮位置，设置侧音强度、自动关机时间和指示灯，全部经接收器写入耳机。',
      capabilities: ['battery', 'sidetone', 'chatmix', 'custom'],
      models: MODELS,
      match: {
        transports: ['hid'],
        vendorIds: [0x1038],
        productIds: MODELS.map(m => m.productId),
        namePatterns: ['arctis 7', 'arctis7']
      },
      commands: [
        { id: 'status', label: '读取电量与 ChatMix', icon: 'headset', kind: 'query', params: [] },
        {
          id: 'setSidetone', label: '设置侧音（麦克风回听）', icon: 'mic',
          params: [
            {
              name: 'level', label: '侧音强度', type: 'select', default: '10',
              options: [{ value: '0', label: '关闭' }]
                .concat(Array.from({ length: SIDETONE_LEVELS }, (_, i) => ({ value: String(i + 1), label: `${i + 1} 级` })))
            }
          ]
        },
        {
          id: 'setAutoOff', label: '设置自动关机时间', icon: 'power',
          params: [
            {
              name: 'minutes', label: '无操作多久后自动关机', type: 'select', default: '10',
              options: [
                { value: '0', label: '关闭（常亮待机）' }, { value: '5', label: '5 分钟' },
                { value: '10', label: '10 分钟' }, { value: '15', label: '15 分钟' },
                { value: '30', label: '30 分钟' }, { value: '45', label: '45 分钟' },
                { value: '60', label: '60 分钟' }, { value: '90', label: '90 分钟' }
              ]
            }
          ]
        },
        {
          id: 'setLights', label: '耳机指示灯开关', icon: 'bulb',
          params: [{ name: 'on', label: '点亮指示灯', type: 'toggle', default: true }]
        },
        { id: 'save', label: '保存当前设置到耳机', icon: 'check', params: [] },
        {
          id: 'rawCommand', label: '发送原始命令（实验用）', icon: 'terminal', requireConfirm: true,
          params: [
            { name: 'data', label: '命令字节（第一字节是命令码，十六进制）', type: 'bytes', default: '09' },
            { name: 'save', label: '发送后补一条保存指令', type: 'toggle', default: false }
          ]
        }
      ]
    },

    create(ctx) {
      const conn = ctx.connection;
      const raw = (conn && conn.raw) || null;
      const model = MODELS.find(m => raw && Number(raw.productId) === m.productId);
      const channel = findChannel(raw);

      const state = { battery: null, chatmix: null, last: null, reports: 0 };
      const waiters = [];
      let queue = Promise.resolve();
      // 接收器一次只处理一条指令：所有收发排队执行，避免应答串线
      const exclusive = (fn) => {
        const run = queue.then(fn, fn);
        queue = run.catch(() => {});
        return run;
      };

      function publicState() {
        return { ...state, last: state.last ? { ...state.last } : null };
      }

      async function write(bytes) {
        if (!channel.ok) throw new Error(channel.note);
        const data = new Uint8Array(channel.dataLen);
        data.set(bytes.slice(0, channel.dataLen));
        const payload = { reportId: REPORT_ID, data };
        if (channel.via === 'feature') payload.feature = true;
        await ctx.send(payload);
      }

      /** 等设备回显指定命令码的那条报告 */
      function waitReply(cmd) {
        return new Promise(resolve => {
          const waiter = { cmd, resolve: null };
          const timer = setTimeout(() => {
            const i = waiters.indexOf(waiter);
            if (i >= 0) waiters.splice(i, 1);
            resolve(null);
          }, REPLY_TIMEOUT);
          waiter.resolve = (data) => { clearTimeout(timer); resolve(data); };
          waiters.push(waiter);
        });
      }

      async function request(cmd) {
        await write([cmd]);
        const data = await waitReply(cmd);
        if (!data) {
          throw new Error('接收器没有回应：耳机可能已关机或不在范围内，动一下耳机上的开关后重试');
        }
        return data;
      }

      /** 写入一条设置并保存 */
      async function apply(bytes, label) {
        await write(bytes);
        await new Promise(r => setTimeout(r, SAVE_GAP));
        await write([CMD.SAVE]);
        ctx.log(`${label} · 已写入并保存`, 'ok');
      }

      return {
        async init() {
          if (!channel.ok) {
            ctx.log(channel.note, 'warning');
            return;
          }
          ctx.log(`Arctis 7 驱动已就绪（${model ? model.label : '未知型号'} · 控制通道 0xFF43:0x0202 / 报告 0x06）`, 'ok');
        },

        // 控制通道不可用时只留状态查询，让它把原因说清楚
        commands() {
          return channel.ok ? null : ['status'];
        },

        async onData(packet) {
          const data = packet && packet.data;
          if (!data || !data.length || Number(packet.reportId) !== REPORT_ID) return;
          state.reports++;
          state.last = { command: '0x' + (data[0] || 0).toString(16).padStart(2, '0').toUpperCase(), hex: hex(data.slice(0, 8)) };
          if (data[0] === CMD.BATTERY) state.battery = data[1] <= 100 ? data[1] : null;
          else if (data[0] === CMD.CHATMIX) state.chatmix = toChatmix(data);

          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].cmd === data[0]) waiters.splice(i, 1)[0].resolve(data);
          }
          ctx.emit('state', publicState());
        },

        async handle(command, params) {
          switch (command) {
            case 'status':
              return exclusive(async () => {
                if (!channel.ok) return { reachable: false, note: channel.note };
                const battery = (await request(CMD.BATTERY))[1];
                const chatmix = toChatmix(await request(CMD.CHATMIX));
                state.battery = battery <= 100 ? battery : null;
                state.chatmix = chatmix;
                ctx.emit('state', publicState());
                return {
                  reachable: true,
                  model: model ? model.label : 'Arctis 7',
                  battery: state.battery,
                  note: battery === 0 ? '电量回读为 0：耳机大概率已关机或不在接收器范围内' : '',
                  chatmix
                };
              });

            case 'setSidetone': {
              const level = Math.max(0, Math.min(SIDETONE_LEVELS, Math.round(Number(params.level) || 0)));
              return exclusive(async () => {
                if (level === 0) await apply([CMD.SIDETONE], '侧音已关闭');
                else await apply([CMD.SIDETONE, 0x01, 0x00, level], `侧音 = ${level} 级`);
                return { level, saved: true };
              });
            }

            case 'setAutoOff': {
              const minutes = [0, 5, 10, 15, 30, 45, 60, 90].includes(Number(params.minutes)) ? Number(params.minutes) : 10;
              return exclusive(async () => {
                await apply([CMD.AUTO_OFF, minutes], minutes ? `自动关机 = ${minutes} 分钟` : '自动关机已关闭');
                return { minutes, saved: true };
              });
            }

            case 'setLights': {
              const on = params.on === true || params.on === 'true';
              return exclusive(async () => {
                await apply([CMD.LIGHTS, 0x01, on ? 0x02 : 0x00], on ? '指示灯已点亮' : '指示灯已熄灭');
                return { on, saved: true };
              });
            }

            case 'save':
              return exclusive(async () => {
                await write([CMD.SAVE]);
                ctx.log('已发送保存指令 0x09', 'ok');
                return { saved: true };
              });

            case 'rawCommand': {
              const bytes = DeviceAPI.parseHexBytes(params.data || '09');
              if (!bytes) throw new Error('十六进制格式不对，示例：06 18');
              if (!bytes.length) throw new Error('命令字节为空');
              if (bytes.length > channel.dataLen) throw new Error(`命令最多 ${channel.dataLen} 字节`);
              return exclusive(async () => {
                if (params.save === true || params.save === 'true') await apply(Array.from(bytes), '原始命令');
                else { await write(Array.from(bytes)); ctx.log(`已发送原始命令 ${hex(bytes)}`, 'ok'); }
                return { sent: hex(bytes) };
              });
            }

            default:
              throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() {
          waiters.length = 0;
          ctx.log('Arctis 7 驱动已卸载');
        }
      };
    }
  });
})();
