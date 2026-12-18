// Positional CLI order is public on Windows, including the commands constructed by Task Scheduler and Inno Setup.
function command<const F extends readonly string[], const O extends readonly string[]>(
  fields: F, optional: O, output: string, desktopOnly = false,
) { return {fields, optional, output, desktopOnly}; }

const enabled = '^(enabled|disabled)$';
const lifecycle = ['config', 'graceMs', 'autostart'] as const;
export const windowsHostCommands = {
  birth: command(['pid'], [], '^[0-9]*$'),
  boot: command([], [], '^[0-9]+$'),
  'boot-filetime': command([], [], '^[0-9]+$'),
  'open-browser': command(['url'], [], '^$'),
  'confirm-transfer': command(['message'], [], '^(yes|no)$'),
  'private-directory': command(['directory'], ['repair'], '^$'),
  serve: command(['config','graceMs'], ['encodedOrigin'], '^$'),
  worker: command(['config','operation','package'], [], '^$'),
  'launch-worker': command(['config','operation','pid','birth'], [], '^$'),
  stop: command(['config','pid','birth'], [], '^$'),
  'autostart-status': command(['config'], ['graceMs','autostart'], enabled),
  'autostart-on': command(lifecycle, [], enabled),
  'autostart-off': command(lifecycle, [], enabled),
  start: command(lifecycle, ['originFlag','origin'], enabled),
  'prepare-install': command(['directory'], [], '^$', true),
  'prepare-overwrite': command(['app','desktopHome'], [], '^$', true),
  uninstall: command(['app','desktopHome'], [], '^$', true),
  'retire-standalone': command(['config'], ['reservedPid','reservedBirth'], '^retired$', true),
} as const;

export type WindowsHostCommand = keyof typeof windowsHostCommands;
type Spec<K extends WindowsHostCommand> = (typeof windowsHostCommands)[K];
export type WindowsHostInput<K extends WindowsHostCommand> =
  Record<Spec<K>['fields'][number], string> & Partial<Record<Spec<K>['optional'][number], string>>;

/** Encode named arguments in the order consumed by the native executable. */
export function windowsHostArgv<K extends WindowsHostCommand>(name: K, input: WindowsHostInput<NoInfer<K>>): string[] {
  const {fields, optional} = windowsHostCommands[name];
  const values: Record<string, string | undefined> = input;
  const allowed: readonly string[] = [...fields,...optional];
  for (const key of Object.keys(values)) {
    if (!allowed.includes(key)) throw new TypeError(`Unknown Windows ${name} argument ${key}`);
  }
  const output: string[] = [name];
  for (const field of fields) {
    const value = values[field];
    if (typeof value !== 'string') throw new TypeError(`Missing Windows ${name} argument ${field}`);
    output.push(value);
  }
  for (const field of optional) {
    if (values[field] === undefined) continue;
    if (output.length - 1 !== allowed.indexOf(field)) throw new TypeError(`Missing preceding Windows ${name} argument`);
    output.push(values[field]!);
  }
  if (name === 'start' && output.length > 4 && (output[4] !== '--im-service-url' || output.length !== 6)) {
    throw new TypeError('Windows start requires the IM origin after --im-service-url');
  }
  return output;
}

export function windowsHostResult(name: WindowsHostCommand, stdout: string): string {
  const result = stdout.trim();
  if (!new RegExp(windowsHostCommands[name].output).test(result)) throw new TypeError(`Invalid Windows ${name} result`);
  return result;
}
