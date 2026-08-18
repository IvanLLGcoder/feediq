/* Hover tooltip. One instance at a time, fixed-positioned next to its anchor.
 * Content is always built as DOM nodes / textContent — never an HTML string. */

let tipEl = null;
let suppressed = false;

/**
 * Position `el` under `anchor`, flipping above when it would overflow the
 * viewport bottom and clamping to the right edge.
 * @param {HTMLElement} el
 * @param {Element} anchor
 */
export function placeNear(el, anchor) {
  const r = anchor.getBoundingClientRect();
  const er = el.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - er.width - 12))}px`;
  const below = r.bottom + 8;
  el.style.top = `${below + er.height > window.innerHeight ? Math.max(8, r.top - er.height - 8) : below}px`;
}

/**
 * Suppress tooltips while a modal-ish surface (rating popover) is open.
 * @param {boolean} value
 */
export function setTipSuppressed(value) {
  suppressed = !!value;
  if (suppressed) hideTip();
}

/** @returns {boolean} */
export function isTipVisible() {
  return !!tipEl;
}

/**
 * Show a tooltip whose body is produced by `build(container)`; the container is
 * a plain div the caller fills with nodes/text.
 * @param {Element} anchor
 * @param {(el: HTMLElement) => void} build
 * @returns {?HTMLElement}
 */
export function showTip(anchor, build) {
  if (suppressed || !anchor || !anchor.isConnected) return null;
  hideTip();
  tipEl = document.createElement('div');
  tipEl.className = 'fiq-tip';
  build(tipEl);
  document.body.appendChild(tipEl);
  placeNear(tipEl, anchor);
  return tipEl;
}

/**
 * Show a plain-text tooltip (used for fact-check pill details).
 * @param {Element} anchor
 * @param {string} text
 */
export function showTipText(anchor, text) {
  return showTip(anchor, (el) => { el.textContent = String(text ?? ''); });
}

/** Remove the tooltip, if any. */
export function hideTip() {
  if (tipEl) {
    tipEl.remove();
    tipEl = null;
  }
}
