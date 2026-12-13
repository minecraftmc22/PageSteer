/* 内置驱动：HID 鼠标 / 指针设备
   监听 input report 解析按键与位移，支持发送自定义报告与 Feature 报告（DPI / 灯效等） */
(function () {
  'use strict';

  const BUTTONS = [
    { bit: 1, name: '左键' }, { bit: 2, name: '右键' }, { bit: 4, name: '中键' },
    { bit: 8, name: '侧键 1' }, { bit: 16, name: '侧键 2' }
  ];

  DriverHost.register({
    meta: {
      id: 'hid-mouse',
      name: 'HID 鼠标',
      icon: 'mouse',
      category: 'input',
      transport: 'hid',
      version: '1.0.0',
      builtin: true,
      description: '读取鼠标按键与位移，支持自定义报告 / Feature 报告，可驱动 DPI、灯效等厂家指令。',
      capabilities: ['move', 'click', 'scroll', 'custom'],
      // 驱动库匹配规则：连接任意 HID 鼠标时自动命中这个驱动
      match: {
        usages: ['mouse'],
        namePatterns: ['mouse', '鼠标', 'mice', 'trackball', 'pointer']
      },
      commands: [
        {
          id: 'status', label: '读取当前状态', icon: 'info', kind: 'query',
          params: []
        },
        {
          id: 'sendReport', label: '发送输出报告', icon: 'send',
          params: [
            { name: 'reportId', label: 'Report ID', type: 'number', default: 0 },
            { name: 'data', label: '数据（十六进制，空格分隔）', type: 'bytes', default: '00' },
            { name: 'feature', label: '作为 Feature 报告', type: 'toggle', default: false }
          ]
        },
        {
          id: 'macro', label: '发送报告序列', icon: 'sparkle',
          requireConfirm: true,
          params: [
            { name: 'sequence', label: '报告序列（每行：reportId|十六进制）', type: 'textarea',
              default: '0|07 00 00 00\n0|00 00 00 00' },
            { name: 'interval', label: '间隔（毫秒）', type: 'number', default: 80 }
          ]
        }
      ]
    },

    create(ctx) {
      let state = { buttons: 0, dx: 0, dy: 0, wheel: 0, reports: 0 };
      let pressedLog = new Set();

      return {
        async init() {
          ctx.log('HID 鼠标驱动已初始化，等待 input report');
        },

        async onData(packet) {
          state.reports++;
          const parsed = DeviceAPI.parseHid(packet.data, 'mouse');
          if ('buttons' in parsed) {
            state.buttons = parsed.buttons;
            state.dx = parsed.dx;
            state.dy = parsed.dy;
            state.wheel = parsed.wheel;

            const now = new Set(BUTTONS.filter(b => parsed.buttons & b.bit).map(b => b.name));
            for (const name of now) if (!pressedLog.has(name)) ctx.emit('buttonDown', { name });
            for (const name of pressedLog) if (!now.has(name)) ctx.emit('buttonUp', { name });
            pressedLog = now;

            if (now.size) ctx.emit('state', state);
          } else {
            state.raw = parsed.hex;
            ctx.emit('state', state);
          }
        },

        async handle(command, params) {
          switch (command) {
            case 'status':
              return { ...state, buttonsNamed: BUTTONS.filter(b => state.buttons & b.bit).map(b => b.name) };

            case 'sendReport': {
              const data = DeviceAPI.parseBytes(params.data || '00');
              return ctx.send({
                reportId: Number(params.reportId || 0),
                data,
                feature: !!params.feature
              });
            }

            case 'macro': {
              const lines = String(params.sequence || '').split('\n').map(s => s.trim()).filter(Boolean);
              if (!lines.length) throw new Error('报告序列为空');
              const interval = Math.max(0, Number(params.interval || 80));
              let count = 0;
              for (const line of lines) {
                const [id, hex] = line.split('|').map(s => (s || '').trim());
                await ctx.send({ reportId: Number(id || 0), data: DeviceAPI.parseBytes(hex || '00') });
                count++;
                if (interval) await new Promise(r => setTimeout(r, interval));
              }
              return { sent: count };
            }

            default:
              throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() {
          ctx.log('HID 鼠标驱动已卸载');
        }
      };
    }
  });
})();
