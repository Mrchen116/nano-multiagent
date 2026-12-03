/** Preload in an owned Windows inspection to report completed reads of distinct installed modules. */
import type { RuntimeNotificationFrame } from '@nano/product-contracts/runtime-rpc';
import {writeSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {isMainThread} from 'node:worker_threads';

const files = new Set<string>();
let reported = 0, lastReport = performance.now();
let hook: ReturnType<typeof registerHooks> | undefined;
let timer: NodeJS.Timeout | undefined;

function report() {
  if (reported === files.size) return;
  reported = files.size;
  lastReport = performance.now();
  // Existing stdio peer receives one notification without opening a second reader on stdin.
  try {
    writeSync(1, JSON.stringify({jsonrpc:'2.0',method:'configuration.startup.progress',params:{modules:reported}} satisfies RuntimeNotificationFrame)+'\n');
  } catch {
    // Observing startup must not turn an already closed owner pipe into a module load failure.
    finishStartupProgress();
  }
}

const inspectionId = process.env.NANO_CONFIGURATION_INSPECTION_ID;
if (isMainThread && inspectionId && process.argv.includes(`--nano-inspection-id=${inspectionId}`)
    && process.env.NANO_INSPECTION_STARTUP_PROGRESS === '1') {
  hook = registerHooks({load(url,context,next) {
    const result = next(url,context);
    if (url.startsWith('file:')) files.add(url.split(/[?#]/,1)[0]!);
    // A long sequence of synchronous loads can starve an interval.
    if (performance.now()-lastReport >= 5000) report();
    return result;
  }});
  timer = setInterval(report,5000);
  timer.unref();
}

/** Stop sampling before candidate-specific code can run and return the final module count. */
export function finishStartupProgress(): number {
  clearInterval(timer);
  hook?.deregister();
  hook = undefined;
  reported = Math.max(reported,files.size);
  files.clear();
  return reported;
}
