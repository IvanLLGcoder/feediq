/** @type {any} */
let installedRuntime = null;

/**
 * Install the client environment before starting a content or settings surface.
 * @param {object} runtime
 */
export function installClientRuntime(runtime) {
  if (!runtime || typeof runtime !== 'object') {
    throw new TypeError('FeedIQ client runtime must be an object');
  }
  installedRuntime = runtime;
}

/**
 * Return the installed client environment.
 * @returns {any}
 */
export function getClientRuntime() {
  if (!installedRuntime) {
    throw new Error('FeedIQ client runtime is not installed; call installClientRuntime() first');
  }
  return installedRuntime;
}

/** @param {string} route @param {object} [opts] @returns {Promise<any>} */
export function bridgeGet(route, opts) {
  return getClientRuntime().bridgeGet(route, opts);
}

/** @param {string} route @param {unknown} [body] @param {object} [opts] @returns {Promise<any>} */
export function bridgePost(route, body, opts) {
  return getClientRuntime().bridgePost(route, body, opts);
}

/** @returns {Promise<any>} */
export function getPrefs() {
  return getClientRuntime().getPrefs();
}

/** @param {object} patch @returns {Promise<any>} */
export function setPrefs(patch) {
  return getClientRuntime().setPrefs(patch);
}

/** @param {(prefs:any, changedKeys:string[]) => void} cb @returns {() => void} */
export function onPrefsChanged(cb) {
  return getClientRuntime().onPrefsChanged(cb);
}

/** @param {string} url @param {object} init @param {object} [opts] @returns {Promise<any>} */
export function youtubeRequest(url, init, opts) {
  return getClientRuntime().youtubeRequest(url, init, opts);
}

/** @returns {unknown} */
export function openSettings() {
  return getClientRuntime().openSettings();
}

/** @param {string} text @returns {Promise<boolean>} */
export function copyText(text) {
  return getClientRuntime().copyText(text);
}

/** @param {unknown} error @param {string} [context] @returns {void} */
export function reportClientError(error, context) {
  return getClientRuntime().reportClientError(error, context);
}

/** Capabilities of the installed client environment. */
export const capabilities = Object.freeze({
  /** Whether authenticated page-context requests are available. @returns {boolean} */
  get mainWorldFetch() {
    return !!getClientRuntime().capabilities?.mainWorldFetch;
  },
});
