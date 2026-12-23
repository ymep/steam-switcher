import { icon } from './icons.js';
import { esc } from './utils.js';

/**
 * Собственное выпадающее меню вместо нативного <select>:
 * кнопка-триггер + всплывающий список в стиле контекстных меню приложения.
 */

let active = null;

export function closeSelectMenu() {
  if (!active) return;
  const state = active;
  active = null;
  state.menu.remove();
  document.removeEventListener('pointerdown', state.onOutside, true);
  document.removeEventListener('keydown', state.onKeyDown, true);
  window.removeEventListener('resize', state.onResize);
  state.trigger?.setAttribute('aria-expanded', 'false');
}

export function selectTriggerHtml({ id = '', key, value, options = [], label = '', className = '' }) {
  const current = options.find((option) => String(option.value) === String(value)) || options[0] || { label: '' };
  return `<button class="custom-select-trigger ${className}" ${id ? `id="${esc(id)}"` : ''} type="button" data-select-trigger="${esc(key)}" data-value="${esc(value ?? '')}" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(label || current.label || '')}">
    <span class="csel-label">${esc(current.label || '')}</span>
    ${icon('chevron-down', 13)}
  </button>`;
}

export function updateSelectTrigger(trigger, value, options = []) {
  if (!trigger) return;
  const current = options.find((option) => String(option.value) === String(value));
  trigger.dataset.value = String(value ?? '');
  const label = trigger.querySelector('.csel-label');
  if (label && current) label.textContent = current.label;
}

export function openSelectMenu(trigger, { options = [], value, onSelect, align = 'start', width = 0 } = {}) {
  if (!trigger) return;
  const sameTrigger = active && active.trigger === trigger;
  closeSelectMenu();
  if (sameTrigger) return;

  const menu = document.createElement('div');
  menu.className = 'row-menu select-menu';
  menu.id = 'select-menu';
  menu.setAttribute('role', 'listbox');
  menu.innerHTML = options.map((option) => {
    const selected = String(option.value) === String(value);
    return `<button class="menu-item select-option ${selected ? 'active' : ''}" type="button" role="option" aria-selected="${selected}" data-select-value="${esc(option.value)}">
      ${option.icon ? icon(option.icon, 14) : ''}
      <span>${esc(option.label)}</span>
      ${selected ? `<span class="select-check">${icon('check', 14)}</span>` : ''}
    </button>`;
  }).join('');
  (document.getElementById('menu-root') || document.body).appendChild(menu);

  const rect = trigger.getBoundingClientRect();
  const mw = Math.max(width || 0, Math.round(rect.width), 132);
  const mh = menu.offsetHeight;
  let x = align === 'end' ? rect.right - mw : rect.left;
  x = Math.max(10, Math.min(x, window.innerWidth - mw - 10));
  let y = rect.bottom + 5;
  if (y + mh > window.innerHeight - 10) {
    const above = rect.top - mh - 5;
    y = above >= 10 ? above : Math.max(10, window.innerHeight - mh - 10);
  }
  menu.style.left = `${Math.round(x)}px`;
  menu.style.top = `${Math.round(y)}px`;
  menu.style.width = `${mw}px`;
  trigger.setAttribute('aria-expanded', 'true');

  const pick = (rawValue) => {
    const option = options.find((item) => String(item.value) === String(rawValue));
    closeSelectMenu();
    updateSelectTrigger(trigger, option ? option.value : rawValue, options);
    try { onSelect?.(option ? option.value : rawValue, option); } catch { /* ignore */ }
  };
  menu.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-select-value]');
    if (!btn) return;
    pick(btn.dataset.selectValue);
  });

  const onOutside = (event) => {
    if (menu.contains(event.target) || trigger.contains(event.target)) return;
    closeSelectMenu();
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSelectMenu();
      trigger.focus?.();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const items = [...menu.querySelectorAll('[data-select-value]')];
      if (!items.length) return;
      let index = items.findIndex((item) => item === document.activeElement);
      index = event.key === 'ArrowDown' ? (index + 1) % items.length : (index <= 0 ? items.length - 1 : index - 1);
      items[index].focus();
    }
  };
  const onResize = () => closeSelectMenu();

  active = { menu, trigger, onOutside, onKeyDown, onResize };
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
  }, 0);
}

export function isSelectMenuOpen() {
  return Boolean(active);
}
