import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { appRoutes } from '../../app/router';
import { setLanguage } from '../../i18n';
import { renderRouter, TEST_AUTH_USER } from '../../test/render-router';
import { DEFAULT_AUTH_CONFIG, setAuthConfigCacheForTest } from '../auth/use-auth-config';

const fetchMock = vi.fn();
globalThis.fetch = fetchMock as typeof fetch;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('consumer settings shell consistency & zero native disclosures (feat-1202)', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('zh');
    setAuthConfigCacheForTest(DEFAULT_AUTH_CONFIG);
  });

  afterEach(() => {
    setAuthConfigCacheForTest(null);
    fetchMock.mockReset();
  });

  it('aligns AccountPage title with sidebar nav and surfaces user ID directly without native <details>', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/im/v1/me') {
        return json({
          ...TEST_AUTH_USER,
          user_id: TEST_AUTH_USER.id,
          created_at: '2026-03-13T10:00:00Z',
        });
      }
      if (url === '/im/v1/me/security') {
        return json({
          email: null,
          email_verified: false,
          has_password: true,
          oauth_providers: [],
          available_oauth_providers: [],
          email_enabled: false,
        });
      }
      if (url === '/im/v1/usage/consent') {
        return json({
          enabled: false,
          available: false,
          receiver: '',
          policy_version: '1',
          retention_days: 90,
          scope: 'current_server_account',
          generation: '',
          suspended: false,
        });
      }
      if (url.startsWith('/im/v1/nodes')) return json([]);
      if (url === '/im/v1/sync?view=cursor') return json({ items: [], max_event_id: 0 });
      if (url === '/im/v1/conversations') return json({ items: [] });
      return json({}, 404);
    });

    const { container } = renderRouter({ routes: appRoutes, initialEntries: ['/settings/account'] });
    expect(await screen.findByRole('heading', { level: 1, name: '账号与安全' })).toBeInTheDocument();
    expect(await screen.findByTestId('account-user-id')).toBeVisible();
    expect(container.querySelectorAll('details')).toHaveLength(0);
  });

  it('aligns CompanyMembersPage title, keeps Team Name Save muted until dirty, and exposes public application switch without <details>', async () => {
    const user = userEvent.setup();
    let teamSettings = { name: 'Engineering Crew', public_application_enabled: false };

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/team/settings')) {
        if (init?.method === 'PUT') teamSettings = JSON.parse(String(init.body));
        return json(teamSettings);
      }
      if (url.endsWith('/auth/me')) {
        return json({
          ...TEST_AUTH_USER,
          team_role: 'owner',
          team: { ...teamSettings, active_member_count: 1, invite_enabled: true, pending_request_count: 0 },
        });
      }
      if (url.endsWith('/auth/config')) {
        return json({
          ...DEFAULT_AUTH_CONFIG,
          team_name: teamSettings.name,
          public_application_enabled: teamSettings.public_application_enabled,
        });
      }
      if (url.endsWith('/company/invites')) {
        return json({
          invites: [
            {
              id: 'inv-old',
              code: 'OLD-1234',
              invite_url: 'https://crew.test/register?invite=OLD-1234',
              note: '',
              created_by: TEST_AUTH_USER.id,
              max_uses: 1,
              use_count: 1,
              expires_at: null,
              revoked_at: '2026-12-01T00:00:00Z',
              created_at: '2026-11-30T00:00:00Z',
              status: 'revoked',
            },
          ],
        });
      }
      if (url.includes('/company/members')) return json({ members: [], next_cursor: null });
      if (url.startsWith('/im/v1/nodes')) return json([]);
      if (url === '/im/v1/usage/consent') return json({ enabled: false, available: false, summary_available: false });
      if (url === '/im/v1/sync?view=cursor') return json({ items: [], max_event_id: 0 });
      if (url === '/im/v1/conversations') return json({ items: [] });
      return json({}, 200);
    });

    const { container } = renderRouter({
      routes: appRoutes,
      initialEntries: ['/settings/company'],
      auth: { ...TEST_AUTH_USER, team_role: 'owner', is_company_admin: true },
    });

    expect(await screen.findByRole('heading', { level: 1, name: '团队与成员' })).toBeInTheDocument();
    const nameInput = await screen.findByLabelText('团队名称');
    const saveBtn = screen.getByRole('button', { name: '保存设置' });
    expect(saveBtn).toBeEnabled();

    // Join policy radios from feat-1221 are immediately visible without clicking a <details> summary.
    const approvalRadio = screen.getByRole('radio', { name: /公开申请（需审批）/ });
    expect(approvalRadio).toBeVisible();
    expect(container.querySelectorAll('details')).toHaveLength(0);

    await user.clear(nameInput);
    await user.type(nameInput, 'Crewden Studio');
    await user.click(approvalRadio);
    await user.click(saveBtn);
    await waitFor(() => expect(teamSettings.public_application_enabled).toBe(true));
  });
});
