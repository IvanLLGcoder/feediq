const FOCUSABLE_SELECTOR =
  'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

/** @param {Element} dialog @returns {Element[]} */
export function modalFocusables(dialog) {
  return [...dialog.querySelectorAll(FOCUSABLE_SELECTOR)].filter((el) =>
    !el.disabled && !el.hidden && el.getAttribute?.('aria-hidden') !== 'true');
}

/**
 * Keep keyboard focus inside an open settings dialog.
 * @param {KeyboardEvent|any} event
 * @param {Element} dialog
 * @param {?Element} activeElement
 * @returns {boolean} whether focus was wrapped
 */
export function trapModalTab(event, dialog, activeElement) {
  if (!event || event.key !== 'Tab') return false;
  const focusable = modalFocusables(dialog);
  if (!focusable.length) {
    event.preventDefault();
    dialog.focus?.();
    return true;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (activeElement === first || !dialog.contains(activeElement))) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && (activeElement === last || !dialog.contains(activeElement))) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/** Restore the real opener when possible, with the settings gear as fallback. */
export function restoreModalFocus(opener, fallback) {
  const target = opener && opener.isConnected && typeof opener.focus === 'function'
    ? opener : fallback;
  target?.focus?.();
  return target || null;
}
