/* 内置驱动：BLE 通用设备
   连接后自动列出可用 GATT 特征值，支持读 / 写 / 订阅通知，适合绝大多数蓝牙低功耗设备 */
(function () {
  'use strict';

  DriverHost.register({
    meta: {
      id: 'ble-generic',
      name: 'BLE 通用设备',
      icon: 'bluetooth',
      category: 'smart',
      transport: 'ble',
      version: '1.0.0',
      builtin: true,
      description: '读写 GATT 特征值并订阅通知。连接时填写设备的 Service UUID 可自动列出特征值。',
      capabilities: ['custom', 'battery', 'rgb'],
      commands: [
        { id: 'listCharacteristics', label: '列出特征值', icon: 'search', kind: 'query', params: [] },
        {
          id: 'read', label: '读取特征值', icon: 'download', kind: 'query',
          params: [
            { name: 'characteristic', label: '特征值 UUID（留空用第一个）', type: 'text', default: '' }
          ]
        },
        {
          id: 'write', label: '写入特征值', icon: 'send',
          params: [
            { name: 'characteristic', label: '特征值 UUID（留空用第一个）', type: 'text', default: '' },
            { name: 'data', label: '数据（十六进制或文本）', type: 'bytes', default: '01' },
            { name: 'response', label: '要求响应', type: 'toggle', default: false }
          ]
        },
        {
          id: 'subscribe', label: '订阅通知', icon: 'play',
          params: [
            { name: 'characteristic', label: '特征值 UUID（留空用第一个）', type: 'text', default: '' }
          ]
        }
      ]
    },

    create(ctx) {
      let subscribed = new Set();

      function listChars() {
        return (ctx.connection._chars || []).map(c => ({
          uuid: c.uuid,
          properties: Object.keys(c.properties || {}).filter(k => c.properties[k])
        }));
      }

      return {
        async init() {
          const chars = listChars();
          ctx.log(chars.length ? `发现 ${chars.length} 个特征值` : '未发现特征值，可手动指定 UUID');
          ctx.emit('characteristics', chars);
        },

        async onData(packet) {
          ctx.emit('state', {
            hex: packet.hex,
            text: packet.data ? new TextDecoder().decode(packet.data) : '',
            characteristic: packet.characteristic,
            time: packet.time
          });
        },

        async handle(command, params) {
          switch (command) {
            case 'listCharacteristics': return listChars();

            case 'read': {
              const data = await ctx.read({ characteristic: params.characteristic || undefined });
              return { hex: DeviceAPI.bytesToHex(data), length: data.length };
            }

            case 'write': {
              const data = DeviceAPI.parseBytes(params.data || '01');
              return ctx.send({
                characteristic: params.characteristic || undefined,
                data,
                response: !!params.response
              });
            }

            case 'subscribe': {
              const uuid = params.characteristic || undefined;
              await ctx.subscribe({ characteristic: uuid });
              const chr = ctx.connection._findCharacteristic(uuid);
              subscribed.add(chr.uuid);
              return { subscribed: Array.from(subscribed) };
            }

            default: throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() { ctx.log('BLE 驱动已卸载'); }
      };
    }
  });
})();
