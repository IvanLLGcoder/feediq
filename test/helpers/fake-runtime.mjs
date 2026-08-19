// A minimal stand-in for the WebExtension APIs the extension modules touch:
// runtime Ports, one-shot messages, storage.local and storage.onChanged.
//
// Deliberately tiny — it exists so the contract tests can drive the REAL
// background handlers and the REAL bridge-client against each other, not to
// emulate a browser.

/**
 * A connected pair of Ports. `client` is what runtime.connect returns;
 * `server` is what an onConnect listener receives.
 * @param {string} name
 * @param {any} sender
 */
export function makePortPair(name, sender) {
  const ends = [
    { messages: [], disconnects: [] },
    { messages: [], disconnects: [] },
  ];
  const side = (self, peer) => ({
    name,
    postMessage(msg) {
      // Structured-clone-ish: the real channel never shares object identity.
      for (const listener of [...peer.messages]) listener(JSON.parse(JSON.stringify(msg)));
    },
    onMessage: { addListener: (fn) => self.messages.push(fn) },
    onDisconnect: { addListener: (fn) => self.disconnects.push(fn) },
    disconnect() {
      for (const fn of [...peer.disconnects]) fn();
      for (const fn of [...self.disconnects]) fn();
    },
  });
  const client = side(ends[0], ends[1]);
  const server = side(ends[1], ends[0]);
  server.sender = sender;
  return { client, server };
}

/**
 * Install a fake `chrome` global. Returns handles the test drives it with.
 * @param {{sender?: any, storage?: Record<string, any>, extensionId?: string}} [options]
 */
export function installFakeRuntime(options = {}) {
  const {
    sender = { url: 'chrome-extension://testfeediqid/options/options.html' },
    storage = {},
    extensionId = 'testfeediqid',
  } = options;

  const store = { ...storage };
  /** @type {((changes: any, area: string) => void)[]} */
  const changeListeners = [];
  /** @type {((port: any) => void)[]} */
  const connectListeners = [];
  /** @type {((msg: any, sender: any, respond: (r: any) => void) => any)[]} */
  const messageListeners = [];
  /** @type {any[]} */
  const ports = [];
  let currentSender = sender;

  const runtime = {
    id: extensionId,
    lastError: undefined,
    getURL: (relativePath) => `chrome-extension://${extensionId}/${relativePath}`,
    getPlatformInfo: async () => ({ os: 'mac', arch: 'arm64' }),
    connect({ name }) {
      const pair = makePortPair(name, currentSender);
      ports.push(pair);
      for (const listener of connectListeners) listener(pair.server);
      return pair.client;
    },
    onConnect: { addListener: (fn) => connectListeners.push(fn) },
    onMessage: { addListener: (fn) => messageListeners.push(fn) },
    sendMessage(msg) {
      return new Promise((resolve, reject) => {
        if (!messageListeners.length) { reject(new Error('no receiver')); return; }
        let answered = false;
        for (const listener of messageListeners) {
          listener(msg, currentSender, (reply) => {
            if (answered) return;
            answered = true;
            resolve(reply);
          });
        }
      });
    },
  };

  const local = {
    async get(keys) {
      if (keys == null) return { ...store };
      const wanted = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const key of wanted) if (key in store) out[key] = store[key];
      return out;
    },
    async set(values) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) {
        changes[key] = { oldValue: store[key], newValue: value };
        store[key] = value;
      }
      for (const listener of [...changeListeners]) listener(changes, 'local');
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
    },
  };

  const fake = {
    runtime,
    storage: {
      local,
      onChanged: {
        addListener: (fn) => changeListeners.push(fn),
        removeListener: (fn) => {
          const at = changeListeners.indexOf(fn);
          if (at >= 0) changeListeners.splice(at, 1);
        },
      },
    },
  };

  const previousChrome = globalThis.chrome;
  const previousBrowser = globalThis.browser;
  globalThis.chrome = fake;
  // Chrome-shaped by default; the code under test reads `browser ?? chrome`.
  delete globalThis.browser;

  return {
    api: fake,
    store,
    ports,
    /** @param {any} next impersonate a different sender for the next connect */
    setSender(next) { currentSender = next; },
    restore() {
      if (previousChrome === undefined) delete globalThis.chrome;
      else globalThis.chrome = previousChrome;
      if (previousBrowser === undefined) delete globalThis.browser;
      else globalThis.browser = previousBrowser;
    },
  };
}

/** A sender that looks like a YouTube content script. */
export const CONTENT_SENDER = Object.freeze({
  tab: { id: 7 },
  frameId: 0,
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
});

/**
 * A sender that looks like the extension's own options page. It HAS a tab:
 * options_ui.open_in_tab means the page runs in a real tab, so privilege
 * must be decided by the URL, never by tab presence (regression: the live
 * options page was refused /health because the old check keyed on tab).
 */
export const OPTIONS_SENDER = Object.freeze({
  tab: { id: 12 },
  url: 'chrome-extension://testfeediqid/options/options.html',
});
