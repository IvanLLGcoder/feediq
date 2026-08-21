import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(HERE, '..', 'fixtures');
const HOME = readFileSync(path.join(FIXTURES, 'home.html'));
const WATCH = readFileSync(path.join(FIXTURES, 'watch.html'));

const TRANSCRIPT = {
  languageCode: 'en',
  segments: [
    { transcriptSegmentViewModel: {
      timestamp: '0:01',
      simpleText: 'This is a spoken transcript about a carefully measured experiment.',
    } },
    { transcriptSegmentViewModel: {
      timestamp: '4:10',
      simpleText: 'The presenter builds a rig, records the data, and compares it with published figures.',
    } },
    { transcriptSegmentViewModel: {
      timestamp: '12:20',
      simpleText: 'The conclusion explains the mechanism and why the observed effect is smaller than claimed.',
    } },
  ],
};

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "trusted-types default feediq",
  "require-trusted-types-for 'script'",
].join('; ');

/** Start the local, network-free YouTube fixture origin. */
export async function startFixtureServer() {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, host: req.headers.host });
    const url = new URL(req.url || '/', 'http://fixture.invalid');
    if (req.method === 'POST' && url.pathname === '/youtubei/v1/get_panel') {
      req.resume();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(TRANSCRIPT));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    const body = url.pathname === '/watch' ? WATCH : HOME;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': CSP,
      'Cache-Control': 'no-store',
    });
    res.end(body);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  return {
    port,
    requests,
    loopbackOrigin: `http://127.0.0.1:${port}`,
    youtubeOrigin: `http://www.youtube.com:${port}`,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}
