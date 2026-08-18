// A ~100-line stand-in for the DOM subset the content-script helpers touch.
//
// Not a browser: it supports exactly the selector forms the extension actually
// uses (tag names, `#id`, `.class`, `[attr]`, `[attr="v"]`, `[attr*="v"]` and
// comma-separated lists) so a test exercises the REAL selector strings rather
// than a lookup table keyed by them.

const SIMPLE_RE = /^([a-zA-Z][\w-]*)?((?:[#.][\w-]+|\[[^\]]+\])*)$/;
const PART_RE = /#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:(\*?=)"([^"]*)")?\]/g;

/** @param {Element} node @param {string} selector */
function matchesSimple(node, selector) {
  const shape = SIMPLE_RE.exec(selector.trim());
  if (!shape) return false;
  const [, tag, rest = ''] = shape;
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  PART_RE.lastIndex = 0;
  let part;
  while ((part = PART_RE.exec(rest)) !== null) {
    const [, id, className, attr, operator, value] = part;
    if (id) {
      if (node.getAttribute('id') !== id) return false;
    } else if (className) {
      if (!node.classList.contains(className)) return false;
    } else {
      const actual = node.getAttribute(attr);
      if (actual === null) return false;
      if (operator === '=' && actual !== value) return false;
      if (operator === '*=' && !actual.includes(value)) return false;
    }
  }
  return true;
}

/** A minimal element node. */
export class Element {
  /**
   * @param {string} tag
   * @param {Record<string, string>} [attrs]
   * @param {(Element|string)[]} [children]
   */
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase();
    /** @type {Record<string, string>} */
    this.attrs = {};
    /** @type {Element[]} */
    this.children = [];
    /** @type {?Element} */
    this.parentElement = null;
    this.ownText = '';
    this.isConnected = true;
    /** @type {Record<string, string>} */
    this.dataset = {};
    /** Inline style, as the helpers use it: plain string properties. */
    this.style = /** @type {Record<string, string>} */ ({});
    for (const [name, value] of Object.entries(attrs)) this.setAttribute(name, value);
    for (const child of children) this.append(child);
  }

  get classList() {
    const names = String(this.attrs.class || '').split(/\s+/).filter(Boolean);
    return {
      contains: (name) => names.includes(name),
      add: (name) => { if (!names.includes(name)) this.attrs.class = [...names, name].join(' '); },
      remove: (name) => {
        this.attrs.class = names.filter((n) => n !== name).join(' ');
      },
    };
  }

  /** @param {Element|string} child */
  append(child) {
    if (typeof child === 'string') { this.ownText += child; return this; }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  /** @param {string} name @param {string} value */
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[key] = String(value);
    }
  }

  /** @param {string} name @returns {?string} */
  getAttribute(name) {
    return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null;
  }

  /** @param {string} name */
  removeAttribute(name) {
    delete this.attrs[name];
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      delete this.dataset[key];
    }
  }

  get textContent() {
    return this.ownText + this.children.map((child) => child.textContent).join('');
  }

  /** @returns {Element[]} every descendant, document order */
  descendants() {
    const out = [];
    for (const child of this.children) {
      out.push(child);
      out.push(...child.descendants());
    }
    return out;
  }

  /** @param {string} selector */
  matches(selector) {
    return String(selector).split(',').some((one) => matchesSimple(this, one));
  }

  /** @param {string} selector @returns {?Element} */
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  /** @param {string} selector @returns {Element[]} */
  querySelectorAll(selector) {
    return this.descendants().filter((node) => node.matches(selector));
  }

  /** @param {string} selector @returns {?Element} */
  closest(selector) {
    /** @type {?Element} */
    let node = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  /** Detach from the tree; mirrors the `isConnected` checks in the helpers. */
  remove() {
    if (this.parentElement) {
      const at = this.parentElement.children.indexOf(this);
      if (at >= 0) this.parentElement.children.splice(at, 1);
      this.parentElement = null;
    }
    this.isConnected = false;
    for (const child of this.descendants()) child.isConnected = false;
  }
}

/**
 * Build a feed/sidebar tile.
 * @param {{tag?: string, videoId?: ?string, shorts?: boolean, liveAttr?: boolean,
 *   liveText?: string, duration?: string}} [options]
 */
export function makeTile(options = {}) {
  const {
    tag = 'ytd-rich-item-renderer', videoId = 'dQw4w9WgXcQ', shorts = false,
    liveAttr = false, liveText = '', duration = '',
  } = options;
  const tile = new Element(tag);
  if (shorts) tile.append(new Element('a', { href: `/shorts/${videoId}` }));
  else if (videoId) tile.append(new Element('a', { href: `/watch?v=${videoId}` }));
  if (liveAttr) tile.append(new Element('div', { 'overlay-style': 'LIVE' }));
  if (liveText) {
    tile.append(new Element('ytd-thumbnail-overlay-time-status-renderer', {}, [liveText]));
  }
  if (duration) {
    tile.append(new Element('div', { class: 'badge-shape time-status' }, [duration]));
  }
  return tile;
}

/**
 * Attach a chip element bound to `id` onto a tile.
 * @param {Element} tile
 * @param {string} id
 */
export function makeChip(tile, id) {
  const chip = new Element('span', { class: 'fiq-chip', 'data-fiq-id': id });
  tile.append(chip);
  return chip;
}
