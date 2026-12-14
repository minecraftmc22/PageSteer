/* ==========================================================================
   PageSteer 主应用：导航 / 设备连接 / 驱动绑定 / 控制台 / 模板工坊 / 设置
   ========================================================================== */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const runtime = new Map();          // deviceId -> 运行时设备（含 connection）
  let currentPage = 'dashboard';
  let selectedDeviceId = null;
  let cmdCount = 0;
  const logs = [];
  const deviceState = new Map();      // deviceId -> 驱动最近一次上报的状态（控制台卡片用）

  /* ---------------- 通用 UI 帮助 ---------------- */
  function toast(message, type = 'info', ms = 3200) {
    const host = $('#toastHost');
    const icons = { success: 'success', warning: 'warning', error: 'error', info: 'info' };
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="toast-icon">${icon(icons[type] || 'info', 17)}</span><span></span>`;
    el.lastElementChild.textContent = message;
    host.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.remove(), 320);
    }, ms);
  }

  function nowTime() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
  }

  function downloadFile(text, name, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c]);
  }

  /* ---------------- 导航 ---------------- */
  const PAGE_TITLES = {
    dashboard: '概览', devices: '设备管理', inventory: '设备库', control: '实时控制台',
    tester: '测试台', drivers: '驱动库', templates: '模板工坊', settings: '设置'
  };

  function goto(page) {
    if (!PAGE_TITLES[page]) return;
    currentPage = page;
    $$('.page').forEach(el => { el.hidden = el.dataset.page !== page; });
    $$('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.page === page));
    $('#titleContext').textContent = PAGE_TITLES[page];
    if (page === 'devices') renderDevices();
    if (page === 'inventory') renderInventory();
    if (page === 'drivers') renderDrivers();
    if (page === 'control') renderControl();
    if (page === 'tester') renderTester();
    if (page === 'dashboard') renderDashboard();
    $('.main').scrollTop = 0;
    const active = $(`.page[data-page="${page}"]`);
    if (active) active.scrollTop = 0;
  }

  function initNav() {
    $$('.nav-item').forEach(item => item.addEventListener('click', () => goto(item.dataset.page)));
    $$('[data-goto]').forEach(el => el.addEventListener('click', () => goto(el.dataset.goto)));
  }

  /* ---------------- 能力检测 ---------------- */
  function capabilitySummary() {
    const cap = DeviceAPI.capabilities();
    const rows = [
      ['安全上下文', cap.secure, 'HTTPS 或 localhost 才可使用设备 API'],
      ['WebHID', cap.hid, '连接鼠标 / 键盘 / HID 设备'],
      ['Web Bluetooth', cap.bluetooth, '连接 BLE 设备'],
      ['Web Serial', cap.serial, '连接串口设备'],
      ['WebUSB', cap.usb, '连接 USB 设备'],
      ['演示设备', cap.demo, '无需硬件，体验完整控制流程']
    ];
    return { cap, rows };
  }

  function renderCapability() {
    const { cap, rows } = capabilitySummary();
    const okCount = rows.filter(r => r[1]).length;
    const el = $('#statBridge');
    el.textContent = `${okCount}/${rows.length}`;
    el.style.color = okCount >= 4 ? 'var(--c-success)' : okCount >= 2 ? 'var(--c-warning)' : 'var(--c-danger)';
    $('#statBridgeFoot').textContent = cap.secure ? '浏览器设备接口已就绪' : '需通过 HTTPS 或 localhost 打开';
  }

  async function showCapabilityDialog() {
    const { rows, cap } = capabilitySummary();
    const list = rows.map(([name, ok, desc]) =>
      `<div style="display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--c-divider)">
        <span style="color:${ok ? 'var(--c-success)' : 'var(--c-text-muted)'}">${icon(ok ? 'success' : 'error', 16)}</span>
        <div style="flex:1"><div style="font-size:12.5px">${name}</div><div style="font-size:11px;color:var(--c-text-muted)">${desc}</div></div>
        <span class="badge ${ok ? 'badge-success' : ''}">${ok ? '可用' : '不可用'}</span>
      </div>`).join('');
    const tip = cap.secure ? '' :
      '<div class="infobar infobar-warning" style="margin-top:12px">' + icon('warning',16) +
      '<span>当前不是安全上下文。请用本地静态服务器打开（例如 <span class="mono">python -m http.server 8080</span>），或通过 HTTPS 部署。</span></div>';
    await Dialog.alert(list + tip, '浏览器设备能力', 'info');
  }

  /* ---------------- 设备连接 ---------------- */
  function transportFieldsHTML(transport, extra = null) {
    switch (transport) {
      case 'hid': {
        // 从「专用驱动」目录进来时预填型号清单，选择器里就只会列出对应的设备
        const filters = extra && Array.isArray(extra.filters) ? extra.filters : [];
        const toHex = (v) => Number(v).toString(16).padStart(4, '0');
        const vendor = filters.length && filters[0].vendorId != null ? toHex(filters[0].vendorId) : '';
        const products = [...new Set(filters.map(f => f.productId))].map(toHex).join(', ');
        const usagePage = extra && extra.usagePage != null ? toHex(extra.usagePage)
          : (filters.length && filters[0].usagePage != null ? toHex(filters[0].usagePage) : '');
        const hint = extra && extra.hint
          ? `<div class="infobar infobar-info" style="margin-top:12px">${icon('info', 16)}<span>${escapeHtml(extra.hint)}</span></div>`
          : '';
        return `<div class="form-row" style="margin-top:12px">
          <div class="field"><label class="field-label">Vendor ID（可选，十六进制）</label><input class="input mono" id="fVendor" placeholder="例：046d" value="${vendor}"></div>
          <div class="field"><label class="field-label">Product ID（可选，十六进制，多个用逗号分隔）</label><input class="input mono" id="fProduct" placeholder="例：c52b" value="${products}"></div>
        </div>
        <div class="field" style="margin-top:10px"><label class="field-label">Usage Page（可选，十六进制，复合设备用它锁定厂商集合）</label><input class="input mono" id="fUsage" placeholder="例：ff00" value="${usagePage}"></div>${hint}`;
      }
      case 'ble':
        return `<div class="field" style="margin-top:12px"><label class="field-label">Service UUID（可选，逗号分隔）</label>
          <input class="input mono" id="fServices" placeholder="例：0000180f-0000-1000-8000-00805f9b34fb"></div>
          <div class="field" style="margin-top:10px"><label class="field-label">设备名称前缀（可选）</label><input class="input" id="fName" placeholder="例：MyDevice"></div>`;
      case 'serial':
        return `<div class="field" style="margin-top:12px"><label class="field-label">波特率</label>
          <select class="select" id="fBaud"><option>9600</option><option>115200</option><option>57600</option><option>38400</option><option>19200</option><option>4800</option></select></div>`;
      case 'usb':
        return `<div class="form-row" style="margin-top:12px">
          <div class="field"><label class="field-label">Vendor ID（可选，十六进制）</label><input class="input mono" id="fVendor" placeholder="例：1234"></div>
          <div class="field"><label class="field-label">Product ID（可选，十六进制）</label><input class="input mono" id="fProduct" placeholder="留空列出全部"></div>
        </div>`;
      case 'demo':
        return `<div class="infobar infobar-info" style="margin-top:12px">${icon('info',16)}<span>演示设备不需要物理硬件，连接后会自动产生模拟数据，可直接体验驱动命令与实时回传。</span></div>`;
      default: return '';
    }
  }

  /** extra：{ transport, filters, title, hint } —— 从「专用驱动」目录进来时带着型号清单 */
  function openConnectDialog(preset = null, extra = null) {
    const cap = DeviceAPI.capabilities();
    const available = ['hid','ble','serial','usb','demo'].filter(t => cap[t]);
    if (!available.length) {
      Dialog.alert('当前浏览器不支持设备 API，或页面未运行在 HTTPS / localhost 下。', '无法连接设备', 'warning');
      return;
    }
    const labels = { hid:'WebHID · 鼠标 / 键盘 / HID 设备', ble:'Web Bluetooth · BLE 设备', serial:'Web Serial · 串口设备', usb:'WebUSB · USB 设备', demo:'演示设备 · 无需硬件体验完整流程' };
    const initial = available.includes(preset) ? preset : available[0];
    const html = `
      <div class="field" style="margin-top:12px"><label class="field-label">连接方式</label>
        <select class="select" id="dlgTransport">
          ${available.map(t => `<option value="${t}" ${t === initial ? 'selected' : ''}>${labels[t]}</option>`).join('')}
        </select>
      </div>
      <div id="dlgExtra">${transportFieldsHTML(initial, extra && extra.transport === initial ? extra : null)}</div>
      <div class="field-hint" style="margin-top:12px">点击「连接设备」后，浏览器会弹出系统选择器。请在其中勾选你的设备并确认。</div>`;

    Dialog.custom({
      type: 'question', title: (extra && extra.title) || '连接新设备', html,
      buttons: [{ label: '取消', value: null }, { label: '连接设备', kind: 'btn-accent', value: '__connect__' }]
    }).then(async (value) => {
      if (value !== '__connect__') return;
      const transport = $('#dlgTransport')?.value || initial;
      const options = {};
      const hex = (s) => s ? Number.parseInt(String(s).trim(), 16) || undefined : undefined;
      if (transport === 'hid') {
        // WebHID 的筛选支持 usagePage：复合接收器靠它锁定厂商集合，避免选到键鼠接口
        const vendorId = hex($('#fVendor')?.value);
        const productIds = String($('#fProduct')?.value || '')
          .split(/[,，\s]+/).map(s => hex(s)).filter(v => v !== undefined);
        const usagePage = hex($('#fUsage')?.value);
        if (vendorId !== undefined || usagePage !== undefined) {
          const products = productIds.length ? productIds : [undefined];
          options.filters = products.map((productId) => {
            const f = {};
            if (vendorId !== undefined) f.vendorId = vendorId;
            if (productId !== undefined) f.productId = productId;
            if (usagePage !== undefined) f.usagePage = usagePage;
            return f;
          });
        }
      } else if (transport === 'usb') {
        const vendorId = hex($('#fVendor')?.value);
        const productIds = String($('#fProduct')?.value || '')
          .split(/[,，\s]+/).map(s => hex(s)).filter(v => v !== undefined);
        options.vendorId = vendorId;
        options.productId = productIds[0];
      }
      if (transport === 'ble') {
        options.services = String($('#fServices')?.value || '').split(',').map(s => s.trim()).filter(Boolean);
        options.namePrefix = $('#fName')?.value?.trim();
        if (options.namePrefix) options.name = undefined;
      }
      if (transport === 'serial') options.baudRate = Number($('#fBaud')?.value || 9600);
      await establishConnection(transport, options);
    });

    // 切换传输层时刷新参数区
    const sel = $('#dlgTransport');
    if (sel) sel.addEventListener('change', () => { $('#dlgExtra').innerHTML = transportFieldsHTML(sel.value); });
  }

  async function establishConnection(transport, options = {}) {
    // options.device 是浏览器已授权的设备句柄：直接复用，不弹选择器
    const silent = !!options.device;
    if (transport !== 'demo' && !silent) toast('请在浏览器弹出的选择器中选择设备…', 'info');
    let conn;
    try {
      conn = await DeviceAPI.connect(transport, options);
    } catch (e) {
      console.error(e);
      // 复用已授权设备失败（多半是设备没插或被别的程序占用）：退回系统选择器让用户重选
      if (!silent) {
        await Dialog.alert(`连接失败：${e.message}`, '连接错误', 'danger');
        return;
      }
      toast('已授权的设备没有响应，请在弹出的选择器里重新选择', 'warning');
      const { device: omitted, ...rest } = options;
      try { conn = await DeviceAPI.connect(transport, rest); }
      catch (e2) { await Dialog.alert(`连接失败：${e2.message}`, '连接错误', 'danger'); return; }
    }
    if (!conn) { toast('已取消设备选择', 'info'); return; }

    // 设备句柄存不成 JSON，落盘的配置里去掉它
    const { device: handle, ...config } = options;
    const device = {
      id: conn.id,
      name: conn.name,
      transport,
      connection: conn,
      meta: conn.meta,
      config,
      driverId: null,
      connectedAt: Date.now()
    };
    runtime.set(device.id, device);
    conn.on('close', () => {
      device.online = false;
      renderDevices(); renderControl(); renderDashboard();
    });
    device.online = true;

    /* ---------- 自动查询驱动库 ---------- */
    const match = DriverMatcher.resolve(device);
    let bound = false;

    // ① 这台设备以前连过：沿用保存的驱动
    const saved = Store.get('devices').find(d => d.id === device.id);
    if (saved && saved.driverId && DriverHost.getDriver(saved.driverId)) {
      bound = await bindWithNotice(device, saved.driverId,
        `已沿用上次的驱动：${DriverHost.getDriver(saved.driverId).meta.name}`);
    }

    // ② 驱动库记住过这类设备（同 VID:PID）
    if (!bound) {
      const profile = DriverMatcher.getProfile(match.info);
      if (profile && DriverHost.getDriver(profile.driverId)) {
        bound = await bindWithNotice(device, profile.driverId,
          `驱动库记得这台设备，已自动绑定 ${DriverHost.getDriver(profile.driverId).meta.name}`);
      }
    }

    // ③ 驱动库里有针对这台设备的专用驱动
    if (!bound && match.exact) {
      const top = match.dedicated[0];
      bound = await bindWithNotice(device, top.id,
        `驱动库自动匹配：${top.name} · ${top.reasons[0] || '规则命中'}`);
    }

    // ③.5 演示设备：直接用内置演示驱动，不弹选择框
    if (!bound && transport === 'demo' && DriverHost.getDriver('demo-controller')) {
      bound = await bindWithNotice(device, 'demo-controller', '已载入演示驱动，可直接在控制台体验');
    }

    // ④ 没匹配上：给出选项（通用驱动 / 生成专用驱动）
    let wentToTemplates = false;
    if (!bound) {
      wentToTemplates = await offerDriverSetup(device, match);
      if (!device.driverId && !wentToTemplates) toast(`已连接 ${device.name}，尚未绑定驱动`, 'info');
    }

    // ⑤ 仍然没有专用驱动：自动记进设备库的需求池，方便以后补
    if (!device.driverId) {
      const st = inventoryStatus({
        name: device.name, transport,
        vendorId: match.info.vendorId, productId: match.info.productId
      });
      // 绑了内置的产品级驱动也算已适配，不用再登记
      if (!st.driver || (st.driver.meta.builtin && !DriverMatcher.isProductRule(st.driver))) {
        Store.addRequest({
          name: device.name,
          transport,
          vendorId: match.info.vendorId,
          productId: match.info.productId,
          note: '连接时自动登记：驱动库未收录这台设备的专用驱动',
          source: 'auto'
        }).then(() => { updateRequestBadge(); }).catch(() => {});
      }
    }

    persistDevice(device);
    renderDevices(); renderControl(); renderDashboard(); renderStatus();
    // 演示设备直接进控制台，省掉一次点击
    if (transport === 'demo') { selectedDeviceId = device.id; goto('control'); return; }
    // 用户选择去生成专用驱动时，offerDriverSetup 已经把页面切到模板工坊，这里不要再拉回去
    if (!wentToTemplates) goto('devices');
  }

  /** 绑定驱动并记住这台设备用哪个驱动 */
  async function bindWithNotice(device, driverId, note) {
    try {
      await DriverHost.bind(device, driverId);
      device.driverId = driverId;
      DriverMatcher.remember(DriverMatcher.describe(device), driverId);
      if (note) toast(note, 'success', 4200);
      return true;
    } catch (e) {
      await Dialog.alert(`绑定「${(DriverHost.getDriver(driverId) || { meta: {} }).meta.name || driverId}」失败：${e.message}`,
        '驱动错误', 'danger');
      return false;
    }
  }

  /** 驱动库没有专用驱动时的选择框 */
  async function offerDriverSetup(device, match) {
    const info = match.info;
    const generic = match.candidates.find(c => c.generic) || null;
    const kv = [
      ['设备', info.name || '未命名设备'],
      ['通信方式', TRANSPORT_LABELS[info.transport] || info.transport],
      ['设备标识', info.vendorId !== null ? `${DriverMatcher.hex(info.vendorId)}:${DriverMatcher.hex(info.productId)}` : '该通信方式不提供 VID/PID'],
      ['HID 用途', info.usages.length ? info.usages.join(' / ') : '—'],
      ['驱动库', match.exact ? `命中专用驱动：${match.dedicated[0].name}` : '未收录这台设备的专用驱动']
    ];
    const html = `
      <div style="display:flex;flex-direction:column;gap:6px;margin-top:12px;font-size:12.5px">
        ${kv.map(([k, v]) => `<div style="display:flex;gap:10px">
          <span class="sub" style="min-width:78px">${escapeHtml(k)}</span>
          <span style="flex:1;min-width:0;word-break:break-all">${escapeHtml(String(v))}</span>
        </div>`).join('')}
      </div>
      ${generic ? `<div class="infobar infobar-info" style="margin-top:12px;font-size:12px">
        <svg width="16" height="16"><use href="#i-info"/></svg>
        <span>可先用通用驱动 <strong>${escapeHtml(generic.name)}</strong> 跑起来，但它不认识这台设备的厂商指令。</span>
      </div>` : ''}`;

    const buttons = [{ label: '稍后选择', value: null }];
    if (generic) buttons.push({ label: `使用通用驱动`, value: '__generic__' });
    buttons.push({ label: '生成专用驱动', kind: 'btn-accent', value: '__generate__' });

    const chosen = await Dialog.custom({
      type: 'question',
      title: match.exact ? '驱动库匹配结果' : '驱动库里没有这台设备',
      message: match.exact
        ? `找到了 ${match.dedicated.length} 个可用的专用驱动。`
        : '驱动库里没有收录这台设备的专用驱动。可以让 AI 现场生成一个，生成的驱动会带适配规则，下次连接这台设备就能自动匹配。',
      html,
      buttons,
      wide: true
    });

    if (chosen === '__generic__' && generic) {
      await bindWithNotice(device, generic.id, `已绑定通用驱动：${generic.name}`);
      return false;
    }
    if (chosen === '__generate__') {
      prefillTemplateFromDevice(device, info);
      return true;
    }
    return false;
  }

  /** 根据设备特征推断设备类别 */
  function inferCategory(info) {
    const u = info.usages || [];
    if (u.includes('mouse') || u.includes('keyboard') || u.includes('keypad')) return 'input';
    if (u.includes('gamepad') || u.includes('joystick') || u.includes('multi-axis')) return 'game';
    if (u.includes('consumer')) return 'media';
    return 'custom';
  }

  /** 根据设备特征推断需要的能力 */
  function inferCapabilities(info) {
    const u = info.usages || [];
    const caps = new Set();
    if (u.includes('mouse')) ['move', 'click', 'scroll', 'battery'].forEach(c => caps.add(c));
    if (u.includes('keyboard') || u.includes('keypad')) ['key', 'text', 'macro', 'battery'].forEach(c => caps.add(c));
    if (u.includes('gamepad') || u.includes('joystick') || u.includes('multi-axis')) ['macro', 'custom'].forEach(c => caps.add(c));
    if (u.includes('consumer')) caps.add('media');
    if (!caps.size) caps.add('custom');
    return Array.from(caps);
  }

  /** 同步能力芯片的勾选状态 */
  function setCapabilities(list) {
    const want = new Set(list || []);
    $$('#capList .cap-chip').forEach(chip => {
      const box = $('input', chip);
      if (!box) return;
      box.checked = want.has(box.value);
      chip.classList.toggle('on', box.checked);
    });
  }

  /** 把设备信息填进模板工坊，用户直接生成提示词给 AI */
  function prefillTemplateFromDevice(device, info, opts = {}) {
    const { navigate = true, message = '已按这台设备预填模板，点「生成提示词」复制给 AI 即可' } = opts;
    const slug = String(info.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const parts = [info.transport];
    if (info.vendorId !== null && info.vendorId !== undefined) parts.push(info.vendorId.toString(16).padStart(4, '0'));
    if (info.productId !== null && info.productId !== undefined) parts.push(info.productId.toString(16).padStart(4, '0'));
    const id = (slug.length >= 3 ? slug : parts.join('-')).slice(0, 40);

    if ($('#tplName')) $('#tplName').value = info.name || '新设备';
    if ($('#tplId')) $('#tplId').value = id;
    if ($('#tplCategory')) $('#tplCategory').value = inferCategory(info);
    if ($('#tplTransport')) {
      $('#tplTransport').value = ['hid', 'ble', 'serial', 'usb'].includes(info.transport) ? info.transport : 'hid';
    }
    if ($('#tplDesc')) {
      const label = TRANSPORT_LABELS[info.transport] || info.transport;
      const caps = inferCapabilities(info);
      const CAP_LABEL = {
        move: '光标移动', click: '鼠标按键', scroll: '滚轮', key: '键盘按键', text: '文本输入',
        macro: '组合宏', media: '媒体控制', rgb: '灯光 / RGB', battery: '电量状态', custom: '自定义指令'
      };
      const bits = [`这台设备是「${info.name}」，通过 ${label} 接入。`];
      if (info.vendorId !== null && info.vendorId !== undefined) {
        bits.push(`VID:PID = ${DriverMatcher.hex(info.vendorId)}:${DriverMatcher.hex(info.productId)}。`);
      }
      if (info.serialNumber) bits.push(`序列号 ${info.serialNumber}。`);
      if (info.usages && info.usages.length) bits.push(`浏览器报告的标准 HID 用途为：${info.usages.join(' / ')}。`);
      else if (info.transport === 'hid') bits.push('浏览器没有报告标准 HID 用途，说明它只暴露了厂商自定义集合，需要按厂商报告格式解析。');
      bits.push(`希望它提供${caps.map(c => CAP_LABEL[c] || c).join('、')}这类能力。`);
      $('#tplDesc').value = bits.join(' ');
    }
    if ($('#tplExtra')) {
      const rules = ['meta.match 里必须声明 namePatterns，并在已知时填入 vendorIds / productIds，这样平台下次连接这台设备就能自动匹配到这个驱动。'];
      if (info.usages && info.usages.length) rules.push(`usages 至少包含 ${info.usages.map(u => `"${u}"`).join(' / ')}。`);
      $('#tplExtra').value = rules.join(' ');
    }
    setCapabilities(inferCapabilities(info));

    if (navigate) goto('templates');
    if (message) toast(message, 'info', 5200);
  }

  /** 模板工坊：选一台设备，只读取身份信息并自动填表 */
  async function probeDeviceForTemplate(transport) {
    toast('请在浏览器弹出的选择器中选择设备…', 'info');
    let probe;
    try {
      probe = await DeviceAPI.probe(transport);
    } catch (e) {
      console.error('[probe]', e);
      await Dialog.alert(`读取设备信息失败：${e.message}`, '设备探测失败', 'danger');
      return;
    }
    if (!probe) { toast('已取消设备选择', 'info'); return; }

    const info = DriverMatcher.describe(probe);
    const match = DriverMatcher.resolve(probe);
    const dedicated = match.dedicated && match.dedicated[0];
    // 内置驱动靠 HID 用途命中（几乎每个鼠标都会命中内置鼠标驱动），那只是基础能力，
    // 还挡不住生成更贴合厂商指令的专用驱动，所以只有自定义驱动命中时才值得打断用户。
    const customHit = dedicated && !(dedicated.meta && dedicated.meta.builtin);

    if (customHit) {
      const chosen = await Dialog.custom({
        type: 'info',
        title: '驱动库已有这台设备的驱动',
        message: `「${escapeHtml(probe.name)}」可以被驱动库里的「${escapeHtml(dedicated.name)}」认领。`,
        html: `
          <div style="display:flex;flex-direction:column;gap:6px;margin-top:12px;font-size:12.5px">
            <div style="display:flex;gap:10px">
              <span class="sub" style="min-width:78px">命中依据</span>
              <span style="flex:1;min-width:0;word-break:break-all">${escapeHtml((dedicated.reasons || []).join(' · ') || '规则命中')}</span>
            </div>
            <div style="display:flex;gap:10px">
              <span class="sub" style="min-width:78px">置信分</span>
              <span style="flex:1">${dedicated.score}</span>
            </div>
          </div>
          <div class="infobar infobar-warning" style="margin-top:12px;font-size:12px">
            <svg width="16" height="16"><use href="#i-info"/></svg>
            <span>这是你之前生成过的驱动，直接用通常更省事。只有想要换个实现思路时才需要重新生成。</span>
          </div>`,
        buttons: [
          { label: '去看看驱动库', kind: 'btn-accent', value: '__library__' },
          { label: '仍然生成新驱动', value: '__generate__' }
        ],
        wide: true
      });
      if (chosen === '__library__') { goto('drivers'); return; }
      if (chosen !== '__generate__') return;
    }

    prefillTemplateFromDevice(probe, info, {
      navigate: false,
      message: dedicated
        ? `已填好模板；内置「${dedicated.name}」只提供基础能力，新驱动可以针对厂商指令做得更细`
        : `已读取「${probe.name}」并填好模板，点「生成提示词」即可`
    });
  }

  /** 选择通信方式后探测设备 */
  function openProbeDialog() {
    const cap = DeviceAPI.capabilities();
    const available = ['hid', 'ble', 'serial', 'usb'].filter(t => cap[t]);
    if (!available.length) {
      Dialog.alert('当前浏览器不支持设备 API，或页面未运行在 HTTPS / localhost 下。请用 Chrome / Edge 打开，并确保通过 localhost 或 HTTPS 访问。', '无法读取设备', 'warning');
      return;
    }
    const labels = {
      hid: 'WebHID · 鼠标 / 键盘 / HID 设备',
      ble: 'Web Bluetooth · BLE 设备',
      serial: 'Web Serial · 串口设备',
      usb: 'WebUSB · USB 设备'
    };
    const html = `
      <div class="field" style="margin-top:12px">
        <label class="field-label">设备通信方式</label>
        <select class="select" id="probeTransport">
          ${available.map(t => `<option value="${t}">${labels[t]}</option>`).join('')}
        </select>
      </div>
      <div class="infobar infobar-info" style="margin-top:12px;font-size:12px">
        <svg width="16" height="16"><use href="#i-info"/></svg>
        <span>选中设备后只读取它的名称、VID/PID 与 HID 用途来填表，不会建立控制连接，也不会影响设备正常使用。</span>
      </div>`;

    Dialog.custom({
      type: 'question',
      title: '从浏览器选择设备',
      message: '选中一台设备，自动把设备信息填进下面的模板表单。',
      html,
      buttons: [
        { label: '取消', value: null },
        { label: '选择设备', kind: 'btn-accent', value: '__probe__' }
      ]
    }).then(value => {
      if (value !== '__probe__') return;
      const transport = $('#probeTransport')?.value || available[0];
      probeDeviceForTemplate(transport);
    });
  }

  function persistDevice(device) {
    Store.addDevice({
      id: device.id, name: device.name, transport: device.transport,
      driverId: device.driverId, config: device.config, meta: device.meta, boundAt: Date.now()
    });
  }

  /* ---------------- 设备预览图 ---------------- */

  const PREVIEW_MAX_CHARS = 30000;

  /** 把本地图片压成一张小 JPEG，避免把 state.json 撑爆 */
  function readImageFile(file) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith('image/')) return reject(new Error('这不是图片文件'));
      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        const maxW = 640, maxH = 400;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (!w || !h) return reject(new Error('图片尺寸读不出来'));
        const scale = Math.min(1, maxW / w, maxH / h);
        w = Math.max(1, Math.round(w * scale));
        h = Math.max(1, Math.round(h * scale));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#0d1219';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let quality = 0.78;
        let out = cv.toDataURL('image/jpeg', quality);
        while (out.length > PREVIEW_MAX_CHARS && quality > 0.38) {
          quality -= 0.12;
          out = cv.toDataURL('image/jpeg', quality);
        }
        resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(objUrl); reject(new Error('图片解码失败')); };
      img.src = objUrl;
    });
  }

  function saveDevicePreview(device, src) {
    const next = { ...device, preview: src ? { src, at: Date.now() } : null };
    Store.addDevice(next);
    renderDevices();
    toast(src ? '预览图已更新' : '已恢复自动插画', 'success');
  }

  async function editDevicePreview(id) {
    const device = Store.get('devices').find(d => d.id === id);
    if (!device) return;
    const current = (device.preview && device.preview.src) || '';
    const isRemote = current && !current.startsWith('data:');
    let picked = current;
    let busy = false;

    const html = `
      <div class="preview-editor">
        <div class="preview-stage">
          <div class="preview-art">${DeviceArt.svg(device, { fit: true })}</div>
          <img class="preview-img" id="dlgPreviewImg"${current ? ` src="${escapeHtml(current)}"` : ' hidden'} alt="">
        </div>
        <div class="preview-pick">
          <button class="btn btn-sm" id="dlgPick">${icon('upload', 13)}选择本地图片</button>
          <span class="sub" style="font-size:11px;line-height:1.5">自动压到 640px 内，约 10–20 KB</span>
        </div>
        <div class="field" style="margin-top:12px">
          <label class="field-label" for="dlgPreviewUrl">或填一个图片地址</label>
          <input class="input" id="dlgPreviewUrl" placeholder="https://example.com/my-mouse.jpg" value="${isRemote ? escapeHtml(current) : ''}">
          <div class="field-hint">地址留空就用自动生成的插画；外链需要对方允许跨站引用。</div>
        </div>
        <input type="file" id="dlgPreviewFile" accept="image/*" hidden>
      </div>`;

    // Dialog.custom 内部同步构建 DOM，所以这里可以立刻拿到元素并挂事件
    const answer = Dialog.custom({
      type: 'info',
      title: `预览图 · ${device.name}`,
      html,
      wide: true,
      buttons: [
        { label: '取消', value: null },
        { label: '恢复插画', value: '__reset__' },
        { label: '保存', kind: 'btn-accent', value: '__save__' }
      ]
    });

    const img = document.getElementById('dlgPreviewImg');
    const urlInput = document.getElementById('dlgPreviewUrl');
    const fileInput = document.getElementById('dlgPreviewFile');
    const pickBtn = document.getElementById('dlgPick');

    const show = (src) => {
      picked = src || '';
      if (src) { img.src = src; img.hidden = false; }
      else { img.removeAttribute('src'); img.hidden = true; }
    };

    pickBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file || busy) return;
      busy = true;
      pickBtn.disabled = true;
      pickBtn.textContent = '正在处理…';
      try {
        const dataUrl = await readImageFile(file);
        if (dataUrl.length > PREVIEW_MAX_CHARS) throw new Error('压缩后仍然太大，换一张尺寸小一点的');
        show(dataUrl);
        urlInput.value = '';
        pickBtn.textContent = '已选择，点保存生效';
      } catch (err) {
        pickBtn.textContent = '选择本地图片';
        busy = false;
        pickBtn.disabled = false;
        toast('图片处理失败：' + err.message, 'error');
        return;
      }
      busy = false;
      pickBtn.disabled = false;
    });
    urlInput.addEventListener('input', () => {
      const v = urlInput.value.trim();
      show(v);
    });

    const res = await answer;
    if (res === '__reset__') saveDevicePreview(device, '');
    else if (res === '__save__') {
      const url = (urlInput.value || '').trim();
      saveDevicePreview(device, url || picked);
    }
  }

  /** 手动更换驱动：按驱动库匹配结果排序，命中的排前面并标注原因 */
  async function chooseDriver(device, currentId) {
    const match = DriverMatcher.resolve(device);
    const candidates = match.candidates.slice();
    // 兜底：同通信方式但没进候选的驱动也列出来
    for (const d of DriverHost.listDrivers()) {
      if (candidates.some(c => c.id === d.id)) continue;
      if (d.transport === device.transport) candidates.push({ id: d.id, name: d.name, meta: d, score: 0, reasons: [], dedicated: false });
    }
    if (!candidates.length) {
      await Dialog.alert('驱动库里没有和这台设备通信方式匹配的驱动。可以到「模板工坊」让 AI 生成一个。', '无可用驱动', 'warning');
      return;
    }
    const options = candidates.map(c => {
      const tag = c.dedicated ? `【驱动库匹配】${c.reasons[0] || ''}` : (c.generic ? '【通用】' : '【其他】');
      return `<option value="${escapeHtml(c.id)}"${c.id === currentId ? ' selected' : ''}>${tag} ${escapeHtml(c.name)}${c.meta.builtin ? '' : ' · 自定义'}</option>`;
    }).join('');

    const chosen = await Dialog.custom({
      type: 'question', title: '更换驱动',
      message: `为「${escapeHtml(device.name)}」选择驱动。带【驱动库匹配】标记的是平台按设备身份自动检索到的；选完会记住，下次连接自动套用。`,
      html: `<div class="field" style="margin-top:14px"><label class="field-label">驱动</label><select class="select" id="dlgDriver">${options}</select></div>`,
      buttons: [
        { label: '取消', value: null },
        { label: '绑定驱动', kind: 'btn-accent', value: '__bind__' }
      ]
    });
    if (chosen !== '__bind__') return;
    const driverId = $('#dlgDriver')?.value;
    if (!driverId) return;
    const live = runtime.get(device.id);
    // 离线时只改保存的绑定关系：没有连接，驱动初始化一定失败
    if (!live || !live.online) {
      device.driverId = driverId;
      DriverMatcher.remember(DriverMatcher.describe(device), driverId);
      Store.addDevice({ id: device.id, driverId });
      renderDevices(); renderDashboard();
      toast(`已切换驱动：${DriverHost.getDriver(driverId).meta.name}，下次连接时生效`, 'success');
      return;
    }
    if (await bindWithNotice(device, driverId, `已切换驱动：${DriverHost.getDriver(driverId).meta.name}`)) {
      persistDevice(device);
      renderDevices(); renderControl(); renderDashboard();
    }
  }

  /* ---------------- 驱动库查询 ---------------- */
  async function queryDriverLibrary() {
    const rows = [];
    const seen = new Set();

    for (const d of runtime.values()) {
      if (!d.online) continue;
      seen.add(d.id);
      rows.push({ device: d, match: DriverMatcher.resolve(d), bound: d.driverId, source: '已连接' });
    }
    let authorized = [];
    try { authorized = await DeviceAPI.listAuthorized(); } catch (_) {}
    for (const a of authorized) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      rows.push({ device: a, match: DriverMatcher.resolve(a), bound: null, source: '已授权' });
    }

    if (!rows.length) {
      await Dialog.alert(
        '浏览器里还没有已授权的设备。<br><br>先到「设备管理」点一次「连接新设备」，在系统弹窗里选中设备完成授权；之后这里的查询就能列出它们，并自动匹配驱动库。',
        '驱动库查询', 'info');
      return;
    }

    const html = `<div style="display:flex;flex-direction:column;gap:8px;margin-top:12px;max-height:380px;overflow:auto">
      ${rows.map(r => {
        const info = r.match.info;
        const top = r.match.dedicated[0] || null;
        const generic = r.match.candidates.find(c => c.generic) || null;
        const badge = top
          ? `<span class="badge badge-success">专用驱动</span>`
          : generic ? `<span class="badge badge-warning">仅通用驱动</span>` : `<span class="badge badge-danger">未收录</span>`;
        const driverName = top ? top.name : (generic ? generic.name : '—');
        const reason = top ? (top.reasons[0] || '规则命中')
          : generic ? '驱动库里没有这台设备的专用规则，只能用通用驱动' : '没有可用驱动，建议让 AI 生成';
        return `<div class="card" style="padding:12px 13px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <strong style="font-size:13px">${escapeHtml(info.name || '未命名设备')}</strong>
            ${badge}
            <span class="badge">${escapeHtml(TRANSPORT_LABELS[info.transport] || info.transport)}</span>
            <span class="badge">${escapeHtml(r.source)}</span>
            <span class="grow"></span>
            <span class="mono sub" style="font-size:11px">${info.vendorId !== null ? DriverMatcher.hex(info.vendorId) + ':' + DriverMatcher.hex(info.productId) : '无 VID/PID'}</span>
          </div>
          <div class="sub" style="font-size:11.5px;margin-top:6px;line-height:1.6">
            驱动：<strong style="color:var(--c-text)">${escapeHtml(driverName)}</strong> · ${escapeHtml(reason)}
            ${r.bound ? ' · 当前已绑定' : ''}
          </div>
        </div>`;
      }).join('')}
    </div>`;

    await Dialog.custom({
      type: 'info', title: '驱动库查询结果',
      message: `检索了 ${rows.length} 台设备，按 VID/PID、设备名、HID 用途在驱动库里比对。`,
      html,
      wide: true,
      buttons: [{ label: '关闭', kind: 'btn-accent', value: true }]
    });
  }

  async function disconnectDevice(id) {
    const device = runtime.get(id);
    if (!device) return;
    const ok = await Dialog.confirm(`确定断开「${device.name}」吗？本地绑定记录会保留。`, '断开设备', 'warning');
    if (!ok) return;
    await DriverHost.unbind(id);
    try { await device.connection.close(); } catch (_) {}
    device.online = false;
    // runtime 里留一条离线占位：之后「更换驱动」「移除记录」都要靠它找到这台设备
    const saved = Store.get('devices').find(d => d.id === id);
    runtime.set(id, saved ? offlineStub(saved) : { ...device, connection: { on() {}, async close() {} } });
    selectedDeviceId = selectedDeviceId === id ? null : selectedDeviceId;
    renderDevices(); renderControl(); renderDashboard(); renderStatus();
    toast('设备已断开', 'success');
  }

  /** 没有连接时放进 runtime 的占位条目：带着设备记录，断开连接后换驱动、移除记录都靠它 */
  function offlineStub(saved) {
    return {
      id: saved.id, name: saved.name, transport: saved.transport,
      driverId: saved.driverId, config: saved.config, meta: saved.meta,
      online: false, connection: { on() {}, async close() {} }
    };
  }

  /* ---------------- 渲染：设备 ---------------- */
  const TRANSPORT_ICONS = { hid:'usb', ble:'bluetooth', serial:'terminal', usb:'usb', demo:'sparkle' };
  const TRANSPORT_LABELS = { hid:'WebHID', ble:'Bluetooth LE', serial:'Serial', usb:'WebUSB', demo:'演示设备' };

  /* ---------------- 渲染：设备管理（页面实现在 js/devices-page.js） ---------------- */

  function renderDevices() {
    DevicesPage.render();
  }

  /** 打开某台设备的控制台 */
  function openControl(id) {
    selectedDeviceId = id;
    goto('control');
  }

  /** 更换驱动：设备卡片、专用驱动目录、详情弹窗都走这里 */
  function changeDriver(id) {
    const device = runtime.get(id);
    return device ? chooseDriver(device, device.driverId) : Promise.resolve();
  }

  /** 移除一条设备记录；在线的先断开 */
  async function removeDevice(id) {
    const device = runtime.get(id);
    if (device && device.online) { toast('请先断开设备，再移除记录', 'warning'); return; }
    const ok = await Dialog.confirm(
      `移除「${escapeHtml(DeviceAPI.repairMojibake(device ? device.name : '这台设备'))}」的记录？设备本身不会被修改，驱动库里记住的匹配关系会保留。`,
      '移除设备', 'warning');
    if (!ok) return;
    runtime.delete(id);
    Store.removeDevice(id);
    renderDevices(); renderDashboard(); renderStatus();
    toast('记录已移除', 'success');
  }

  /* ---------------- 渲染：驱动库 ---------------- */
  function renderDrivers() {
    const list = DriverHost.listDrivers();
    $('#driverHint').textContent = `${list.length} 个驱动 · 内置 ${list.filter(d => d.builtin).length} · 自定义 ${list.filter(d => !d.builtin).length}`;
    $('#navDriverCount').textContent = String(list.length);
    $('#statDrivers').textContent = String(list.length);
    const grid = $('#driverGrid');
    grid.innerHTML = list.map(d => `
      <div class="card driver-card fade-in">
        <div class="driver-top">
          <div class="driver-icon">${icon(d.icon || 'puzzle', 19)}</div>
          <div style="min-width:0;flex:1">
            <div class="driver-name">${escapeHtml(d.name)}</div>
            <div class="driver-id">${escapeHtml(d.id)} · v${d.version}</div>
          </div>
          <span class="badge ${d.builtin ? 'badge-accent' : 'badge-success'}">${d.builtin ? '内置' : '自定义'}</span>
        </div>
        <div class="driver-desc">${escapeHtml(d.description || '暂无描述')}</div>
        <div class="sub" style="font-size:11px;margin-top:6px;line-height:1.55">
          适配：${escapeHtml(DriverMatcher.rulesSummary(d).join(' · '))}
        </div>
        <div class="device-tags">
          <span class="badge">${TRANSPORT_LABELS[d.transport] || d.transport}</span>
          ${(d.commands || []).slice(0,3).map(c => `<span class="badge">${escapeHtml(c.label || c.id)}</span>`).join('')}
          ${(d.commands || []).length > 3 ? `<span class="badge">+${d.commands.length - 3}</span>` : ''}
        </div>
        <div class="driver-foot">
          <span class="sub" style="font-size:11px">${(d.commands || []).length} 个命令</span>
          <span class="grow"></span>
          <button class="btn btn-sm btn-subtle" data-driver-detail="${escapeHtml(d.id)}">查看详情</button>
          ${!d.builtin ? `<button class="btn btn-sm btn-subtle btn-danger" data-driver-delete="${escapeHtml(d.id)}" title="删除">${icon('trash',13)}</button>` : ''}
        </div>
      </div>`).join('');
  }

  async function showDriverDetail(id) {
    const d = DriverHost.getDriver(id);
    if (!d) return;
    const cmds = (d.meta.commands || []).map(c =>
      `<div style="padding:8px 0;border-bottom:1px solid var(--c-divider)">
        <div style="font-size:12.5px;font-weight:500">${escapeHtml(c.label || c.id)} <span class="mono muted" style="font-size:10.5px">${escapeHtml(c.id)}</span></div>
        <div class="muted" style="font-size:11px;margin-top:2px">${(c.params || []).map(p => p.label).join(' · ') || '无参数'}</div>
      </div>`).join('') || '<div class="muted" style="font-size:12px">该驱动未声明命令。</div>';
    await Dialog.alert(
      `<div style="font-size:12px;line-height:1.7">
        <div><strong>${escapeHtml(d.meta.name)}</strong> · v${d.meta.version} · ${d.meta.builtin ? '内置' : '自定义'}</div>
        <div class="muted">ID: ${escapeHtml(d.meta.id)} · 传输层: ${TRANSPORT_LABELS[d.meta.transport] || d.meta.transport}</div>
        <div style="margin-top:8px">${escapeHtml(d.meta.description || '')}</div>
      </div>
      <div style="margin-top:14px;font-size:12px;font-weight:600">可用命令</div>${cmds}`,
      '驱动详情', 'info');
  }

  /* ---------------- 渲染：设备库 ---------------- */
  const CAP_LABEL = {
    move: '光标移动', click: '鼠标点击', scroll: '滚轮', key: '键盘按键', text: '文本输入',
    macro: '组合宏', media: '媒体控制', rgb: '灯光 / RGB', battery: '电量状态', custom: '自定义指令'
  };
  const CAP_ICON = {
    move: 'cursor', click: 'mouse', scroll: 'mouse', key: 'keyboard', text: 'keyboard',
    macro: 'sparkle', media: 'play', rgb: 'sparkle', battery: 'info', custom: 'code'
  };
  let invCache = [];

  /** 把设备记录、设备画像、适配需求合并成同一份设备清单（按 VID:PID 去重） */
  function inventoryEntries() {
    const map = new Map();
    const add = (e) => {
      const key = DriverMatcher.profileKey({ name: e.name, transport: e.transport, vendorId: e.vendorId, productId: e.productId })
        || String(e.name || '').toLowerCase();
      if (!key) return;
      const prev = map.get(key);
      if (!prev) { map.set(key, e); return; }
      // 已有条目补充信息，不覆盖来源
      map.set(key, {
        ...e, ...prev,
        name: prev.name || e.name,
        vendorId: prev.vendorId ?? e.vendorId,
        productId: prev.productId ?? e.productId,
        driverId: prev.driverId || e.driverId,
        requestId: prev.requestId || e.requestId
      });
    };
    for (const d of Store.get('devices') || []) {
      add({
        name: d.name || '未命名设备', transport: d.transport,
        vendorId: d.meta?.vendorId ?? null, productId: d.meta?.productId ?? null,
        driverId: d.driverId || null, preview: d.preview || null, source: 'device'
      });
    }
    for (const p of Store.get('deviceProfiles') || []) {
      add({
        name: p.name || '未命名设备', transport: p.transport,
        vendorId: p.vendorId ?? null, productId: p.productId ?? null,
        driverId: p.driverId || null, source: 'profile'
      });
    }
    for (const r of Store.get('requests') || []) {
      add({
        name: r.name || '未命名设备', transport: r.transport || 'hid',
        vendorId: r.vendorId || null, productId: r.productId || null,
        requestId: r.id, note: r.note || '', source: 'request'
      });
    }
    return Array.from(map.values());
  }

  /** 判断某台设备当前的驱动覆盖情况 */
  function inventoryStatus(entry) {
    const m = DriverMatcher.resolve({
      name: entry.name, transport: entry.transport,
      vendorId: entry.vendorId, productId: entry.productId
    });
    const custom = (m.dedicated || []).find(d => !d.meta.builtin);
    // 内置的产品级驱动（点名了型号）是真适配；只按 HID 用途命中的内置驱动只是通用兜底
    const product = (m.dedicated || []).find(d => d.meta.builtin && d.product);
    const builtin = (m.dedicated || []).find(d => d.meta.builtin);
    if (custom || product) return { kind: 'ok', label: '已适配', driver: custom || product };
    if (builtin) return { kind: 'warn', label: '基础驱动', driver: builtin };

    // 规则没命中，但这台设备实际绑定过驱动：以绑定结果为准
    if (entry.driverId) {
      const d = DriverHost.getDriver(entry.driverId);
      if (d) {
        const adapted = !d.meta.builtin || DriverMatcher.isProductRule(d.meta);
        return adapted
          ? { kind: 'ok', label: '已适配', driver: d.meta }
          : { kind: 'warn', label: '基础驱动', driver: d.meta };
      }
    }
    return { kind: 'bad', label: '待适配', driver: null };
  }

  function updateRequestBadge() {
    const el = $('#navRequestCount');
    if (!el) return;
    const attention = inventoryEntries().filter(e => inventoryStatus(e).kind !== 'ok').length;
    el.textContent = String(attention);
  }

  function renderInventory() {
    const entries = inventoryEntries().sort((a, b) => {
      const rank = { bad: 0, warn: 1, ok: 2 };
      return rank[inventoryStatus(a).kind] - rank[inventoryStatus(b).kind];
    });
    invCache = entries;

    const stats = { ok: 0, warn: 0, bad: 0 };
    entries.forEach(e => { stats[inventoryStatus(e).kind]++; });
    $('#invTotal').textContent = String(entries.length);
    $('#invDedicated').textContent = String(stats.ok);
    $('#invGeneric').textContent = String(stats.warn);
    $('#invPending').textContent = String(stats.bad);
    $('#invListHint').textContent = entries.length ? `${entries.length} 台 · 待适配 ${stats.bad} 台` : '';
    $('#navRequestCount').textContent = String(stats.bad + stats.warn);

    const list = $('#invList');
    if (!entries.length) {
      list.innerHTML = `<div class="empty">${icon('inventory', 32)}<h3>还没有遇到过设备</h3><p>在「设备管理」里连接一台设备，或在下方手动登记型号，这里就会开始记录覆盖情况。</p></div>`;
    } else {
      list.innerHTML = `<div class="inv-list">${entries.map((e, i) => {
        const st = inventoryStatus(e);
        const idText = e.vendorId
          ? `${DriverMatcher.hex(e.vendorId)}${e.productId ? ' : ' + DriverMatcher.hex(e.productId) : ''}`
          : '无 VID/PID';
        return `<div class="inv-row fade-in">
          <div class="inv-thumb">${DeviceArt.cover(e)}<span class="inv-thumb-dot ${st.kind}"></span></div>
          <div class="inv-main">
            <div class="inv-name">${escapeHtml(DeviceAPI.repairMojibake(e.name))}</div>
            <div class="inv-meta">${escapeHtml((TRANSPORT_LABELS[e.transport] || e.transport) + ' · ' + idText)}</div>
          </div>
          <span class="badge ${st.kind === 'ok' ? 'badge-success' : st.kind === 'warn' ? 'badge-warning' : 'badge-danger'}">${st.label}</span>
          <div class="inv-actions">
            ${st.driver ? `<span class="badge badge-accent">${escapeHtml(st.driver.name)}</span>` : ''}
            <button class="btn btn-sm ${st.driver ? '' : 'btn-accent'}" data-inv-generate="${i}">${icon('sparkle', 13)}生成驱动</button>
            ${e.requestId ? `<span class="badge">已登记</span>` : `<button class="btn btn-sm btn-subtle" data-inv-request="${i}">${icon('flag', 13)}登记需求</button>`}
          </div>
        </div>`;
      }).join('')}</div>`;
    }

    const requests = Store.get('requests') || [];
    const reqHost = $('#invRequests');
    $('#invReqHint').textContent = requests.length ? `${requests.length} 条` : '';
    if (!requests.length) {
      reqHost.innerHTML = `<div class="empty">${icon('flag', 28)}<h3>需求池是空的</h3><p>登记后可以在「模板工坊」里按这条记录一键生成提示词。</p></div>`;
    } else {
      reqHost.innerHTML = `<div class="inv-list">${requests.map(r => {
        const st = inventoryStatus({ name: r.name, transport: r.transport, vendorId: r.vendorId || null, productId: r.productId || null });
        const done = !!st.driver;
        return `<div class="inv-row fade-in">
          <div class="inv-icon ${done ? 'ok' : 'bad'}">${icon('flag', 16)}</div>
          <div class="inv-main">
            <div class="inv-name">${escapeHtml(r.name)}</div>
            <div class="inv-meta">${escapeHtml((TRANSPORT_LABELS[r.transport] || r.transport) +
              (r.vendorId ? ' · ' + DriverMatcher.hex(r.vendorId) + (r.productId ? ' : ' + DriverMatcher.hex(r.productId) : '') : ''))}${r.note ? ' · ' + escapeHtml(r.note) : ''}</div>
          </div>
          <span class="badge ${done ? 'badge-success' : 'badge-danger'}">${done ? '已适配' : '待适配'}</span>
          <div class="inv-actions">
            <button class="btn btn-sm" data-inv-req-generate="${escapeHtml(r.id)}">${icon('sparkle', 13)}生成驱动</button>
            <button class="btn btn-sm btn-subtle btn-danger btn-icon" data-inv-req-del="${escapeHtml(r.id)}" title="删除">${icon('trash', 13)}</button>
          </div>
        </div>`;
      }).join('')}</div>`;
    }
  }

  /** 十六进制输入 → 整数，非法返回 null */
  function parseHexId(v) {
    const s = String(v || '').trim().replace(/^0x/i, '');
    if (!s || !/^[0-9a-fA-F]{1,8}$/.test(s)) return null;
    const n = parseInt(s, 16);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  async function submitInventoryRequest(payload) {
    try {
      await Store.addRequest(payload);
      renderInventory();
      renderDashboard();
      toast(`已把「${payload.name}」登记到需求池`, 'success');
    } catch (e) {
      toast('登记失败：' + e.message, 'error');
    }
  }

  /** 设备库：从浏览器读一台设备的身份，直接登记进需求池 */
  function probeIntoInventory() {
    const cap = DeviceAPI.capabilities();
    const available = ['hid', 'ble', 'serial', 'usb'].filter(t => cap[t]);
    if (!available.length) {
      Dialog.alert('当前浏览器不支持设备 API，或页面未运行在 HTTPS / localhost 下。请用 Chrome / Edge 打开，并确保通过 localhost 或 HTTPS 访问。', '无法读取设备', 'warning');
      return;
    }
    const labels = {
      hid: 'WebHID · 鼠标 / 键盘 / HID 设备',
      ble: 'Web Bluetooth · BLE 设备',
      serial: 'Web Serial · 串口设备',
      usb: 'WebUSB · USB 设备'
    };
    Dialog.custom({
      type: 'question',
      title: '登记一台设备',
      message: '选中设备后只读取它的名称与 VID/PID，不会建立控制连接，登记完出现在下方需求池里。',
      html: `<div class="field" style="margin-top:12px">
          <label class="field-label">设备通信方式</label>
          <select class="select" id="invProbeTransport">
            ${available.map(t => `<option value="${t}">${labels[t]}</option>`).join('')}
          </select>
        </div>`,
      buttons: [
        { label: '取消', value: null },
        { label: '选择设备', kind: 'btn-accent', value: '__probe__' }
      ]
    }).then(async (value) => {
      if (value !== '__probe__') return;
      const transport = $('#invProbeTransport')?.value || available[0];
      let probe;
      try {
        probe = await DeviceAPI.probe(transport);
      } catch (e) {
        await Dialog.alert(`读取设备信息失败：${e.message}`, '设备探测失败', 'danger');
        return;
      }
      if (!probe) { toast('已取消设备选择', 'info'); return; }
      const info = DriverMatcher.describe(probe);
      await submitInventoryRequest({
        name: info.name || '未命名设备',
        transport,
        vendorId: info.vendorId,
        productId: info.productId,
        note: '从浏览器读取后登记',
        source: 'manual'
      });
    });
  }

  /* ---------------- 渲染：测试台 ---------------- */
  const KB_ROWS = [
    [['Backquote', '`'], ['Digit1', '1'], ['Digit2', '2'], ['Digit3', '3'], ['Digit4', '4'], ['Digit5', '5'],
     ['Digit6', '6'], ['Digit7', '7'], ['Digit8', '8'], ['Digit9', '9'], ['Digit0', '0'], ['Minus', '-'],
     ['Equal', '='], ['Backspace', 'Backspace', 2]],
    [['Tab', 'Tab', 1.5], ['KeyQ', 'Q'], ['KeyW', 'W'], ['KeyE', 'E'], ['KeyR', 'R'], ['KeyT', 'T'], ['KeyY', 'Y'],
     ['KeyU', 'U'], ['KeyI', 'I'], ['KeyO', 'O'], ['KeyP', 'P'], ['BracketLeft', '['], ['BracketRight', ']'],
     ['Backslash', '\\', 1.5]],
    [['CapsLock', 'Caps', 1.75], ['KeyA', 'A'], ['KeyS', 'S'], ['KeyD', 'D'], ['KeyF', 'F'], ['KeyG', 'G'],
     ['KeyH', 'H'], ['KeyJ', 'J'], ['KeyK', 'K'], ['KeyL', 'L'], ['Semicolon', ';'], ['Quote', "'"],
     ['Enter', 'Enter', 2.25]],
    [['ShiftLeft', 'Shift', 2.25], ['KeyZ', 'Z'], ['KeyX', 'X'], ['KeyC', 'C'], ['KeyV', 'V'], ['KeyB', 'B'],
     ['KeyN', 'N'], ['KeyM', 'M'], ['Comma', ','], ['Period', '.'], ['Slash', '/'], ['ShiftRight', 'Shift', 1.75]],
    [['ControlLeft', 'Ctrl', 1.25], ['MetaLeft', 'Win', 1.25], ['AltLeft', 'Alt', 1.25], ['Space', 'Space', 6.25],
     ['AltRight', 'Alt', 1], ['MetaRight', 'Win', 1], ['ContextMenu', 'Menu', 1], ['ControlRight', 'Ctrl', 1.25]]
  ];

  const kbState = { built: false, presses: 0, counts: new Map(), lastAt: new Map(), chatter: new Set(), log: [] };
  const mouseState = { btn: [0, 0, 0, 0, 0], wheel: 0, dist: 0, dbl: 0, lastClick: 0, lastBtn: -1, last: null };
  const hidState = { lines: [], count: 0 };
  let testerTab = 'keyboard';

  function buildKeyboard() {
    const board = $('#kbBoard');
    if (!board) return;
    board.innerHTML = KB_ROWS.map(row => `<div class="kb-row">${row.map(([code, label, w]) => {
      const width = w || 1;
      return `<div class="kb-key" data-code="${escapeHtml(code)}" style="width:calc(100% / 15 * ${width} - 4px)">
        <span class="kb-label">${escapeHtml(label)}</span><i class="kb-count"></i>
      </div>`;
    }).join('')}</div>`).join('');
    kbState.built = true;
  }

  function renderKbStats() {
    if (!$('#kbPresses')) return;
    $('#kbPresses').textContent = String(kbState.presses);
    $('#kbDistinct').textContent = String(kbState.counts.size);
    $('#kbChatter').textContent = String(kbState.chatter.size);
    const el = $('#kbChatter');
    el.style.color = kbState.chatter.size ? 'var(--c-danger)' : 'var(--c-success)';
  }

  function pushKbLog(text) {
    kbState.log.unshift(`${nowTime()}  ${text}`);
    kbState.log = kbState.log.slice(0, 40);
    const log = $('#kbLog');
    if (log) log.textContent = kbState.log.join('\n');
  }

  function keyEl(code) {
    const board = $('#kbBoard');
    if (!board) return null;
    const sel = `[data-code="${(window.CSS && CSS.escape) ? CSS.escape(code) : code}"]`;
    return board.querySelector(sel);
  }

  function resetTester() {
    kbState.presses = 0; kbState.counts.clear(); kbState.lastAt.clear(); kbState.chatter.clear(); kbState.log = [];
    if ($('#kbBoard')) {
      $$('#kbBoard .kb-key').forEach(k => {
        k.classList.remove('down', 'hit', 'chatter');
        const c = k.querySelector('.kb-count');
        if (c) c.textContent = '';
      });
    }
    if ($('#kbLog')) $('#kbLog').textContent = '等待输入…';
    mouseState.btn = [0, 0, 0, 0, 0];
    mouseState.wheel = 0; mouseState.dist = 0; mouseState.dbl = 0;
    mouseState.lastClick = 0; mouseState.lastBtn = -1; mouseState.last = null;
    clearMouseCanvas();
    renderMouseStats();
    hidState.lines = []; hidState.count = 0;
    const stream = $('#hidStream');
    if (stream) stream.textContent = '等待设备数据…';
    const hc = $('#hidCount');
    if (hc) hc.textContent = '0 包';
    renderKbStats();
    toast('统计已重置', 'success');
  }

  function renderMouseStats() {
    const host = $('#mouseStats');
    if (!host) return;
    const names = ['左键', '右键', '中键', '侧键 1', '侧键 2'];
    host.innerHTML = `
      <div class="ms-chips">${names.map((n, i) =>
        `<span class="ms-chip ${mouseState.btn[i] ? 'hot' : ''}" id="msBtn${i}">${n} <b>${mouseState.btn[i]}</b></span>`).join('')}</div>
      <div class="ms-row">
        <span class="ms-label">滚轮累计</span>
        <span class="ms-bar"><i id="msWheelBar"></i></span>
        <span class="ms-val" id="msWheel">${mouseState.wheel}</span>
      </div>
      <div class="ms-row">
        <span class="ms-label">移动距离</span>
        <span class="ms-bar"><i id="msDistBar"></i></span>
        <span class="ms-val" id="msDist">${Math.round(mouseState.dist)} px</span>
      </div>
      <div class="ms-row">
        <span class="ms-label">双击</span>
        <span class="ms-val">${mouseState.dbl}</span>
      </div>
      <div class="sub" style="font-size:11px;line-height:1.6;margin-top:2px">
        画板只接收指针事件，不会拦截系统光标。要测设备本身的上报，请用「HID 报告监视」。
      </div>`;
    const wheelBar = $('#msWheelBar');
    if (wheelBar) wheelBar.style.width = Math.min(100, Math.abs(mouseState.wheel) * 4) + '%';
    const distBar = $('#msDistBar');
    if (distBar) distBar.style.width = Math.min(100, mouseState.dist / 10) + '%';
  }

  function clearMouseCanvas() {
    const canvas = $('#mpCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function sizeMouseCanvas() {
    const canvas = $('#mpCanvas');
    const pad = $('#mousePad');
    if (!canvas || !pad) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = pad.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function initMousePad() {
    const pad = $('#mousePad');
    if (!pad || pad.dataset.ready) return;
    pad.dataset.ready = '1';
    sizeMouseCanvas();
    pad.addEventListener('contextmenu', e => e.preventDefault());

    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      sizeMouseCanvas();
      if (e.button >= 0 && e.button <= 4) {
        mouseState.btn[e.button]++;
        const now = performance.now();
        if (now - mouseState.lastClick < 260 && mouseState.lastBtn === e.button) mouseState.dbl++;
        mouseState.lastClick = now; mouseState.lastBtn = e.button;
        const chip = $(`#msBtn${e.button}`);
        if (chip) chip.classList.add('hot');
        setTimeout(() => chip && chip.classList.remove('hot'), 180);
      }
      const rect = pad.getBoundingClientRect();
      mouseState.last = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      renderMouseStats();
    });

    pad.addEventListener('pointermove', (e) => {
      const rect = pad.getBoundingClientRect();
      const p = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const coords = $('#mpCoords');
      if (coords) coords.textContent = `${Math.round(p.x)}, ${Math.round(p.y)}`;
      if (mouseState.last) {
        const dx = p.x - mouseState.last.x;
        const dy = p.y - mouseState.last.y;
        const d = Math.hypot(dx, dy);
        if (d > 0.5 && d < 220) {
          mouseState.dist += d;
          const canvas = $('#mpCanvas');
          if (canvas) {
            sizeMouseCanvas();
            const ctx = canvas.getContext('2d');
            ctx.strokeStyle = 'rgba(96,205,255,.75)';
            ctx.lineWidth = 1.6;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(mouseState.last.x, mouseState.last.y);
            ctx.lineTo(p.x, p.y);
            ctx.stroke();
            ctx.fillStyle = 'rgba(96,205,255,.55)';
            ctx.beginPath();
            ctx.arc(p.x, p.y, 1.6, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      mouseState.last = p;
      const dist = $('#msDist');
      if (dist) dist.textContent = `${Math.round(mouseState.dist)} px`;
      const bar = $('#msDistBar');
      if (bar) bar.style.width = Math.min(100, mouseState.dist / 10) + '%';
    });

    pad.addEventListener('pointerleave', () => { mouseState.last = null; });

    pad.addEventListener('wheel', (e) => {
      e.preventDefault();
      mouseState.wheel += e.deltaY > 0 ? 1 : -1;
      renderMouseStats();
    }, { passive: false });
  }

  function renderTester() {
    if (!kbState.built) {
      buildKeyboard();
      renderKbStats();
      renderMouseStats();
      if ($('#kbLog')) $('#kbLog').textContent = '等待输入…';
    }
    if (testerTab === 'mouse') {
      initMousePad();
      setTimeout(sizeMouseCanvas, 30);
    }
  }

  function switchTesterTab(tab) {
    testerTab = tab;
    $$('#testerTabs .tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    $$('[data-tab-panel]').forEach(p => { p.hidden = p.dataset.tabPanel !== tab; });
    if (tab === 'mouse') { initMousePad(); setTimeout(sizeMouseCanvas, 30); }
    if (tab === 'hid') { const s = $('#hidStream'); if (s) s.scrollTop = s.scrollHeight; }
  }

  /* ---------------- 渲染：控制台 ---------------- */
  /* ---------------- 渲染：控制台 ---------------- */

  /** 把驱动上报的状态压成「标签 · 值」条目；不认识的字段留在原始 JSON 里 */
  const STATE_LABELS = { color: '颜色', effect: '灯效', speed: '速度', brightness: '亮度', rainbow: '多彩', strength: '强度', pulses: '脉冲次数', mode: '模式', online: '在线', battery: '电量', dpi: 'DPI', rate: '回报率', dpiStages: 'DPI 档位', sleepMin: '休眠', wakeOnMove: '移动唤醒', model: '型号', sensor: '传感器', fw: '固件' };

  function stateItems(state) {
    if (!state || typeof state !== 'object') return [];
    const items = [];
    const add = (label, value) => {
      if (value !== null && value !== undefined && value !== '') items.push({ label, value: String(value) });
    };
    const light = state.light;
    if (light && light.effect) {
      add('灯效', light.effect);
      if (light.speed != null) add('速度', `${light.speed} / 4`);
      if (light.brightness != null) add('亮度', `${light.brightness} / 4`);
      if (light.rainbow != null) add('多彩', light.rainbow ? '开' : '关');
    }
    if (state.online === false) add('状态', state.wakeNote || '已休眠，按任意键唤醒');
    if (state.charging === true) add('充电', '充电中');
    if (state.media && state.media.name) add('最近按键', state.media.name);
    if (state.vendor && state.vendor.hex) add('厂商事件', state.vendor.hex);
    if (state.battery != null) add('电量', `${state.battery}%`);
    if (state.dpi && state.dpi.x != null) add('DPI', state.dpi.x);
    if (state.pollRate && state.pollRate.hz) add('轮询率', `${state.pollRate.hz} Hz`);
    if (state.chatmix && !state.chatmix.idle) add('ChatMix', `游戏 ${state.chatmix.gamePercent}% · 聊天 ${state.chatmix.chatPercent}%`);
    if (state.reachable === false) add('控制接口', '被浏览器屏蔽');
    if (state.packets != null) add('数据包', state.packets);
    // 其它驱动的一层基础字段（颜色 / 亮度 / 强度……）直接按名字展示，对象和数组留在原始 JSON
    const covered = new Set(['light', 'online', 'media', 'vendor', 'battery', 'dpi', 'pollRate', 'chatmix', 'reachable', 'packets', 'sensors', 'time', 'lastUpdate', 'backup']);
    for (const [key, value] of Object.entries(state)) {
      if (covered.has(key) || value === null || value === undefined || typeof value === 'object') continue;
      add(STATE_LABELS[key] || key, key === 'color' ? '#' + String(value).toUpperCase() : value);
    }
    return items;
  }

  /** 颜色值（#RRGGBB 或 RRGGBB）在卡片里显示成色块，而不是只给十六进制 */
  const isColorValue = (v) => /^#[0-9a-f]{6}$/i.test(v) || /^[0-9a-f]{6}$/i.test(v);

  function ctrlChipsHTML(state) {
    const items = stateItems(state);
    if (!items.length) {
      return '<span class="muted" style="font-size:12px">驱动还没有上报状态。在下方执行「读取灯效配置」等查询命令后，这里会显示当前配置。</span>';
    }
    return items.map(i => {
      const color = isColorValue(i.value) ? (i.value.startsWith('#') ? i.value : '#' + i.value) : null;
      const label = `<span>${escapeHtml(i.label)}</span>`;
      if (color) {
        return `<span class="ctrl-chip"><i class="ctrl-swatch" style="background:${escapeHtml(color)}"></i>${label}<b>${escapeHtml(color.toUpperCase())}</b></span>`;
      }
      return `<span class="ctrl-chip">${label}<b>${escapeHtml(i.value)}</b></span>`;
    }).join('');
  }

  /** 控制台顶部的设备信息卡片：设备身份 + 驱动上报的当前配置 + 原始状态（折叠） */
  function renderCtrlSummary(session) {
    const box = $('#ctrlSummary');
    if (!box) return;
    if (!session) { box.hidden = true; box.innerHTML = ''; return; }

    const meta = DriverHost.getDriver(session.driverId)?.meta || {};
    const record = (Store.get('devices') || []).find(d => d.id === session.deviceId) || {};
    const info = record.meta || {};
    const ids = info.vendorId != null && info.productId != null
      ? `${DriverMatcher.hex(info.vendorId)}:${DriverMatcher.hex(info.productId)}` : '';
    const state = deviceState.get(session.deviceId) || null;
    const quick = (session.commands || []).find(c => c.id === 'light');

    box.hidden = false;
    box.innerHTML = `
      <div class="ctrl-sum-head">
        <div class="ctrl-sum-icon">${icon(meta.icon || 'puzzle', 22)}</div>
        <div class="ctrl-sum-main">
          <div class="ctrl-sum-name">${escapeHtml(record.name || session.deviceName)}
            <span class="badge badge-success">已连接</span>
            <span class="badge">${escapeHtml(TRANSPORT_LABELS[session.transport] || session.transport || '未知通道')}</span>
          </div>
          <div class="ctrl-sum-meta">${[
            ids ? `VID:PID ${ids}` : '',
            `驱动 ${meta.name || session.driverName}${meta.version ? ' v' + meta.version : ''}`,
            `${(session.commands || []).length} 个命令`
          ].filter(Boolean).map(escapeHtml).join(' · ')}</div>
        </div>
        ${quick ? `<button class="btn btn-sm" data-ctrl-quick="${escapeHtml(quick.id)}">${icon('refresh', 13)}${escapeHtml(quick.label || '读取当前配置')}</button>` : ''}
      </div>
      <div class="ctrl-sum-config">
        <span class="field-label">当前配置</span>
        <div class="ctrl-chips" id="ctrlChips">${ctrlChipsHTML(state)}</div>
      </div>
      <details class="ctrl-raw">
        <summary>原始状态（JSON，调试用）</summary>
        <pre class="prompt-view" id="stateView">${escapeHtml(state ? JSON.stringify(state, null, 2) : '尚未收到设备状态。')}</pre>
      </details>`;

    box.querySelector('[data-ctrl-quick]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await DriverHost.execute(session.deviceId, btn.dataset.ctrlQuick);
        toast('已读取当前配置', 'success');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  /** 驱动状态更新：只刷新卡片里的配置胶囊和原始 JSON，保持折叠区的展开状态 */
  function updateCtrlState(deviceId, state) {
    if (deviceId !== selectedDeviceId) return;
    const chips = $('#ctrlChips');
    if (chips) chips.innerHTML = ctrlChipsHTML(state);
    const raw = $('#stateView');
    if (raw) raw.textContent = JSON.stringify(state, null, 2);
  }

  function renderControl() {
    const sessions = DriverHost.listSessions();
    const select = $('#ctrlDevice');
    const prev = selectedDeviceId;
    select.innerHTML = `<option value="">未选择设备</option>` +
      sessions.map(s => `<option value="${escapeHtml(s.deviceId)}">${escapeHtml(s.deviceName)} · ${escapeHtml(s.driverName)}</option>`).join('');

    if (prev && sessions.some(s => s.deviceId === prev)) select.value = prev;
    else selectedDeviceId = sessions[0]?.deviceId || null;
    if (selectedDeviceId) select.value = selectedDeviceId;

    // 清掉已经断开设备的状态缓存
    for (const id of deviceState.keys()) if (!sessions.some(s => s.deviceId === id)) deviceState.delete(id);

    const emptyTip = $('#ctrlEmptyTip');
    emptyTip.style.display = sessions.length ? 'none' : '';
    $('#btnDisconnect').disabled = !selectedDeviceId;

    if (!selectedDeviceId) {
      $('#commandPanels').innerHTML = `<div class="empty">${icon('cursor',30)}<h3>未选择设备</h3><p>连接设备并绑定驱动后，这里会自动生成控制命令。</p></div>`;
      $('#cmdCount').textContent = '0 个可用命令';
      $('#dataView').textContent = '暂无数据。';
      renderCtrlSummary(null);
      return;
    }

    const session = sessions.find(s => s.deviceId === selectedDeviceId);
    if (!session) return;
    renderCtrlSummary(session);
    $('#cmdCount').textContent = `${session.commands.length} 个可用命令`;
    renderCommandPanels(session);
    renderLogs();
  }

  function paramHTML(p, idx, cmdId) {
    const key = `${cmdId}__${p.name}`;
    const def = p.default ?? '';
    switch (p.type) {
      case 'textarea':
        return `<div class="field"><label class="field-label">${escapeHtml(p.label)}</label><textarea class="textarea mono" data-param="${escapeHtml(key)}" rows="3">${escapeHtml(def)}</textarea></div>`;
      case 'toggle':
        return `<div style="display:flex;align-items:center;gap:10px;padding-top:16px">
          <button class="switch" role="switch" data-param="${escapeHtml(key)}" data-toggle="1" aria-checked="${def ? 'true' : 'false'}"></button>
          <span class="field-label">${escapeHtml(p.label)}</span></div>`;
      case 'keyboard': {
        // 设备图 + 按键热区（可多选）。keys 的每一项是 [标签, x, y, 宽, 高, 矩阵索引]
        const keys = p.keys || [];
        const w = Number(p.width) || 660;
        const h = Number(p.height) || 248;
        const pct = (v, total) => (v / total * 100).toFixed(3) + '%';
        return `<div class="field" style="grid-column:1/-1">
          <label class="field-label">${escapeHtml(p.label)}</label>
          <div class="kbmap" data-kb="1">
            <div class="kbmap-canvas">
              <img src="${escapeHtml(p.image || '')}" alt="设备按键图" draggable="false">
              ${keys.map(k => {
                const [label, x, y, kw, kh, idx] = k;
                return `<button type="button" class="kbmap-key" data-key="${escapeHtml(String(idx))}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"
                  style="left:${pct(x, w)};top:${pct(y, h)};width:${pct(kw, w)};height:${pct(kh, h)}"></button>`;
              }).join('')}
            </div>
          </div>
          <div class="kbmap-hint">
            <span class="kbmap-count">未选择按键</span>
            <button type="button" class="btn btn-sm" data-kb-clear="1">清空选择</button>
            <span class="muted">在图上点击按键可多选，选好后设置下面的功能再执行。</span>
          </div>
          <input type="hidden" data-param="${escapeHtml(key)}" value="">
        </div>`;
      }
      case 'image':
        return `<div class="field" style="grid-column:1/-1">
          <label class="field-label">${escapeHtml(p.label)}</label>
          <div class="dev-preview"><img src="${escapeHtml(p.src || '')}" alt="${escapeHtml(p.alt || '设备预览')}" draggable="false"></div>
        </div>`;
      case 'select':
        return `<div class="field"><label class="field-label">${escapeHtml(p.label)}</label><select class="select" data-param="${escapeHtml(key)}">
          ${(p.options || []).map(o => `<option value="${escapeHtml(o.value)}" ${o.value === def ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
        </select></div>`;
      case 'number':
        return `<div class="field"><label class="field-label">${escapeHtml(p.label)}</label><input class="input" type="number" data-param="${escapeHtml(key)}" value="${escapeHtml(def)}"></div>`;
      default:
        return `<div class="field"><label class="field-label">${escapeHtml(p.label)}</label><input class="input ${p.type === 'bytes' ? 'mono' : ''}" data-param="${escapeHtml(key)}" value="${escapeHtml(def)}" placeholder="${p.type === 'bytes' ? '十六进制字节，空格分隔' : ''}"></div>`;
    }
  }

  function renderCommandPanels(session) {
    const host = $('#commandPanels');
    if (!session.commands.length) {
      host.innerHTML = `<div class="empty">${icon('puzzle',30)}<h3>该驱动没有命令</h3><p>驱动未声明 commands，无法生成控制面板。</p></div>`;
      return;
    }
    host.innerHTML = session.commands.map(c => `
      <div class="card" style="padding:14px;margin-bottom:12px" data-cmd-card="${escapeHtml(c.id)}">
        <div style="display:flex;align-items:center;gap:9px;margin-bottom:10px">
          <span style="color:var(--c-accent)">${icon(c.icon || (c.kind === 'query' ? 'download' : 'send'), 17)}</span>
          <div style="font-size:13px;font-weight:600;flex:1">${escapeHtml(c.label || c.id)}</div>
          ${c.requireConfirm ? '<span class="badge badge-warning">需确认</span>' : ''}
          ${c.kind === 'query' ? '<span class="badge">查询</span>' : ''}
        </div>
        ${(c.params || []).length ? `<div class="form-row">${c.params.map((p,i) => paramHTML(p,i,c.id)).join('')}</div>` : ''}
        <div style="display:flex;align-items:center;gap:10px;margin-top:12px">
          <button class="btn btn-accent btn-sm" data-exec="${escapeHtml(c.id)}">${icon('play',13)}执行</button>
          <span class="result-slot muted" style="font-size:11px;flex:1;word-break:break-all"></span>
        </div>
      </div>`).join('');

    $$('[data-toggle]', host).forEach(btn => btn.addEventListener('click', () => {
      btn.setAttribute('aria-checked', btn.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
    }));
    // 键盘热区：点击切换选中，多选结果写进隐藏输入框
    $$('[data-kb]', host).forEach(wrap => {
      const field = wrap.closest('.field');
      const input = field.querySelector('[data-param]');
      const countEl = field.querySelector('.kbmap-count');
      const keys = $$('.kbmap-key', wrap);
      const sync = () => {
        const selected = keys.filter(b => b.classList.contains('on')).map(b => b.dataset.key);
        input.value = selected.join(',');
        countEl.textContent = selected.length ? `已选 ${selected.length} 个键` : '未选择按键';
        countEl.classList.toggle('on', selected.length > 0);
      };
      wrap.addEventListener('click', (e) => {
        const key = e.target.closest('.kbmap-key');
        if (!key) return;
        key.classList.toggle('on');
        sync();
      });
      field.querySelector('[data-kb-clear]')?.addEventListener('click', () => { keys.forEach(b => b.classList.remove('on')); sync(); });
      sync();
    });
    $$('[data-exec]', host).forEach(btn => btn.addEventListener('click', () => executeCommand(session.deviceId, btn.dataset.exec, btn)));
  }

  /** 把驱动返回的结果翻成人话；完整 JSON 仍会写进指令日志 */
  function formatResult(result) {
    if (result == null) return '完成';
    if (typeof result !== 'object') return String(result);
    if (typeof result.summary === 'string' && result.summary) return result.summary;
    const bits = [];
    const add = (label, text) => { if (text !== '' && text != null) bits.push(`${label}：${text}`); };
    const truncate = (text, n = 48) => (String(text).length > n ? String(text).slice(0, n) + '…' : String(text));
    if (result.effect) add('效果', result.effect);
    if (result.speed != null) add('速度', result.speed);
    if (result.brightness != null) add('亮度', result.brightness);
    if (result.rainbow != null) add('多彩', result.rainbow ? '是' : '否');
    if (result.color) add('颜色', result.color);
    if ('backup' in result) add('备份', result.backup ? '有' : '暂无');
    if (result.restored != null) add('已恢复', result.restored ? '是' : '否');
    if (Array.isArray(result.changed)) {
      add('改动', result.changed.length > 2 ? `${result.changed.slice(0, 2).join('；')}…共 ${result.changed.length} 项` : result.changed.join('；'));
    } else if (typeof result.changed === 'number') {
      add('改动', `${result.changed} 个键`);
    }
    if (result.count != null) add('数量', result.count);
    if (result.note) add('说明', result.note);
    if (result.bytes != null) add('字节', result.bytes);
    if (result.block) add('数据块', result.block);
    if (result.hex) add('数据', truncate(result.hex));
    if (result.sent) add('已发送', truncate(result.sent, 32));
    if (result.reply) add('回包', truncate(result.reply, 32));
    if (result.model) add('型号', result.model);
    if (result.text) add('文本', result.text);
    if (result.more) add('其余', `${result.more} 项`);
    // 驱动没专门格式化过的基础字段，按 key: value 兜底
    const handled = new Set(['effect', 'speed', 'brightness', 'rainbow', 'color', 'backup', 'restored', 'changed', 'count', 'note', 'bytes', 'block', 'hex', 'sent', 'reply', 'model', 'text', 'more', 'summary', 'remapped', 'packets']);
    for (const [k, v] of Object.entries(result)) {
      if (handled.has(k) || v === null || v === undefined || typeof v === 'object' || v === '') continue;
      bits.push(`${k}：${v}`);
    }
    return bits.length ? bits.join(' · ') : '完成';
  }

  async function executeCommand(deviceId, command, button) {
    const card = button.closest('[data-cmd-card]');
    const params = {};
    $$('[data-param]', card).forEach(el => {
      const key = el.dataset.param.split('__')[1];
      params[key] = el.dataset.toggle ? el.getAttribute('aria-checked') === 'true' : el.value;
    });
    // 用会话的命令列表：驱动实例可能按当前连接裁剪过
    const def = DriverHost.getSession(deviceId)?.commands.find(c => c.id === command);
    if (def?.requireConfirm && Store.get('settings').confirmMacro) {
      const ok = await Dialog.confirm(`即将执行「${def.label}」，参数：\n${JSON.stringify(params, null, 2)}`, '确认执行', 'warning');
      if (!ok) return;
    }
    button.disabled = true;
    const slot = $('.result-slot', card);
    slot.textContent = '执行中…';
    try {
      const res = await DriverHost.execute(deviceId, command, params);
      slot.style.color = 'var(--c-success)';
      slot.textContent = `完成 · ${res.ms}ms · ${formatResult(res.result)}`;
      appendLog(`‹${def?.label || command}› 返回：${JSON.stringify(res.result)}`, 'info');   // 原始 JSON 留在指令日志里
      cmdCount++;
      $('#statCommands').textContent = String(Store.bumpCommand());
    } catch (e) {
      slot.style.color = 'var(--c-danger)';
      slot.textContent = '失败：' + e.message;
    } finally {
      button.disabled = false;
    }
  }

  function renderLogs() {
    const view = $('#logView');
    if (!logs.length) { view.innerHTML = '<div class="log-line"><span class="log-msg muted">暂无日志</span></div>'; return; }
    view.innerHTML = logs.map(l => `<div class="log-line ${l.type || ''}"><span class="log-time">${l.time}</span><span class="log-msg">${escapeHtml(l.msg)}</span></div>`).join('');
    view.scrollTop = view.scrollHeight;
    $('#logCount').textContent = `${logs.length} 条`;
  }

  function appendLog(msg, type = '') {
    if (!Store.get('settings').keepLog) return;
    logs.push({ time: nowTime(), msg, type });
    const limit = Store.get('settings').logLimit || 200;
    if (logs.length > limit) logs.splice(0, logs.length - limit);
    if (currentPage === 'control') renderLogs();
  }

  /* ---------------- 渲染：概览 / 状态栏 ---------------- */
  function renderCapMatrix() {
    const host = $('#capMatrix');
    if (!host) return;
    const drivers = DriverHost.listDrivers();
    host.innerHTML = Object.keys(CAP_LABEL).map(c => {
      const n = drivers.filter(d => (d.capabilities || []).includes(c)).length;
      return `<div class="cap-tile ${n ? 'on' : ''}">${icon(CAP_ICON[c] || 'puzzle', 17)}
        <div style="min-width:0">
          <div class="cap-name">${CAP_LABEL[c]}</div>
          <div class="cap-foot">${n ? n + ' 个驱动声明' : '暂无驱动'}</div>
        </div>
      </div>`;
    }).join('');
  }

  function renderDashboard() {
    const bound = Store.get('devices');
    const drivers = DriverHost.listDrivers();
    const entries = inventoryEntries();
    let covered = 0, pending = 0, generic = 0;
    entries.forEach(e => {
      const st = inventoryStatus(e);
      if (st.kind === 'ok') covered++;
      else if (st.kind === 'bad') pending++;
      else generic++;
    });
    if ($('#heroDrivers')) $('#heroDrivers').textContent = String(drivers.length);
    if ($('#heroCovered')) $('#heroCovered').textContent = String(covered);
    if ($('#heroPending')) $('#heroPending').textContent = String(pending);
    if ($('#navRequestCount')) $('#navRequestCount').textContent = String(pending + generic);
    renderCapMatrix();

    $('#statDevices').textContent = String(bound.length);
    $('#statDrivers').textContent = String(drivers.length);
    $('#statCommands').textContent = String(Store.get('commandCount'));
    $('#navDeviceCount').textContent = String(bound.length);

    const recent = $('#recentDevices');
    if (!bound.length) {
      recent.innerHTML = `<div class="empty">${icon('devices',28)}<h3>暂无设备</h3></div>`;
    } else {
      recent.innerHTML = `<div class="grid grid-2">${bound.slice(0,4).map(d => {
        const online = !!runtime.get(d.id)?.online;
        return `<div class="device-row">
          <div class="device-icon ${online ? 'connected' : ''}" style="width:34px;height:34px">${icon(TRANSPORT_ICONS[d.transport] || 'devices',17)}</div>
          <div class="grow"><div class="name">${escapeHtml(DeviceAPI.repairMojibake(d.name))}</div><div class="meta">${TRANSPORT_LABELS[d.transport] || d.transport} · ${d.driverId ? escapeHtml(DriverHost.getDriver(d.driverId)?.meta?.name || '驱动已丢失') : '未绑定驱动'}</div></div>
          <span class="dot ${online ? 'on' : 'off'}"></span>
        </div>`;
      }).join('')}</div>`;
    }
  }

  function renderStatus() {
    const total = runtime.size;
    const online = Array.from(runtime.values()).filter(d => d.online && d.connection && d.connection.transport).length;
    $('#statusText').textContent = online ? `${online} 台设备在线`
      : (total ? `${total} 台设备已记录 · 均未连接` : '等待连接设备');
    $('#statusLatency').textContent = `设备 ${online}/${total}`;
    $('#statusDot').className = 'dot ' + (online ? 'on' : 'off');
  }

  /* ---------------- 模板工坊 ---------------- */
  function collectTemplate() {
    return {
      name: $('#tplName').value.trim(),
      id: $('#tplId').value.trim(),
      category: $('#tplCategory').value,
      transport: $('#tplTransport').value,
      desc: $('#tplDesc').value.trim(),
      capabilities: $$('#capList input:checked').map(i => i.value),
      extra: $('#tplExtra').value.trim()
    };
  }

  /** 按当前表单生成提示词 */
  function generatePrompt() {
    const cfg = collectTemplate();
    if (!cfg.name) { toast('请填写设备名称', 'warning'); return; }
    if (!/^[a-z0-9-]+$/.test(cfg.id)) { toast('驱动 ID 只能用小写字母、数字和短横线', 'warning'); return; }
    const prompt = TemplateEngine.generate(cfg);
    $('#promptView').textContent = prompt;
    $('#promptLen').textContent = String(prompt.length);
    $('#step2').classList.add('done');
    Store.update(s => { s.templates = [cfg, ...(s.templates || []).filter(t => t.id !== cfg.id)].slice(0, 12); });
    toast('提示词已生成', 'success');
  }

  function initTemplates() {
    $$('#capList .cap-chip').forEach(chip => {
      const box = $('input', chip);
      chip.classList.toggle('on', box.checked);
      box.addEventListener('change', () => chip.classList.toggle('on', box.checked));
    });

    $('#btnPickDevice')?.addEventListener('click', openProbeDialog);
    $('#btnGenPromptTop')?.addEventListener('click', () => generatePrompt());

    $('#btnGenPrompt').addEventListener('click', () => generatePrompt());

    $('#btnCopyPrompt').addEventListener('click', async () => {
      const text = $('#promptView').textContent;
      if (!text || text.startsWith('填写左侧')) { toast('请先生成提示词', 'warning'); return; }
      try {
        await navigator.clipboard.writeText(text);
        $('#step3').classList.add('done');
        toast('提示词已复制到剪贴板', 'success');
      } catch (e) {
        const ta = document.createElement('textarea');
        ta.value = text; document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy'); ta.remove();
        if (ok) { $('#step3').classList.add('done'); toast('提示词已复制', 'success'); }
        else toast('复制失败，请手动选中文本复制', 'error');
      }
    });

    $('#btnDownloadPrompt').addEventListener('click', () => {
      const text = $('#promptView').textContent;
      if (!text || text.startsWith('填写左侧')) { toast('请先生成提示词', 'warning'); return; }
      downloadFile(text, `pagesteer-prompt-${collectTemplate().id || 'device'}.txt`);
      toast('提示词已下载', 'success');
    });

    $('#btnSaveTpl').addEventListener('click', () => {
      const cfg = collectTemplate();
      Store.update(s => { s.templates = [cfg, ...(s.templates || []).filter(t => t.id !== cfg.id)].slice(0, 12); });
      toast('模板已保存到本地', 'success');
    });

    $('#btnPickFile').addEventListener('click', () => $('#driverFile').click());
    $('#driverFile').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      $('#driverCode').value = await file.text();
      toast('文件已读入，点击「校验并加载」', 'info');
    });

    $('#btnImportDriver').addEventListener('click', async () => {
      const code = $('#driverCode').value;
      try {
        const ids = DriverHost.loadCustom(code);
        renderDrivers(); renderDashboard();
        await Dialog.alert(`驱动加载成功：\n${ids.map(id => '· ' + id).join('\n')}\n\n现在可以在「设备管理」里为新设备绑定它，或在「驱动库」查看详情。`, '导入成功', 'success');
        $('#driverCode').value = '';
      } catch (e) {
        await Dialog.alert(`加载失败：${e.message}\n\n请确认 AI 输出的是完整、未经删改的 JavaScript 代码。`, '导入失败', 'danger');
      }
    });
  }

  /* ---------------- 设置 ---------------- */
  function initSettings() {
    const s = Store.get('settings');
    $('#setTransport').value = s.defaultTransport || 'hid';
    $('#setAutoConnect').setAttribute('aria-checked', String(!!s.autoConnect));
    $('#setConfirmMacro').setAttribute('aria-checked', String(!!s.confirmMacro));
    $('#setKeepLog').setAttribute('aria-checked', String(!!s.keepLog));
    $$('.switch').forEach(sw => sw.addEventListener('click', () => {
      sw.setAttribute('aria-checked', sw.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
    }));

    $('#btnApplySettings').addEventListener('click', async () => {
      const payload = {
        defaultTransport: $('#setTransport').value,
        autoConnect: $('#setAutoConnect').getAttribute('aria-checked') === 'true',
        confirmMacro: $('#setConfirmMacro').getAttribute('aria-checked') === 'true',
        keepLog: $('#setKeepLog').getAttribute('aria-checked') === 'true'
      };
      try {
        await Store.saveSettings(payload);
        toast('设置已保存到服务端', 'success');
      } catch (e) {
        toast('保存失败：' + e.message, 'error');
      }
    });

    $('#btnReconnect').addEventListener('click', showCapabilityDialog);
    $('#dashTest').addEventListener('click', showCapabilityDialog);

    $('#btnExportAll').addEventListener('click', () => {
      downloadFile(Store.exportJSON(), `pagesteer-backup-${Date.now()}.json`, 'application/json;charset=utf-8');
      toast('配置已导出', 'success');
    });

    // 导入配置
    const importBtn = $('#btnImportAll');
    const importFile = $('#importFile');
    if (importBtn && importFile) {
      importBtn.addEventListener('click', () => importFile.click());
      importFile.addEventListener('change', async () => {
        const file = importFile.files && importFile.files[0];
        importFile.value = '';
        if (!file) return;
        let text;
        try { text = await file.text(); }
        catch (e) { toast('读取文件失败：' + e.message, 'error'); return; }
        let parsed;
        try { parsed = JSON.parse(text); }
        catch (_) { toast('不是合法的 JSON 备份文件', 'error'); return; }
        const dt = parsed && parsed.devices ? parsed.devices.length : 0;
        const dc = parsed && parsed.customDrivers ? parsed.customDrivers.length : 0;
        const dr = parsed && parsed.requests ? parsed.requests.length : 0;
        const ok = await Dialog.confirm(
          `将导入 ${dt} 台设备绑定、${dc} 个自定义驱动、${dr} 条适配需求，并覆盖当前本地配置。确定继续吗？`,
          '导入配置', 'warning');
        if (!ok) return;
        try {
          await Store.importJSON(text);
          for (const d of DriverHost.listDrivers().filter(x => !x.builtin)) DriverHost.unregister(d.id);
          DriverHost.restoreCustom();
          renderDevices(); renderDrivers(); renderInventory(); renderDashboard(); renderControl(); renderStatus();
          toast('配置已导入，正在刷新页面…', 'success');
          setTimeout(() => location.reload(), 900);
        } catch (e) {
          toast('导入失败：' + e.message, 'error');
        }
      });
    }

    $('#btnReset').addEventListener('click', async () => {
      const ok = await Dialog.confirm('这将清除所有设备绑定、自定义驱动和模板，恢复到初始状态。此操作不可撤销，确定继续吗？', '恢复默认设置', 'danger');
      if (!ok) return;
      for (const id of Array.from(runtime.keys())) {
        try { await DriverHost.unbind(id); await runtime.get(id).connection.close(); } catch (_) {}
        runtime.delete(id);
      }
      for (const d of DriverHost.listDrivers().filter(d => !d.builtin)) DriverHost.removeCustom(d.id);
      try {
        await Store.reset();
        renderDevices(); renderDrivers(); renderControl(); renderDashboard(); renderStatus();
        toast('已恢复默认设置', 'success');
      } catch (e) {
        toast('重置失败：' + e.message, 'error');
      }
    });

    $('#btnHelp').addEventListener('click', showHelp);
    $('#statusHelp').addEventListener('click', showHelp);
  }

  async function showHelp() {
    await Dialog.alert(`
      <div style="font-size:12.5px;line-height:1.8">
        <div><strong>1. 打开页面</strong></div>
        <div class="muted">页面由 PHP 渲染，必须通过 PHP 服务访问。双击项目根目录的 <span class="mono">start.bat</span>，或在命令行执行 <span class="mono">php -S localhost:8080</span>，然后访问 <span class="mono">http://localhost:8080</span>。</div>
        <div style="margin-top:10px"><strong>2. 连接设备</strong></div>
        <div class="muted">在「设备管理」点「连接新设备」，选择 WebHID / Bluetooth / Serial / USB，在系统弹窗里勾选设备。页面中部的「专用驱动」列出了内置已适配的型号，点它的「连接设备」时选择器只会列出对应设备，连上后自动绑定。</div>
        <div style="margin-top:10px"><strong>3. 驱动库自动匹配</strong></div>
        <div class="muted">设备连上后平台会立刻在驱动库里检索：先比 VID:PID，再比设备名关键词，最后看 HID 用途。命中专用驱动就自动绑定并提示命中原因；只有通用驱动时让你确认；完全没收录就引导你到模板工坊生成。你手动选过的驱动会被记住，下次连接这台设备直接套用。设备管理页右上角的「查询驱动库」可以对所有已授权设备做一次批量检索。</div>
        <div style="margin-top:10px"><strong>4. 设备库与适配需求</strong></div>
        <div class="muted">「设备库」把连接过、登记过的设备汇总成一张覆盖表：哪台已有专用驱动、哪台只有通用驱动、哪台还是缺口一目了然。缺口设备可以一键预填模板去生成驱动；连接时没匹配上也会自动登记到需求池，不会漏掉。</div>
        <div style="margin-top:10px"><strong>5. 自定义驱动</strong></div>
        <div class="muted">在「模板工坊」描述设备并生成提示词，发给 AI，把返回的代码粘回来加载即可。提示词里已要求 AI 声明 <span class="mono">meta.match</span>，这样新驱动下次能自动认领它对应的设备。</div>
        <div style="margin-top:10px"><strong>6. 测试台</strong></div>
        <div class="muted">键盘测试会画出 60% 键位图并统计连击，鼠标测试记录按键、滚轮与移动距离，HID 报告监视显示已连接设备上报的原始 input report。前两个不需要连接设备，用来先排除硬件问题。</div>
        <div style="margin-top:10px"><strong>关于系统级输入</strong></div>
        <div class="muted">浏览器不允许网页把鼠标当系统鼠标移动光标。本平台控制的是设备本身（报告、特征值、串口数据、宏与灯效）。</div>
      </div>`, '使用说明', 'info');
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    /* ---------- 设备库 / 测试台交互 ---------- */
    document.addEventListener('click', async (e) => {
      const tabBtn = e.target.closest('#testerTabs .tab');
      if (tabBtn) { switchTesterTab(tabBtn.dataset.tab); return; }

      const t = e.target.closest('[data-inv-generate],[data-inv-request],[data-inv-req-generate],[data-inv-req-del]');
      if (!t) return;

      if (t.dataset.invGenerate !== undefined) {
        const entry = invCache[Number(t.dataset.invGenerate)];
        if (!entry) return;
        prefillTemplateFromDevice(
          { name: entry.name, transport: entry.transport, vendorId: entry.vendorId, productId: entry.productId, meta: {} },
          DriverMatcher.describe({ name: entry.name, transport: entry.transport, vendorId: entry.vendorId, productId: entry.productId }),
          { message: `已按「${entry.name}」填好模板，点「生成提示词」复制给 AI` }
        );
        return;
      }

      if (t.dataset.invRequest !== undefined) {
        const entry = invCache[Number(t.dataset.invRequest)];
        if (!entry) return;
        await submitInventoryRequest({
          name: entry.name, transport: entry.transport,
          vendorId: entry.vendorId, productId: entry.productId,
          note: '', source: 'manual'
        });
        return;
      }

      if (t.dataset.invReqGenerate) {
        const r = (Store.get('requests') || []).find(x => x.id === t.dataset.invReqGenerate);
        if (!r) return;
        prefillTemplateFromDevice(
          { name: r.name, transport: r.transport, vendorId: r.vendorId || null, productId: r.productId || null, meta: {} },
          DriverMatcher.describe({ name: r.name, transport: r.transport, vendorId: r.vendorId || null, productId: r.productId || null }),
          { message: `已按需求「${r.name}」填好模板` }
        );
        return;
      }

      if (t.dataset.invReqDel) {
        const ok = await Dialog.confirm('从需求池里删掉这条记录？设备本身不受影响。', '删除需求', 'warning');
        if (!ok) return;
        try {
          await Store.removeRequest(t.dataset.invReqDel);
          renderInventory(); renderDashboard();
          toast('需求已删除', 'success');
        } catch (err) {
          toast('删除失败：' + err.message, 'error');
        }
      }
    });

    /* ---------- 测试台：键盘事件 ---------- */
    window.addEventListener('keydown', (e) => {
      if (currentPage !== 'tester' || testerTab !== 'keyboard') return;
      if (e.repeat) return;
      const code = e.code || e.key;
      const now = performance.now();
      const el = keyEl(code);
      if (el) {
        el.classList.add('down', 'hit');
        const n = (kbState.counts.get(code) || 0) + 1;
        kbState.counts.set(code, n);
        const badge = el.querySelector('.kb-count');
        if (badge) badge.textContent = n > 1 ? String(n) : '';
        const last = kbState.lastAt.get(code) || 0;
        if (last && now - last < 60) {
          kbState.chatter.add(code);
          el.classList.add('chatter');
        }
        kbState.lastAt.set(code, now);
      }
      kbState.presses++;
      $('#kbLast').textContent = code.length > 12 ? code.slice(0, 12) + '…' : code;
      $('#kbLastKey').textContent = `${e.key} · ${e.code}`;
      pushKbLog(`${code}  ·  ${e.key}`);
      renderKbStats();
    });

    window.addEventListener('keyup', (e) => {
      if (currentPage !== 'tester') return;
      const el = keyEl(e.code || e.key);
      if (el) el.classList.remove('down');
    });

    window.addEventListener('blur', () => {
      $$('#kbBoard .kb-key.down').forEach(k => k.classList.remove('down'));
    });

    /* ---------- 已有：驱动 / 控制台（设备卡片上的操作由 js/devices-page.js 处理） ---------- */
    document.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-driver-detail],[data-driver-delete]');
      if (!t) return;

      if (t.dataset.driverDetail) showDriverDetail(t.dataset.driverDetail);
      if (t.dataset.driverDelete) {
        const id = t.dataset.driverDelete;
        const ok = await Dialog.confirm('删除这个自定义驱动？已绑定它的设备需要重新选择驱动。', '删除驱动', 'danger');
        if (ok) { DriverHost.removeCustom(id); renderDrivers(); renderDashboard(); toast('驱动已删除', 'success'); }
      }
    });

    $('#btnScan').addEventListener('click', () => openConnectDialog(Store.get('settings').defaultTransport || 'hid'));
    const checkBtn = $('#btnMatchCheck');
    if (checkBtn) checkBtn.addEventListener('click', queryDriverLibrary);
    $('#btnRefreshDrivers').addEventListener('click', () => { renderDrivers(); toast('驱动库已刷新', 'success'); });
    $('#btnDisconnect').addEventListener('click', () => { if (selectedDeviceId) disconnectDevice(selectedDeviceId); });
    $('#ctrlDevice').addEventListener('change', e => { selectedDeviceId = e.target.value || null; renderControl(); });

    // 驱动事件 → 界面
    DriverHost.on('log', ({ msg, type }) => appendLog(msg, type));
    DriverHost.on('command', () => { cmdCount++; });
    DriverHost.on('driversChanged', () => { renderDrivers(); renderDashboard(); });
    DriverHost.on('sessionsChanged', () => { renderControl(); });
    DriverHost.on('deviceData', ({ deviceId, packet }) => {
      if (deviceId !== selectedDeviceId) return;
      const view = $('#dataView');
      const lines = (view._lines || []);
      lines.unshift(`${nowTime()}  [${packet.reportId != null ? 'report ' + packet.reportId : packet.characteristic || 'data'}]  ${packet.hex}  (${packet.length}B)`);
      view._lines = lines.slice(0, 40);
      view.textContent = view._lines.join('\n');
    });
    DriverHost.on('driverEvent', ({ deviceId, event, data }) => {
      if (event !== 'state') return;
      deviceState.set(deviceId, data);       // 不管当前选中哪台，都记下来
      updateCtrlState(deviceId, data);
    });
    // 概览快捷入口
    const dashConnect = $('#dashConnect');
    if (dashConnect) dashConnect.addEventListener('click', () => openConnectDialog(Store.get('settings').defaultTransport || 'hid'));
    const dashDemo = $('#dashDemo');
    if (dashDemo) dashDemo.addEventListener('click', () => establishConnection('demo', {}));

    // 设备库
    const invRefresh = $('#btnInvRefresh');
    if (invRefresh) invRefresh.addEventListener('click', () => { renderInventory(); renderDashboard(); toast('设备库已刷新', 'success'); });
    const invProbe = $('#btnInvProbe');
    if (invProbe) invProbe.addEventListener('click', probeIntoInventory);
    const invAdd = $('#btnInvAdd');
    if (invAdd) invAdd.addEventListener('click', async () => {
      const name = $('#invName').value.trim();
      if (!name) { toast('先填一下设备名称', 'warning'); $('#invName').focus(); return; }
      await submitInventoryRequest({
        name,
        transport: $('#invTransport').value,
        vendorId: parseHexId($('#invVid').value),
        productId: parseHexId($('#invPid').value),
        note: $('#invNote').value.trim(),
        source: 'manual'
      });
      ['#invName', '#invVid', '#invPid', '#invNote'].forEach(s => { const el = $(s); if (el) el.value = ''; });
    });

    // 测试台
    const testerReset = $('#btnTesterReset');
    if (testerReset) testerReset.addEventListener('click', resetTester);
    window.addEventListener('resize', () => { if (testerTab === 'mouse') sizeMouseCanvas(); });

    // HID 报告监视：任一已绑定驱动的设备上报都进这里
    DriverHost.on('deviceData', ({ deviceId, packet }) => {
      const d = runtime.get(deviceId);
      const line = `${nowTime()}  ${d ? d.name : deviceId}  [${packet.reportId != null ? 'report ' + packet.reportId : packet.characteristic || 'data'}]  ${packet.hex}  (${packet.length}B)`;
      hidState.lines.unshift(line);
      hidState.lines = hidState.lines.slice(0, 80);
      hidState.count++;
      const hc = $('#hidCount');
      if (hc) hc.textContent = `${hidState.count} 包`;
      if (currentPage === 'tester' && testerTab === 'hid') {
        const s = $('#hidStream');
        if (s) { s.textContent = hidState.lines.join('\n'); s.scrollTop = 0; }
      }
    });

    DriverHost.on('deviceClosed', () => renderStatus());
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    initNav();
    bindEvents();
    initTemplates();
    initSettings();
    // 被内置驱动接管的旧自定义驱动不再加载，设备记录里的引用已在 restoreCustom 里改指向内置驱动
    const adopted = DriverHost.restoreCustom();
    DevicesPage.init({
      runtime,
      toast,
      isPageActive: () => currentPage === 'devices',
      transportIcons: TRANSPORT_ICONS,
      transportLabels: TRANSPORT_LABELS,
      openConnectDialog,
      establishConnection,
      disconnectDevice,
      removeDevice,
      changeDriver,
      editDevicePreview,
      openControl
    });

    // 恢复已保存的设备记录（不自动连接，需用户确认，避免权限打扰）
    for (const saved of Store.get('devices')) {
      if (!runtime.has(saved.id)) runtime.set(saved.id, offlineStub(saved));
    }

    renderCapability();
    renderDashboard();
    renderDevices();
    renderDrivers();
    renderControl();
    renderStatus();
    renderLogs();
    // 支持 ?page=inventory 之类的深链接，刷新后停在原来的页面
    const params = new URLSearchParams(location.search);
    const wanted = params.get('page');
    goto(PAGE_TITLES[wanted] ? wanted : 'dashboard');
    const wantedTab = params.get('tab');
    if (wanted === 'tester' && ['keyboard', 'mouse', 'hid'].includes(wantedTab)) switchTesterTab(wantedTab);

    // 服务端存储状态
    const boot = window.__PAGESTEER__ || {};
    const serverEl = $('#statusServer');
    if (serverEl) {
      serverEl.textContent = boot.storeError ? '服务端存储异常' : '服务端 已连接';
      serverEl.style.color = boot.storeError ? 'var(--c-danger)' : 'var(--c-success)';
    }
    Store.onStatus(({ ok, message, mode }) => {
      if (!serverEl) return;
      const local = mode === false;
      serverEl.textContent = ok
        ? `${local ? '本地' : '服务端'} ${message || '已存储'}`
        : (local ? '本地 保存失败' : '服务端 保存失败');
      serverEl.style.color = ok ? 'var(--c-success)' : 'var(--c-danger)';
      serverEl.title = message || '';
    });
    // 探测异步落定；若状态事件早于监听注册，这里再校正一次来源标签
    setTimeout(() => {
      if (serverEl && Store.mode && Store.mode() === false && serverEl.textContent === '服务端 已连接') {
        serverEl.textContent = '本地 已就绪';
      }
    }, 400);
    if (boot.storeError) {
      setTimeout(() => toast('服务端存储异常：' + boot.storeError + '。数据将无法持久化。', 'error', 8000), 900);
    }

    if (!DeviceAPI.capabilities().secure) {
      setTimeout(() => toast('当前不是安全上下文，设备 API 不可用。请用 localhost 或 HTTPS 打开。', 'warning', 6000), 900);
    }

    if (adopted.replaced.length) {
      const names = adopted.replaced.map(id => DriverHost.getDriver(id)?.meta.name || id);
      setTimeout(() => toast(`已用内置驱动接管 ${names.length} 个旧的自定义驱动：${names.join('、')}`, 'info', 7000), 1800);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
