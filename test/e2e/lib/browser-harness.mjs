import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The origin the shipped manifest matches; the fixture is served as it. */
export const YOUTUBE_ORIGIN = 'https://www.youtube.com';

export async function loadPlaywright() {
  let loaded;
  try {
    loaded = await import('playwright-core');
  } catch {
    try {
      const resolved = createRequire(import.meta.url).resolve('playwright-core');
      loaded = await import(pathToFileURL(resolved).href);
    } catch {
      return null;
    }
  }
  return loaded.chromium ? loaded : loaded.default;
}

export function capturePageLog(page, label, sink) {
  page.on('console', (message) => {
    sink.push(`[${label} console.${message.type()}] ${message.text()}`);
  });
  page.on('pageerror', (error) => {
    sink.push(`[${label} uncaught] ${error.stack || error.message || error}`);
  });
  page.on('crash', () => sink.push(`[${label}] page crashed`));
}

export function installNetworkGuard(context, allowedOrigins) {
  const unexpected = [];
  const inspect = (raw) => {
    let url;
    try { url = new URL(raw); } catch { return true; }
    if (!['http:', 'https:'].includes(url.protocol)) return true;
    if (allowedOrigins.has(url.origin)) return true;
    unexpected.push(url.href);
    return false;
  };
  context.on('request', (request) => { inspect(request.url()); });
  context.route('**/*', (route) => {
    if (inspect(route.request().url())) route.continue();
    else route.abort('blockedbyclient');
  });
  return unexpected;
}

function userscriptPrelude(config, source) {
  return `(() => {
  const values = new Map(Object.entries(${JSON.stringify(config.values)}));
  globalThis.__e2eBridgeResponses = [];
  globalThis.GM = {
    getValue: async (key, fallback) => values.has(key) ? values.get(key) : fallback,
    setValue: async (key, value) => { values.set(key, value); },
    addStyle: (css) => {
      const style = document.createElement('style');
      style.textContent = String(css);
      (document.head || document.documentElement).appendChild(style);
      return style;
    },
    xmlHttpRequest: (details) => globalThis.__fiqTransport(details),
  };
  globalThis.__fiqTransport = (details) => {
    let aborted = false;
    const serial = {
      method: details.method,
      url: details.url,
      headers: details.headers,
      data: details.data,
      timeout: details.timeout,
    };
    globalThis.__e2eBridgeRequest(serial).then((response) => {
      if (aborted) return;
      let requestBody = null;
      try { requestBody = serial.data ? JSON.parse(serial.data) : null; } catch {}
      globalThis.__e2eBridgeResponses.push({ request: serial, requestBody, response });
      details.onload({
        status: response.status,
        response: response.response,
        responseText: response.responseText,
      });
    }, () => { if (!aborted) details.onerror(); });
    return { abort() { aborted = true; details.onabort?.(); } };
  };
  document.addEventListener('DOMContentLoaded', () => {
${source}
  }, { once: true });
})();`;
}

export async function createUserscriptContext({ browser, bridge, fixture, source, token }) {
  const context = await browser.newContext();
  const logs = [];
  const allowed = new Set([fixture.loopbackOrigin, `http://127.0.0.1:${bridge.port}`]);
  const unexpected = installNetworkGuard(context, allowed);
  await context.exposeBinding('__e2eBridgeRequest', (_source, details) => bridge.nodeRequest(details));
  const publicPrefs = {
    enabled: true,
    bridgePort: bridge.port,
    threshold: 6,
    goodScore: 6.5,
    autoGradeCount: 12,
    hideShorts: false,
    showWatchPanel: true,
    factcheckEnabled: false,
  };
  await context.addInitScript({ content: userscriptPrelude({
    values: {
      'feediq:prefs:v1': publicPrefs,
      'feediq:bridge-token:v1': token,
      'feediq:last-youtube-call:v1': 0,
    },
  }, source) });
  return {
    context,
    logs,
    unexpected,
    async newPage(label) {
      const page = await context.newPage();
      capturePageLog(page, label, logs);
      return page;
    },
  };
}

function extensionIdFromKey(key) {
  const digest = createHash('sha256').update(Buffer.from(key, 'base64')).digest().subarray(0, 16);
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0'))
    .join('').replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
}

export async function createExtensionContext({ chromium, bridge, fixture, extensionDir, userDataDir }) {
  const manifest = JSON.parse(readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
  const extensionId = extensionIdFromKey(manifest.key);
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      '--no-first-run',
      '--disable-background-networking',
    ],
  });
  const logs = [];
  const allowed = new Set([
    fixture.loopbackOrigin,
    `http://127.0.0.1:${bridge.port}`,
    `chrome-extension://${extensionId}`,
    YOUTUBE_ORIGIN,
  ]);
  const unexpected = installNetworkGuard(context, allowed);

  // Serve the fixture AS www.youtube.com. The alternative — hosting it on
  // loopback and registering an extra content script — needs the `scripting`
  // permission, which the shipped Chrome build deliberately does not request,
  // and it would test a manifest nobody installs. Registered after the guard so
  // it wins the match; nothing actually leaves the machine, every request is
  // answered from the fixture server.
  await context.route(`${YOUTUBE_ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: `${fixture.loopbackOrigin}${url.pathname}${url.search}`,
    });
    await route.fulfill({ response });
  });

  let worker = context.serviceWorkers().find((candidate) => candidate.url().startsWith(
    `chrome-extension://${extensionId}/`,
  ));
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', {
      predicate: (candidate) => candidate.url().startsWith(`chrome-extension://${extensionId}/`),
      timeout: 10000,
    });
  }
  worker.on('console', (message) => logs.push(`[extension worker console.${message.type()}] ${message.text()}`));
  await worker.evaluate(async ({ port, token }) => {
    await chrome.storage.local.set({
      bridgePort: port,
      bridgeToken: token,
      threshold: 6,
      goodScore: 6.5,
      autoGradeCount: 12,
      hideShorts: false,
      showWatchPanel: true,
      factcheckEnabled: false,
    });
  }, { port: bridge.port, token: bridge.token });

  return {
    context,
    logs,
    unexpected,
    extensionId,
    async newPage(label) {
      const page = await context.newPage();
      capturePageLog(page, label, logs);
      return page;
    },
  };
}
