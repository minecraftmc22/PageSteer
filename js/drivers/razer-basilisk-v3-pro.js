/* 专用驱动：Razer Basilisk V3 Pro
   · 协议依据：OpenRazer 的 razermouse_driver.c / razerchromacommon.c（driver 3.12.1）
   · 控制报文固定 90 字节：[0] 状态  [1] 事务号 0x1F  [2..3] 剩余包数  [4] 协议类型  [5] 数据长度
     [6] 命令类  [7] 命令号  [8..87] 参数  [88] 校验（2..87 逐字节异或）  [89] 保留
     先 SET_REPORT(Feature) 写进去，等 31ms 再 GET_REPORT(Feature) 取结果，设备忙也算成功
   · 现实限制：这份控制报文挂在接收器的鼠标接口（接口 0）上，而浏览器会把键鼠接口整个藏起来。
     浏览器能打开的只有接口 3/4 的厂商集合 0x0059:0x0001（Feature 报告 0x01–0x06，语义未公开）。
     所以控制接口够不着时，驱动只保留识别和寄存器页读写，并说明原因；够得着时才放出完整控制命令 */
(function () {
  'use strict';

  const MODELS = [
    { vendorId: 0x1532, productId: 0x00aa, label: 'Basilisk V3 Pro（有线）' },
    { vendorId: 0x1532, productId: 0x00ab, label: 'Basilisk V3 Pro（2.4 GHz 接收器）' }
  ];
  const VENDOR_PAGE = 0x0059, VENDOR_USAGE = 0x0001;
  const REPORT_LEN = 90;                 // 控制报文的数据长度（不含报告 ID）
  const ARGS_OFFSET = 8, CRC_INDEX = 88;
  const TRANSACTION_ID = 0x1f;
  const VARSTORE = 0x01;
  const REPLY_WAIT = 40;                 // OpenRazer 对这代鼠标等 31ms 才取结果，这里留点余量
  const STATUS = { 1: '设备忙', 2: '成功', 3: '失败', 4: '超时', 5: '不支持' };
  const CLASS = { DEVICE: 0x00, SCROLL: 0x02, DPI: 0x04, POWER: 0x07, LIGHTING: 0x0f };
  const POLL_RATES = { 1000: 0x01, 500: 0x02, 125: 0x08 };
  const DPI_MIN = 100, DPI_MAX = 50000, DPI_STAGES = 5;
  const CONTROL_COMMANDS = [
    'setDpi', 'setDpiStages', 'setPollingRate', 'setScrollMode', 'setScrollAcceleration', 'setSmartReel',
    'setBrightness', 'setLighting', 'setIdleTime', 'setLowBatteryThreshold', 'rawCommand'
  ];

  const UNREACHABLE = '鼠标的控制报文挂在接收器的鼠标接口上，浏览器出于安全考虑不开放这个接口，所以 DPI、回报率、滚轮模式、灯效、电量这些控制命令暂时用不了。下面读到的是浏览器能打开的厂商寄存器页，语义 Razer 没有公开。';

  const hex = (bytes) => Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();
  const be16 = (v) => [(v >> 8) & 0xff, v & 0xff];
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  function reportBytes(report) {
    return Math.round(((report && report.items) || []).reduce((n, it) => n + ((it.reportSize || 0) * (it.reportCount || 0)) / 8, 0));
  }

  /** 组一帧控制报文 */
  function frame(classId, commandId, dataSize, args) {
    const f = new Uint8Array(REPORT_LEN);
    f[1] = TRANSACTION_ID;
    f[5] = dataSize;
    f[6] = classId;
    f[7] = commandId;
    f.set((args || []).slice(0, CRC_INDEX - ARGS_OFFSET), ARGS_OFFSET);
    let crc = 0;
    for (let i = 2; i < CRC_INDEX; i++) crc ^= f[i];
    f[CRC_INDEX] = crc;
    return f;
  }

  /** 浏览器够得着的厂商寄存器页：[{ reportId, bytes }] */
  function findPages(raw) {
    const cols = ((raw && raw.collections) || []);
    const vendor = cols.filter(c => Number(c.usagePage) === VENDOR_PAGE && Number(c.usage) === VENDOR_USAGE);
    const source = vendor.length ? vendor : cols;
    return source
      .flatMap(c => c.featureReports || [])
      .map(r => ({ reportId: Number(r.reportId), bytes: reportBytes(r) }));
  }

  function findControl(pages) {
    const hit = pages.find(p => Math.abs(p.bytes - REPORT_LEN) <= 1);
    return hit ? { reportId: hit.reportId, dataLen: REPORT_LEN } : null;
  }

  function parseHex(value) {
    const bytes = DeviceAPI.parseHexBytes(value);
    if (!bytes) throw new Error('十六进制格式不对，示例：01 A0 00 FF');
    return bytes;
  }

  DriverHost.register({
    meta: {
      id: 'razer-basilisk-v3-pro',
      name: 'Razer Basilisk V3 Pro',
      icon: 'mouse',
      art: 'mouse',
      category: 'mouse',
      transport: 'hid',
      version: '1.0.0',
      builtin: true,
      description: 'Razer Basilisk V3 Pro：识别型号与连接方式，读取接收器上浏览器可达的厂商寄存器页。DPI 档位、回报率、滚轮模式、灯效、电量等完整控制协议已按 OpenRazer 实现，但只在鼠标控制接口可达时出现——浏览器的默认安全策略会屏蔽它。',
      capabilities: ['custom'],
      models: MODELS,
      match: {
        transports: ['hid'],
        vendorIds: [0x1532],
        productIds: MODELS.map(m => m.productId),
        namePatterns: ['basilisk v3 pro']
      },
      commands: [
        { id: 'info', label: '读取设备信息', icon: 'mouse', kind: 'query', params: [] },
        { id: 'readPages', label: '读取厂商寄存器页', icon: 'download', kind: 'query', params: [] },
        {
          id: 'setDpi', label: '设置当前 DPI', icon: 'gauge',
          params: [{ name: 'dpi', label: 'DPI（100–50000，步进 50）', type: 'number', default: 1600 }]
        },
        {
          id: 'setDpiStages', label: '设置 DPI 档位', icon: 'list',
          params: [{
            name: 'stages', label: '每行一个 DPI，最多 5 档；可在首行写「激活=N」指定当前档', type: 'textarea',
            default: '激活=1\n400\n800\n1600\n3200\n6400'
          }]
        },
        {
          id: 'setPollingRate', label: '设置回报率', icon: 'refresh',
          params: [{
            name: 'hz', label: '回报率', type: 'select', default: '1000',
            options: [
              { value: '1000', label: '1000 Hz' }, { value: '500', label: '500 Hz' }, { value: '125', label: '125 Hz' }
            ]
          }]
        },
        {
          id: 'setScrollMode', label: '设置滚轮模式', icon: 'mouse',
          params: [{
            name: 'mode', label: '滚轮手感', type: 'select', default: '0',
            options: [{ value: '0', label: '触感分段' }, { value: '1', label: '自由滚动' }]
          }]
        },
        {
          id: 'setScrollAcceleration', label: '滚轮加速开关', icon: 'mouse',
          params: [{ name: 'on', label: '启用滚轮加速', type: 'toggle', default: true }]
        },
        {
          id: 'setSmartReel', label: '智能卷轴开关', icon: 'mouse',
          params: [{ name: 'on', label: '启用智能卷轴（自由滚动时自动回正）', type: 'toggle', default: false }]
        },
        {
          id: 'setBrightness', label: '设置灯效亮度', icon: 'bulb',
          params: [{ name: 'level', label: '亮度（0–255）', type: 'number', default: 128 }]
        },
        {
          id: 'setLighting', label: '设置灯效', icon: 'sparkle',
          params: [
            {
              name: 'effect', label: '灯效', type: 'select', default: 'spectrum',
              options: [
                { value: 'off', label: '关闭' }, { value: 'spectrum', label: '光谱循环' },
                { value: 'wave1', label: '流光（方向 1）' }, { value: 'wave2', label: '流光（方向 2）' },
                { value: 'static', label: '常亮（单色）' }
              ]
            },
            { name: 'color', label: '常亮颜色（RRGGBB，仅常亮生效）', type: 'text', default: '00FF66' }
          ]
        },
        {
          id: 'setIdleTime', label: '设置待机休眠时间', icon: 'power',
          params: [{ name: 'seconds', label: '无操作多少秒后休眠（60–900）', type: 'number', default: 300 }]
        },
        {
          id: 'setLowBatteryThreshold', label: '设置低电量提醒阈值', icon: 'battery',
          params: [{ name: 'percent', label: '电量低于多少百分比时提醒（12–63）', type: 'number', default: 20 }]
        },
        {
          id: 'rawCommand', label: '发送原始控制命令（实验）', icon: 'terminal', requireConfirm: true,
          params: [
            { name: 'classId', label: '命令类', type: 'bytes', default: '00' },
            { name: 'commandId', label: '命令号', type: 'bytes', default: '81' },
            { name: 'dataSize', label: '数据长度', type: 'number', default: 2 },
            { name: 'args', label: '参数（十六进制）', type: 'bytes', default: '' }
          ]
        },
        {
          id: 'rawFeature', label: '原始 Feature 报告读写（实验）', icon: 'terminal', requireConfirm: true,
          params: [
            { name: 'reportId', label: '报告 ID（十进制）', type: 'number', default: 1 },
            {
              name: 'mode', label: '操作', type: 'select', default: 'read',
              options: [{ value: 'read', label: '只读' }, { value: 'write', label: '写入后再读回' }]
            },
            { name: 'data', label: '写入数据（十六进制，自动补齐）', type: 'bytes', default: '' }
          ]
        }
      ]
    },

    create(ctx) {
      const conn = ctx.connection;
      const raw = (conn && conn.raw) || null;
      const model = MODELS.find(m => raw && Number(raw.productId) === m.productId);
      const pages = findPages(raw);
      const control = findControl(pages);

      let queue = Promise.resolve();
      // 鼠标一次只处理一条事务：所有收发排队执行，避免事务号串线
      const exclusive = (fn) => {
        const run = queue.then(fn, fn);
        queue = run.catch(() => {});
        return run;
      };

      function bytesOf(view) {
        return view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      }

      /** 浏览器对长度差一个报告 ID 字节的报错时换个长度再试 */
      async function sendFeature(reportId, bytes, baseLen = bytes.length) {
        const lens = [...new Set([baseLen, baseLen - 1, baseLen + 1].filter(n => n > 0))];
        let lastError = null;
        for (const n of lens) {
          const buf = new Uint8Array(n);
          buf.set(bytes.slice(0, n));
          try { await raw.sendFeatureReport(reportId, buf); return; }
          catch (e) {
            lastError = e;
            if (!/report|length|size/i.test(String(e && e.message))) break;
          }
        }
        throw lastError || new Error('发送失败');
      }

      /** 写一帧、等一会儿、读回结果；应答的命令类和命令号必须与请求一致 */
      async function talk(classId, commandId, dataSize, args, tries = 3) {
        if (!control) throw new Error(UNREACHABLE);
        for (let i = 0; i < tries; i++) {
          await sendFeature(control.reportId, frame(classId, commandId, dataSize, args));
          await sleep(REPLY_WAIT);
          let res;
          try { res = bytesOf(await raw.receiveFeatureReport(control.reportId)); }
          catch (e) { throw new Error('读不到鼠标的应答：' + e.message); }
          if (res.length > REPORT_LEN) res = res.slice(1);     // 回读可能连报告 ID 一起带回来
          if (res[6] !== classId || res[7] !== commandId) continue;
          if (res[0] === 0x02 || res[0] === 0x01) return res.slice(ARGS_OFFSET, CRC_INDEX);
          if (res[0] === 0x04) continue;                        // 超时：重试
          throw new Error(`鼠标拒绝了这条命令（${STATUS[res[0]] || '状态 0x' + (res[0] || 0).toString(16)}）`);
        }
        throw new Error('鼠标没有回应：可能处于休眠，动一下鼠标后重试');
      }

      const firmware = async () => { const a = await talk(CLASS.DEVICE, 0x81, 0x02); return `${a[0]}.${a[1]}`; };
      const serial = async () => Array.from(await talk(CLASS.DEVICE, 0x82, 0x16)).map(b => String.fromCharCode(b)).join('').replace(/\0+$/, '');
      const pollRate = async () => {
        const code = (await talk(CLASS.DEVICE, 0x85, 0x01))[0];
        return { code, hz: Object.keys(POLL_RATES).find(hz => POLL_RATES[hz] === code) || null };
      };
      const dpi = async () => {
        const a = await talk(CLASS.DPI, 0x85, 0x07, [VARSTORE]);
        return { x: (a[1] << 8) | a[2], y: (a[3] << 8) | a[4] };
      };
      const dpiStages = async () => {
        const a = await talk(CLASS.DPI, 0x86, 0x26);
        const list = [];
        for (let i = 0; i < DPI_STAGES && i < a[2]; i++) {
          const base = 4 + i * 7;
          list.push({ stage: a[base], x: (a[base + 1] << 8) | a[base + 2], y: (a[base + 3] << 8) | a[base + 4] });
        }
        return { active: a[1], stages: list };
      };
      const battery = async () => (await talk(CLASS.POWER, 0x80, 0x02))[1];
      const charging = async () => (await talk(CLASS.POWER, 0x84, 0x02))[1] === 1;
      const scrollMode = async () => {
        const mode = (await talk(CLASS.SCROLL, 0x94, 0x02, [VARSTORE]))[1];
        return { code: mode, name: mode === 1 ? '自由滚动' : '触感分段' };
      };
      const scrollAcceleration = async () => (await talk(CLASS.SCROLL, 0x96, 0x02, [VARSTORE]))[1] === 1;
      const smartReel = async () => (await talk(CLASS.SCROLL, 0x97, 0x02, [VARSTORE]))[1] === 1;
      const brightness = async () => (await talk(CLASS.LIGHTING, 0x84, 0x03, [VARSTORE, 0x00]))[2];
      const idleTime = async () => { const a = await talk(CLASS.POWER, 0x83, 0x02); return (a[0] << 8) | a[1]; };
      const lowBatteryThreshold = async () => (await talk(CLASS.POWER, 0x81, 0x01))[0];

      /** 把 DPI 文本解析成档位：每行一个数字，可带「激活=N」 */
      function parseStages(text) {
        const values = [];
        let active = 1;
        for (const rawLine of String(text || '').split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          const act = line.match(/^(?:激活|active)\s*[=:：]\s*(\d+)$/i);
          if (act) { active = clamp(Number(act[1]), 1, DPI_STAGES); continue; }
          if (!/^\d+$/.test(line)) throw new Error(`无法识别的 DPI 档位：「${line}」`);
          values.push(clamp(Math.round(Number(line)), DPI_MIN, DPI_MAX));
        }
        if (!values.length) throw new Error('至少需要一个 DPI 档位');
        return { values: values.slice(0, DPI_STAGES), active: clamp(active, 1, Math.min(values.length, DPI_STAGES)) };
      }

      /** 读全量信息；单项失败不影响其它项 */
      async function snapshot() {
        if (!control) {
          return {
            reachable: false,
            model: model ? model.label : 'Basilisk V3 Pro',
            pages: pages.map(p => ({ reportId: p.reportId, bytes: p.bytes })),
            note: UNREACHABLE
          };
        }
        const out = { reachable: true, model: model ? model.label : 'Basilisk V3 Pro', errors: {} };
        const steps = {
          firmware, serial, pollRate, dpi, dpiStages, battery, charging,
          scrollMode, scrollAcceleration, smartReel, brightness, idleTime, lowBatteryThreshold
        };
        for (const [key, fn] of Object.entries(steps)) {
          try { out[key] = await fn(); } catch (e) { out.errors[key] = e.message; }
        }
        return out;
      }

      async function readPages() {
        const out = [];
        for (const page of pages) {
          try {
            const view = await raw.receiveFeatureReport(page.reportId);
            out.push({ reportId: page.reportId, hex: hex(bytesOf(view)) });
          } catch (e) {
            out.push({ reportId: page.reportId, error: e.message });
          }
        }
        ctx.log(`读到 ${out.filter(p => !p.error).length}/${pages.length} 个寄存器页`, out.some(p => p.error) ? 'warning' : 'ok');
        return out;
      }

      return {
        async init() {
          ctx.log(model ? `Basilisk V3 Pro 驱动已就绪（${model.label}）` : 'Basilisk V3 Pro 驱动已就绪（未登记的型号）', 'ok');
          if (!control) ctx.log('控制接口被浏览器屏蔽，仅提供识别与寄存器页读写', 'warning');
        },

        // 控制接口够不着时，把用不了的控制命令藏起来
        commands() {
          return control ? null : ['info', 'readPages', 'rawFeature'];
        },

        async handle(command, params) {
          switch (command) {
            case 'info': {
              const info = await exclusive(snapshot);
              ctx.emit('state', info);
              return info;
            }
            case 'readPages':
              return exclusive(readPages);

            case 'setDpi': {
              const value = clamp(Math.round(Number(params.dpi) || 0), DPI_MIN, DPI_MAX);
              return exclusive(async () => {
                await talk(CLASS.DPI, 0x05, 0x07, [VARSTORE, ...be16(value), ...be16(value), 0, 0]);
                ctx.log(`当前 DPI 已设为 ${value}`, 'ok');
                return { dpi: value };
              });
            }
            case 'setDpiStages': {
              const parsed = parseStages(params.stages);
              const values = parsed.values.slice();
              while (values.length < DPI_STAGES) values.push(values[values.length - 1] || 1600);
              const args = [VARSTORE, parsed.active, DPI_STAGES];
              values.forEach((v, i) => args.push(i + 1, ...be16(v), ...be16(v), 0, 0));
              return exclusive(async () => {
                await talk(CLASS.DPI, 0x06, 0x26, args);
                ctx.log(`DPI 档位已设为 ${parsed.values.join(' / ')}（当前第 ${parsed.active} 档）`, 'ok');
                return { active: parsed.active, stages: parsed.values };
              });
            }
            case 'setPollingRate': {
              const hz = Number(params.hz);
              if (!POLL_RATES[hz]) throw new Error('不支持的回报率');
              return exclusive(async () => {
                await talk(CLASS.DEVICE, 0x05, 0x01, [POLL_RATES[hz]]);
                ctx.log(`回报率已设为 ${hz} Hz`, 'ok');
                return { hz };
              });
            }
            case 'setScrollMode': {
              const mode = Number(params.mode) === 1 ? 1 : 0;
              return exclusive(async () => {
                await talk(CLASS.SCROLL, 0x14, 0x02, [VARSTORE, mode]);
                ctx.log(`滚轮模式已设为${mode ? '自由滚动' : '触感分段'}`, 'ok');
                return { mode };
              });
            }
            case 'setScrollAcceleration':
            case 'setSmartReel': {
              const on = params.on === true || params.on === 'true';
              const id = command === 'setSmartReel' ? 0x17 : 0x16;
              return exclusive(async () => {
                await talk(CLASS.SCROLL, id, 0x02, [VARSTORE, on ? 1 : 0]);
                ctx.log(`${command === 'setSmartReel' ? '智能卷轴' : '滚轮加速'}已${on ? '开启' : '关闭'}`, 'ok');
                return { on };
              });
            }
            case 'setBrightness': {
              const level = clamp(Math.round(Number(params.level) || 0), 0, 255);
              return exclusive(async () => {
                await talk(CLASS.LIGHTING, 0x04, 0x03, [VARSTORE, 0x00, level]);
                ctx.log(`灯效亮度已设为 ${level}`, 'ok');
                return { level };
              });
            }
            case 'setLighting': {
              const color = parseHex(params.color || '000000');
              // 数据长度是协议的一部分，设备会校验，不能按实际填了几个参数来算
              const effects = {
                off: { size: 0x06, label: '关闭', args: [VARSTORE, 0x00, 0x00] },
                spectrum: { size: 0x06, label: '光谱循环', args: [VARSTORE, 0x00, 0x03] },
                wave1: { size: 0x06, label: '流光（方向 1）', args: [VARSTORE, 0x00, 0x04, 0x01, 0x28] },
                wave2: { size: 0x06, label: '流光（方向 2）', args: [VARSTORE, 0x00, 0x04, 0x02, 0x28] },
                static: { size: 0x09, label: '常亮', args: [VARSTORE, 0x00, 0x01, 0x00, 0x00, 0x01, color[0] || 0, color[1] || 0, color[2] || 0] }
              };
              const effect = effects[params.effect] ? params.effect : 'static';
              return exclusive(async () => {
                await talk(CLASS.LIGHTING, 0x02, effects[effect].size, effects[effect].args);
                ctx.log(`灯效已设为${effects[effect].label}`, 'ok');
                return { effect, hex: hex(color) };
              });
            }
            case 'setIdleTime': {
              const seconds = clamp(Math.round(Number(params.seconds) || 0), 60, 900);
              return exclusive(async () => {
                await talk(CLASS.POWER, 0x03, 0x02, be16(seconds));
                ctx.log(`待机休眠时间已设为 ${seconds} 秒`, 'ok');
                return { seconds };
              });
            }
            case 'setLowBatteryThreshold': {
              const percent = clamp(Math.round(Number(params.percent) || 0), 0x0c, 0x3f);
              return exclusive(async () => {
                await talk(CLASS.POWER, 0x01, 0x01, [percent]);
                ctx.log(`低电量提醒阈值已设为 ${percent}%`, 'ok');
                return { percent };
              });
            }
            case 'rawCommand': {
              const classId = parseHex(params.classId || '00')[0];
              const commandId = parseHex(params.commandId || '00')[0];
              const args = parseHex(params.args || '');
              if (classId === undefined || commandId === undefined) throw new Error('命令类和命令号各需要一个字节');
              return exclusive(async () => {
                const reply = await talk(classId, commandId, args.length, args);
                ctx.log(`原始命令 ${hex([classId, commandId])} 已执行`, 'ok');
                return { command: hex([classId, commandId]), reply: hex(reply) };
              });
            }
            case 'rawFeature': {
              const reportId = Math.max(0, Math.min(255, Math.round(Number(params.reportId) || 0)));
              const page = pages.find(p => p.reportId === reportId);
              if (!page) throw new Error(`这台设备上没有 ID 为 ${reportId} 的 Feature 报告`);
              const write = params.mode === 'write';
              return exclusive(async () => {
                if (write) {
                  if (!String(params.data || '').trim()) throw new Error('写入模式需要填写数据');
                  await sendFeature(reportId, parseHex(params.data), page.bytes);
                }
                const view = await raw.receiveFeatureReport(reportId);
                const result = { reportId, hex: hex(bytesOf(view)) };
                ctx.log(`Feature 0x${reportId.toString(16).padStart(2, '0').toUpperCase()} ${write ? '写入并读回' : '读回'} ${result.hex}`, 'ok');
                return result;
              });
            }
            default:
              throw new Error('不支持的命令: ' + command);
          }
        },

        async destroy() {
          ctx.log('Basilisk V3 Pro 驱动已卸载');
        }
      };
    }
  });
})();
