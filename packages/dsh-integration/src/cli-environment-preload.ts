import { setCliEnvironmentOriginals } from '@nano/cli-runtime';

// Only RuntimeClient installs this preload. Consume the delta before any tools are spawned.
const payload = process.env.DSH_NANO_WORKER_ENV_ORIGINALS;
if (payload) {
  delete process.env.DSH_NANO_WORKER_ENV_ORIGINALS;
  setCliEnvironmentOriginals(JSON.parse(payload));
}
