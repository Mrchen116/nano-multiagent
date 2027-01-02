import { describe, expect, it } from 'vitest';
import {
  composeDesktopProxyUrl,
  extractDesktopProxySettings,
  formatDesktopProxyUrl,
  isBlockedDesktopOpenPath,
  mergeDesktopEnvironment,
  redactUrlCredentials,
  splitDesktopProxyUrl,
  validateDesktopProxyOrigin,
  validateDesktopProxyUrl,
} from '../src/desktop-local.js';
import { localAdminCommands } from '../src/desktop-local-wire.js';

it('normalizes HTTP(S) proxy settings into the 9 gateway environment keys and strips them when disabled', () => {
  const merged = mergeDesktopEnvironment(
    { NANO_OWNER_CONFIG_ROOT: '/isolated/owner', OLD_KEY: 'drop' },
    { enabled: true, url: 'http://127.0.0.1:7890', no_proxy: 'localhost,127.0.0.1' },
    [
      { key: 'SEARXNG_URL', value: 'http://127.0.0.1:8888' },
      { key: 'PATH', value: '/opt/homebrew/bin:/usr/bin:/bin' },
    ],
  );
  expect(merged).toEqual({
    NANO_OWNER_CONFIG_ROOT: '/isolated/owner',
    SEARXNG_URL: 'http://127.0.0.1:8888',
    PATH: '/opt/homebrew/bin:/usr/bin:/bin',
    NODE_USE_ENV_PROXY: '1',
    HTTP_PROXY: 'http://127.0.0.1:7890',
    http_proxy: 'http://127.0.0.1:7890',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    https_proxy: 'http://127.0.0.1:7890',
    ALL_PROXY: 'http://127.0.0.1:7890',
    all_proxy: 'http://127.0.0.1:7890',
    NO_PROXY: 'localhost,127.0.0.1',
    no_proxy: 'localhost,127.0.0.1',
  });

  const extracted = extractDesktopProxySettings(merged);
  expect(extracted).toEqual({
    proxy: { enabled: true, url: 'http://127.0.0.1:7890', no_proxy: 'localhost,127.0.0.1' },
    userEnvironment: [
      { key: 'SEARXNG_URL', value: 'http://127.0.0.1:8888' },
      { key: 'PATH', value: '/opt/homebrew/bin:/usr/bin:/bin' },
    ],
  });

  const disabled = mergeDesktopEnvironment(
    merged,
    { enabled: false, url: 'http://127.0.0.1:7890', no_proxy: 'localhost' },
    extracted.userEnvironment,
  );
  expect(disabled).toEqual({
    NANO_OWNER_CONFIG_ROOT: '/isolated/owner',
    SEARXNG_URL: 'http://127.0.0.1:8888',
    PATH: '/opt/homebrew/bin:/usr/bin:/bin',
  });
});

it('supports socks5:// in Desktop proxy helpers while rejecting socks:// / socks4:// and forbids overriding managed keys in userEnvironment', () => {
  expect(validateDesktopProxyUrl('socks5://127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080');
  expect(validateDesktopProxyUrl('socks5://u:p@127.0.0.1:1080')).toBe('socks5://u:p@127.0.0.1:1080');
  expect(() => validateDesktopProxyUrl('socks5://127.0.0.1:1080', { allowSocks5: false })).toThrow(/socks:\/\//i);
  expect(() => validateDesktopProxyUrl('socks://127.0.0.1:1080')).toThrow(/socks:\/\//i);
  expect(() => validateDesktopProxyUrl('socks4://127.0.0.1:1080')).toThrow(/socks:\/\//i);
  expect(() => validateDesktopProxyUrl('not-a-url')).toThrow(/http:\/\//i);
  expect(() =>
    mergeDesktopEnvironment(undefined, { enabled: true, url: 'socks5://127.0.0.1:1080', no_proxy: '' }, []),
  ).toThrow(/socks:\/\//i);
  // Omitting proxy in Desktop-managed edits preserves legacy proxy keys untouched on disk.
  const preserved = mergeDesktopEnvironment(
    {
      NANO_OWNER_CONFIG_ROOT: '/isolated/owner',
      NODE_USE_ENV_PROXY: '1',
      HTTPS_PROXY: 'http://legacy:pass@127.0.0.1:7895',
    },
    undefined,
    [{ key: 'FOO', value: 'bar' }],
  );
  expect(preserved).toEqual({
    NANO_OWNER_CONFIG_ROOT: '/isolated/owner',
    NODE_USE_ENV_PROXY: '1',
    HTTPS_PROXY: 'http://legacy:pass@127.0.0.1:7895',
    FOO: 'bar',
  });
  expect(() =>
    mergeDesktopEnvironment(undefined, { enabled: false, url: '', no_proxy: '' }, [
      { key: 'HTTPS_PROXY', value: 'http://127.0.0.1:7890' },
    ]),
  ).toThrow(/managed automatically/i);
  expect(() =>
    mergeDesktopEnvironment(undefined, { enabled: false, url: '', no_proxy: '' }, [
      { key: 'NANO_OWNER_CONFIG_ROOT', value: '/escape' },
    ]),
  ).toThrow(/managed automatically/i);
});

it('blocks executable scripts and app bundles from direct open while allowing regular documents', () => {
  expect(isBlockedDesktopOpenPath('reports/perf-audit.md')).toBe(false);
  expect(isBlockedDesktopOpenPath('data/output.json')).toBe(false);
  expect(isBlockedDesktopOpenPath('scripts/run-bench.sh')).toBe(true);
  expect(isBlockedDesktopOpenPath('tools/setup.EXE')).toBe(true);
  expect(isBlockedDesktopOpenPath('dist/Crewden.app')).toBe(true);
  expect(isBlockedDesktopOpenPath('dist/Crewden.app/Contents/MacOS/crewden')).toBe(true);
  expect(isBlockedDesktopOpenPath('scripts/deploy.ps1')).toBe(true);
});

describe('authenticated proxy wire schemas, splitting, encoding, truth table, and redaction', () => {
  it('splits proxyInspect and proxyInput schemas so inspect never accepts password fields', () => {
    const parsedInspect = localAdminCommands.inspect.output.parse({
      ownership: 'managed_online',
      node_name: 'Workstation',
      proxy: {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00123',
        has_password: true,
      },
    });
    expect(parsedInspect.proxy).toEqual({
      enabled: true,
      url: 'http://proxyhk.huawei.com:8080',
      no_proxy: 'localhost',
      username: 'w00123',
      has_password: true,
    });
    const parsedConfig = localAdminCommands.config.input.parse({
      proxy: {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00123',
        password: 'secret',
        clear_password: false,
      },
      tool_approval_model: null,
      environment: [],
    });
    expect(parsedConfig.proxy).toEqual({
      enabled: true,
      url: 'http://proxyhk.huawei.com:8080',
      no_proxy: 'localhost',
      username: 'w00123',
      password: 'secret',
      clear_password: false,
    });
    // Ensure inspect output schema strips or omits password from its declared shape.
    expect('password' in localAdminCommands.inspect.output.shape.proxy.unwrap().shape).toBe(false);
    expect('clear_password' in localAdminCommands.inspect.output.shape.proxy.unwrap().shape).toBe(false);
  });

  it('splits pasted authenticated proxy URLs including special characters, percent-encoded values, and case-insensitive schemes', () => {
    expect(splitDesktopProxyUrl('HTTP://PROXYHK.HUAWEI.COM:8080/')).toEqual({
      origin: 'http://proxyhk.huawei.com:8080',
      hasCredentials: false,
    });
    expect(splitDesktopProxyUrl('http://w00123:P@ss:123@proxyhk.huawei.com:8080')).toEqual({
      origin: 'http://proxyhk.huawei.com:8080',
      hasCredentials: true,
      username: 'w00123',
      password: 'P@ss:123',
    });
    expect(splitDesktopProxyUrl('https://w00123:pass#123@proxyhk.huawei.com:8443')).toEqual({
      origin: 'https://proxyhk.huawei.com:8443',
      hasCredentials: true,
      username: 'w00123',
      password: 'pass#123',
    });
    expect(splitDesktopProxyUrl('http://w00123:pass?123@proxyhk.huawei.com:8080')).toEqual({
      origin: 'http://proxyhk.huawei.com:8080',
      hasCredentials: true,
      username: 'w00123',
      password: 'pass?123',
    });
    expect(splitDesktopProxyUrl('http://w00123:pass/123@proxyhk.huawei.com:8080')).toEqual({
      origin: 'http://proxyhk.huawei.com:8080',
      hasCredentials: true,
      username: 'w00123',
      password: 'pass/123',
    });
    expect(splitDesktopProxyUrl('http://w00123:pass\\123@proxyhk.huawei.com:8080')).toEqual({
      origin: 'http://proxyhk.huawei.com:8080',
      hasCredentials: true,
      username: 'w00123',
      password: 'pass\\123',
    });
    // Decodes already percent-encoded credentials once to avoid double-encoding, but preserves invalid % literals.
    expect(splitDesktopProxyUrl('http://user%40corp:P%40ss%3A1@proxy.corp:8080')).toEqual({
      origin: 'http://proxy.corp:8080',
      hasCredentials: true,
      username: 'user@corp',
      password: 'P@ss:1',
    });
    expect(splitDesktopProxyUrl('http://w00123:100%ok@proxy.corp:8080')).toEqual({
      origin: 'http://proxy.corp:8080',
      hasCredentials: true,
      username: 'w00123',
      password: '100%ok',
    });
    expect(splitDesktopProxyUrl('http://user@corp.com:P@ss@proxy.corp:8080')).toEqual({
      origin: 'http://proxy.corp:8080',
      hasCredentials: true,
      username: 'user@corp.com',
      password: 'P@ss',
    });
    // Single-sided user or token-only credentials
    expect(splitDesktopProxyUrl('http://alice@proxy.corp:8080')).toEqual({
      origin: 'http://proxy.corp:8080',
      hasCredentials: true,
      username: 'alice',
      password: '',
    });
    expect(splitDesktopProxyUrl('http://:tok123@proxy.corp:8080')).toEqual({
      origin: 'http://proxy.corp:8080',
      hasCredentials: true,
      username: '',
      password: 'tok123',
    });
    // IPv6 host
    expect(splitDesktopProxyUrl('http://u:p@[::1]:7890')).toEqual({
      origin: 'http://[::1]:7890',
      hasCredentials: true,
      username: 'u',
      password: 'p',
    });
  });

  it('rejects empty userinfo, paths/queries/hashes with @, missing hostnames, and unsupported schemes', () => {
    expect(() => splitDesktopProxyUrl('http://@proxy.corp:8080')).toThrow(/Proxy credentials/i);
    expect(() => splitDesktopProxyUrl('http://:@proxy.corp:8080')).toThrow(/Proxy credentials/i);
    expect(() => splitDesktopProxyUrl('http://proxy.corp/foo@bar')).toThrow(/Proxy URL/i);
    expect(() => splitDesktopProxyUrl('http://proxy.corp:8080/foo@bar')).toThrow(/Proxy URL/i);
    expect(() => splitDesktopProxyUrl('http://proxy.corp?email=a@b.com')).toThrow(/Proxy URL/i);
    expect(() => splitDesktopProxyUrl('http://proxy.corp#a@b')).toThrow(/Proxy URL/i);
    expect(() => splitDesktopProxyUrl('http://user:pass@proxy.corp:8080/path')).toThrow(/Proxy URL/i);
    expect(() => splitDesktopProxyUrl('http://user/bad:pass@proxy.corp:8080')).toThrow(/Proxy URL/i);
    expect(() => splitDesktopProxyUrl('http://')).toThrow(/Proxy URL/i);
    expect(() => splitDesktopProxyUrl('ftp://proxy.corp:8080')).toThrow(/Proxy URL/i);
    expect(() => splitDesktopProxyUrl('socks://u:p@127.0.0.1:1080')).toThrow(/socks:\/\//i);
    expect(() => splitDesktopProxyUrl('socks4://u:p@127.0.0.1:1080')).toThrow(/socks:\/\//i);
    expect(splitDesktopProxyUrl('socks5://u:P@ss@127.0.0.1:1080')).toEqual({
      origin: 'socks5://127.0.0.1:1080',
      hasCredentials: true,
      username: 'u',
      password: 'P@ss',
    });
    expect(redactUrlCredentials('failed via socks5://w00123:My@Pass@proxy.corp:1080')).toBe(
      'failed via socks5://w00123:[redacted]@proxy.corp:1080',
    );
    expect(() => validateDesktopProxyOrigin('http://user:pass@proxy.corp:8080')).toThrow(/Proxy/i);
  });

  it('formats proxy URLs with encodeURIComponent so literal %20, %25, spaces, and symbols round-trip losslessly', () => {
    const weirdPass = ' P@ss:123#?/\\%20%25+&=中文 ';
    const weirdUser = 'corp\\w00123@hq';
    const formatted = formatDesktopProxyUrl('http://proxyhk.huawei.com:8080/', weirdUser, weirdPass);
    expect(composeDesktopProxyUrl).toBe(formatDesktopProxyUrl);
    expect(formatted).toBe(
      `http://${encodeURIComponent(weirdUser)}:${encodeURIComponent(weirdPass)}@proxyhk.huawei.com:8080`,
    );
    const parsed = splitDesktopProxyUrl(formatted);
    expect(parsed).toEqual({
      origin: 'http://proxyhk.huawei.com:8080',
      hasCredentials: true,
      username: weirdUser,
      password: weirdPass,
    });
    // Username-only omits colon; password-only keeps leading colon.
    expect(formatDesktopProxyUrl('http://proxy.corp:8080', 'alice', '')).toBe('http://alice@proxy.corp:8080');
    expect(formatDesktopProxyUrl('http://proxy.corp:8080', '', 'tok')).toBe('http://:tok@proxy.corp:8080');
    expect(() => formatDesktopProxyUrl('http://proxy.corp:8080', 'u', 'bad\npass')).toThrow(/Proxy credentials/i);
  });

  it('never returns plaintext password in extractDesktopProxySettings and fails closed on malformed values', () => {
    const env = mergeDesktopEnvironment(
      undefined,
      {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00123',
        password: 'MySecretPassword!@#',
      },
      [],
    );
    const extracted = extractDesktopProxySettings(env);
    expect(extracted.proxy).toEqual({
      enabled: true,
      url: 'http://proxyhk.huawei.com:8080',
      no_proxy: 'localhost',
      username: 'w00123',
      has_password: true,
    });
    expect(JSON.stringify(extracted)).not.toContain('MySecretPassword');

    // Malformed value manually edited in config.yaml must still never leak the password.
    const malformed = extractDesktopProxySettings({
      NODE_USE_ENV_PROXY: '1',
      HTTPS_PROXY: 'http://w00123:ManualSecret@bad host/path',
    });
    expect(JSON.stringify(malformed)).not.toContain('ManualSecret');
    expect(malformed.proxy.has_password).toBe(true);
  });

  it('implements the complete mergeDesktopEnvironment 5-state credential truth table', () => {
    // 1. Initial authenticated proxy save
    const saved = mergeDesktopEnvironment(
      { NANO_OWNER_CONFIG_ROOT: '/owner' },
      {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00123',
        password: 'P@ss%201',
      },
      [],
    );
    expect(saved.HTTPS_PROXY).toBe('http://w00123:P%40ss%25201@proxyhk.huawei.com:8080');
    expect(saved.HTTP_PROXY).toBe(saved.HTTPS_PROXY);
    expect(saved.ALL_PROXY).toBe(saved.HTTPS_PROXY);

    // 2. Unrelated save (password omitted) produces identical environment (enables hot-apply without restart)
    const unchanged = mergeDesktopEnvironment(
      saved,
      {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00123',
      },
      [],
    );
    expect(unchanged).toEqual(saved);

    // 3. Updating URL / no_proxy / non-empty username with blank password preserves existing password
    const rotatedHost = mergeDesktopEnvironment(
      saved,
      {
        enabled: true,
        url: 'http://proxysz.huawei.com:8081',
        no_proxy: 'localhost,10.0.0.0/8',
        username: 'w00456',
      },
      [],
    );
    expect(rotatedHost.HTTPS_PROXY).toBe('http://w00456:P%40ss%25201@proxysz.huawei.com:8081');

    // 4. Replacing password
    const replacedPass = mergeDesktopEnvironment(
      saved,
      {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00123',
        password: 'New#Pass',
      },
      [],
    );
    expect(replacedPass.HTTPS_PROXY).toBe('http://w00123:New%23Pass@proxyhk.huawei.com:8080');

    // 5. Explicit clear_password removes password while keeping username
    const clearedPass = mergeDesktopEnvironment(
      saved,
      {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00123',
        clear_password: true,
      },
      [],
    );
    expect(clearedPass.HTTPS_PROXY).toBe('http://w00123@proxyhk.huawei.com:8080');

    // 6. Clearing a previously non-empty username auto-clears orphaned password
    const clearedUser = mergeDesktopEnvironment(
      saved,
      {
        enabled: true,
        url: 'http://127.0.0.1:7890',
        no_proxy: 'localhost',
        username: '',
      },
      [],
    );
    expect(clearedUser.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
    expect(extractDesktopProxySettings(clearedUser).proxy).toEqual({
      enabled: true,
      url: 'http://127.0.0.1:7890',
      no_proxy: 'localhost',
    });

    // 7. Existing token-only proxy (:tok@origin) stays intact across unrelated edits
    const tokenSaved = mergeDesktopEnvironment(
      undefined,
      { enabled: true, url: 'http://proxy.corp:8080', no_proxy: 'localhost', username: '', password: 'tok' },
      [],
    );
    expect(tokenSaved.HTTPS_PROXY).toBe('http://:tok@proxy.corp:8080');
    const tokenUnchanged = mergeDesktopEnvironment(
      tokenSaved,
      { enabled: true, url: 'http://proxy.corp:8080', no_proxy: 'localhost', username: '' },
      [],
    );
    expect(tokenUnchanged).toEqual(tokenSaved);

    // 8. Legacy client omitting username preserves existing username and password
    const legacyCall = mergeDesktopEnvironment(
      saved,
      { enabled: true, url: 'http://proxyhk.huawei.com:8080', no_proxy: 'localhost' },
      [],
    );
    expect(legacyCall).toEqual(saved);

    // 9. Direct URL with embedded credentials succeeds when separate fields are empty/false
    const directUrl = mergeDesktopEnvironment(
      undefined,
      {
        enabled: true,
        url: 'http://w00123:P@ss:1@proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: '',
        password: '',
        clear_password: false,
      },
      [],
    );
    expect(directUrl.HTTPS_PROXY).toBe('http://w00123:P%40ss%3A1@proxyhk.huawei.com:8080');

    // 10. Conflict when URL has embedded credentials AND separate credential intent is present
    expect(() =>
      mergeDesktopEnvironment(
        undefined,
        {
          enabled: true,
          url: 'http://bob:pass2@proxy.corp:8080',
          no_proxy: 'localhost',
          username: 'alice',
        },
        [],
      ),
    ).toThrow(/Proxy credentials/i);
    expect(() =>
      mergeDesktopEnvironment(
        undefined,
        {
          enabled: true,
          url: 'http://bob:pass2@proxy.corp:8080',
          no_proxy: 'localhost',
          password: 'other',
        },
        [],
      ),
    ).toThrow(/Proxy credentials/i);
    expect(() =>
      mergeDesktopEnvironment(
        undefined,
        {
          enabled: true,
          url: 'http://bob:pass2@proxy.corp:8080',
          no_proxy: 'localhost',
          clear_password: true,
        },
        [],
      ),
    ).toThrow(/Proxy credentials/i);

    // 11. Empty userinfo rejected
    expect(() =>
      mergeDesktopEnvironment(undefined, { enabled: true, url: 'http://@proxy.corp:8080', no_proxy: '' }, []),
    ).toThrow(/Proxy credentials/i);
    expect(() =>
      mergeDesktopEnvironment(undefined, { enabled: true, url: 'http://:@proxy.corp:8080', no_proxy: '' }, []),
    ).toThrow(/Proxy credentials/i);

    // 12. Disabling proxy wipes credentials and re-enabling does not resurrect old password
    const disabled = mergeDesktopEnvironment(saved, { enabled: false, url: '', no_proxy: '' }, []);
    expect(disabled).toEqual({ NANO_OWNER_CONFIG_ROOT: '/owner' });
    const reenabled = mergeDesktopEnvironment(
      disabled,
      { enabled: true, url: 'http://127.0.0.1:7890', no_proxy: 'localhost', username: 'w00123' },
      [],
    );
    expect(reenabled.HTTPS_PROXY).toBe('http://w00123@127.0.0.1:7890');
  });

  it('redacts URL credentials across standard, token-only, multi-@, email-user, uppercase, and multi-URL strings without harming paths', () => {
    expect(redactUrlCredentials('connect http://user:secret@proxy.corp:8080 failed')).toBe(
      'connect http://user:[redacted]@proxy.corp:8080 failed',
    );
    expect(redactUrlCredentials('connect http://:tok123@proxy.corp:8080 failed')).toBe(
      'connect http://:[redacted]@proxy.corp:8080 failed',
    );
    expect(redactUrlCredentials('err http://u:P@ss:1@proxy.corp:8080 and HTTPS://USER:TOPSECRET@PROXY:8443')).toBe(
      'err http://u:[redacted]@proxy.corp:8080 and HTTPS://USER:[redacted]@PROXY:8443',
    );
    expect(redactUrlCredentials('http://user@corp.com:P@ss@proxy.corp:8080')).toBe(
      'http://user@corp.com:[redacted]@proxy.corp:8080',
    );
    expect(redactUrlCredentials('GET http://proxy.corp:8080/api?email=a@b.com')).toBe(
      'GET http://proxy.corp:8080/api?email=a@b.com',
    );
  });

  it('accepts partial config PATCH inputs, distinguishes omitted vs explicit null, and rejects empty objects', () => {
    expect(localAdminCommands.config.input.parse({ worker_runtimes: ['dsh', 'codex'] })).toEqual({
      worker_runtimes: ['dsh', 'codex'],
    });
    expect(localAdminCommands.config.input.parse({ tool_approval_model: null })).toEqual({
      tool_approval_model: null,
    });
    expect(localAdminCommands.config.input.parse({ environment: [{ key: 'FOO', value: 'bar' }] })).toEqual({
      environment: [{ key: 'FOO', value: 'bar' }],
    });
    expect(() => localAdminCommands.config.input.parse({})).toThrow(/at least one/i);
    expect(() => localAdminCommands.config.input.parse({ confirm_restart: true })).toThrow(/at least one/i);

    // Omitting userEnvironment preserves existing user env vars while still updating managed proxy keys.
    const preserved = mergeDesktopEnvironment(
      {
        NANO_OWNER_CONFIG_ROOT: '/isolated/owner',
        SEARXNG_URL: 'http://127.0.0.1:8888',
        PATH: '/opt/homebrew/bin',
      },
      { enabled: true, url: 'http://127.0.0.1:7890', no_proxy: 'localhost' },
      undefined,
    );
    expect(preserved).toMatchObject({
      NANO_OWNER_CONFIG_ROOT: '/isolated/owner',
      SEARXNG_URL: 'http://127.0.0.1:8888',
      PATH: '/opt/homebrew/bin',
      NODE_USE_ENV_PROXY: '1',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
    });
  });
});
