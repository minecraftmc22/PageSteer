/* ==========================================================================
   设备管理页
   · 我的设备：卡片列表，按在线状态 / 驱动绑定情况筛选，支持搜索
   · 专用驱动：内置的产品级驱动，带型号清单，对应设备可以一键连接
   · 接入方式：五种浏览器设备 API 的入口
   渲染和页面内的交互都在这里；连接 / 绑定 / 断开等动作通过 init(ctx) 注入的接口交回 app.js
   ========================================================================== */
(function (global) {
  'use strict';

  const $ = (sel, r = document) => r.querySelector(sel);
  const $$ = (sel, r = document) => Array.from(r.querySelectorAll(sel));

  let ctx = null;              // app.js 注入的接口
  let root = null;             // 设备页的 <section>
  const ui = { q: '', filter: 'all', busy: new Set() };
  const live = new Map();      // deviceId -> 驱动最近一次上报的状态
  const authorizedExtra = new Map();   // 已授权但没加进列表的设备：id -> 设备句柄信息
  let authorizedAt = 0;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const hex4 = (v) => v == null ? '' : '0x' + Number(v).toString(16).padStart(4, '0').toUpperCase();
  const hex2 = (v) => v == null ? '' : '0x' + Number(v).toString(16).padStart(2, '0').toUpperCase();

  /* ---------------- 能力芯片的中文名 ---------------- */
  const CAP = {
    move: ['光标移动', 'cursor'], click: ['鼠标点击', 'mouse'], scroll: ['滚轮', 'mouse'],
    key: ['键盘按键', 'keyboard'], text: ['文本输入', 'keyboard'], macro: ['组合宏', 'sparkle'],
    media: ['媒体控制', 'play'], rgb: ['灯光 / RGB', 'sparkle'], battery: ['电量状态', 'battery'],
    custom: ['自定义指令', 'code'], sidetone: ['侧音', 'mic'], chatmix: ['ChatMix', 'volume'],
    lighting: ['灯光', 'sparkle'], buttons: ['按键', 'mouse'], keyboard: ['键盘', 'keyboard'],
    vendor: ['厂商指令', 'terminal'], wheel: ['滚轮', 'mouse'], motion: ['位移', 'cursor']
  };
  const capLabel = (c) => (CAP[c] || [c])[0];
  const capIcon = (c) => (CAP[c] || [null, 'puzzle'])[1];

  /* ---------------- HID 用途页 / 用途的中文名 ---------------- */
  const PAGE_NAMES = {
    0x01: '通用桌面', 0x02: '仿真控制', 0x05: '游戏控制', 0x07: '键盘按键', 0x08: 'LED 指示',
    0x09: '按键', 0x0c: '消费者控制', 0x0f: '物理输入设备', 0x84: 'USB HID', 0x85: '电源设备'
  };
  const DESKTOP_USAGES = {
    1: '指针', 2: '鼠标', 4: '游戏杆', 5: '游戏手柄', 6: '键盘', 7: '小键盘', 0x80: '系统控制（电源 / 睡眠 / 唤醒）'
  };
  function usageName(page, usage) {
    if (page >= 0xff00) return `厂商自定义 ${hex4(page)} : ${hex4(usage)}`;
    if (page === 0x01) return DESKTOP_USAGES[usage] || `通用桌面 ${hex4(usage)}`;
    if (page === 0x0c) return '消费者控制（多媒体键）';
    return (PAGE_NAMES[page] || '用途页') + ` ${hex4(page)} : ${hex4(usage)}`;
  }

  function reportBytes(report) {
    return Math.round(((report && report.items) || []).reduce((n, it) => n + ((it.reportSize || 0) * (it.reportCount || 0)) / 8, 0));
  }

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${(v / 1024 / 1024).toFixed(2)} MB`;
  }

  function duration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return h ? `${h} 小时 ${m} 分` : m ? `${m} 分 ${sec} 秒` : `${sec} 秒`;
  }

  const devices = () => Store.get('devices') || [];
  const isOnline = (d) => { const rt = ctx.runtime.get(d.id); return !!(rt && rt.online); };
  const displayName = (d) => DeviceAPI.repairMojibake(d.name);

  /* ---------------- 驱动归类 ---------------- */

  /** 这台设备绑的驱动是什么来头：kind 决定标签样式，reason 是它被选中的依据 */
  function driverInfo(device) {
    const meta = device.driverId ? DriverHost.getDriver(device.driverId)?.meta || null : null;
    if (device.driverId && !meta) {
      return { meta: null, kind: 'none', label: '驱动已丢失', reason: '这个驱动已不在驱动库里，请重新选择' };
    }
    if (!meta) return { meta: null, kind: 'none', label: '未绑定驱动', reason: '连接后可以手动选一个' };

    const hit = DriverMatcher.resolve(device).candidates.find(c => c.id === meta.id);
    const reason = hit ? (hit.reasons[0] || '') : '';
    if (meta.builtin) {
      // 点名了型号并命中 → 产品级驱动；只按 HID 用途命中的内置驱动只是通用兜底
      if (hit && hit.dedicated && hit.product) return { meta, kind: 'product', label: '内置专用', reason };
      return { meta, kind: 'builtin', label: hit && !hit.generic && hit.product ? '内置' : '通用驱动', reason };
    }
    return hit && hit.dedicated
      ? { meta, kind: 'custom', label: '自定义专用', reason }
      : { meta, kind: 'custom', label: '自定义', reason };
  }

  const BADGE = { product: 'badge-accent', builtin: '', custom: 'badge-success', none: 'badge-danger' };
  const badgeClass = (kind) => BADGE[kind] || '';

  /* ---------------- 实时状态 → 一句话 ---------------- */
  function liveText(driverId, s) {
    if (!s) return '';
    if (driverId === 'steelseries-arctis7') {
      if (s.battery === 0) return '电量回读为 0：耳机可能已关机或不在范围内';
      const bits = [];
      if (s.battery != null) bits.push(`电量 ${s.battery}%`);
      if (s.chatmix && !s.chatmix.idle) bits.push(`ChatMix 游戏 ${s.chatmix.gamePercent}% / 聊天 ${s.chatmix.chatPercent}%`);
      return bits.join(' · ');
    }
    if (driverId === 'yd-y95') {
      const bits = [];
      if (s.light && s.light.effect) {
        bits.push(`灯效 ${s.light.effect}`);
        if (s.light.speed != null) bits.push(`速度 ${s.light.speed} · 亮度 ${s.light.brightness}${s.light.rainbow ? ' · 多彩' : ''}`);
      }
      if (s.online === false) bits.push('已休眠，按任意键唤醒');
      if (s.media && s.media.name) bits.push(`最近按键：${s.media.name}`);
      else if (s.vendor) bits.push(`厂商事件 ${s.vendor.hex.toUpperCase()}`);
      return bits.join(' · ');
    }
    if (driverId === 'razer-basilisk-v3-pro') {
      if (s.reachable === false) return '控制接口被浏览器屏蔽，只能读取厂商寄存器页';
      const bits = [];
      if (s.dpi) bits.push(`DPI ${s.dpi.x}`);
      if (s.pollRate && s.pollRate.hz) bits.push(`${s.pollRate.hz} Hz`);
      if (s.battery != null) bits.push(`电量 ${s.battery}%`);
      return bits.join(' · ');
    }
    if (driverId === 'aula-sc580pro') {
      const bits = [];
      if (s.battery != null) bits.push(`电量 ${s.battery}%`);
      if (s.online === false) bits.push('已休眠，动一下鼠标唤醒');
      if (s.rate) bits.push(s.rate);
      if (s.dpiStages) bits.push(`DPI ${s.dpiStages}`);
      return bits.join(' · ');
    }
    return '';
  }

  /* ---------------- 筛选 ---------------- */
  function matches(device, info) {
    if (ui.filter === 'online' && !isOnline(device)) return false;
    if (ui.filter === 'offline' && isOnline(device)) return false;
    if (ui.filter === 'unbound' && info.kind !== 'none') return false;
    const terms = ui.q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    const vid = device.meta && device.meta.vendorId, pid = device.meta && device.meta.productId;
    const hay = [
      device.name, displayName(device), device.id, device.transport,
      ctx.transportLabels[device.transport], info.meta && info.meta.name, info.meta && info.meta.id,
      info.label, vid, pid, hex4(vid), hex4(pid),
      vid != null ? Number(vid).toString(16) : '', pid != null ? Number(pid).toString(16) : ''
    ].map(v => (v == null ? '' : String(v))).join(' ').toLowerCase();
    return terms.every(t => hay.includes(t) || hay.includes(t.replace(/^0x/, '')));
  }

  const onlineFirst = (a, b) => Number(isOnline(b)) - Number(isOnline(a));

  /* ---------------- 卡片 ---------------- */
  function capsHTML(caps) {
    if (!caps.length) return '<span class="dev-cap muted">暂无能力声明</span>';
    return caps.slice(0, 4).map(c =>
      `<span class="dev-cap" title="驱动声明的能力">${icon(capIcon(c), 11)}${esc(capLabel(c))}</span>`).join('') +
      (caps.length > 4 ? `<span class="dev-cap">+${caps.length - 4}</span>` : '');
  }

  function cardHTML(d) {
    const online = isOnline(d);
    const info = driverInfo(d);
    const caps = (info.meta && info.meta.capabilities) || [];
    const id = esc(d.id);
    const name = displayName(d);
    const label = esc(ctx.transportLabels[d.transport] || d.transport);
    const busy = ui.busy.has(d.id);
    const nameTitle = name !== d.name ? `设备上报的名称是「${d.name}」，固件编码有问题，这里显示的是还原后的结果` : '查看设备详情';
    const actions = online
      ? `<button class="btn" data-dev-control="${id}">${icon('cursor', 14)}控制台</button>
         <button class="btn" data-dev-driver="${id}">${icon('puzzle', 14)}更换驱动</button>`
      : `<button class="btn btn-accent" data-dev-connect="${id}"${busy ? ' disabled' : ''}>${icon('link', 14)}${busy ? '连接中…' : '连接'}</button>
         <button class="btn" data-dev-driver="${id}">${icon('puzzle', 14)}更换驱动</button>`;
    return `<article class="card dev-card${online ? ' is-online' : ''} fade-in" data-dev-card="${id}">
      <div class="device-cover${online ? ' is-online' : ''}">
        ${DeviceArt.cover(d)}
        <div class="cover-top">
          <span class="cover-chip">${icon(ctx.transportIcons[d.transport] || 'devices', 12)}${label}</span>
          <span class="cover-state"><span class="dot ${online ? 'on' : 'off'}"></span>${online ? '在线' : '离线'}</span>
        </div>
        <button class="cover-edit" data-dev-preview="${id}" title="${d.preview && d.preview.src ? '更换预览图' : '设置预览图'}">${icon('upload', 13)}</button>
      </div>
      <div class="dev-body">
        <div class="dev-title">
          <button class="dev-name" data-dev-detail="${id}" title="${esc(nameTitle)}">${esc(name)}</button>
          <div class="dev-menu">
            <button class="btn btn-sm btn-subtle btn-icon" data-dev-more="${id}" title="更多操作" aria-label="更多操作">${icon('more', 16)}</button>
            <div class="dev-flyout" hidden>
              <button data-dev-detail="${id}">${icon('info', 14)}设备详情</button>
              <button data-dev-preview="${id}">${icon('upload', 14)}设置预览图</button>
              ${online
                ? `<button data-dev-disconnect="${id}">${icon('stop', 14)}断开连接</button>`
                : `<button class="danger" data-dev-remove="${id}">${icon('trash', 14)}移除记录</button>`}
            </div>
          </div>
        </div>
        <div class="dev-meta mono">${d.meta && d.meta.vendorId != null ? `${hex4(d.meta.vendorId)} : ${hex4(d.meta.productId)}` : '—'} · ${label}</div>
        <button class="dev-driver" data-dev-driver="${id}" title="更换驱动">
          <span class="dev-driver-icon">${icon(info.meta ? info.meta.icon : 'puzzle', 15)}</span>
          <span class="dev-driver-text">
            <span class="dev-driver-name">${info.meta ? esc(info.meta.name) : '选择一个驱动'}<span class="badge ${badgeClass(info.kind)}">${info.label}</span></span>
            <span class="dev-driver-reason">${esc(info.reason)}</span>
          </span>
        </button>
        <div class="dev-caps">${capsHTML(caps)}</div>
        <div class="dev-live" data-dev-live="${id}" hidden></div>
        <div class="dev-actions">${actions}</div>
      </div>
    </article>`;
  }

  function emptyHTML(hasDevices) {
    return `<div class="dev-empty">
      ${icon(hasDevices ? 'search' : 'devices', 34)}
      <h3>${hasDevices ? '没有符合条件的设备' : '还没有添加设备'}</h3>
      <p>${hasDevices ? '换个关键词，或者切回「全部」看看。' : '点「连接新设备」在浏览器选择器里选中设备即可接入；下方「专用驱动」里已适配的型号可以一键连接。'}</p>
      <div class="dev-empty-actions">
        ${hasDevices
          ? '<button class="btn" data-dev-action="clear">清除筛选</button>'
          : `<button class="btn btn-accent" data-dev-action="connect">${icon('plus', 14)}连接新设备</button>
             <button class="btn" data-dev-action="demo">${icon('play', 14)}看演示设备</button>`}
      </div>
    </div>`;
  }

  /* ---------------- 专用驱动目录 ---------------- */

  /** 驱动没写 models 清单时，用匹配规则里的厂商 × 产品 ID 拼出来 */
  function defaultModels(meta) {
    const r = DriverMatcher.ruleOf(meta);
    const vendors = r.vendorIds.length ? r.vendorIds : [null];
    const products = r.productIds.length ? r.productIds : [null];
    return vendors.flatMap(v => products.map(p => ({ vendorId: v, productId: p, label: '' })));
  }
  const modelsOf = (meta) => (Array.isArray(meta.models) && meta.models.length ? meta.models : defaultModels(meta));

  /** 描述只取第一句，卡片上放不下全文 */
  function shortDesc(text) {
    const first = String(text || '').split(/[。；]/)[0].trim();
    return first.length > 70 ? first.slice(0, 69) + '…' : first;
  }

  function renderCatalog(list) {
    const items = DriverHost.listDrivers()
      .filter(m => m.builtin && DriverMatcher.isProductRule(m))
      .map(meta => ({ meta, bound: list.filter(d => d.driverId === meta.id) }))
      .sort((a, b) => b.bound.length - a.bound.length || a.meta.name.localeCompare(b.meta.name));
    $('#devCatalogHint', root).textContent = items.length ? `${items.length} 个 · 连接对应型号时自动绑定` : '';
    $('#devCatalog', root).innerHTML = items.map(({ meta, bound }) => {
      const online = bound.find(isOnline);
      const caps = meta.capabilities || [];
      const action = bound.length
        ? `<button class="btn btn-sm${online ? '' : ' btn-accent'}" data-catalog-connect="${esc(meta.id)}">${icon(online ? 'cursor' : 'link', 13)}${online ? '打开控制台' : '连接'}</button>`
        : `<button class="btn btn-sm btn-accent" data-catalog-connect="${esc(meta.id)}">${icon('plus', 13)}连接设备</button>`;
      return `<div class="card dev-kit fade-in">
        <div class="dev-kit-art">${DeviceArt.svg({ driverId: meta.id, name: meta.name })}</div>
        <div class="dev-kit-main">
          <div class="dev-kit-name">${esc(meta.name)}<span class="badge badge-accent">内置专用</span></div>
          <div class="dev-kit-desc">${esc(shortDesc(meta.description))}</div>
          <div class="dev-kit-ids mono">${modelsOf(meta).map(m => `${hex4(m.vendorId)} : ${hex4(m.productId)}`).join(' · ')}</div>
          <div class="dev-caps">${caps.map(c => `<span class="dev-cap">${icon(capIcon(c), 11)}${esc(capLabel(c))}</span>`).join('')}<span class="dev-cap">${(meta.commands || []).length} 个命令</span></div>
        </div>
        <div class="dev-kit-side">
          <div class="dev-kit-bound">${bound.length
            ? bound.map(d => `<button class="dev-pill" data-dev-detail="${esc(d.id)}" title="查看设备详情"><span class="dot ${isOnline(d) ? 'on' : 'off'}"></span>${esc(displayName(d))}</button>`).join('')
            : '<span class="muted">还没有添加对应的设备</span>'}</div>
          <div class="dev-kit-actions">${action}<button class="btn btn-sm btn-subtle" data-driver-detail="${esc(meta.id)}">驱动详情</button></div>
        </div>
      </div>`;
    }).join('');
  }

  /* ---------------- 接入方式 ---------------- */
  const TRANSPORTS = [
    { id: 'hid', title: 'WebHID', desc: '鼠标 · 键盘 · 手柄 · 厂商自定义 HID 设备' },
    { id: 'ble', title: 'Web Bluetooth', desc: '蓝牙低功耗设备，读写 GATT 特征值' },
    { id: 'serial', title: 'Web Serial', desc: '串口 / USB CDC 设备，收发字节流' },
    { id: 'usb', title: 'WebUSB', desc: 'USB 设备的控制与批量传输' },
    { id: 'demo', title: '演示设备', desc: '无需硬件，模拟数据体验完整控制流程' }
  ];

  function renderTransports() {
    const cap = DeviceAPI.capabilities();
    $('#scanResults', root).innerHTML = `<div class="dev-transports">${TRANSPORTS.map(t => `
      <button class="dev-transport" data-connect-method="${t.id}"${cap[t.id] ? '' : ' disabled'} title="${cap[t.id] ? '' : '当前浏览器或访问方式不支持'}">
        <span class="dev-transport-icon">${icon(ctx.transportIcons[t.id] || 'devices', 20)}</span>
        <span class="dev-transport-title">${t.title}</span>
        <span class="dev-transport-desc">${t.desc}</span>
        <span class="badge ${cap[t.id] ? 'badge-success' : ''}">${cap[t.id] ? '可用' : '不可用'}</span>
      </button>`).join('')}</div>`;
    $('#scanHint', root).textContent = cap.secure ? '选择一种方式接入设备' : '需要通过 HTTPS 或 localhost 打开才能使用设备接口';
  }

  /* ---------------- 已授权但没添加的设备 ---------------- */
  async function refreshAuthorized() {
    authorizedAt = Date.now();
    let list = [];
    try { list = await DeviceAPI.listAuthorized(); } catch (_) { return; }
    const boundIds = new Set(devices().map(d => d.id));
    const extra = [];
    authorizedExtra.clear();
    for (const a of list) {
      // 串口适配器不支持传入已有端口，这里只列能免选择器重连的
      if (boundIds.has(a.id) || authorizedExtra.has(a.id) || !a.device) continue;
      authorizedExtra.set(a.id, a);
      extra.push(a);
    }
    $('#devAuthorized', root).innerHTML = extra.length ? `<div class="dev-found">
      ${icon('info', 15)}
      <span>浏览器里还有 ${extra.length} 台已授权、但没加进列表的设备：</span>
      ${extra.map(a => `<button class="dev-pill" data-dev-add="${esc(a.id)}" title="不弹选择器，直接连接">${icon(ctx.transportIcons[a.transport] || 'devices', 11)}${esc(a.name)}</button>`).join('')}
    </div>` : '';
  }

  /* ---------------- 渲染 ---------------- */
  function render() {
    if (!ctx || !root) return;
    const list = devices();
    const infos = new Map(list.map(d => [d.id, driverInfo(d)]));
    const counts = { all: list.length, online: 0, offline: 0, unbound: 0 };
    list.forEach(d => {
      if (isOnline(d)) counts.online++; else counts.offline++;
      if (infos.get(d.id).kind === 'none') counts.unbound++;
    });
    $$('[data-dev-filter]', root).forEach(btn => {
      btn.classList.toggle('active', btn.dataset.devFilter === ui.filter);
      const n = $('.dev-chip-count', btn);
      if (n) n.textContent = String(counts[btn.dataset.devFilter]);
    });

    const shown = list.filter(d => matches(d, infos.get(d.id))).sort(onlineFirst);
    $('#devGrid', root).innerHTML = shown.length ? shown.map(cardHTML).join('') : emptyHTML(list.length > 0);
    $('#devListHint', root).textContent = list.length
      ? (shown.length === list.length ? `${list.length} 台 · ${counts.online} 台在线` : `${shown.length} / ${list.length} 台`)
      : '';

    renderCatalog(list);
    renderTransports();
    closeFlyouts();
    tick();
    if (Date.now() - authorizedAt > 3000) refreshAuthorized();
  }

  /** 在线卡片的实时状态与流量：只改文字，不重绘卡片 */
  function tick() {
    if (!ctx || !ctx.isPageActive()) return;
    $$('[data-dev-live]', root).forEach(el => {
      const id = el.dataset.devLive;
      const rt = ctx.runtime.get(id);
      const conn = rt && rt.online && rt.connection;
      if (!conn) { el.hidden = true; return; }
      const parts = [];
      const text = liveText(rt.driverId, live.get(id));
      if (text) parts.push(text);
      if (conn.bytesIn || conn.bytesOut) parts.push(`收 ${fmtBytes(conn.bytesIn)} / 发 ${fmtBytes(conn.bytesOut)}`);
      el.hidden = !parts.length;
      el.textContent = parts.join(' · ');
    });
  }

  /* ---------------- 「⋯」菜单 ---------------- */
  function closeFlyouts() {
    $$('.dev-flyout', root).forEach(el => { el.hidden = true; });
    $$('.dev-card.is-menu-open', root).forEach(el => el.classList.remove('is-menu-open'));
  }

  /* ---------------- 动作 ---------------- */

  /** 重新连接：浏览器还记着授权就直接复用，不再弹选择器 */
  async function reconnect(saved) {
    if (ui.busy.has(saved.id)) return;
    ui.busy.add(saved.id);
    render();
    try {
      const options = { ...(saved.config || {}) };
      const handle = await DeviceAPI.pickAuthorized(saved.id, saved.transport);
      if (handle) options.device = handle;
      await ctx.establishConnection(saved.transport, options);
    } finally {
      ui.busy.delete(saved.id);
      render();
    }
  }

  /** 目录里的「连接」：已经添加过就连那台，否则打开按型号筛选过的选择器 */
  function catalogConnect(driverId) {
    const meta = DriverHost.getDriver(driverId)?.meta;
    if (!meta) return;
    const bound = devices().filter(d => d.driverId === driverId);
    const online = bound.find(isOnline);
    if (online) { ctx.openControl(online.id); return; }
    if (bound.length) { reconnect(bound[0]); return; }

    const transport = meta.transport || 'hid';
    // 驱动可以用 connectFilters 精确指定选择器过滤器（复合接收器常用 usagePage 锁定厂商集合）
    const filters = Array.isArray(meta.connectFilters) && meta.connectFilters.length
      ? meta.connectFilters
      : modelsOf(meta)
        .filter(m => m.vendorId != null && m.productId != null)
        .map(m => ({ vendorId: m.vendorId, productId: m.productId }));
    ctx.openConnectDialog(transport, transport === 'hid' && filters.length ? {
      transport,
      filters,
      title: `连接 ${meta.name}`,
      hint: `选择器只会列出 ${meta.name} 的接口。复合设备可能列出同名的多项，选其中一项即可，具体能用哪些通道以连接后的提示为准。`
    } : null);
  }

  async function addAuthorized(id) {
    const a = authorizedExtra.get(id);
    if (!a) return;
    await ctx.establishConnection(a.transport, { device: a.device });
  }

  /* ---------------- 设备详情 ---------------- */
  function collectionsHTML(d, rt) {
    const cols = (rt && rt.online && rt.connection && rt.connection.raw && rt.connection.raw.collections) || (d.meta && d.meta.collections) || [];
    if (!cols.length) return '<div class="muted" style="font-size:12px">没有 HID 集合信息（可能不是 HID 设备）</div>';
    return `<div class="dev-cols">${cols.map(c => {
      const page = Number(c.usagePage), usage = Number(c.usage);
      const reports = [];
      const push = (list, kind) => (list || []).forEach(r => reports.push(
        `${kind} ${hex2(r.reportId)}${reportBytes(r) ? ` · ${reportBytes(r)} B` : ''}`));
      push(c.inputReports, 'IN'); push(c.outputReports, 'OUT'); push(c.featureReports, 'FEAT');
      return `<div class="dev-col">
        <span class="mono dev-col-id">${hex4(page)} : ${hex4(usage)}</span>
        <span>${esc(usageName(page, usage))}</span>
        ${reports.length ? `<span class="mono dev-col-reports">${reports.join(' · ')}</span>` : ''}
      </div>`;
    }).join('')}</div>`;
  }

  async function showDetail(id) {
    const d = devices().find(x => x.id === id);
    if (!d) return;
    const rt = ctx.runtime.get(id);
    const online = isOnline(d);
    const info = driverInfo(d);
    const m = info.meta;
    const conn = online ? rt.connection : null;
    const name = displayName(d);
    const kv = (rows) => `<div class="dev-kv">${rows.map(([k, v]) =>
      `<div class="dev-kv-row"><span class="dev-kv-key">${esc(k)}</span><span class="dev-kv-val">${v}</span></div>`).join('')}</div>`;
    const title = (t, ic) => `<div class="dev-sec-title">${icon(ic, 14)}${t}</div>`;
    const muted = (t) => `<span class="muted">${t}</span>`;
    const session = online ? DriverHost.getSession(id) : null;

    const html = `
      ${title('设备', 'devices')}
      ${kv([
        ['设备名称', esc(name) + (name !== d.name ? muted('（设备上报的名称是 ' + esc(d.name) + '，已自动还原）') : '')],
        ['设备标识', d.meta && d.meta.vendorId != null
          ? `<span class="mono">${hex4(d.meta.vendorId)} : ${hex4(d.meta.productId)}</span>` + muted(`（十进制 ${d.meta.vendorId} / ${d.meta.productId}）`)
          : '该通信方式不提供 VID/PID'],
        ['序列号', d.meta && d.meta.serialNumber ? `<span class="mono">${esc(d.meta.serialNumber)}</span>` : muted('无')],
        ['通信方式', esc(ctx.transportLabels[d.transport] || d.transport)],
        ['绑定时间', d.boundAt ? new Date(d.boundAt).toLocaleString('zh-CN', { hour12: false }) : '—']
      ])}
      ${title('驱动', 'puzzle')}
      ${m ? kv([
        ['驱动', esc(m.name) + ` <span class="badge ${badgeClass(info.kind)}">${info.label}</span>`],
        ['驱动 ID', `<span class="mono">${esc(m.id)}</span>` + muted(` v${esc(m.version)}`)],
        ['选中依据', esc(info.reason || '手动选择')],
        ['能力', capsHTML(m.capabilities || [])],
        ['命令', `${(m.commands || []).length} 个` + (session && session.commands ? muted(`，当前连接可用 ${session.commands.length} 个`) : '')]
      ]) : `<div class="infobar infobar-warning">${icon('warning', 15)}<span>${esc(info.reason)}</span></div>`}
      ${online && conn ? `${title('本次连接', 'link')}
      ${kv([
        ['已连接时长', rt.connectedAt ? duration(Date.now() - rt.connectedAt) : '—'],
        ['数据流量', `收 ${fmtBytes(conn.bytesIn)} / 发 ${fmtBytes(conn.bytesOut)}`],
        ['驱动状态', liveText(d.driverId, live.get(id)) ? esc(liveText(d.driverId, live.get(id))) : muted('还没有上报')]
      ])}` : ''}
      ${title('HID 集合', 'terminal')}
      ${collectionsHTML(d, rt)}
      ${online ? '' : `<div class="infobar infobar-info" style="margin-top:12px">${icon('info', 15)}<span>连接后这里会列出每个集合的报告 ID 与长度。</span></div>`}`;

    const buttons = [{ label: '关闭', value: null }];
    if (!online) buttons.push({ label: '设置预览图', value: '__preview__' });
    else buttons.push({ label: '断开连接', value: '__disconnect__' });
    buttons.push({ label: '更换驱动', value: '__driver__' });
    buttons.push({ label: online ? '打开控制台' : '连接设备', kind: 'btn-accent', value: online ? '__control__' : '__connect__' });

    const res = await Dialog.custom({ type: 'info', title: `设备详情 · ${name}`, html, wide: true, buttons });
    if (res === '__preview__') ctx.editDevicePreview(id);
    else if (res === '__driver__') ctx.changeDriver(id);
    else if (res === '__control__') ctx.openControl(id);
    else if (res === '__connect__') reconnect(d);
    else if (res === '__disconnect__') ctx.disconnectDevice(id);
  }

  /* ---------------- 事件 ---------------- */
  function onClick(e) {
    const more = e.target.closest('[data-dev-more]');
    if (more) {
      const fly = more.nextElementSibling;
      const wasOpen = fly && !fly.hidden;
      closeFlyouts();
      if (fly && !wasOpen) {
        fly.hidden = false;
        const card = more.closest('.dev-card');
        if (card) card.classList.add('is-menu-open');
      }
      return;
    }
    if (!e.target.closest('.dev-flyout')) closeFlyouts();

    const filter = e.target.closest('[data-dev-filter]');
    if (filter) { ui.filter = filter.dataset.devFilter || 'all'; render(); return; }

    const t = e.target.closest('[data-dev-detail],[data-dev-connect],[data-dev-control],[data-dev-driver],[data-dev-disconnect],[data-dev-remove],[data-dev-preview],[data-catalog-connect],[data-connect-method],[data-dev-add],[data-dev-action]');
    if (!t) return;
    const run = (fn) => Promise.resolve().then(fn).catch(err => { console.error('[DevicesPage]', err); ctx.toast(err && err.message ? err.message : String(err), 'error'); });
    const ds = t.dataset;

    if (ds.connectMethod) return run(() => ctx.openConnectDialog(ds.connectMethod));
    if (ds.devAction) {
      return run(() => {
        if (ds.devAction === 'clear') { ui.q = ''; ui.filter = 'all'; $('#devSearch', root).value = ''; render(); }
        else if (ds.devAction === 'demo') ctx.establishConnection('demo', {});
        else ctx.openConnectDialog(Store.get('settings').defaultTransport || 'hid');
      });
    }
    if (ds.catalogConnect) return run(() => catalogConnect(ds.catalogConnect));
    if (ds.devAdd) return run(() => addAuthorized(ds.devAdd));
    if (ds.devDetail) return run(() => showDetail(ds.devDetail));
    if (ds.devControl) return run(() => ctx.openControl(ds.devControl));
    if (ds.devPreview) return run(() => ctx.editDevicePreview(ds.devPreview));
    if (ds.devDriver) return run(() => ctx.changeDriver(ds.devDriver));
    if (ds.devDisconnect) return run(() => ctx.disconnectDevice(ds.devDisconnect));
    if (ds.devRemove) return run(() => ctx.removeDevice(ds.devRemove));
    if (ds.devConnect) {
      const saved = devices().find(d => d.id === ds.devConnect);
      if (saved) return run(() => reconnect(saved));
    }
  }

  function init(api) {
    ctx = api;
    root = document.querySelector('.page[data-page="devices"]');
    if (!root) return;
    root.addEventListener('click', onClick);
    const search = $('#devSearch', root);
    if (search) {
      search.addEventListener('input', () => { ui.q = search.value.trim(); render(); });
      search.addEventListener('keydown', (e) => { if (e.key === 'Escape') { search.value = ''; ui.q = ''; render(); } });
    }
    document.addEventListener('click', (e) => { if (!e.target.closest('.dev-menu')) closeFlyouts(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFlyouts(); });

    DriverHost.on('driverEvent', ({ deviceId, event, data }) => { if (event === 'state') live.set(deviceId, data); });
    setInterval(tick, 1000);
    render();
  }

  global.DevicesPage = { init, render };
})(window);
