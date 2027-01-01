import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const officialDeepSeek = 'deepseek-official';

/** Identify only the supported official API endpoints, including the old pi-ai root. */
export function isOfficialDeepSeekEndpoint(base?: string): boolean {
  if (!base?.trim()) return true;
  const url = URL.parse(base);
  return !!url && url.protocol === 'https:' && url.origin === 'https://api.deepseek.com' && !url.username && !url.password &&
    !url.search && !url.hash && ['', '/v1', '/anthropic', '/anthropic/v1'].includes(url.pathname.replace(/\/+$/, ''));
}

/** Keep the selected DeepSeek models in Nano while DSH owns its authenticated catalog. */
export function piAiProfiles<T>(providers: Record<string, T>) {
  const { [officialDeepSeek]: _native, ...piAi } = providers;
  // The local choice filter must not replace the adapter's native effort mapping.
  for (const [name, profile] of Object.entries(piAi)) {
    if (!profile || typeof profile !== 'object' || !('effortOverrides' in profile)) continue;
    const { effortOverrides: _local, ...native } = profile;
    piAi[name] = native as T;
  }
  return piAi;
}

/** Compose the same profile for cold launches, evaluations and configuration previews. */
export function buildProviderPatches(providers: Record<string, unknown>) {
  return [{ id: 'llm-pi-ai', config: { providers: piAiProfiles(providers) } }];
}

/** Normalize only historical execution choices belonging to the old official service. */
export function restoreModelRoute<T extends {provider: string}>(route: T, legacy: boolean): T {
  return legacy && route.provider === 'deepseek' ? {...route, provider: officialDeepSeek} : route;
}

/** Mark the credential slots managed by a model snapshot without copying any secret. */
export function markSyncedDeepSeek(home: string, legacy: boolean) {
  return writeFile(join(home, '.nano-deepseek-sync'), legacy ? 'legacy' : 'official', {mode: 0o600});
}
