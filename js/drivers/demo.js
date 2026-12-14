/* 内置驱动：演示设备
   无需物理硬件即可体验驱动命令、参数控件与实时数据回传的完整链路 */
(function () {
  'use strict';

  const COLORS = [
    { value: 'ff0000', label: '红色' }, { value: '00ff00', label: '绿色' },
    { value: '0080ff', label: '蓝色' }, { value: 'ffffff', label: '白色' },
    { value: 'ff00ff', label: '紫色' }
  ];

  DriverHost.register({
    meta: {
      id: 'demo-controller',
      name: '演示控制器',
      icon: 'sparkle',
      category: 'custom',
      transport: 'demo',
      version: '1.0.0',
      builtin: true,
      description: '虚拟设备，提供灯光颜色、震动强度与呼吸灯序列，用来体验控制台工作流。',
      capabilities: ['rgb', 'custom', 'macro'],
      commands: [
        { id: 'status', label: '读取设备状态', icon: 'info', kind: 'query', params: [] },
        {
          id: 'setColor', label: '设置灯光颜色', icon: 'sparkle',
          params: [
            { name: 'color', label: '颜色', type: 'select', default: '0080ff', options: COLORS },
            { name: 'brightness', label: '亮度（0-100）', type: 'number', default: 80 }
          ]
        },
        {
          id: 'vibrate', label: '震动反馈', icon: 'play',
          params: [
            { name: 'strength', label: '强度（0-100）', type: 'number', default: 60 },
            { name: 'duration', label: '时长（毫秒）', type: 'number', default: 300 }
          ]
        },
        {
          id: 'pulse', label: '呼吸灯序列', icon: 'sparkle', requireConfirm: true,
          params: [
            { name: 'steps', label: '步数', type: 'number', default: 6 },
            { name: 'interval', label: '间隔（毫秒）', type: 'number', default: 120 }
          ]
        }
      ]
    },

    create(ctx) {
      const state = { color: '0080ff', brightness: 80, strength: 0, pulses: 0, lastUpdate: null };
      const hexToBytes = (hex) => {
        const h = String(hex || '000000').replace('#','').padEnd(6,'0').slice(0,6);
        return Uint8Array.from([0x01, parseInt(h.slice(0,2),16) || 0,
          parseInt(h.slice(2,4),16) || 0, parseInt(h.slice(4,6),16) || 0]);
      };

      return {
        async init() {
          await ctx.send({ data: hexToBytes(state.color) });
          ctx.log('演示设备已就绪，正在产生模拟数据');
        },

        async onData(packet) {
          ctx.emit('state', {
            color: state.color,
            brightness: state.brightness,
            strength: state.strength,
            pulses: state.pulses,
            sensors: Array.from(packet.data),
            time: new Date(packet.time).toLocaleTimeString()
          });
        },

        async handle(command, params) {
          switch (command) {
            case 'status':
              return { ...state, lastUpdate: state.lastUpdate || '尚未操作' };

            case 'setColor': {
              state.color = String(params.color || '0080ff').replace('#','');
              state.brightness = Math.max(0, Math.min(100, Number(params.brightness ?? 80)));
              state.lastUpdate = now();
              const rgb = hexToBytes(state.color);
              const data = Uint8Array.from([rgb[0], rgb[1], rgb[2], rgb[3], state.brightness]);
              await ctx.send({ data });
              return { color: state.color, brightness: state.brightness };
            }

            case 'vibrate': {
              state.strength = Math.max(0, Math.min(100, Number(params.strength ?? 60)));
              const duration = Math.max(0, Math.min(3000, Number(params.duration ?? 300)));
              state.lastUpdate = now();
              await ctx.send({ data: Uint8Array.from([0x02, state.strength, duration & 0xff]) });
              await new Promise(r => setTimeout(r, Math.min(duration, 800)));
              state.strength = 0;
              return { strength: Number(params.strength ?? 60), duration };
            }

            case 'pulse': {
              const steps = Math.max(1, Math.min(20, Number(params.steps ?? 6)));
              const interval = Math.max(10, Number(params.interval ?? 120));
              for (let i = 0; i < steps; i++) {
                const level = Math.round(255 * Math.abs(Math.sin(i / (steps - 1 || 1) * Math.PI)));
                await ctx.send({ data: Uint8Array.from([0x03, level]) });
                state.pulses++;
                await new Promise(r => setTimeout(r, interval));
              }
              state.lastUpdate = now();
              return { sent: steps, pulses: state.pulses };
            }

            default:
              throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() { ctx.log('演示设备已断开'); }
      };
    }
  });

  function now() {
    const d = new Date();
    return d.toLocaleTimeString();
  }
})();
