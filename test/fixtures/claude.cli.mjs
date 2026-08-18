#!/usr/bin/env node
// Fake `claude` binary: same behaviour as the codex fake but wrapped in the
// `claude -p --output-format json` envelope (answer in `result`).
import { runFakeCli } from './cli-core.mjs';

await runFakeCli({ flavor: 'claude' });
