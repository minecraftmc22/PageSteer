/* ==========================================================================
   驱动库匹配引擎
   · 设备连接后自动在「同通信方式」的驱动库里检索有没有它的专用驱动
   · 匹配依据优先级：VID+PID 精确命中 > 厂商 ID > 设备名 > HID 用途
   · 结果分三级：专用驱动（设备级规则命中） / 通用驱动（仅同通信方式） / 未收录
   · 记住用户为某台设备选过的驱动，下次连接直接复用
   ========================================================================== */
(function (global) {
  'use strict';

  /* HID Generic Desktop 用途页里常见的 usage 编号 → 可读名 */
  const HID_USAGE = {
    1: { 2: 'mouse', 4: 'joystick', 5: 'gamepad', 6: 'keyboard', 7: 'keypad', 8: 'multi-axis' },
    12: { 1: 'consumer' }
  };

  /* 命中阈值：达到这个分数才算「专用驱动」，低于它只是通用驱动 */
  const DEDICATED_MIN = 30;

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function hex(v) {
    return v === null || v === undefined ? '—' : '0x' + Number(v).toString(16).padStart(4, '0').toUpperCase();
  }

  /* ---------------- 设备特征提取 ---------------- */

  function usagesOf(meta) {
    const out = new Set();
    for (const c of meta.collections || []) {
      const name = (HID_USAGE[Number(c.usagePage)] || {})[Number(c.usage)];
      if (name) out.add(name);
      const label = String(c.label || c.type || '').toLowerCase();
      if (label.includes('mouse') || label.includes('pointer')) out.add('mouse');
      if (label.includes('keyboard')) out.add('keyboard');
      if (label.includes('game') || label.includes('joystick')) out.add('gamepad');
    }
    return Array.from(out);
  }

  /** 把各种来源的设备对象（连接对象 / 已授权设备 / 保存记录）统一成特征描述 */
  function describe(device) {
    if (!device) return null;
    const meta = (device.meta && typeof device.meta === 'object') ? device.meta : (device || {});
    const transport = device.transport || meta.transport || 'unknown';
    return {
      id: device.id || '',
      name: String(device.name || meta.name || ''),
      transport,
      vendorId: num(device.vendorId != null ? device.vendorId : meta.vendorId),
      productId: num(device.productId != null ? device.productId : meta.productId),
      serialNumber: device.serialNumber || meta.serialNumber || '',
      usages: usagesOf(meta)
    };
  }

  /* ---------------- 驱动规则归一化 ---------------- */

  function arr(v) {
    if (v === null || v === undefined) return [];
    return Array.isArray(v) ? v : [v];
  }

  function ruleOf(meta) {
    const m = (meta && meta.match) || {};
    return {
      transports: arr(m.transports).map(String),
      vendorIds: arr(m.vendorIds).map(Number).filter(n => Number.isFinite(n) && n > 0),
      productIds: arr(m.productIds).map(Number).filter(n => Number.isFinite(n) && n > 0),
      namePatterns: arr(m.namePatterns).filter(p => typeof p === 'string' || p instanceof RegExp).slice(0, 10),
      usages: arr(m.usages).map(s => String(s).toLowerCase()).filter(Boolean),
      weight: Number(m.weight) || 0
    };
  }

  /** 驱动是否声明了「针对具体设备」的规则（而不是只声明通信方式） */
  function hasDeviceRule(rule) {
    return !!(rule.vendorIds.length || rule.productIds.length || rule.namePatterns.length || rule.usages.length);
  }

  /* ---------------- 打分 ---------------- */

  function score(meta, info) {
    const rule = ruleOf(meta);

    // 通信方式不兼容的直接排除
    if (rule.transports.length) {
      if (!rule.transports.includes(info.transport)) return null;
    } else if (meta.transport && meta.transport !== info.transport) {
      return null;
    }

    let value = 0;
    const reasons = [];

    const vidHit = info.vendorId !== null && rule.vendorIds.includes(info.vendorId);
    const pidHit = info.productId !== null && rule.productIds.includes(info.productId);
    // 驱动点名了具体型号，而这台设备不在名单里：不能当成这台设备的专用驱动
    const modelMiss = rule.productIds.length > 0 && info.productId !== null && !pidHit;

    if (vidHit && pidHit) {
      value += 120;
      reasons.push(`VID:PID ${hex(info.vendorId)}:${hex(info.productId)} 精确命中`);
    } else if (vidHit) {
      if (rule.productIds.length) {
        // 同一厂商的其它产品：Razer 的键盘不该被鼠标驱动认领
        value += 6;
        reasons.push(`仅厂商 ID ${hex(info.vendorId)} 相同，型号未收录`);
      } else {
        value += 45;
        reasons.push(`厂商 ID ${hex(info.vendorId)} 命中`);
      }
    } else if (pidHit) {
      if (rule.vendorIds.length) {
        // 驱动写明了厂商，这台设备却是别家的：产品 ID 撞号很常见，不足以认领
        value += 6;
        reasons.push(`仅产品 ID ${hex(info.productId)} 相同，厂商不同`);
      } else {
        value += 40;
        reasons.push(`产品 ID ${hex(info.productId)} 命中`);
      }
    }

    const nameLower = info.name.toLowerCase();
    for (const p of rule.namePatterns) {
      let hit = false;
      try {
        hit = p instanceof RegExp ? p.test(info.name) : (p !== '' && nameLower.includes(p.toLowerCase()));
      } catch (_) { hit = false; }
      if (hit) {
        value += 35;
        reasons.push(`设备名匹配「${p}」`);
        break;
      }
    }

    for (const u of rule.usages) {
      if (info.usages.includes(u)) {
        value += 30;
        reasons.push(`HID 用途 ${u} 命中`);
        break;
      }
    }

    if (!hasDeviceRule(rule)) {
      value += 10;
      reasons.push('同通信方式的通用驱动');
    }
    if (!meta.builtin) value += 5;   // 自定义 / AI 生成的驱动优先
    value += rule.weight;

    return { score: value, reasons, modelMiss };
  }

  /** 驱动是否点名了具体型号（声明了厂商 / 产品 ID）。
      只按名称关键词或 HID 用途匹配的不算——「mouse」「keyboard」这类词几乎每台设备都命中 */
  function isProductRule(meta) {
    const r = ruleOf(meta);
    return !!(r.vendorIds.length || r.productIds.length);
  }

  /* ---------------- 检索 ---------------- */

  /**
   * 在驱动库里为这台设备找驱动
   * @returns {{info, best, dedicated, candidates, exact}}
   */
  function resolve(device) {
    const info = describe(device);
    const list = (global.DriverHost && global.DriverHost.listDrivers()) || [];
    const candidates = [];

    if (info) {
      for (const meta of list) {
        const r = score(meta, info);
        if (!r) continue;
        const rule = ruleOf(meta);
        const hasRule = hasDeviceRule(rule);
        candidates.push({
          id: meta.id,
          name: meta.name,
          meta,
          score: r.score,
          reasons: r.reasons,
          // 声明了设备级规则且真的命中了，才算这个设备的专用驱动；
          // 驱动点名了别的型号（modelMiss）时，哪怕设备名碰巧相似也不算
          dedicated: hasRule && r.score >= DEDICATED_MIN && !r.modelMiss,
          // 只声明通信方式、没有设备级规则的通用驱动
          generic: !hasRule,
          // 点名了具体型号的驱动（内置的产品级驱动靠这个和通用驱动区分开）
          product: isProductRule(meta)
        });
      }
      candidates.sort((a, b) => b.score - a.score || (a.meta.builtin === b.meta.builtin ? 0 : (a.meta.builtin ? 1 : -1)));
    }

    const dedicated = candidates.filter(c => c.dedicated);
    return {
      info,
      best: candidates[0] || null,
      dedicated,
      candidates,
      exact: dedicated.length > 0
    };
  }

  /** 把驱动声明的适配规则说成人话，用于驱动库列表展示 */
  function rulesSummary(meta) {
    const r = ruleOf(meta);
    const out = [];
    r.vendorIds.forEach(v => out.push('VID ' + hex(v)));
    r.productIds.forEach(v => out.push('PID ' + hex(v)));
    r.namePatterns.forEach(p => out.push('名称含 ' + String(p)));
    r.usages.forEach(u => out.push('用途 ' + u));
    return out.length ? out : ['通用（' + (meta.transport || '任意') + '）'];
  }

  /* ---------------- 设备画像记忆 ---------------- */

  function profileKey(info) {
    if (!info) return '';
    const idPart = info.vendorId !== null
      ? `vid${info.vendorId}-pid${info.productId !== null ? info.productId : 'x'}`
      : info.name.toLowerCase().replace(/\s+/g, '-').slice(0, 48);
    return `${info.transport}:${idPart}`;
  }

  function getProfile(info) {
    const key = profileKey(info);
    if (!key) return null;
    const list = (global.Store && global.Store.get('deviceProfiles')) || [];
    const found = list.find(p => p && p.key === key);
    return found && found.driverId ? found : null;
  }

  function remember(info, driverId) {
    if (!info || !driverId || !global.Store) return;
    const key = profileKey(info);
    const entry = {
      key,
      driverId,
      name: info.name,
      transport: info.transport,
      vendorId: info.vendorId,
      productId: info.productId,
      at: Date.now()
    };
    global.Store.update(st => {
      const list = Array.isArray(st.deviceProfiles) ? st.deviceProfiles : [];
      st.deviceProfiles = [entry, ...list.filter(p => p && p.key !== key)].slice(0, 40);
    });
  }

  function forget(driverId) {
    if (!global.Store) return;
    global.Store.update(st => {
      const list = Array.isArray(st.deviceProfiles) ? st.deviceProfiles : [];
      st.deviceProfiles = list.filter(p => p && p.driverId !== driverId);
    });
  }

  global.DriverMatcher = {
    describe, resolve, score, rulesSummary, isProductRule,
    profileKey, getProfile, remember, forget,
    hex, ruleOf, DEDICATED_MIN
  };
})(window);
