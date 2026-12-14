/* ==========================================================================
   本地状态层（PHP 后端版）
   · 首屏状态由 index.php 注入 window.__PAGESTEER__.initialState
   · 读取同步；写入异步回写 api.php，避免阻塞界面
   · 接口与旧版保持一致，便于上层代码无感迁移
   ========================================================================== */
(function (global) {
  'use strict';

  const boot = global.__PAGESTEER__ || {};
  const API = 'api.php';

  const DEFAULTS = {
    devices: [],
    customDrivers: [],
    templates: [],
    // 驱动库记住的设备画像：某台设备（VID:PID 或名称）用哪个驱动
    deviceProfiles: [],
    // 适配需求池：连过但驱动库没收录的设备
    requests: [],
    settings: {
      autoConnect: false,
      confirmMacro: true,
      keepLog: true,
      logLimit: 200,
      defaultTransport: 'hid'
    },
    commandCount: 0,
    updatedAt: null
  };

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function normalize(input) {
    const base = clone(DEFAULTS);
    if (!input || typeof input !== 'object') return base;
    if (Array.isArray(input.devices)) base.devices = input.devices;
    if (Array.isArray(input.customDrivers)) base.customDrivers = input.customDrivers;
    if (Array.isArray(input.templates)) base.templates = input.templates;
    if (Array.isArray(input.deviceProfiles)) base.deviceProfiles = input.deviceProfiles;
    if (Array.isArray(input.requests)) base.requests = input.requests;
    if (input.settings && typeof input.settings === 'object') {
      base.settings = { ...base.settings, ...input.settings };
    }
    base.commandCount = Math.max(0, Number(input.commandCount) || 0);
    base.updatedAt = input.updatedAt || null;
    return base;
  }

  let state = normalize(boot.initialState);
  let saveTimer = null;
  let saving = false;
  let pendingSave = false;
  let lastError = null;
  const statusListeners = new Set();

  /* 静态托管兜底：探测不到 PHP 服务端时（GitHub Pages 等纯静态部署），
     状态改存 localStorage，其余服务端动作给安全的本地桩，界面不报错 */
  const LS_KEY = 'pagesteer.state.v1';
  let serverMode = null;                    // null=探测中 · true=服务端 · false=纯静态
  const detectServer = request('state', null, 'GET')
    .then(() => { serverMode = true; notifyStatus(true, '已就绪'); })
    .catch(() => {
      serverMode = false;
      try {
        const raw = localStorage.getItem(LS_KEY);
        if (raw) state = normalize(JSON.parse(raw));
      } catch (_) { /* 损坏的缓存按默认值继续 */ }
      notifyStatus(true, '已就绪');
    });
  function saveLocal() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); }
    catch (e) { console.warn('[Store] localStorage 写入失败', e); }
  }

  function notifyStatus(ok, message) {
    const payload = { ok, message: message || '', mode: serverMode, at: Date.now() };
    statusListeners.forEach(fn => { try { fn(payload); } catch (_) {} });
  }

  async function request(action, payload, method) {
    if (serverMode === false) return staticStub(action, payload);
    const url = `${API}?action=${encodeURIComponent(action)}`;
    const usePost = method ? method === 'POST' : !!payload;
    const res = await fetch(url, {
      method: usePost ? 'POST' : 'GET',
      headers: usePost ? { 'Content-Type': 'application/json' } : {},
      body: usePost ? JSON.stringify(payload || {}) : undefined,
      credentials: 'same-origin'
    });
    let json;
    try { json = await res.json(); }
    catch (_) { throw new Error(`服务端返回非 JSON（HTTP ${res.status}）`); }
    if (!json || json.ok !== true) throw new Error(json && json.error ? json.error : `请求失败（HTTP ${res.status}）`);
    return json.data;
  }

  /** 纯静态模式下替代服务端的返回值：都返回调用方能够安全消化的形状 */
  function staticStub(action, payload) {
    if (action === 'state') return state;                                  // refresh() 用
    if (action === 'request') {                                            // addRequest：服务端会补 id，桩里同样补
      const req = (payload && payload.request) || null;
      return req && !req.id ? Object.assign({ id: 'tmp-' + Date.now() }, req) : req;
    }
    if (action === 'reset') return {};                                     // normalize({}) = 出厂默认
    return null;
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 350);
  }

  async function flush() {
    saveTimer = null;
    if (saving) { pendingSave = true; return; }
    saving = true;
    try {
      await detectServer;                      // 首次保存前等探测落定（毫秒级）
      if (serverMode === false) {              // 纯静态：落 localStorage
        saveLocal();
        lastError = null;
        notifyStatus(true, '已保存');
        return;
      }
      await request('state', state, 'POST');
      lastError = null;
      notifyStatus(true, '已保存');
    } catch (e) {
      lastError = e.message;
      notifyStatus(false, e.message);
      console.warn('[Store] 保存失败', e);
    } finally {
      saving = false;
      if (pendingSave) { pendingSave = false; scheduleSave(); }
    }
  }

  global.Store = {
    /* 存储模式：null=探测中 true=PHP 服务端 false=纯静态（localStorage） */
    mode() { return serverMode; },

    /* 读取 */
    get(key) { return state[key]; },
    all() { return state; },
    ready: true,
    lastError() { return lastError; },
    onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); },

    /* 写入 */
    set(key, value) { state[key] = value; scheduleSave(); },
    update(fn) { fn(state); scheduleSave(); },
    updateNow(fn) { fn(state); return flush(); },

    addDevice(dev) {
      const idx = state.devices.findIndex(d => d.id === dev.id);
      if (idx >= 0) state.devices[idx] = { ...state.devices[idx], ...dev };
      else state.devices.push(dev);
      scheduleSave();
    },
    removeDevice(id) {
      state.devices = state.devices.filter(d => d.id !== id);
      scheduleSave();
    },

    addDriver(driver) {
      const idx = state.customDrivers.findIndex(d => d.id === driver.id);
      if (idx >= 0) state.customDrivers[idx] = driver;
      else state.customDrivers.push(driver);
      return request('driver', { id: driver.id, code: driver.code, meta: driver.meta || {} })
        .then(() => notifyStatus(true, serverMode === false ? '驱动已保存（本地）' : '驱动已保存到服务端'))
        .catch(e => {
          lastError = e.message;
          notifyStatus(false, e.message);
          throw e;
        });
    },
    removeDriver(id) {
      state.customDrivers = state.customDrivers.filter(d => d.id !== id);
      return request('driverDelete', { id })
        .catch(e => { lastError = e.message; notifyStatus(false, e.message); throw e; });
    },

    saveTemplate(template) {
      state.templates = [template, ...state.templates.filter(t => t.id !== template.id)].slice(0, 20);
      return request('template', { template })
        .catch(e => { lastError = e.message; notifyStatus(false, e.message); });
    },

    saveSettings(settings) {
      state.settings = { ...state.settings, ...settings };
      return request('settings', { settings })
        .catch(e => { lastError = e.message; notifyStatus(false, e.message); throw e; });
    },

    bumpCommand() {
      state.commandCount = (Number(state.commandCount) || 0) + 1;
      scheduleSave();
      return state.commandCount;
    },

    /* 适配需求池：连过但还没专用驱动的设备 */
    addRequest(req) {
      const sameDevice = r => r
        && r.name === req.name
        && (r.transport || '') === (req.transport || '')
        && (Number(r.vendorId) || 0) === (Number(req.vendorId) || 0)
        && (Number(r.productId) || 0) === (Number(req.productId) || 0);
      const existing = state.requests.find(sameDevice);
      // 先在本地落一条临时记录，界面立即有反馈；服务端返回后按引用替换成正式记录
      const temp = {
        id: (existing && existing.id) || req.id || ('tmp-' + Date.now()),
        at: (existing && existing.at) || Date.now(),
        ...req
      };
      state.requests = [temp, ...state.requests.filter(r => r !== existing)];
      return request('request', { request: req })
        .then(saved => {
          if (saved && saved.id) {
            const i = state.requests.indexOf(temp);
            if (i >= 0) state.requests[i] = { ...saved };
            else state.requests.unshift({ ...saved });
            scheduleSave();
          }
          notifyStatus(true, '适配需求已记录');
          return saved || temp;
        })
        .catch(e => { lastError = e.message; notifyStatus(false, e.message); throw e; });
    },
    removeRequest(id) {
      state.requests = state.requests.filter(r => r && r.id !== id);
      return request('requestDelete', { id })
        .catch(e => { lastError = e.message; notifyStatus(false, e.message); throw e; });
    },

    /* 导入导出 */
    exportJSON() { return JSON.stringify(state, null, 2); },
    importJSON(json) {
      const parsed = JSON.parse(json);
      state = normalize(parsed);
      return flush();
    },

    /* 恢复默认（走服务端 reset） */
    async reset() {
      const fresh = await request('reset', {}, 'POST');
      state = normalize(fresh);
      notifyStatus(true, '已恢复默认');
      return state;
    },

    /* 从服务端拉取最新状态 */
    async refresh() {
      const fresh = await request('state', null, 'GET');
      state = normalize(fresh);
      return state;
    },

    /* 立即写入 */
    flush
  };

  global.addEventListener('beforeunload', () => {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    if (serverMode === false) { saveLocal(); return; }   // 纯静态：临走前落 localStorage
    try {
      const blob = new Blob([JSON.stringify(state)], { type: 'application/json' });
      if (navigator.sendBeacon) navigator.sendBeacon(`${API}?action=state`, blob);
    } catch (_) {}
  });
})(window);
