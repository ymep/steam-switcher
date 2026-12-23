/**
 * Простой сортируемый список на pointer-событиях (без HTML5 drag-and-drop):
 * перетаскивание за [data-drag-handle] меняет порядок элементов в контейнере
 * и вызывает onReorder([...data-sort-id]).
 */
export function enableSortable(container, { itemSelector = '[data-sort-id]', handleSelector = '[data-drag-handle]', onReorder } = {}) {
  if (!container || container.dataset.sortableBound === '1') return;
  container.dataset.sortableBound = '1';

  container.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const handle = event.target.closest(handleSelector);
    if (!handle || !container.contains(handle)) return;
    const item = handle.closest(itemSelector);
    if (!item || item.parentElement !== container) return;
    event.preventDefault();

    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    item.classList.add('sortable-dragging');
    document.body.classList.add('sortable-dragging');

    const onMove = (ev) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 3) return;
      moved = true;
      const siblings = [...container.querySelectorAll(itemSelector)].filter((el) => el !== item);
      let before = null;
      for (const sibling of siblings) {
        const rect = sibling.getBoundingClientRect();
        if (ev.clientY < rect.top + rect.height / 2) { before = sibling; break; }
      }
      if (before) {
        if (item.nextElementSibling !== before) container.insertBefore(item, before);
      } else {
        const last = siblings[siblings.length - 1];
        if (last && item.previousElementSibling !== last) container.insertBefore(item, last.nextElementSibling);
      }
    };

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      item.classList.remove('sortable-dragging');
      document.body.classList.remove('sortable-dragging');
      if (!moved) return;
      const order = [...container.querySelectorAll(itemSelector)].map((el) => el.dataset.sortId);
      try { onReorder?.(order); } catch { /* ignore */ }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  });
}
