import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { DesktopProxySettings } from '@nano/product-contracts/desktop-local';
import {
  buildProxyConfigPayload,
  DesktopProxyFields,
  isProxyDraftChanged,
  proxyDraftFromInspect,
  sameInspectProxy,
  sanitizeUiErrorText,
  trySplitProxyDraftOnBlur,
  trySplitProxyDraftOnPaste,
  type DesktopProxyFormDraft,
} from './desktop-proxy-fields';

function Harness({
  initial,
  autoEnable = false,
  zh = true,
}: {
  initial?: DesktopProxySettings;
  autoEnable?: boolean;
  zh?: boolean;
}) {
  const [draft, setDraft] = useState<DesktopProxyFormDraft>(() => proxyDraftFromInspect(initial));
  const [splitNotice, setSplitNotice] = useState('');
  const [result, setResult] = useState('');
  return (
    <div>
      <DesktopProxyFields
        draft={draft}
        initial={initial}
        autoEnable={autoEnable}
        zh={zh}
        variant="dialog"
        splitNotice={splitNotice}
        onChange={(next, meta) => {
          setDraft(next);
          setSplitNotice(meta?.split ? '已自动拆分代理地址与认证凭据。' : '');
        }}
      />
      <button
        type="button"
        onClick={() => {
          const built = buildProxyConfigPayload(draft, initial, zh);
          setResult(JSON.stringify(built));
        }}
      >
        Submit
      </button>
      <pre data-testid="result">{result}</pre>
    </div>
  );
}

describe('desktop-proxy-fields helpers & component', () => {
  it('auto-splits pasted credentialed URLs when separate fields are empty or untouched, and never clobbers manual credentials', () => {
    const initial: DesktopProxySettings = {
      enabled: true,
      url: 'http://old.corp:8080',
      no_proxy: 'localhost',
      username: 'olduser',
      has_password: true,
    };
    const untouched = proxyDraftFromInspect(initial);

    // Pasting a new full URL when separate credentials are untouched from initial replaces them cleanly.
    const replaced = trySplitProxyDraftOnPaste(
      'http://w00123:P@ss:123@proxyhk.huawei.com:8080',
      untouched,
      initial,
      false,
    );
    expect(replaced).toEqual({
      split: true,
      nextDraft: {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00123',
        password: 'P@ss:123',
        clear_password: false,
      },
    });

    // When the user manually typed a different username, paste must NOT silently overwrite it.
    const manualUser: DesktopProxyFormDraft = { ...untouched, username: 'alice' };
    expect(
      trySplitProxyDraftOnPaste('http://bob:pass2@proxy.corp:8080', manualUser, initial, false),
    ).toEqual({ split: false });

    // When the user already typed a password or toggled clear_password, paste must NOT overwrite it.
    const manualPass: DesktopProxyFormDraft = { ...untouched, password: 'secret' };
    expect(
      trySplitProxyDraftOnPaste('http://bob:pass2@proxy.corp:8080', manualPass, initial, false),
    ).toEqual({ split: false });

    const markedClear: DesktopProxyFormDraft = { ...untouched, clear_password: true };
    expect(
      trySplitProxyDraftOnPaste('http://bob:pass2@proxy.corp:8080', markedClear, initial, false),
    ).toEqual({ split: false });
  });

  it('only performs blur fallback split when separate credential fields are completely empty', () => {
    const emptySeparate: DesktopProxyFormDraft = {
      enabled: true,
      url: 'http://w00123:P@ss#1@proxyhk.huawei.com:8080',
      no_proxy: 'localhost',
      username: '',
      password: '',
      clear_password: false,
    };
    expect(trySplitProxyDraftOnBlur(emptySeparate, false)).toEqual({
      split: true,
      nextDraft: {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00123',
        password: 'P@ss#1',
        clear_password: false,
      },
    });

    // With non-empty username, blur must preserve draft so save reports conflict instead of clobbering.
    const conflicting: DesktopProxyFormDraft = { ...emptySeparate, username: 'alice' };
    expect(trySplitProxyDraftOnBlur(conflicting, false)).toEqual({ split: false });
    const built = buildProxyConfigPayload(conflicting, undefined, true);
    expect(built).toMatchObject({ ok: false, code: 'invalid_proxy_credentials' });
  });

  it('tracks dirty state, inspect equality, clear-password intent, and redacts UI fallback errors', () => {
    const a: DesktopProxySettings = {
      enabled: true,
      url: 'http://proxy.corp:8080',
      no_proxy: 'localhost',
      username: 'w00123',
      has_password: true,
    };
    expect(sameInspectProxy(a, { ...a })).toBe(true);
    expect(sameInspectProxy(a, { ...a, username: 'other' })).toBe(false);
    expect(sameInspectProxy(a, { ...a, has_password: false })).toBe(false);

    const draft = proxyDraftFromInspect(a);
    expect(isProxyDraftChanged(a, draft)).toBe(false);
    expect(isProxyDraftChanged(a, { ...draft, clear_password: true })).toBe(true);
    expect(isProxyDraftChanged(a, { ...draft, password: 'x' })).toBe(true);
    expect(isProxyDraftChanged(a, { ...draft, username: '' })).toBe(true);
    expect(isProxyDraftChanged(a, { ...draft, enabled: false })).toBe(true);

    expect(sanitizeUiErrorText('connect http://u:TopSecret@proxy.corp:8080 Basic dXNlcjpwYXNz')).toBe(
      'connect http://u:[redacted]@proxy.corp:8080 [redacted-auth]',
    );
  });

  it('supports direct paste auto-splitting, masked password input, clear/undo saved password, and auto-clear warning on username removal', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={{
          enabled: true,
          url: 'http://old.corp:8080',
          no_proxy: 'localhost',
          username: 'w00123',
          has_password: true,
        }}
      />,
    );

    const urlInput = screen.getByLabelText('代理地址') as HTMLInputElement;
    const userInput = screen.getByLabelText('代理账号（可选）') as HTMLInputElement;
    const passInput = screen.getByLabelText('代理密码（可选）') as HTMLInputElement;

    // Never echoes plaintext password; password field is masked and indicates saved state.
    expect(urlInput.value).toBe('http://old.corp:8080');
    expect(userInput.value).toBe('w00123');
    expect(passInput.value).toBe('');
    expect(passInput.type).toBe('password');
    expect(screen.getByTestId('desktop-proxy-password-status')).toHaveTextContent('已保存密码（留空沿用）');

    // Clear saved password and undo before saving.
    await user.click(screen.getByRole('button', { name: '清除已保存密码' }));
    expect(screen.getByTestId('desktop-proxy-password-status')).toHaveTextContent('保存后将清除已保存密码');
    await user.click(screen.getByRole('button', { name: '撤销清除' }));
    expect(screen.getByTestId('desktop-proxy-password-status')).toHaveTextContent('已保存密码（留空沿用）');

    // Clearing previously non-empty username warns that saved password will also be cleared.
    await user.clear(userInput);
    expect(screen.getByTestId('desktop-proxy-password-status')).toHaveTextContent('已清空原代理账号');

    // Restore untouched username, then paste a full authenticated proxy URL directly into the address field.
    await user.type(userInput, 'w00123');
    fireEvent.paste(urlInput, {
      clipboardData: {
        getData: () => 'http://w00999:P@ss:123#ok@proxyhk.huawei.com:8080',
      },
    });
    expect(urlInput.value).toBe('http://proxyhk.huawei.com:8080');
    expect(userInput.value).toBe('w00999');
    expect(passInput.value).toBe('P@ss:123#ok');
    expect(passInput.type).toBe('password');
    expect(screen.getByRole('status')).toHaveTextContent('已自动拆分代理地址与认证凭据');

    await user.click(screen.getByRole('button', { name: 'Submit' }));
    expect(JSON.parse(screen.getByTestId('result').textContent!)).toEqual({
      ok: true,
      payload: {
        enabled: true,
        url: 'http://proxyhk.huawei.com:8080',
        no_proxy: 'localhost',
        username: 'w00999',
        password: 'P@ss:123#ok',
      },
    });
  });
});
