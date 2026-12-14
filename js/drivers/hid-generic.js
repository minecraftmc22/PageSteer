/* 内置驱动：HID 通用设备
   不判断任何型号，直接读写 HID 报告；接入未知 HID 设备时先用它摸清报告结构 */
(function () {
  'use strict';

  DriverHost.register({
    meta: {
      id: 'hid-generic',
      name: 'HID 通用设备',
      icon: 'puzzle',
      category: 'custom',
      transport: 'hid',
      version: '1.0.0',
      builtin: true,
      description: '不做型号判断，直接收发 HID 报告。遇到驱动库里没收录的设备时，先用它把报告结构摸清楚。',
      capabilities: ['custom'],
      commands: [
        { id: 'status', label: '读取状态', icon: 'info', kind: 'query', params: [] },
        {
          id: 'sendReport', label: '发送输出报告', icon: 'send',
          params: [
            { name: 'reportId', label: 'Report ID', type: 'number', default: 0 },
            { name: 'data', label: '数据（十六进制，空格分隔）', type: 'bytes', default: '00' },
            { name: 'feature', label: '作为 Feature 报告发送', type: 'toggle', default: false }
          ]
        },
        {
          id: 'readFeature', label: '读取 Feature 报告', icon: 'download', kind: 'query',
          params: [
            { name: 'reportId', label: 'Report ID', type: 'number', default: 0 },
            { name: 'length', label: '读取字节数', type: 'number', default: 8 }
          ]
        },
        { id: 'collections', label: '查看报告描述', icon: 'search', kind: 'query', params: [] }
      ]
    },

    create(ctx) {
      let latest = null;
      let count = 0;

      return {
        async init() { ctx.log('HID 通用驱动就绪，等待设备上报数据'); },

        async onData(packet) {
          latest = packet;
          count++;
          ctx.emit('state', {
            reports: count,
            lastHex: packet.hex,
            reportId: packet.reportId,
            length: packet.length
          });
        },

        async handle(command, params) {
          switch (command) {
            case 'status':
              return { reports: count, lastHex: latest ? latest.hex : null };

            case 'sendReport':
              return ctx.send({
                reportId: Number(params.reportId || 0),
                data: DeviceAPI.parseBytes(params.data),
                feature: !!params.feature
              });

            case 'readFeature': {
              const raw = ctx.connection && ctx.connection.raw;
              if (!raw || typeof raw.getFeatureReport !== 'function') {
                throw new Error('当前连接不支持读取 Feature 报告');
              }
              const buf = await raw.getFeatureReport(Number(params.reportId || 0), Number(params.length || 8));
              const bytes = new Uint8Array(buf.buffer || buf);
              return { hex: DeviceAPI.bytesToHex(bytes), length: bytes.length };
            }

            case 'collections':
              return {
                name: ctx.device.name,
                collections: (ctx.device.meta && ctx.device.meta.collections) || []
              };

            default:
              throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() {}
      };
    }
  });
})();
