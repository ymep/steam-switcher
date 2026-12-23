import { icon } from './icons.js';
import { esc, normalizeHexColor } from './utils.js';

/**
 * Собственный color picker в стиле приложения (замена нативного <input type="color">):
 * поле насыщенности/яркости, слайдер оттенка, HEX и R/G/B, живое превью.
 */

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function hexToRgb(hex) {
  const value = normalizeHexColor(hex) || '#3b82f6';
  return {
    r: parseInt(value.slice(1, 3), 16),
    g: parseInt(value.slice(3, 5), 16),
    b: parseInt(value.slice(5, 7), 16),
  };
}

function rgbToHex({ r, g, b }) {
  const part = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

function rgbToHsv({ r, g, b }) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToRgb({ h, s, v }) {
  const hp = (((h % 360) + 360) % 360) / 60;
  const c = v * s;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hp < 1) [rn, gn, bn] = [c, x, 0];
  else if (hp < 2) [rn, gn, bn] = [x, c, 0];
  else if (hp < 3) [rn, gn, bn] = [0, c, x];
  else if (hp < 4) [rn, gn, bn] = [0, x, c];
  else if (hp < 5) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  const m = v - c;
  return { r: (rn + m) * 255, g: (gn + m) * 255, b: (bn + m) * 255 };
}

let popupState = null;

export function updateColorTrigger(trigger, value) {
  if (!trigger) return;
  const hex = normalizeHexColor(value) || '#3b82f6';
  trigger.dataset.value = hex;
  const swatch = trigger.querySelector('.color-swatch');
  if (swatch) swatch.style.setProperty('--swatch', hex);
  const code = trigger.querySelector('.accent-custom-code');
  if (code) code.textContent = hex.toUpperCase();
}

export function closeColorPicker() {
  if (!popupState) return;
  const state = popupState;
  popupState = null;
  state.popup.remove();
  document.removeEventListener('pointerdown', state.onOutside, true);
  document.removeEventListener('keydown', state.onKeyDown, true);
  window.removeEventListener('resize', state.onResize);
  state.trigger?.setAttribute('aria-expanded', 'false');
}

function placePopup(popup, trigger) {
  const rect = trigger.getBoundingClientRect();
  const pw = popup.offsetWidth || 252;
  const ph = popup.offsetHeight || 300;
  let x = rect.left;
  if (x + pw > window.innerWidth - 10) x = Math.max(10, rect.right - pw);
  let y = rect.bottom + 6;
  if (y + ph > window.innerHeight - 10) {
    const above = rect.top - ph - 6;
    y = above >= 10 ? above : Math.max(10, window.innerHeight - ph - 10);
  }
  popup.style.left = `${Math.round(x)}px`;
  popup.style.top = `${Math.round(y)}px`;
}

/**
 * Открывает popup выбора цвета рядом с trigger.
 * onInput(hex) — живое превью, onChange(hex) — фиксация значения, onCancel() — отмена (Esc).
 */
export function openColorPicker(trigger, options = {}) {
  if (!trigger) return;
  const sameTrigger = popupState && popupState.trigger === trigger;
  closeColorPicker();
  if (sameTrigger) return;

  const initial = normalizeHexColor(options.value) || '#3b82f6';
  let hsv = rgbToHsv(hexToRgb(initial));
  let current = initial;
  let committed = initial;

  const popup = document.createElement('div');
  popup.className = 'cp-pop';
  popup.id = 'color-picker-pop';
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-label', options.label || 'Выбор цвета');
  popup.innerHTML = `
    <div class="cp-head">
      <span class="cp-preview" data-cp-preview></span>
      <div class="cp-hex-wrap">
        <span class="cp-hash">#</span>
        <input class="cp-hex" data-cp-hex type="text" maxlength="7" spellcheck="false" autocomplete="off" aria-label="HEX">
      </div>
      <button class="cp-close" type="button" data-cp-close title="${esc(options.closeLabel || 'Готово')}" aria-label="${esc(options.closeLabel || 'Готово')}">${icon('check', 15)}</button>
    </div>
    <div class="cp-sv" data-cp-sv>
      <div class="cp-sv-white"></div>
      <div class="cp-sv-black"></div>
      <span class="cp-thumb" data-cp-sv-thumb></span>
    </div>
    <div class="cp-hue" data-cp-hue>
      <span class="cp-hue-thumb" data-cp-hue-thumb></span>
    </div>
    <div class="cp-fields">
      <label class="cp-field"><span>R</span><input data-cp-rgb="r" type="number" min="0" max="255" step="1" aria-label="R"></label>
      <label class="cp-field"><span>G</span><input data-cp-rgb="g" type="number" min="0" max="255" step="1" aria-label="G"></label>
      <label class="cp-field"><span>B</span><input data-cp-rgb="b" type="number" min="0" max="255" step="1" aria-label="B"></label>
    </div>
    <div class="cp-presets">
      ${['#3b82f6', '#7c5cf0', '#0d9488', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#64748b'].map((c) => `<button class="cp-preset" type="button" data-cp-preset="${c}" style="--swatch:${c}" title="${c.toUpperCase()}" aria-label="${c.toUpperCase()}"></button>`).join('')}
    </div>`;

  const root = document.getElementById('menu-root') || document.body;
  root.appendChild(popup);
  placePopup(popup, trigger);
  trigger.setAttribute('aria-expanded', 'true');

  const els = {
    preview: popup.querySelector('[data-cp-preview]'),
    hex: popup.querySelector('[data-cp-hex]'),
    sv: popup.querySelector('[data-cp-sv]'),
    svThumb: popup.querySelector('[data-cp-sv-thumb]'),
    hue: popup.querySelector('[data-cp-hue]'),
    hueThumb: popup.querySelector('[data-cp-hue-thumb]'),
    rgb: {
      r: popup.querySelector('[data-cp-rgb="r"]'),
      g: popup.querySelector('[data-cp-rgb="g"]'),
      b: popup.querySelector('[data-cp-rgb="b"]'),
    },
  };

  function render() {
    const rgb = hsvToRgb(hsv);
    current = rgbToHex(rgb);
    const hueColor = rgbToHex(hsvToRgb({ h: hsv.h, s: 1, v: 1 }));
    els.preview.style.background = current;
    els.sv.style.setProperty('--cp-hue', hueColor);
    els.svThumb.style.left = `${(hsv.s * 100).toFixed(2)}%`;
    els.svThumb.style.top = `${((1 - hsv.v) * 100).toFixed(2)}%`;
    els.svThumb.style.background = current;
    els.hueThumb.style.left = `${((hsv.h / 360) * 100).toFixed(2)}%`;
    if (document.activeElement !== els.hex) els.hex.value = current.slice(1).toUpperCase();
    if (document.activeElement !== els.rgb.r) els.rgb.r.value = String(Math.round(rgb.r));
    if (document.activeElement !== els.rgb.g) els.rgb.g.value = String(Math.round(rgb.g));
    if (document.activeElement !== els.rgb.b) els.rgb.b.value = String(Math.round(rgb.b));
  }

  function emitPreview() {
    updateColorTrigger(trigger, current);
    try { options.onInput?.(current); } catch { /* ignore */ }
  }

  function commit() {
    if (current === committed) return;
    committed = current;
    updateColorTrigger(trigger, current);
    try { options.onChange?.(current); } catch { /* ignore */ }
  }

  function setFromHex(hex) {
    const normalized = normalizeHexColor(hex);
    if (!normalized) return;
    hsv = rgbToHsv(hexToRgb(normalized));
    render();
    emitPreview();
  }

  function dragPlane(event) {
    const rect = els.sv.getBoundingClientRect();
    const s = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const v = 1 - clamp((event.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    hsv = { ...hsv, s, v };
    render();
    emitPreview();
  }

  function dragHue(event) {
    const rect = els.hue.getBoundingClientRect();
    const ratio = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    hsv = { ...hsv, h: ratio * 360 };
    render();
    emitPreview();
  }

  function bindDrag(el, move) {
    el.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const onMove = (ev) => move(ev);
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        commit();
      };
      move(event);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  bindDrag(els.sv, dragPlane);
  bindDrag(els.hue, dragHue);

  els.hex.addEventListener('input', () => {
    const raw = els.hex.value.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(raw)) {
      hsv = rgbToHsv(hexToRgb(`#${raw}`));
      render();
      emitPreview();
    }
  });
  els.hex.addEventListener('change', () => {
    const normalized = normalizeHexColor(els.hex.value.trim().startsWith('#') ? els.hex.value.trim() : `#${els.hex.value.trim()}`);
    if (normalized) { setFromHex(normalized); commit(); }
    else { els.hex.value = current.slice(1).toUpperCase(); }
  });
  els.hex.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); els.hex.blur(); }
  });

  for (const channel of ['r', 'g', 'b']) {
    const input = els.rgb[channel];
    const apply = () => {
      const rgb = hsvToRgb(hsv);
      rgb[channel] = clamp(Number(input.value) || 0, 0, 255);
      hsv = rgbToHsv(rgb);
      render();
      emitPreview();
    };
    input.addEventListener('input', apply);
    input.addEventListener('change', () => { apply(); commit(); });
  }

  popup.addEventListener('click', (event) => {
    const preset = event.target.closest('[data-cp-preset]');
    if (preset) {
      setFromHex(preset.dataset.cpPreset);
      commit();
      return;
    }
    if (event.target.closest('[data-cp-close]')) {
      commit();
      closeColorPicker();
    }
  });

  const onOutside = (event) => {
    if (popup.contains(event.target) || trigger.contains(event.target)) return;
    commit();
    closeColorPicker();
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      try { options.onInput?.(initial); } catch { /* ignore */ }
      updateColorTrigger(trigger, initial);
      try { options.onCancel?.(); } catch { /* ignore */ }
      closeColorPicker();
    }
  };
  const onResize = () => closeColorPicker();

  popupState = { popup, trigger, onOutside, onKeyDown, onResize };
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
  }, 0);

  render();
  emitPreview();
}

export function isColorPickerOpen() {
  return Boolean(popupState);
}

/** HTML кнопки-триггера для color picker (общий вид для настроек и кастомизации). */
export function colorTriggerHtml({ id = '', field, value, fallback = '#3b82f6', label = '', triggerLabel = '', className = '', codeAttr = '' }) {
  const hex = normalizeHexColor(value) || normalizeHexColor(fallback) || '#3b82f6';
  const attr = codeAttr ? ` ${codeAttr}` : '';
  return `<button class="accent-custom color-trigger ${className}" ${id ? `id="${esc(id)}"` : ''} type="button" data-color-trigger="${esc(field)}" data-value="${esc(hex)}" aria-haspopup="dialog" aria-expanded="false" aria-label="${esc(label || triggerLabel || '')}" title="${esc(label || triggerLabel || '')}">
    <span class="color-swatch" style="--swatch:${hex}"></span>
    <span class="accent-custom-code"${attr}>${hex.toUpperCase()}</span>
    <span class="accent-custom-label">${esc(triggerLabel || label || '')}</span>
  </button>`;
}
