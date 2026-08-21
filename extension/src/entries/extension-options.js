import { startOptions } from '../options/options.js';
import { installClientRuntime } from '../runtime/client-runtime.js';
import { extensionRuntime } from '../runtime/extension-runtime.js';

installClientRuntime(extensionRuntime);
startOptions();
