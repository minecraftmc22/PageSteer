/* ==========================================================================
   自定义页内对话框 — 完全替代原生 alert / confirm / prompt
   所有方法返回 Promise，风格与 WinUI 3 ContentDialog 一致
   ========================================================================== */
(function (global) {
  'use strict';

  const root = document.getElementById('dialogRoot');
  let current = null;
  let keyHandler = null;

  function iconMarkup(type) {
    const map = { info: 'i-info', warning: 'i-warning', danger: 'i-error', question: 'i-sparkle', success: 'i-success' };
    const cls = type === 'warning' ? 'warning' : type === 'danger' ? 'danger' : '';
    return `<span class="dialog-icon ${cls}"><svg width="19" height="19"><use href="#${map[type] || 'i-info'}"/></svg></span>`;
  }

  function buildDialog({ type = 'info', title, message, html = '', input = null, buttons = [], wide = false }) {
    root.innerHTML = `
      <div class="dialog-scrim"></div>
      <div class="dialog-box${wide ? ' wide' : ''}" role="dialog" aria-modal="true">
        <div class="dialog-head">
          ${iconMarkup(type)}
          <div class="dialog-title">${title || ''}</div>
        </div>
        <div class="dialog-body">
          ${message ? `<p>${message}</p>` : ''}
          ${html}
          ${input ? `<div class="dialog-input"><input class="input" id="dlgInput" value="${input.value || ''}" placeholder="${input.placeholder || ''}" maxlength="${input.maxlength || 200}"></div>` : ''}
        </div>
        <div class="dialog-foot" id="dlgFoot"></div>
      </div>`;

    const foot = root.querySelector('#dlgFoot');
    buttons.forEach((b, idx) => {
      const btn = document.createElement('button');
      btn.className = 'btn ' + (b.kind || '');
      btn.textContent = b.label;
      btn.dataset.idx = String(idx);
      btn.addEventListener('click', () => resolveDialog(b.value));
      foot.appendChild(btn);
    });

    root.classList.add('open');
    requestAnimationFrame(() => {
      const first = foot.querySelector('.btn-accent') || foot.querySelector('.btn');
      if (first) first.focus();
      if (input) {
        const el = root.querySelector('#dlgInput');
        el.focus();
        el.select();
      }
    });
  }

  function resolveDialog(value) {
    if (!current) return;
    const done = current;
    current = null;
    root.classList.remove('open');
    if (keyHandler) { document.removeEventListener('keydown', keyHandler); keyHandler = null; }
    setTimeout(() => { if (!current) root.innerHTML = ''; }, 220);
    done(value);
  }

  function open(config) {
    if (current) resolveDialog(null);
    return new Promise((resolve) => {
      current = resolve;
      buildDialog(config);
      keyHandler = (e) => {
        if (!current) return;
        if (e.key === 'Escape') { e.preventDefault(); resolveDialog(null); }
        else if (e.key === 'Enter') {
          const foot = root.querySelector('#dlgFoot');
          const primary = foot.querySelector('.btn-accent') || foot.querySelector('.btn');
          if (primary) { e.preventDefault(); resolveDialog(primary.dataset.idx ? config.buttons[Number(primary.dataset.idx)].value : undefined); }
        }
      };
      document.addEventListener('keydown', keyHandler);
    });
  }

  global.Dialog = {
    alert(message, title = '提示', type = 'info') {
      return open({ type, title, message, buttons: [{ label: '确定', kind: 'btn-accent', value: true }] });
    },
    confirm(message, title = '确认操作', type = 'question') {
      return open({
        type, title, message,
        buttons: [
          { label: '取消', value: false },
          { label: '确定', kind: 'btn-accent', value: true }
        ]
      });
    },
    prompt(message, title = '输入', defaultValue = '', placeholder = '') {
      return new Promise((resolve) => {
        open({
          type: 'question', title, message,
          input: { value: defaultValue, placeholder },
          buttons: [
            { label: '取消', value: null },
            { label: '确定', kind: 'btn-accent', value: '__input__' }
          ]
        }).then((v) => {
          if (v !== '__input__') return resolve(null);
          const el = document.getElementById('dlgInput');
          resolve(el ? el.value : null);
          setTimeout(() => root.innerHTML = '', 220);
        });
      });
    },
    custom(config) { return open(config); },
    close() { if (current) resolveDialog(null); }
  };
})(window);
