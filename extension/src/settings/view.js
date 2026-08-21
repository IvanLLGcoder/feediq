/** DOM-built settings view shared by the extension page and YouTube modal. */

/** Provider identifiers accepted by the bridge settings route. */
export const PROVIDERS = ['codex', 'claude', 'anthropic', 'fireworks', 'openai-compat'];
/** Providers whose credential input is write-only. */
export const KEY_PROVIDERS = ['anthropic', 'fireworks', 'openai-compat'];

const PROVIDER_COPY = {
  codex: ['Codex CLI', 'Runs the local codex binary — billed to your existing subscription, no API key.'],
  claude: ['Claude Code CLI', 'Runs the local claude binary — billed to your existing subscription, no API key.'],
  anthropic: ['Anthropic API', 'Metered API billing through api.anthropic.com.'],
  fireworks: ['Fireworks', 'OpenAI-compatible preset; use the full accounts/fireworks/models/… id.'],
  'openai-compat': ['OpenAI-compatible', 'Any HTTPS /chat/completions endpoint. Changing the URL clears its stored key.'],
};

/**
 * Build the complete settings surface without parsing HTML strings.
 * @param {Document} doc
 * @param {{includePermissions?:boolean, includeCommands?:boolean}} [options]
 * @returns {any} injected view contract consumed by settings/controller.js
 */
export function createSettingsView(doc, { includePermissions = false, includeCommands = true } = {}) {
  /** @type {Map<string, Set<Function>>} */
  const handlers = new Map();
  /** @type {Record<string, HTMLElement>} */
  const fields = {};
  const emit = (name, value) => {
    for (const handler of handlers.get(name) ?? []) handler(value);
  };
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const identified = (tag, id, className, text) => {
    const node = el(tag, className, text);
    node.id = id;
    fields[id] = node;
    return node;
  };
  const label = (text, target, className = 'fiq-settings-label') => {
    const node = el('label', className, text);
    node.htmlFor = target;
    return node;
  };
  const hint = (text) => el('p', 'fiq-settings-hint', text);
  const input = (id, type = 'text') => {
    const node = identified('input', id, 'fiq-settings-input');
    node.type = type;
    node.autocomplete = 'off';
    return node;
  };
  const row = () => el('div', 'fiq-settings-row');
  const card = (title, id) => {
    const section = el('section', 'fiq-settings-card');
    const heading = identified('h2', id, 'fiq-settings-heading', title);
    section.setAttribute('aria-labelledby', id);
    section.appendChild(heading);
    return section;
  };

  const root = el('div', 'fiq-settings-view');
  root.setAttribute('data-fiq-settings-view', '1');

  const errors = identified('div', 'fiq-settings-last-error', 'fiq-settings-error fiq-settings-hidden');
  errors.setAttribute('role', 'alert');
  root.appendChild(errors);

  const bridge = card('Bridge', 'fiq-settings-h-bridge');
  bridge.appendChild(hint('FeedIQ connects only to the bridge on 127.0.0.1.'));

  let sectionRow = row();
  sectionRow.append(label('Port', 'fiq-settings-port'));
  const port = input('fiq-settings-port', 'number');
  port.classList.add('fiq-settings-number');
  port.min = '1'; port.max = '65535'; port.step = '1'; port.inputMode = 'numeric';
  sectionRow.append(port, hint('Restart the bridge with a matching --port after changing this.'));
  bridge.appendChild(sectionRow);

  sectionRow = row();
  sectionRow.append(label('Pairing token', 'fiq-settings-token'));
  const token = input('fiq-settings-token', 'password');
  token.spellcheck = false;
  token.placeholder = 'paste the token printed by the bridge';
  const showTokenLabel = el('label', 'fiq-settings-check fiq-settings-inline');
  const showToken = identified('input', 'fiq-settings-token-show');
  showToken.type = 'checkbox';
  showTokenLabel.append(showToken, doc.createTextNode(' Show'));
  sectionRow.append(token, showTokenLabel,
    hint('This authenticates the browser to the local bridge; it is not an API key.'));
  bridge.appendChild(sectionRow);

  sectionRow = row();
  const health = el('div', 'fiq-settings-health');
  const healthDot = identified('span', 'fiq-settings-health-dot', 'fiq-settings-dot');
  healthDot.dataset.state = 'unknown';
  healthDot.setAttribute('aria-hidden', 'true');
  const healthText = identified('span', 'fiq-settings-health-text', 'fiq-settings-health-text', 'Checking…');
  const refresh = identified('button', 'fiq-settings-health-refresh', 'fiq-settings-button fiq-settings-quiet', 'Re-check');
  refresh.type = 'button';
  health.append(healthDot, healthText, refresh);
  sectionRow.append(health, identified('p', 'fiq-settings-health-detail', 'fiq-settings-hint'));
  bridge.appendChild(sectionRow);

  if (includePermissions) {
    const permissions = identified('div', 'fiq-settings-permissions', 'fiq-settings-permissions');
    bridge.appendChild(permissions);
  }

  if (includeCommands) {
    sectionRow = row();
    sectionRow.appendChild(el('p', 'fiq-settings-label', 'Run the bridge'));
    for (const [id, command] of [
      ['run', 'npm run bridge'],
      ['port', 'npm run bridge -- --port 8490'],
      ['install', 'node bridge/install/install.mjs'],
    ]) {
      const commandRow = el('div', 'fiq-settings-command');
      const code = identified('code', `fiq-settings-command-${id}`, '', command);
      const copy = el('button', 'fiq-settings-button fiq-settings-quiet', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', () => emit('copy', { id, text: code.textContent, button: copy }));
      commandRow.append(code, copy);
      sectionRow.appendChild(commandRow);
    }
    sectionRow.appendChild(hint('The installer runs the bridge as a background service and reprints the pairing token.'));
    bridge.appendChild(sectionRow);
  }
  root.appendChild(bridge);

  const providerCard = card('Intelligence provider', 'fiq-settings-h-provider');
  providerCard.appendChild(hint('Grading uses the selected provider. Fact-check requires a CLI provider.'));
  providerCard.appendChild(identified('p', 'fiq-settings-provider-ready',
    'fiq-settings-warning fiq-settings-hidden'));
  for (const provider of PROVIDERS) {
    const providerNode = identified('div', `fiq-settings-provider-${provider}`, 'fiq-settings-provider');
    providerNode.dataset.provider = provider;
    const pick = el('label', 'fiq-settings-pick');
    const radio = input(`fiq-settings-radio-${provider}`, 'radio');
    radio.className = '';
    radio.name = 'fiq-settings-provider';
    radio.value = provider;
    pick.append(radio, doc.createTextNode(` ${PROVIDER_COPY[provider][0]}`));
    providerNode.append(pick, hint(PROVIDER_COPY[provider][1]));
    const providerFields = el('div', 'fiq-settings-fields');
    if (provider === 'openai-compat') {
      providerFields.append(label('Base URL', 'fiq-settings-baseurl-openai-compat', 'fiq-settings-sub-label'));
      const base = input('fiq-settings-baseurl-openai-compat', 'url');
      base.placeholder = 'https://api.example.com/v1';
      providerFields.appendChild(base);
    }
    providerFields.append(label('Model', `fiq-settings-model-${provider}`, 'fiq-settings-sub-label'));
    providerFields.appendChild(input(`fiq-settings-model-${provider}`));
    if (provider === 'codex' || provider === 'claude') {
      providerFields.append(label('Binary path (optional)', `fiq-settings-${provider}-path`,
        'fiq-settings-sub-label'));
      providerFields.appendChild(input(`fiq-settings-${provider}-path`));
    }
    if (KEY_PROVIDERS.includes(provider)) {
      providerFields.append(label('API key', `fiq-settings-key-${provider}`, 'fiq-settings-sub-label'));
      const key = input(`fiq-settings-key-${provider}`, 'password');
      key.spellcheck = false;
      key.placeholder = 'write-only — leave blank to keep the stored key';
      providerFields.append(key,
        identified('p', `fiq-settings-keystate-${provider}`, 'fiq-settings-hint fiq-settings-keystate'));
    }
    providerNode.appendChild(providerFields);
    providerCard.appendChild(providerNode);
  }
  const providerActions = el('div', 'fiq-settings-actions');
  const providerSave = identified('button', 'fiq-settings-provider-save',
    'fiq-settings-button fiq-settings-primary', 'Save provider settings');
  providerSave.type = 'button';
  providerActions.append(providerSave,
    identified('span', 'fiq-settings-provider-status', 'fiq-settings-status'));
  providerCard.append(providerActions,
    hint('Keys are written to the bridge, never browser storage, and shown only by fingerprint.'));
  root.appendChild(providerCard);

  const grading = card('Grading', 'fiq-settings-h-grading');
  sectionRow = row();
  const thresholdLabel = label('Below-bar threshold ', 'fiq-settings-threshold');
  thresholdLabel.appendChild(identified('output', 'fiq-settings-threshold-output'));
  const threshold = input('fiq-settings-threshold', 'range');
  threshold.className = 'fiq-settings-slider';
  threshold.min = '1'; threshold.max = '10'; threshold.step = '0.5';
  sectionRow.append(thresholdLabel, threshold, hint('Videos below this score are flagged as below your bar.'));
  grading.appendChild(sectionRow);

  sectionRow = row();
  const goodLabel = label('Good score ', 'fiq-settings-good');
  goodLabel.appendChild(identified('output', 'fiq-settings-good-output'));
  const good = input('fiq-settings-good', 'range');
  good.className = 'fiq-settings-slider';
  good.min = '1'; good.max = '10'; good.step = '0.5';
  sectionRow.append(goodLabel, good, hint('Green chips start here; this stays at or above the threshold.'));
  grading.appendChild(sectionRow);

  sectionRow = row();
  sectionRow.append(label('Auto-graded tiles per page', 'fiq-settings-autograde'));
  const autograde = input('fiq-settings-autograde', 'number');
  autograde.classList.add('fiq-settings-number');
  autograde.min = '0'; autograde.max = '60'; autograde.step = '1';
  sectionRow.append(autograde, hint('Remaining tiles get an analyze button.'));
  grading.appendChild(sectionRow);

  const checks = [
    ['fiq-settings-hide-shorts', 'Hide Shorts and live streams'],
    ['fiq-settings-watch-panel', 'Show the watch-page panel'],
    ['fiq-settings-factcheck', 'Enable fact-check'],
  ];
  for (const [id, copy] of checks) {
    const checkLabel = el('label', 'fiq-settings-check');
    const checkbox = input(id, 'checkbox');
    checkbox.className = '';
    checkLabel.append(checkbox, doc.createTextNode(` ${copy}`));
    grading.appendChild(checkLabel);
  }
  grading.appendChild(identified('p', 'fiq-settings-factcheck-note',
    'fiq-settings-hint fiq-settings-hidden',
    'Fact-check requires the Codex CLI or Claude Code CLI provider.'));
  const gradingActions = el('div', 'fiq-settings-actions');
  gradingActions.appendChild(identified('span', 'fiq-settings-prefs-status', 'fiq-settings-status'));
  grading.appendChild(gradingActions);
  root.appendChild(grading);

  const eventMap = [
    ['fiq-settings-port', 'change', 'port'],
    ['fiq-settings-token', 'change', 'token'],
    ['fiq-settings-threshold', 'input', 'thresholdInput'],
    ['fiq-settings-threshold', 'change', 'threshold'],
    ['fiq-settings-good', 'input', 'goodInput'],
    ['fiq-settings-good', 'change', 'good'],
    ['fiq-settings-autograde', 'change', 'autograde'],
    ['fiq-settings-hide-shorts', 'change', 'hideShorts'],
    ['fiq-settings-watch-panel', 'change', 'watchPanel'],
    ['fiq-settings-factcheck', 'change', 'factcheck'],
    ['fiq-settings-health-refresh', 'click', 'health'],
    ['fiq-settings-provider-save', 'click', 'providerSave'],
  ];
  for (const [id, eventName, action] of eventMap) {
    fields[id].addEventListener(eventName, () => emit(action));
  }
  showToken.addEventListener('change', () => { token.type = showToken.checked ? 'text' : 'password'; });
  for (const provider of PROVIDERS) {
    fields[`fiq-settings-radio-${provider}`].addEventListener('change', () => emit('provider', provider));
  }

  const show = (node, visible) => node.classList.toggle('fiq-settings-hidden', !visible);
  const status = (id, message, tone) => {
    const node = fields[id];
    node.textContent = message || '';
    if (tone) node.dataset.tone = tone; else delete node.dataset.tone;
  };
  const keyText = (info) => {
    if (!info?.set) return 'No key stored.';
    const fingerprint = String(info.fingerprint || '').replace(/[^0-9a-f]/gi, '').slice(0, 8);
    const source = info.source === 'env' ? ' (from environment)' : '';
    return fingerprint ? `set · SHA-256 ${fingerprint}${source} — type a new key to replace it`
      : `set${source} — type a new key to replace it`;
  };

  return {
    element: root,
    firstField: port,
    on(name, handler) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name).add(handler);
    },
    value(name) { return fields[`fiq-settings-${name}`]?.value ?? ''; },
    checked(name) { return !!fields[`fiq-settings-${name}`]?.checked; },
    renderRange(name, value) { fields[`fiq-settings-${name}-output`].textContent = Number(value).toFixed(1); },
    renderPrefs(prefs) {
      port.value = String(prefs.bridgePort);
      token.value = prefs.bridgeToken;
      threshold.value = String(prefs.threshold);
      good.value = String(prefs.goodScore);
      autograde.value = String(prefs.autoGradeCount);
      fields['fiq-settings-hide-shorts'].checked = prefs.hideShorts;
      fields['fiq-settings-watch-panel'].checked = prefs.showWatchPanel;
      fields['fiq-settings-factcheck'].checked = prefs.factcheckEnabled;
      this.renderRange('threshold', prefs.threshold);
      this.renderRange('good', prefs.goodScore);
    },
    readProvider() {
      const selected = PROVIDERS.find((provider) => fields[`fiq-settings-radio-${provider}`].checked);
      const models = {};
      for (const provider of PROVIDERS) models[provider] = this.value(`model-${provider}`).trim();
      const secrets = {};
      for (const provider of KEY_PROVIDERS) {
        const secret = this.value(`key-${provider}`).trim();
        if (secret) secrets[provider] = secret;
      }
      return {
        provider: selected,
        models,
        baseUrls: { 'openai-compat': this.value('baseurl-openai-compat').trim() },
        codexPath: this.value('codex-path').trim(),
        claudePath: this.value('claude-path').trim(),
        secrets,
      };
    },
    renderSettings(settings) {
      for (const provider of PROVIDERS) {
        fields[`fiq-settings-radio-${provider}`].checked = settings.provider === provider;
        fields[`fiq-settings-model-${provider}`].value = settings.models[provider] || '';
        fields[`fiq-settings-provider-${provider}`].classList.toggle(
          'fiq-settings-active', settings.provider === provider);
      }
      fields['fiq-settings-baseurl-openai-compat'].value = settings.baseUrls['openai-compat'] || '';
      fields['fiq-settings-codex-path'].value = settings.codexPath;
      fields['fiq-settings-claude-path'].value = settings.claudePath;
      for (const provider of KEY_PROVIDERS) {
        fields[`fiq-settings-key-${provider}`].value = '';
        fields[`fiq-settings-keystate-${provider}`].textContent = keyText(settings.keys[provider]);
      }
    },
    clearSecrets() {
      for (const provider of KEY_PROVIDERS) fields[`fiq-settings-key-${provider}`].value = '';
    },
    setHealth(state, text, detail = '') {
      healthDot.dataset.state = state;
      healthText.textContent = text;
      fields['fiq-settings-health-detail'].textContent = detail;
    },
    setProviderReady(message) {
      fields['fiq-settings-provider-ready'].textContent = message || '';
      show(fields['fiq-settings-provider-ready'], !!message);
    },
    setProviderStatus(message, tone) { status('fiq-settings-provider-status', message, tone); },
    setPrefsStatus(message, tone) { status('fiq-settings-prefs-status', message, tone); },
    setFactcheckAvailable(available) {
      fields['fiq-settings-factcheck'].disabled = !available;
      show(fields['fiq-settings-factcheck-note'], !available);
    },
    setActiveProvider(provider) {
      for (const id of PROVIDERS) fields[`fiq-settings-provider-${id}`].classList.toggle(
        'fiq-settings-active', id === provider);
    },
    renderPermissions(entries) {
      const container = fields['fiq-settings-permissions'];
      if (!container) return;
      container.replaceChildren();
      for (const entry of entries) {
        const permissionRow = el('div', 'fiq-settings-permission');
        permissionRow.appendChild(hint(`${entry.name} permission is missing (${entry.origin}).`));
        const button = el('button', 'fiq-settings-button', `Grant ${entry.name}`);
        button.type = 'button';
        button.addEventListener('click', () => emit('permission', entry));
        permissionRow.appendChild(button);
        container.appendChild(permissionRow);
      }
      show(container, entries.length > 0);
    },
    setLastError(message) {
      errors.textContent = message ? `Last error: ${message}` : '';
      show(errors, !!message);
    },
    setCopyResult(button, copied) {
      const previous = button.textContent;
      button.textContent = copied ? 'Copied' : 'Press ⌘C';
      setTimeout(() => { button.textContent = previous; }, 1200);
    },
    focusFirst() { port.focus(); },
  };
}
