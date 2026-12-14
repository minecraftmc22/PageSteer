/* ==========================================================================
   浏览器设备连接层
   统一封装 WebHID / Web Bluetooth / Web Serial / WebUSB
   驱动只面对 DeviceConnection，不必关心底层 API 差异
   ========================================================================== */
(function (global) {
  'use strict';

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  /* ---------------- 微型事件总线 ---------------- */
  class Emitter {
    constructor() { this._h = new Map(); }
    on(name, fn) {
      if (!this._h.has(name)) this._h.set(name, new Set());
      this._h.get(name).add(fn);
      return () => this.off(name, fn);
    }
    off(name, fn) { const s = this._h.get(name); if (s) s.delete(fn); }
    emit(name, payload) {
      const s = this._h.get(name);
      if (s) for (const fn of s) { try { fn(payload); } catch (e) { console.warn('[Emitter]', name, e); } }
    }
  }

  /* ---------------- 统一连接对象 ---------------- */
  class DeviceConnection extends Emitter {
    constructor(transport, raw, meta) {
      super();
      this.transport = transport;
      this.raw = raw;
      this.meta = meta || {};
      this.id = this.meta.id || `${transport}-${Date.now().toString(36)}`;
      this.name = this.meta.name || raw.productName || raw.name || '未命名设备';
      this.connected = true;
      this.bytesIn = 0;
      this.bytesOut = 0;
      this.lastData = null;
    }

    /** 驱动发送数据：不同传输层参数不同，由各适配器解释 */
    async send(payload) {
      if (!this.connected) throw new Error('设备已断开');
      let bytes = 0;
      switch (this.transport) {
        case 'hid': {
          const reportId = payload.reportId ?? 0;
          const data = toBytes(payload.data);
          if (payload.feature) await this.raw.sendFeatureReport(reportId, data);
          else await this.raw.sendReport(reportId, data);
          bytes = data.length;
          break;
        }
        case 'ble': {
          const chr = this._findCharacteristic(payload.characteristic);
          const data = toBytes(payload.data);
          if (payload.response) await chr.writeValueWithResponse(data);
          else if (chr.writeValueWithoutResponse) await chr.writeValueWithoutResponse(data);
          else await chr.writeValue(data);
          bytes = data.length;
          break;
        }
        case 'serial': {
          const data = toBytes(payload.data);
          if (!this._writer) this._writer = this.raw.writable.getWriter();
          await this._writer.write(data);
          bytes = data.length;
          break;
        }
        case 'usb': {
          const data = toBytes(payload.data);
          if (payload.recipient) {
            await this.raw.controlTransferOut(payload.recipient, payload.request || 0x09,
              payload.value || 0, payload.index || 0, data);
          } else {
            await this.raw.transferOut(payload.endpoint || 1, data);
          }
          bytes = data.length;
          break;
        }
        case 'demo': {
          const data = toBytes(payload.data);
          bytes = data.length;
          const reply = new Uint8Array([0xaa, 0x01, ...data.slice(0, 6)]);
          this.bytesIn += reply.length;
          this.lastData = reply;
          this.emit('data', this._packet(reply, { demo: true }));
          break;
        }
        default:
          throw new Error(`不支持的传输层: ${this.transport}`);
      }
      this.bytesOut += bytes;
      this.emit('sent', { bytes, payload });
      return { ok: true, bytes };
    }

    /** 驱动读取 BLE 特征值 */
    async read(payload = {}) {
      if (this.transport !== 'ble') throw new Error('仅 BLE 设备支持特征值读取');
      const chr = this._findCharacteristic(payload.characteristic);
      const value = await chr.readValue();
      const data = new Uint8Array(value.buffer || value);
      this.bytesIn += data.length;
      this.lastData = data;
      this.emit('data', this._packet(data, { characteristic: chr.uuid }));
      return data;
    }

    /** 启用 BLE 通知 */
    async subscribe(payload = {}) {
      if (this.transport !== 'ble') throw new Error('仅 BLE 设备支持通知订阅');
      const chr = this._findCharacteristic(payload.characteristic);
      await chr.startNotifications();
      const handler = (e) => {
        const v = e.target.value;
        const data = new Uint8Array(v.buffer || v);
        this.bytesIn += data.length;
        this.lastData = data;
        this.emit('data', this._packet(data, { characteristic: chr.uuid }));
      };
      chr.addEventListener('characteristicvaluechanged', handler);
      this._notifyHandlers = this._notifyHandlers || [];
      this._notifyHandlers.push({ chr, handler });
      return { ok: true };
    }

    _findCharacteristic(hint) {
      if (!hint) {
        const list = this._chars || [];
        if (!list.length) throw new Error('未发现可用特征值，请在模板中指定 characteristic');
        return list[0];
      }
      const found = (this._chars || []).find(c =>
        c.uuid.toLowerCase() === String(hint).toLowerCase() ||
        (c.properties && c.properties[hint]));
      if (!found) throw new Error(`未找到特征值: ${hint}`);
      return found;
    }

    _packet(data, extra = {}) {
      return {
        data,
        hex: bytesToHex(data),
        length: data.length,
        time: Date.now(),
        ...this.meta,
        ...extra
      };
    }

    async close() {
      if (!this.connected) return;
      try {
        if (this.transport === 'hid') this.raw.close();
        else if (this.transport === 'ble') { (this._notifyHandlers || []).forEach(h => { try { h.chr.removeEventListener('characteristicvaluechanged', h.handler); } catch (_) {} }); if (this.raw.gatt.connected) this.raw.gatt.disconnect(); }
        else if (this.transport === 'serial') { if (this._writer) { this._writer.releaseLock(); this._writer = null; } if (this._reader) { this._reader.cancel(); this._reader = null; } await this.raw.close(); }
        else if (this.transport === 'usb') { try { this.raw.close(); } catch (_) {} }
      } catch (e) { console.warn('[Device] 关闭时出错', e); }
      this.connected = false;
      this.emit('close', { id: this.id });
      return { ok: true };
    }
  }

  /* ---------------- 工具函数 ---------------- */
  function toBytes(value) {
    if (value == null) return new Uint8Array(0);
    if (value instanceof Uint8Array) return value;
    if (Array.isArray(value)) return Uint8Array.from(value);
    if (typeof value === 'string') return enc.encode(value);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (value && value.buffer instanceof ArrayBuffer) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    throw new Error('无法识别的数据格式，需为字符串 / 数组 / Uint8Array');
  }
  function bytesToHex(bytes) {
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ');
  }

  /* ---------------- 十六进制字节解析 ----------------
     驱动里声明为 type: 'bytes' 的参数是给用户填十六进制的，
     不能直接交给 toBytes（那是 UTF-8 编码，会把 "00 1A" 当成 6 个字符发出去）。 */
  function parseHexBytes(value) {
    let s = String(value == null ? '' : value).trim();
    if (!s) return new Uint8Array(0);
    s = s.replace(/0x/gi, '').replace(/[,;|]/g, ' ').replace(/\s+/g, ' ').trim();
    let parts = s.split(' ');
    // 允许 "4E2D" 这种连写，也允许 "4E 2D" 这种空格分隔
    if (parts.length === 1 && parts[0].length > 2) {
      if (parts[0].length % 2 !== 0) return null;
      parts = parts[0].match(/.{2}/g) || [];
    }
    const out = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,2}$/i.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return Uint8Array.from(out);
  }

  /** 字节参数：能按十六进制解析就按十六进制，否则退回文本编码（BLE 的“十六进制或文本”就靠这个） */
  function parseBytes(value) {
    if (typeof value !== 'string') return toBytes(value);
    const hex = parseHexBytes(value);
    return hex && hex.length ? hex : toBytes(value);
  }

  const hidDeviceId = (d) => `hid-${d.vendorId}-${d.productId}-${d.serialNumber || ''}`;

  /** 设备把 ASCII 型号按 UTF-16 上报时，系统里会显示成「慇業杮䬠」这样的乱码：
      每个字符的高低字节其实是一对 ASCII。只在解码出来确实像英文型号名时才采用，免得误伤日文假名等 */
  function repairMojibake(name) {
    const s = String(name || '');
    if (!s) return name;
    // humanName 用「厂商 · 型号」拼接，逐段修复
    if (s.includes(' · ')) {
      const parts = s.split(' · ');
      const fixed = parts.map(repairMojibake);
      return fixed.some((p, i) => p !== parts[i]) ? fixed.join(' · ') : name;
    }
    if (s.length < 3 || s.length > 60) return name;
    let out = '';
    for (const ch of s) {
      const c = ch.codePointAt(0);
      const lo = c & 0xff, hi = c >> 8;
      if (c > 0xffff || lo < 0x20 || lo > 0x7e || hi < 0x20 || hi > 0x7e) return name;
      out += String.fromCharCode(lo) + String.fromCharCode(hi);
    }
    const looksLikeModel = /^[A-Za-z0-9][A-Za-z0-9 .+_()\-]*$/.test(out) && (out.match(/[a-z]/g) || []).length >= 3;
    return looksLikeModel ? out.trim() : name;
  }

  function humanName(device) {
    const p = repairMojibake(device.productName || device.name || device.product || '');
    const v = device.vendorName || device.vendor || '';
    return [v, p].filter(Boolean).join(' · ') || '未命名设备';
  }

  /** HID 集合上的报告明细（inputReports 等）要等设备打开后才有；驱动靠它判断各报告的长度，
      连接层只做一层浅拷贝，把报告明细原样带上（集合对象本身是浏览器的只读对象，不适合直接传递） */
  function describeHidCollections(list) {
    return (list || []).map(c => ({
      usage: c.usage, usagePage: c.usagePage, label: c.label, type: c.type,
      inputReports: c.inputReports || [], outputReports: c.outputReports || [], featureReports: c.featureReports || []
    }));
  }
  function humanHex(v) {
    return v == null ? '—' : '0x' + Number(v).toString(16).padStart(4, '0').toUpperCase();
  }

  /* ---------------- 能力检测 ---------------- */
  function capabilities() {
    const secure = window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    return {
      secure,
      hid: !!navigator.hid && secure,
      bluetooth: !!navigator.bluetooth && secure,
      serial: !!navigator.serial && secure,
      usb: !!navigator.usb && secure,
      demo: true
    };
  }

  /* ---------------- 各传输层适配器 ---------------- */
  const adapters = {
    async hid(options = {}) {
      if (!navigator.hid) throw new Error('当前浏览器不支持 WebHID（请使用 Chrome / Edge 并通过 HTTPS 或 localhost 访问）');
      let device;
      // 传进来的是浏览器已授权的设备：直接复用，不再弹选择器（「重新连接」走这条路）
      if (options.device) device = options.device;
      else if (options.all) device = (await navigator.hid.requestDevice({ filters: [] }))[0];
      else if (Array.isArray(options.filters) && options.filters.length) {
        // 一个型号有多个 PID（有线 / 接收器）时按整张清单筛
        device = (await navigator.hid.requestDevice({ filters: options.filters }))[0];
      }
      else if (options.vendorId) {
        const filters = [{ vendorId: Number(options.vendorId) }];
        if (options.productId) filters[0].productId = Number(options.productId);
        device = (await navigator.hid.requestDevice({ filters }))[0];
      } else device = (await navigator.hid.requestDevice({ filters: [] }))[0];
      if (!device) return null; // 用户取消

      if (!device.opened) {
        try {
          await device.open();
        } catch (e) {
          // 复合设备（键鼠 + 厂商自定义接口）里，Chrome 会拒绝打开受保护的键鼠集合
          const name = device.productName || '该设备';
          throw new Error(`无法打开 ${name}：${e.message}。若设备同时暴露了键鼠接口，请改选列表里同名的「厂商自定义 / 供应商定义设备」那一项再连接。`);
        }
      }
      const meta = {
        id: hidDeviceId(device),
        name: humanName(device),
        vendorId: device.vendorId,
        productId: device.productId,
        serialNumber: device.serialNumber,
        collections: describeHidCollections(device.collections)
      };
      const conn = new DeviceConnection('hid', device, meta);
      device.addEventListener('inputreport', (e) => {
        const data = new Uint8Array(e.data.buffer || e.data);
        conn.bytesIn += data.length;
        conn.lastData = data;
        conn.emit('data', conn._packet(data, { reportId: e.reportId }));
      });
      device.addEventListener('disconnect', () => { conn.connected = false; conn.emit('close', { id: conn.id }); });
      return conn;
    },

    async ble(options = {}) {
      if (!navigator.bluetooth) throw new Error('当前浏览器不支持 Web Bluetooth（请使用 Chrome / Edge 并通过 HTTPS 或 localhost 访问）');
      const req = {};
      if (options.services && options.services.length) {
        req.optionalServices = options.services.map(s => normalizeUuid(s));
      } else req.acceptAllDevices = true;
      if (options.name) req.filters = [{ name: options.name }];
      if (options.namePrefix) req.filters = [{ namePrefix: options.namePrefix }];

      const device = await navigator.bluetooth.requestDevice(req);
      if (!device) return null;
      const server = await device.gatt.connect();

      const chars = [];
      const serviceUuids = options.services || [];
      for (const uuid of serviceUuids) {
        try {
          const service = await server.getPrimaryService(normalizeUuid(uuid));
          const list = await service.getCharacteristics();
          chars.push(...list);
        } catch (e) { console.warn('[BLE] 无法获取服务', uuid, e); }
      }
      if (!chars.length) {
        try {
          const services = await server.getPrimaryServices();
          for (const s of services) chars.push(...(await s.getCharacteristics()));
        } catch (_) {}
      }

      const meta = {
        id: `ble-${device.id}`,
        name: device.name || 'BLE 设备',
        deviceId: device.id,
        services: serviceUuids
      };
      const conn = new DeviceConnection('ble', device, meta);
      conn._chars = chars;
      conn._server = server;
      device.addEventListener('gattserverdisconnected', () => { conn.connected = false; conn.emit('close', { id: conn.id }); });
      return conn;
    },

    async serial(options = {}) {
      if (!navigator.serial) throw new Error('当前浏览器不支持 Web Serial（请使用 Chrome / Edge 并通过 HTTPS 或 localhost 访问）');
      const port = await navigator.serial.requestPort();
      if (!port) return null;
      await port.open({
        baudRate: Number(options.baudRate || 9600),
        dataBits: Number(options.dataBits || 8),
        stopBits: Number(options.stopBits || 1),
        parity: options.parity || 'none',
        flowControl: options.flowControl || 'none'
      });
      const meta = {
        id: 'serial-' + (port.getInfo ? JSON.stringify(port.getInfo()) : Date.now()),
        name: '串口设备',
        baudRate: options.baudRate || 9600
      };
      const conn = new DeviceConnection('serial', port, meta);
      (async () => {
        try {
          while (port.readable && conn.connected) {
            const reader = port.readable.getReader();
            conn._reader = reader;
            try {
              while (conn.connected) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value) {
                  const data = new Uint8Array(value);
                  conn.bytesIn += data.length;
                  conn.lastData = data;
                  conn.emit('data', conn._packet(data, { text: dec.decode(data) }));
                }
              }
            } catch (e) { if (conn.connected) conn.emit('error', e); }
            finally { reader.releaseLock(); conn._reader = null; }
          }
        } catch (e) { if (conn.connected) conn.emit('error', e); }
      })();
      navigator.serial.addEventListener('disconnect', (e) => {
        if (e.target === port) { conn.connected = false; conn.emit('close', { id: conn.id }); }
      });
      return conn;
    },

    async usb(options = {}) {
      if (!navigator.usb) throw new Error('当前浏览器不支持 WebUSB（请使用 Chrome / Edge 并通过 HTTPS 或 localhost 访问）');
      let device;
      if (options.device) device = options.device;
      else if (options.vendorId) device = await navigator.usb.requestDevice({
        filters: [{ vendorId: Number(options.vendorId), ...(options.productId ? { productId: Number(options.productId) } : {}) }]
      });
      else device = await navigator.usb.requestDevice({ filters: [] });
      if (!device) return null;
      if (!device.opened) await device.open();
      if (device.configuration == null) await device.selectConfiguration(1);
      const ifaceNo = options.interface ?? 0;
      await device.claimInterface(ifaceNo);
      const meta = {
        id: `usb-${device.vendorId}-${device.productId}`,
        name: humanName(device),
        vendorId: device.vendorId,
        productId: device.productId,
        interface: ifaceNo
      };
      const conn = new DeviceConnection('usb', device, meta);
      device.addEventListener('disconnect', () => { conn.connected = false; conn.emit('close', { id: conn.id }); });
      return conn;
    },

    /** 演示设备：无需硬件，用于体验完整驱动控制流程 */
    async demo(options = {}) {
      const meta = {
        id: 'demo-virtual-device',
        name: '演示设备 · 虚拟控制器',
        demo: true
      };
      const conn = new DeviceConnection('demo', {}, meta);
      conn._timer = setInterval(() => {
        if (!conn.connected) return;
        const t = Date.now() / 1000;
        const data = new Uint8Array([
          0x55,
          Math.round((Math.sin(t) + 1) * 127),
          Math.round((Math.cos(t * 0.7) + 1) * 127),
          Math.round((Math.sin(t * 1.3) + 1) * 127)
        ]);
        conn.bytesIn += data.length;
        conn.lastData = data;
        conn.emit('data', conn._packet(data, { demo: true }));
      }, 700);
      const originalClose = conn.close.bind(conn);
      conn.close = async () => {
        if (conn._timer) { clearInterval(conn._timer); conn._timer = null; }
        return originalClose();
      };
      return conn;
    }
  };

  function normalizeUuid(uuid) {
    const s = String(uuid).toLowerCase();
    if (/^[0-9a-f]{4}$/.test(s)) return `0000${s}-0000-1000-8000-00805f9b34fb`;
    return s;
  }

  /* ---------------- 对外 API ---------------- */
  global.DeviceAPI = {
    capabilities,
    adapters,
    bytesToHex,
    toBytes,
    parseBytes,
    parseHexBytes,
    Emitter,
    DeviceConnection,

    /** 请求连接设备。transport: hid | ble | serial | usb */
    async connect(transport, options = {}) {
      const adapter = adapters[transport];
      if (!adapter) throw new Error(`未知传输层: ${transport}`);
      const conn = await adapter(options);
      if (conn) console.log(`[DeviceAPI] 已连接 ${transport}: ${conn.name}`);
      return conn;
    },

    /**
     * 只识别设备身份，不建立控制连接。
     * 用于「模板工坊 → 选设备自动生成驱动模板」：拿到名称、VID/PID、HID 用途即可。
     * 返回 { transport, id, name, vendorId, productId, serialNumber, meta }，用户取消返回 null。
     */
    async probe(transport, options = {}) {
      if (transport === 'hid') {
        if (!navigator.hid) throw new Error('当前浏览器不支持 WebHID（请使用 Chrome / Edge 并通过 HTTPS 或 localhost 访问）');
        let filters = [];
        if (options.vendorId) {
          filters = [{ vendorId: Number(options.vendorId) }];
          if (options.productId) filters[0].productId = Number(options.productId);
        }
        const list = await navigator.hid.requestDevice({ filters });
        const device = list && list[0];
        if (!device) return null;
        return {
          transport: 'hid',
          id: hidDeviceId(device),
          name: humanName(device),
          vendorId: device.vendorId,
          productId: device.productId,
          serialNumber: device.serialNumber || '',
          meta: {
            collections: describeHidCollections(device.collections)
          }
        };
      }

      if (transport === 'ble') {
        if (!navigator.bluetooth) throw new Error('当前浏览器不支持 Web Bluetooth（请使用 Chrome / Edge 并通过 HTTPS 或 localhost 访问）');
        const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true });
        if (!device) return null;
        const name = device.name || 'BLE 设备';
        // 有些实现会在 requestDevice 后自动连上 GATT，探测完顺手断开，不占用设备
        try { if (device.gatt && device.gatt.connected) device.gatt.disconnect(); } catch (_) {}
        return {
          transport: 'ble',
          id: `ble-${device.id || name}`,
          name,
          vendorId: null,
          productId: null,
          serialNumber: '',
          meta: {}
        };
      }

      if (transport === 'serial') {
        if (!navigator.serial) throw new Error('当前浏览器不支持 Web Serial（请使用 Chrome / Edge 并通过 HTTPS 或 localhost 访问）');
        const port = await navigator.serial.requestPort();
        if (!port) return null;
        const info = (typeof port.getInfo === 'function' ? port.getInfo() : {}) || {};
        try { await port.close(); } catch (_) {}
        const vid = info.usbVendorId != null ? info.usbVendorId : null;
        const pid = info.usbProductId != null ? info.usbProductId : null;
        return {
          transport: 'serial',
          id: `serial-${vid != null ? vid.toString(16) : 'x'}-${pid != null ? pid.toString(16) : 'x'}`,
          name: vid != null ? `串口设备（${humanHex(vid)}:${humanHex(pid)}）` : '串口设备',
          vendorId: vid,
          productId: pid,
          serialNumber: '',
          meta: {}
        };
      }

      if (transport === 'usb') {
        if (!navigator.usb) throw new Error('当前浏览器不支持 WebUSB（请使用 Chrome / Edge 并通过 HTTPS 或 localhost 访问）');
        const filters = options.vendorId
          ? [{ vendorId: Number(options.vendorId), ...(options.productId ? { productId: Number(options.productId) } : {}) }]
          : [];
        const device = await navigator.usb.requestDevice({ filters });
        if (!device) return null;
        return {
          transport: 'usb',
          id: `usb-${device.vendorId}-${device.productId}-${device.serialNumber || ''}`,
          name: [device.manufacturerName, device.productName].filter(Boolean).join(' · ') || 'USB 设备',
          vendorId: device.vendorId,
          productId: device.productId,
          serialNumber: device.serialNumber || '',
          meta: {}
        };
      }

      throw new Error(`不支持的通信方式: ${transport}`);
    },

    /** 列出已授权但未打开的设备（HID / 串口）。device / port 字段是浏览器句柄，可以直接拿去重连 */
    async listAuthorized() {
      const out = [];
      try {
        if (navigator.hid) {
          for (const d of await navigator.hid.getDevices()) {
            out.push({ transport: 'hid', id: hidDeviceId(d),
              name: humanName(d), vendorId: d.vendorId, productId: d.productId, opened: d.opened,
              collections: describeHidCollections(d.collections), device: d });
          }
        }
      } catch (_) {}
      try {
        if (navigator.serial) {
          for (const p of await navigator.serial.getPorts()) {
            out.push({ transport: 'serial', id: 'serial-' + JSON.stringify(p.getInfo?.() || {}),
              name: '串口设备（已授权）', port: p });
          }
        }
      } catch (_) {}
      return out;
    },

    /** 在浏览器已授权的设备里按连接 ID 找一台，不弹选择器；找不到返回 null */
    async pickAuthorized(id, transport) {
      try {
        if (transport === 'hid' && navigator.hid) {
          return (await navigator.hid.getDevices()).find(d => hidDeviceId(d) === id) || null;
        }
        if (transport === 'usb' && navigator.usb) {
          return (await navigator.usb.getDevices()).find(d => `usb-${d.vendorId}-${d.productId}` === id) || null;
        }
      } catch (_) {}
      return null;
    },

    repairMojibake,

    /** 读取 HID 报告的简易解析（boot protocol 辅助） */
    parseHid(data, usage) {
      const b = data;
      if (usage === 'mouse' && b.length >= 3) {
        return { buttons: b[0], dx: signed(b[1]), dy: signed(b[2]), wheel: b.length > 3 ? signed(b[3]) : 0 };
      }
      if (usage === 'keyboard' && b.length >= 8) {
        const keys = Array.from(b.slice(2)).filter(k => k > 0);
        return { modifiers: b[0], keys };
      }
      return { raw: Array.from(b), hex: bytesToHex(b) };
    }
  };

  function signed(v) { return v > 127 ? v - 256 : v; }
})(window);
