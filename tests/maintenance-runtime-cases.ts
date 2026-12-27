// Persisted history can predate runtime tags or contain an engine unknown to this reader.
export const maintenanceRuntimeCases = [
  {old: 'codex', current: 'dsh', parent: 'codex', child: null, expected: 'codex'},
  {old: 'dsh', current: 'codex', parent: 'dsh', child: null, expected: 'dsh'},
  {old: 'codex', current: 'dsh', parent: 'codex', child: 'dsh', expected: 'dsh'},
  {old: 'dsh', current: 'codex', parent: 'dsh', child: 'codex', expected: 'codex'},
  {old: 'dsh', current: 'codex', parent: null, child: null, expected: 'dsh'},
  {old: 'codex', current: 'dsh', parent: 'future', child: null, expected: 'future'},
  {old: 'dsh', current: 'codex', parent: 'dsh', child: 'future', expected: 'future'},
] as const;
