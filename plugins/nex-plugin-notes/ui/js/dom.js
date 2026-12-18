// Small DOM helpers shared by every Notes module.

export function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

export function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function escapeHTML(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function icon(name) {
  const glyphs = {
    book: '📖',
    file: '📄',
    folder: '📁',
    folderOpen: '📂',
    chevronRight: '▸',
    chevronDown: '▾',
    vault: '🗂',
    trash: '🗑',
    more: '⋯',
    close: '✕',
    copy: '⧉',
  };
  return glyphs[name] || '';
}

export function formatDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function timestampSlug(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

// --- Modal helpers -------------------------------------------------------

let modalBackdrop = null;

export function closeModal() {
  if (modalBackdrop && modalBackdrop.parentNode) modalBackdrop.parentNode.removeChild(modalBackdrop);
  modalBackdrop = null;
  document.removeEventListener('keydown', onModalKeydown, true);
}

function onModalKeydown(e) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeModal();
  }
}

export function openModal({ title, subtitle, body, footer, width = 460, onClose }) {
  closeModal();
  const dialog = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', style: `max-width:${width}px` },
    h('div', { class: 'modal-head' },
      h('div', { class: 'modal-titles' },
        h('div', { class: 'modal-title', text: title }),
        subtitle ? h('div', { class: 'modal-subtitle', text: subtitle }) : null,
      ),
      h('button', { class: 'icon-btn modal-close', title: 'Close', text: icon('close'), onclick: () => { closeModal(); if (onClose) onClose(); } }),
    ),
    h('div', { class: 'modal-body' }, body),
    footer ? h('div', { class: 'modal-footer' }, footer) : null,
  );
  modalBackdrop = h('div', {
    class: 'modal-backdrop',
    onclick: (e) => {
      if (e.target === modalBackdrop) { closeModal(); if (onClose) onClose(); }
    },
  }, dialog);
  document.body.appendChild(modalBackdrop);
  document.addEventListener('keydown', onModalKeydown, true);
  const focusable = dialog.querySelector('input, textarea, select, button.primary-btn');
  if (focusable) focusable.focus();
  return dialog;
}

export function promptModal({ title, subtitle, label, value = '', placeholder = '', confirmLabel = 'OK', validate }) {
  return new Promise((resolve) => {
    let input;
    const submit = () => {
      const val = input.value.trim();
      if (validate) {
        const err = validate(val);
        if (err) {
          errNode.textContent = err;
          return;
        }
      }
      closeModal();
      resolve(val);
    };
    const errNode = h('div', { class: 'form-error' });
    input = h('input', {
      class: 'text-input',
      type: 'text',
      value,
      placeholder,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } },
    });
    openModal({
      title,
      subtitle,
      body: h('div', { class: 'form' },
        label ? h('label', { class: 'form-label', text: label }) : null,
        input,
        errNode,
      ),
      footer: [
        h('button', { class: 'btn', text: 'Cancel', onclick: () => { closeModal(); resolve(null); } }),
        h('button', { class: 'btn primary-btn', text: confirmLabel, onclick: submit }),
      ],
      onClose: () => resolve(null),
    });
  });
}

export function confirmModal({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    openModal({
      title,
      body: h('div', { class: 'modal-text', text: message }),
      footer: [
        h('button', { class: 'btn', text: 'Cancel', onclick: () => { closeModal(); resolve(false); } }),
        h('button', {
          class: 'btn ' + (danger ? 'danger-btn' : 'primary-btn'),
          text: confirmLabel,
          onclick: () => { closeModal(); resolve(true); },
        }),
      ],
      onClose: () => resolve(false),
    });
  });
}

// Context menu helper (single instance, closes on outside click/scroll).
let ctxMenu = null;

export function closeContextMenu() {
  if (ctxMenu && ctxMenu.parentNode) ctxMenu.parentNode.removeChild(ctxMenu);
  ctxMenu = null;
  document.removeEventListener('click', closeContextMenu);
  window.removeEventListener('blur', closeContextMenu);
}

export function openContextMenu(x, y, items) {
  closeContextMenu();
  const menu = h('div', { class: 'context-menu', role: 'menu' });
  items.forEach((item) => {
    if (item === '-' || item.separator) {
      menu.appendChild(h('div', { class: 'context-menu-sep' }));
      return;
    }
    menu.appendChild(h('button', {
      class: 'context-menu-item' + (item.danger ? ' danger' : ''),
      disabled: !!item.disabled,
      onclick: (e) => {
        e.stopPropagation();
        closeContextMenu();
        item.onSelect();
      },
    }, item.label, item.hint ? h('span', { class: 'context-menu-hint', text: item.hint }) : null));
  });
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = Math.max(8, left) + 'px';
  menu.style.top = Math.max(8, top) + 'px';
  ctxMenu = menu;
  setTimeout(() => {
    document.addEventListener('click', closeContextMenu);
    window.addEventListener('blur', closeContextMenu);
  }, 0);
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {
    /* fall through to legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}
