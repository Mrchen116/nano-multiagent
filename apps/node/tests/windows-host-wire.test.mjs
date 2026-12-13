// Run immediately after compiling the two helpers, without touching a user's scheduled tasks.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';

const run = promisify(execFile);
test('both Windows executables reject undeclared commands and arity before side effects', {skip:process.platform !== 'win32'}, async () => {
  for (const name of ['GatewayHost','DesktopGatewayHost']) {
    const executable = resolve('apps/node/lib', name + '.exe');
    const options = {windowsHide:true,timeout:15_000};
    const result = await run(executable,['birth',String(process.pid)],options);
    assert.match(result.stdout.trim(), /^\d+$/);
    for (const argv of [['unknown-command'],['birth'],['boot','extra'],['start','c','1','true','--invalid','x']]) {
      await assert.rejects(run(executable,argv,options), e => e.code === 1 && /invalid|unknown/i.test(e.stderr));
    }
  }
});

test('fresh and previously inherited connection credentials get a private DACL in both Windows installations', {skip:process.platform !== 'win32'}, async () => {
  const {bootstrapNode} = await import('../lib/bootstrap.js');
  const {connectionConfigPathForOrigin} = await import('../lib/local-connection.js');
  const {ChannelKey} = await import('@nano/channels/channel-credentials');
  const root = await mkdtemp(join(tmpdir(), 'crewden-connection-dacl-'));
  const saved = {install:process.env.NANO_INSTALL_ROOT, desktop:process.env.CREWDEN_DESKTOP_MANAGED};
  async function acl(path) {
    const {stdout} = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      "$ErrorActionPreference = 'Stop'",
      '$path = $env:NANO_ACL_PATH',
      '$acl = if ([IO.Directory]::Exists($path)) { [IO.Directory]::GetAccessControl($path) } else { [IO.File]::GetAccessControl($path) }',
      '[Console]::WriteLine($acl.AreAccessRulesProtected)',
      '[Console]::WriteLine($acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access))',
      '[Console]::WriteLine([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)',
      'foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) { [Console]::WriteLine($rule.IdentityReference.Value) }',
    ].join('\n')], {env:{...process.env,NANO_ACL_PATH:path}, windowsHide:true});
    const [protection, sddl, user, ...principals] = stdout.trim().split(/\r?\n/);
    return {protected: protection === 'True', sddl, user, principals};
  }
  try {
    process.env.NANO_INSTALL_ROOT = root;
    for (const desktop of ['0','1']) {
      process.env.CREWDEN_DESKTOP_MANAGED = desktop;
      for (const previous of [false,true]) {
        const origin = `https://setup-${desktop}-${previous}.example`;
        const configPath = connectionConfigPathForOrigin(origin);
        const directory = dirname(configPath);
        const keyPath = join(directory, 'channel-credentials-v1.pem');
        if (previous) {
          await mkdir(directory, {recursive:true});
          await writeFile(configPath, JSON.stringify({
            node:{node_id:'existing',user_id:''}, im_service:{url:origin,token:''}, agents:[],
            llm:{default_model:'',providers:[]},
          }));
          await ChannelKey.load(keyPath);
        }
        if (previous) {
          // A previously paired installation normally starts its gateway without running setup.
          // Stop this fixture at the unbound check, after the real startup has repaired its directory.
          await assert.rejects(run(process.execPath, [resolve('apps/node/lib/main.js'), '--config', configPath]),
            error => /Bind this node before starting its runtime/.test(error.stderr));
        } else {
          await bootstrapNode(origin, configPath);
        }
        await ChannelKey.load(keyPath);
        const dirAcl = await acl(directory);
        assert.equal(dirAcl.protected, true);
        assert.deepEqual(dirAcl.principals, [dirAcl.user]);
        const keyAcl = await acl(keyPath);
        assert.deepEqual(keyAcl.principals, [dirAcl.user]);
      }
    }
    const explicit = join(root, 'shared');
    await mkdir(explicit);
    const before = await acl(explicit);
    await bootstrapNode('https://custom.example', join(explicit, 'config.yaml'));
    assert.equal((await acl(explicit)).sddl, before.sddl);
  } finally {
    if (saved.install === undefined) delete process.env.NANO_INSTALL_ROOT; else process.env.NANO_INSTALL_ROOT = saved.install;
    if (saved.desktop === undefined) delete process.env.CREWDEN_DESKTOP_MANAGED; else process.env.CREWDEN_DESKTOP_MANAGED = saved.desktop;
    await rm(root, {recursive:true, force:true});
  }
});

test('Windows CLI shims keep existing names and receive no temporary command variable', {skip:process.platform !== 'win32'}, async () => {
  const {buildWindowsSafeSpawnSpec} = await import('@nano/cli-runtime');
  const dir = await mkdtemp(join(tmpdir(), 'crewden cli '));
  try {
    const file = join(dir, 'test cli.cmd');
    await writeFile(file, '@echo off\r\nif defined NANO_CLI_COMMAND_ exit /b 2\r\necho %NANO_CLI_COMMAND%:%~1\r\n');
    const spec = buildWindowsSafeSpawnSpec(file, ['hello world'], {...process.env, NANO_CLI_COMMAND:'user'});
    const result = await run(spec.command, spec.args, {
      env:spec.env, windowsVerbatimArguments:spec.windowsVerbatimArguments, windowsHide:true, timeout:15000,
    });
    assert.equal(result.stdout.trim(), 'user:hello world');
  } finally {
    await rm(dir, {recursive:true,force:true});
  }
});
