/* ==========================================================================
   驱动运行时
   · 统一驱动接口：meta + create(ctx)
   · 驱动声明命令 → UI 自动生成控制面板
   · 设备 ↔ 驱动 会话绑定、命令路由、动态加载 AI 生成的驱动
   ========================================================================== */
(function (global) {
  'use strict';

  const drivers = new Map();      // id -> definition
  const sessions = new Map();     // deviceId -> { device, driver, instance, connection }
  const listeners = new Map();    // event -> Set<fn>

  function on(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(fn);
    return () => listeners.get(evt).delete(fn);
  }
  function emit(evt, payload) {
    const s = listeners.get(evt);
    if (s) for (const fn of s) { try { fn(payload); } catch (e) { console.warn('[DriverHost] 监听器异常', e); } }
  }

  /* ---------------- 注册 ---------------- */
  function register(def) {
    if (!def || !def.meta || !def.meta.id) throw new Error('驱动定义缺少 meta.id');
    if (typeof def.create !== 'function') throw new Error(`驱动 ${def.meta.id} 缺少 create() 方法`);
    const meta = {
      icon: 'puzzle',
      category: 'custom',
      transport: 'hid',
      version: '1.0.0',
      commands: [],
      builtin: false,
      ...def.meta
    };
    // 内置驱动是平台自带的可信实现，不允许后加载的自定义驱动用同一个 ID 把它顶掉
    const existing = drivers.get(meta.id);
    if (existing && existing.meta.builtin && def.meta.builtin !== true) {
      throw new Error(`驱动 ID「${meta.id}」已被内置驱动占用，请换一个 ID`);
    }
    drivers.set(meta.id, { ...def, meta });
    emit('driversChanged', listDrivers());
    console.log(`[DriverHost] 注册驱动 ${meta.id} v${meta.version}`);
    return meta.id;
  }

  function unregister(id) {
    // 正在使用的会话先解绑
    for (const [deviceId, s] of sessions) if (s.driver.meta.id === id) unbind(deviceId);
    drivers.delete(id);
    emit('driversChanged', listDrivers());
  }

  function listDrivers() { return Array.from(drivers.values()).map(d => d.meta); }
  function getDriver(id) { return drivers.get(id); }

  /* ---------------- 会话：设备绑定驱动 ---------------- */
  async function bind(device, driverId, options = {}) {
    const def = drivers.get(driverId);
    if (!def) throw new Error(`未找到驱动: ${driverId}`);
    if (sessions.has(device.id)) await unbind(device.id);

    const connection = device.connection || device;
    const ctx = {
      device,
      connection,
      config: device.config || {},
      log(msg, type = 'info') { emit('log', { deviceId: device.id, msg, type }); },
      emit(event, data) { emit('driverEvent', { deviceId: device.id, event, data, driverId }); },
      async send(payload) { return connection.send(payload); },
      async read(payload) { return connection.read(payload); },
      async subscribe(payload) { return connection.subscribe(payload); }
    };

    let instance;
    try {
      instance = await def.create(ctx);
      if (!instance || typeof instance !== 'object') throw new Error('create() 未返回驱动实例');
      if (instance.init) await instance.init();
    } catch (e) {
      console.error('[DriverHost] 驱动初始化失败', e);
      throw new Error(`驱动初始化失败: ${e.message}`);
    }

    const session = { device, driver: def, instance, connection, ctx };
    // 驱动实例可以按这次连接的实际能力裁剪命令列表（例如某个接口被浏览器屏蔽时收起对应命令）
    const declared = def.meta.commands || [];
    const wanted = typeof instance.commands === 'function' ? instance.commands() : null;
    session.commands = Array.isArray(wanted) && wanted.length ? declared.filter(c => wanted.includes(c.id)) : declared;
    sessions.set(device.id, session);

    // 把设备数据事件转给驱动
    const offData = connection.on('data', (packet) => {
      if (instance.onData) {
        Promise.resolve(instance.onData(packet)).catch(e => emit('log', { deviceId: device.id, msg: 'onData 异常: ' + e.message, type: 'err' }));
      }
      emit('deviceData', { deviceId: device.id, packet });
    });
    const offClose = connection.on('close', () => {
      emit('log', { deviceId: device.id, msg: '设备已断开', type: 'warning' });
      emit('deviceClosed', { deviceId: device.id });
    });
    session._off = [offData, offClose];

    emit('sessionsChanged', listSessions());
    emit('log', { deviceId: device.id, msg: `已加载驱动 ${def.meta.name}`, type: 'ok' });
    return session;
  }

  async function unbind(deviceId) {
    const s = sessions.get(deviceId);
    if (!s) return;
    try { if (s.instance.destroy) await s.instance.destroy(); } catch (e) { console.warn('[DriverHost] destroy 异常', e); }
    (s._off || []).forEach(fn => { try { fn(); } catch (_) {} });
    sessions.delete(deviceId);
    emit('sessionsChanged', listSessions());
  }

  function listSessions() {
    return Array.from(sessions.entries()).map(([id, s]) => ({
      deviceId: id,
      deviceName: s.device.name,
      driverId: s.driver.meta.id,
      driverName: s.driver.meta.name,
      transport: s.connection.transport,
      commands: s.commands || []
    }));
  }
  function getSession(deviceId) { return sessions.get(deviceId); }

  /* ---------------- 命令执行 ---------------- */
  async function execute(deviceId, command, params = {}) {
    const s = sessions.get(deviceId);
    if (!s) throw new Error('设备未绑定驱动，请先绑定');
    // 用会话的命令列表：驱动实例可能按当前连接裁剪过
    const def = (s.commands || []).find(c => c.id === command);
    if (!def) throw new Error(`驱动 ${s.driver.meta.id} 不支持命令: ${command}`);
    if (!s.instance.handle) throw new Error('驱动未实现 handle()');

    const started = Date.now();
    const result = await s.instance.handle(command, params);
    const ms = Date.now() - started;
    const payload = { deviceId, command, params, result, ms };
    emit('command', payload);
    emit('log', { deviceId, msg: `${def.label || command} · ${ms}ms`, type: 'cmd' });
    return { ok: true, result, ms };
  }

  /* ---------------- 自定义驱动加载 ---------------- */
  const BLOCKED = /\b(eval\s*\(|new\s+Function|document\.cookie|localStorage\.clear|window\.location\s*=|fetch\s*\(\s*["']https?:)/i;

  function validateCode(code) {
    if (!code || !code.trim()) throw new Error('代码为空');
    if (code.length > 60000) throw new Error('代码超过 60000 字符限制');
    if (!/DriverHost\s*\.\s*register\s*\(/.test(code)) {
      throw new Error('未找到 DriverHost.register({...}) 调用，请确认 AI 输出的是完整驱动代码');
    }
    const hit = code.match(BLOCKED);
    if (hit) throw new Error(`代码包含受限调用: ${hit[0]}`);
    return true;
  }

  function loadCustom(code, source = 'paste') {
    validateCode(code);
    // 用受控作用域执行；AI 代码通过 DriverHost.register 自注册
    const fn = new Function('DriverHost', 'DeviceAPI', 'console', '"use strict";\n' + code);
    const before = new Set(drivers.keys());
    fn(global.DriverHost, global.DeviceAPI, console);
    const added = Array.from(drivers.keys()).filter(id => !before.has(id));
    if (!added.length) throw new Error('代码执行成功但没有注册任何驱动');
    added.forEach(id => {
      const def = drivers.get(id);
      def.meta.builtin = false;
      def.meta.source = source;
      Promise.resolve(global.Store?.addDriver({ id, code, meta: def.meta, addedAt: Date.now() }))
        .catch(e => console.warn('[DriverHost] 驱动保存到服务端失败', id, e.message));
    });
    emit('driversChanged', listDrivers());
    return added;
  }

  /* ---------------- 内置驱动接管旧的自定义驱动 ---------------- */

  /** 这个驱动 ID 是否已被某个内置驱动取代；是则返回内置驱动的 ID */
  function builtinReplacement(id) {
    if (!id) return null;
    for (const d of drivers.values()) {
      if (!d.meta.builtin) continue;
      if (d.meta.id === id) return d.meta.id;
      if (Array.isArray(d.meta.supersedes) && d.meta.supersedes.includes(id)) return d.meta.id;
    }
    return null;
  }

  /**
   * 重新加载服务端保存的自定义驱动。
   * 与内置驱动同 ID、或被内置驱动声明接管（meta.supersedes）的旧代码不再加载，
   * 设备记录和设备画像里的引用改指向内置驱动；旧代码本身留在存储里不动，删掉内置驱动即可恢复。
   * @returns {{ replaced: string[] }} 被内置驱动接管的旧驱动 ID
   */
  function restoreCustom() {
    const saved = global.Store?.get('customDrivers') || [];
    const remap = new Map();
    for (const item of saved) {
      const replacement = builtinReplacement(item && item.id);
      if (replacement) {
        remap.set(item.id, replacement);
        continue;
      }
      try { loadCustom(item.code, 'restored'); }
      catch (e) { console.warn('[DriverHost] 恢复自定义驱动失败', item.id, e.message); }
    }
    if (remap.size && global.Store) {
      global.Store.update(st => {
        for (const list of [st.devices, st.deviceProfiles]) {
          if (!Array.isArray(list)) continue;
          for (const rec of list) {
            if (rec && remap.has(rec.driverId)) rec.driverId = remap.get(rec.driverId);
          }
        }
      });
    }
    return { replaced: Array.from(remap.keys()) };
  }

  function removeCustom(id) {
    unregister(id);
    try { global.DriverMatcher?.forget?.(id); } catch (_) {}
    Promise.resolve(global.Store?.removeDriver(id))
      .catch(e => console.warn('[DriverHost] 删除服务端驱动失败', id, e.message));
  }

  global.DriverHost = {
    on, emit, register, unregister, listDrivers, getDriver,
    bind, unbind, listSessions, getSession, execute,
    loadCustom, validateCode, removeCustom, restoreCustom
  };
})(window);
