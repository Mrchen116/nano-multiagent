type Originals = Record<string, string | null>;
let originals: Originals = {};

/** Find a key using the target OS's environment name semantics. */
export function cliEnvironmentKey(env: NodeJS.ProcessEnv, name: string, platform = process.platform) {
  return platform === 'win32' ? Object.keys(env).find(k => k.toUpperCase() === name.toUpperCase()) ?? name : name;
}

/** Apply explicit launch settings with the target OS's environment key semantics. */
export function mergeCliEnvironment(base: NodeJS.ProcessEnv, overrides: NodeJS.ProcessEnv = {}, platform = process.platform) {
  const env = { ...base };
  for (const [name, value] of Object.entries(overrides)) {
    const key = cliEnvironmentKey(env, name, platform);
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

/** Remember values shadowed by node internals, after applying the user's gateway settings. */
export function applyNodeInternals(settings: Record<string, string>) {
  for (const [key, value] of Object.entries(settings)) {
    originals[key] = process.env[key] ?? null;
    process.env[key] = value;
  }
}

/** Restore only the settings changed between node startup and external CLI launch. */
export function nativeCliEnvironment(): NodeJS.ProcessEnv {
  const restored = Object.fromEntries(Object.entries(originals).map(([key, value]) => [key, value ?? undefined]));
  return mergeCliEnvironment(process.env, restored);
}

/** Install the launcher delta once in the managed child, never from a user's CLI environment. */
export function setCliEnvironmentOriginals(values: Originals) {
  originals = values;
}

/** Read the effective executable search path from a plain spawn environment. */
export function cliSearchPath(env: NodeJS.ProcessEnv): string {
  return env[cliEnvironmentKey(env, 'PATH')] ?? '';
}
