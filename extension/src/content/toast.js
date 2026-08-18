/* Transient bottom-centre toast. Single instance: a new toast replaces the old
 * one so stacked notices can never cover the player controls. */

let toastEl = null;
let toastTimer = 0;

/**
 * Show a toast. Text is rendered with textContent only (callers may pass
 * strings derived from model output).
 * @param {string} text
 * @param {number} [ms] auto-dismiss delay
 * @returns {HTMLElement} the toast element
 */
export function showToast(text, ms = 6000) {
  hideToast();
  toastEl = document.createElement('div');
  toastEl.className = 'fiq-toast';
  toastEl.textContent = String(text ?? '');
  document.body.appendChild(toastEl);
  toastTimer = setTimeout(hideToast, ms);
  return toastEl;
}

/** Remove the current toast, if any. */
export function hideToast() {
  clearTimeout(toastTimer);
  toastTimer = 0;
  if (toastEl) {
    toastEl.remove();
    toastEl = null;
  }
}
