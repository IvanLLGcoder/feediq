import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const BRIDGE_ENTRY = path.join(ROOT, 'bridge', 'server.js');
const CODEX_FIXTURE = path.join(ROOT, 'test', 'fixtures', 'codex.cli.mjs');

const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function request({ port, method = 'GET', route = '/health', token = '', body }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = {};
    if (token) headers['X-FeedIQ-Token'] = token;
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = httpRequest({ host: '127.0.0.1', port, method, path: route, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let response = null;
        try { response = text ? JSON.parse(text) : null; } catch { response = text; }
        resolve({ status: res.statusCode || 0, response, responseText: text });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.end(payload);
    else req.end();
  });
}

function shimSource(fakeDir) {
  return `#!${process.execPath}\n`
    + `process.env.FEEDIQ_FAKE_DIR = ${JSON.stringify(fakeDir)};\n`
    + `import(${JSON.stringify(pathToFileURL(CODEX_FIXTURE).href)}).catch((error) => {\n`
    + `  process.stderr.write(String((error && error.stack) || error) + '\\n');\n`
    + `  process.exit(1);\n`
    + `});\n`;
}

export class BridgeProcess {
  constructor() {
    this.root = mkdtempSync(path.join(tmpdir(), 'feediq-e2e-'));
    this.dataDir = path.join(this.root, 'data');
    this.binDir = path.join(this.root, 'bin');
    this.fakeDir = path.join(this.root, 'provider');
    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(this.binDir, { recursive: true });
    mkdirSync(this.fakeDir, { recursive: true });
    this.codexBin = path.join(this.binDir, 'codex');
    writeFileSync(this.codexBin, shimSource(this.fakeDir), { mode: 0o755 });
    chmodSync(this.codexBin, 0o755);
    this.child = null;
    this.port = 0;
    this.token = '';
    this.processLog = [];
  }

  log() {
    const file = path.join(this.dataDir, 'bridge.log');
    const disk = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const processText = this.processLog.join('');
    return [disk, processText && `\n[bridge process output]\n${processText}`].filter(Boolean).join('');
  }

  async start(port = 0) {
    if (this.child) throw new Error('bridge process is already running');
    const child = spawn(process.execPath, [BRIDGE_ENTRY, '--port', String(port), '--data-dir', this.dataDir], {
      cwd: this.root,
      env: {
        PATH: this.binDir,
        HOME: this.root,
        TMPDIR: this.root,
        LANG: 'C.UTF-8',
        FEEDIQ_OFFLINE: '1',
        FEEDIQ_TEST: '1',
        FEEDIQ_LOG_CONSOLE: '0',
        FEEDIQ_CODEX_MCP: '0',
        FEEDIQ_CODEX_BIN: this.codexBin,
        FEEDIQ_GRADE_TIMEOUT_MS: '15000',
        FEEDIQ_FACTCHECK_TIMEOUT_MS: '3000',
        FEEDIQ_REFINE_DELAY_MS: '80',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    this.child = child;
    child.stdout.on('data', (chunk) => this.processLog.push(String(chunk)));
    child.stderr.on('data', (chunk) => this.processLog.push(String(chunk)));

    const deadline = Date.now() + 10000;
    let actualPort = port;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`bridge exited during startup (${child.exitCode})`);
      const log = this.log();
      if (!actualPort) {
        const matches = [...log.matchAll(/bridge on http:\/\/127\.0\.0\.1:(\d+)/g)];
        actualPort = Number(matches.at(-1)?.[1] || 0);
      }
      const tokenFile = path.join(this.dataDir, 'pairing-token');
      if (actualPort && existsSync(tokenFile)) {
        try {
          const health = await request({ port: actualPort });
          if (health.status === 200) {
            this.port = actualPort;
            this.token = readFileSync(tokenFile, 'utf8').trim();
            return this;
          }
        } catch { /* listener not ready yet */ }
      }
      await delay(40);
    }
    throw new Error('timed out waiting for the bridge process');
  }

  async stop() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      delay(5000).then(() => { if (child.exitCode === null) child.kill('SIGKILL'); }),
    ]);
  }

  async restart() {
    const port = this.port;
    await this.stop();
    await this.start(port);
  }

  async nodeRequest(details) {
    const url = new URL(details.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || Number(url.port) !== this.port) {
      throw new Error(`unexpected GM request: ${url.href}`);
    }
    return request({
      port: this.port,
      method: details.method === 'GET' ? 'GET' : 'POST',
      route: `${url.pathname}${url.search}`,
      token: details.headers?.['X-FeedIQ-Token'] || '',
      body: details.data ? JSON.parse(details.data) : undefined,
    });
  }

  async close() {
    await this.stop();
    rmSync(this.root, { recursive: true, force: true });
  }
}
