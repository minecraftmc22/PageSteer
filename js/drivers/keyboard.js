/* 内置驱动：HID 键盘
   解析 boot keyboard report 的修饰键与 6 键阵列，支持发送自定义报告 / Feature 报告 / 宏序列 */
(function () {
  'use strict';

  const MODIFIERS = ['LCtrl', 'LShift', 'LAlt', 'LWin', 'RCtrl', 'RShift', 'RAlt', 'RWin'];
  // HID Usage ID → 常见键名（仅列出常用，完整表由 AI 驱动自行扩展）
  const KEYNAMES = {
    4:'A',5:'B',6:'C',7:'D',8:'E',9:'F',10:'G',11:'H',12:'I',13:'J',14:'K',15:'L',16:'M',
    17:'N',18:'O',19:'P',20:'Q',21:'R',22:'S',23:'T',24:'U',25:'V',26:'W',27:'X',28:'Y',29:'Z',
    30:'1',31:'2',32:'3',33:'4',34:'5',35:'6',36:'7',37:'8',38:'9',39:'0',
    40:'Enter',41:'Esc',42:'Backspace',43:'Tab',44:'Space',45:'-',46:'=',47:'[',48:']',
    49:'\\',51:';',52:"'",53:'`',54:',',55:'.',56:'/',
    58:'F1',59:'F2',60:'F3',61:'F4',62:'F5',63:'F6',64:'F7',65:'F8',66:'F9',67:'F10',68:'F11',69:'F12',
    79:'Right',80:'Left',81:'Down',82:'Up'
  };

  DriverHost.register({
    meta: {
      id: 'hid-keyboard',
      name: 'HID 键盘',
      icon: 'keyboard',
      category: 'input',
      transport: 'hid',
      version: '1.0.0',
      builtin: true,
      description: '解析键盘按键与修饰键，支持宏序列与 Feature 报告，可用于带宏/灯效的机械键盘。',
      capabilities: ['key', 'macro', 'custom'],
      // 驱动库匹配规则：连接任意 HID 键盘时自动命中这个驱动
      match: {
        usages: ['keyboard', 'keypad'],
        namePatterns: ['keyboard', '键盘', 'keypad', 'kbd']
      },
      commands: [
        { id: 'status', label: '读取当前状态', icon: 'info', kind: 'query', params: [] },
        {
          id: 'sendReport', label: '发送输出报告', icon: 'send',
          params: [
            { name: 'reportId', label: 'Report ID', type: 'number', default: 0 },
            { name: 'data', label: '数据（十六进制）', type: 'bytes', default: '00' },
            { name: 'feature', label: '作为 Feature 报告', type: 'toggle', default: false }
          ]
        },
        {
          id: 'macro', label: '发送按键宏', icon: 'sparkle', requireConfirm: true,
          params: [
            { name: 'sequence', label: '宏序列（每行一组修饰键:键码，逗号分隔）', type: 'textarea',
              default: '2:4,0\n0:0\n2:5,0\n0:0' },
            { name: 'interval', label: '间隔（毫秒）', type: 'number', default: 60 }
          ]
        }
      ]
    },

    create(ctx) {
      let state = { modifiers: 0, keys: [], reports: 0 };

      return {
        async init() { ctx.log('HID 键盘驱动已初始化'); },

        async onData(packet) {
          state.reports++;
          const parsed = DeviceAPI.parseHid(packet.data, 'keyboard');
          if ('modifiers' in parsed) {
            state.modifiers = parsed.modifiers;
            state.keys = parsed.keys;
            state.keyNames = parsed.keys.map(k => KEYNAMES[k] || `0x${k.toString(16)}`);
            state.modifierNames = MODIFIERS.filter((m, i) => parsed.modifiers & (1 << i));
            ctx.emit('state', state);
          } else {
            state.raw = parsed.hex;
            ctx.emit('state', state);
          }
        },

        async handle(command, params) {
          switch (command) {
            case 'status': return { ...state };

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
              if (!lines.length) throw new Error('宏序列为空');
              if (lines.length > 64) throw new Error('宏序列最多 64 步');
              const interval = Math.max(0, Number(params.interval || 60));
              let count = 0;
              for (const line of lines) {
                const [mods, keysStr] = line.split(':');
                const keys = String(keysStr || '0').split(',').map(s => Number(s.trim()) || 0);
                const report = new Uint8Array(8);
                report[0] = Number(mods || 0) & 0xff;
                for (let i = 0; i < 6; i++) report[2 + i] = keys[i] || 0;
                await ctx.send({ reportId: 0, data: report });
                count++;
                if (interval) await new Promise(r => setTimeout(r, interval));
              }
              return { sent: count };
            }

            default: throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() { ctx.log('HID 键盘驱动已卸载'); }
      };
    }
  });
})();
