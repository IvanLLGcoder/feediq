import { startContent } from '../content/main.js';
import { installClientRuntime } from '../runtime/client-runtime.js';
import { extensionRuntime } from '../runtime/extension-runtime.js';

installClientRuntime(extensionRuntime);
startContent();
