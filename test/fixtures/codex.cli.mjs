#!/usr/bin/env node
// Fake `codex` binary. Never named *.test.* so `node --test` will not run it.
// Reached through a generated shim on the (replaced) PATH and through
// FEEDIQ_CODEX_BIN.
import { runFakeCli } from './cli-core.mjs';

await runFakeCli({ flavor: 'codex' });
