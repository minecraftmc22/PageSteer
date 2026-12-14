/* 内置驱动：串口 / USB CDC 通用设备
   支持文本与十六进制发送、快捷指令、自动解析收到的文本 */
(function () {
  'use strict';

  DriverHost.register({
    meta: {
      id: 'serial-generic',
      name: '串口通用设备',
      icon: 'terminal',
      category: 'custom',
      transport: 'serial',
      version: '1.0.0',
      builtin: true,
      description: '通过 Web Serial 收发数据，可保存常用指令为快捷按钮，适合单片机 / 开发板 / 模块调试。',
      capabilities: ['custom', 'text'],
      commands: [
        {
          id: 'writeText', label: '发送文本', icon: 'send',
          params: [
            { name: 'text', label: '文本内容', type: 'text', default: 'AT' },
            { name: 'newline', label: '追加换行符', type: 'toggle', default: true }
          ]
        },
        {
          id: 'writeHex', label: '发送十六进制', icon: 'code',
          params: [
            { name: 'data', label: '十六进制字节', type: 'bytes', default: '41 54 0D 0A' }
          ]
        },
        {
          id: 'quickCmd', label: '快捷指令', icon: 'sparkle', requireConfirm: false,
          params: [
            { name: 'commands', label: '指令列表（每行：名称=十六进制或文本）', type: 'textarea',
              default: '握手=AT\\r\\n\\n重启=41 54 2B 52 45 53 45 54' }
          ]
        },
        { id: 'status', label: '读取统计', icon: 'info', kind: 'query', params: [] }
      ]
    },

    create(ctx) {
      let received = '';
      let quick = [];

      return {
        async init() {
          ctx.log(`串口已打开，波特率 ${ctx.device.baudRate || ctx.config.baudRate || 9600}`);
        },

        async onData(packet) {
          const text = packet.text != null ? packet.text : new TextDecoder().decode(packet.data);
          received = (received + text).slice(-4000);
          ctx.emit('state', { text, received, hex: packet.hex, time: packet.time });
        },

        async handle(command, params) {
          switch (command) {
            case 'writeText': {
              const text = String(params.text ?? '');
              const payload = text + (params.newline ? '\n' : '');
              return ctx.send({ data: payload });
            }

            case 'writeHex':
              return ctx.send({ data: DeviceAPI.parseBytes(params.data || '') });

            case 'quickCmd': {
              const raw = String(params.commands || '');
              quick = raw.split('\n').map(line => {
                const i = line.indexOf('=');
                if (i < 0) return null;
                return { name: line.slice(0, i).trim(), data: line.slice(i + 1).trim() };
              }).filter(Boolean);
              if (!quick.length) throw new Error('未解析到快捷指令');
              ctx.emit('quickCommands', quick);
              return { parsed: quick.length, commands: quick };
            }

            case 'status':
              return {
                bytesIn: ctx.connection.bytesIn,
                bytesOut: ctx.connection.bytesOut,
                received: received.slice(-500),
                quick
              };

            default: throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() { ctx.log('串口驱动已卸载'); }
      };
    }
  });
})();
