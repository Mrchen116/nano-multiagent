import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareControlledCliSpawn } from '../src/credentials/cli-runner.js';
import { copyPreparedMemory } from '../src/evaluation/product-host.js';
import { WorkflowCatalog } from '../src/workflow/catalog.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('Windows DSH controlled CLI .cmd/.bat preparation and builtin workflow fileURLToPath discovery', () => {
  it('resolves bare Windows .cmd shims into CreateProcessW/quoteArg-safe cmd.exe argv without exposing ambient secrets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-dsh-win-cli-'));
    tempDirs.push(dir);
    const azCmd = join(dir, 'az.cmd');
    await writeFile(azCmd, '@echo off\r\necho ok\r\n', 'utf8');

    const prepared = await prepareControlledCliSpawn({
      command: 'az',
      args: ['account', 'show', '--query', 'name with spaces & symbols'],
      childEnv: { AZURE_CONFIG_DIR: 'C:\\Temp\\az-cred' },
      baseEnv: {
        Path: dir,
        SystemRoot: 'C:\\Windows',
        DEEPSEEK_API_KEY: 'must-never-be-copied-into-childEnv',
      },
      platform: 'win32',
    });

    expect(prepared.argv[0]).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(prepared.argv.slice(1, 5)).toEqual(['/d', '/v:off', '/c', 'set']);
    // Every token after cmd.exe must be free of spaces and quotes so CommandLineToArgvW quoteArg passes it verbatim
    for (const arg of prepared.argv.slice(1)) {
      expect(/[\s"]/.test(arg)).toBe(false);
    }
    expect(prepared.argv[5]).toBe('NANO_CLI_COMMAND=&%NANO_CLI_COMMAND%');
    expect(prepared.env.NANO_CLI_COMMAND).toBe(
      `"${azCmd}" "account" "show" "--query" "name with spaces & symbols"`,
    );
    expect(prepared.env.AZURE_CONFIG_DIR).toBe('C:\\Temp\\az-cred');
    expect(prepared.env.DEEPSEEK_API_KEY).toBeUndefined();

    // Reject arguments containing double quotes or CR/LF injection
    await expect(
      prepareControlledCliSpawn({
        command: 'az',
        args: ['bad"quote'],
        childEnv: {},
        baseEnv: { Path: dir, SystemRoot: 'C:\\Windows' },
        platform: 'win32',
      }),
    ).rejects.toThrow(/Invalid Windows batch CLI argument/);
  });

  it('resolves Windows .exe commands directly without cmd.exe wrapping', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-dsh-win-exe-'));
    tempDirs.push(dir);
    const ghExe = join(dir, 'gh.exe');
    await writeFile(ghExe, 'MZ', 'utf8');

    const prepared = await prepareControlledCliSpawn({
      command: 'gh',
      args: ['pr', 'list'],
      childEnv: { GH_TOKEN: 'secret-tok' },
      baseEnv: { Path: dir, SystemRoot: 'C:\\Windows' },
      platform: 'win32',
    });

    expect(prepared.argv).toEqual([ghExe, 'pr', 'list']);
    expect(prepared.env).toEqual({ GH_TOKEN: 'secret-tok' });
  });

  it('discovers builtin workflows via fileURLToPath without leading /C:/ URL pathname bugs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-dsh-wf-'));
    tempDirs.push(root);
    const catalog = new WorkflowCatalog(undefined, root);
    const list = await catalog.list();
    const deepResearch = list.find(w => w.name === 'deep-research');
    expect(deepResearch).toBeDefined();
    expect(deepResearch?.scope).toBe('builtin');
    expect(deepResearch?.path && isAbsolute(deepResearch.path)).toBe(true);
  });

  it('excludes .git directories in copyPreparedMemory across POSIX and Windows path separators', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-dsh-prep-mem-'));
    tempDirs.push(root);
    const srcWs = join(root, 'src-ws');
    const dstWs = join(root, 'dst-ws');
    await mkdir(join(srcWs, '.nanoassistant/memory/.git'), { recursive: true });
    await mkdir(join(srcWs, '.nanoassistant/memory/entities'), { recursive: true });
    await writeFile(join(srcWs, '.nanoassistant/memory/MEMORY.md'), '# Entry\n', 'utf8');
    await writeFile(join(srcWs, '.nanoassistant/memory/entities/alice.md'), '# Alice\n', 'utf8');
    await writeFile(join(srcWs, '.nanoassistant/memory/.git/HEAD'), 'ref: refs/heads/main\n', 'utf8');

    await copyPreparedMemory(srcWs, dstWs, 'if-present');
    expect(await readFile(join(dstWs, '.nanoassistant/memory/entities/alice.md'), 'utf8')).toBe('# Alice\n');
    await expect(readFile(join(dstWs, '.nanoassistant/memory/.git/HEAD'), 'utf8')).rejects.toThrow();
  });
});
