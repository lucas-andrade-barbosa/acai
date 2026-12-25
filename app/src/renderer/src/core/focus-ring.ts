const MOVES = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])
const writes = (el: EventTarget | null): boolean => el instanceof HTMLElement && el.matches('input, textarea, select, [contenteditable="true"], [contenteditable="true"] *')

/**
 * The ring shows where the keyboard is, for whoever moves with it. Chromium also draws it on what was clicked, as soon as any key is
 * pressed, a shortcut or Shift included: after a click it waits for a key that moves. `data-pointer` turns it off in app.css, except
 * in fields.
 */
export function watchFocusRing(): void {
  const root = document.documentElement
  window.addEventListener('pointerdown', () => { root.dataset.pointer = '' }, true)
  window.addEventListener('keydown', (e) => { if (e.key === 'Tab' || (MOVES.has(e.key) && !writes(e.target))) delete root.dataset.pointer }, true)
}
