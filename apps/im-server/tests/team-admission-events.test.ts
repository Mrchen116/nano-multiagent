import { once } from 'node:events';
import WebSocket from 'ws';
import { expect, it } from 'vitest';
import { createServerFixture } from './server-fixture.js';

it('delivers admission counts only to administrators and keeps waiting applicants off the user stream', async () => {
  const origin = 'http://127.0.0.1:8011';
  const { app, register, request } = await createServerFixture(origin);
  const owner = await register('owner'), member = await register('member');
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const sockets: WebSocket[] = [];
  async function browser(token: string, id: string) {
    const ticket = (await request(token, 'POST', '/im/v1/auth/ws-ticket', {})).json().ticket;
    const socket = new WebSocket(`${base.replace('http:', 'ws:')}/im/ws/user?ticket=${ticket}`, { headers: { Origin: origin } });
    sockets.push(socket);
    const events: { event_type?: string; data?: { pending_count?: number; name?: string } }[] = [];
    socket.on('message', raw => events.push(JSON.parse(raw.toString())));
    await once(socket, 'open');
    socket.send(JSON.stringify({ op: 'resume', after_event_id: 0 }));
    await expect.poll(() => [...app.im.gateway.browsers].some(b => b.userId === id && b.ready)).toBe(true);
    return events;
  }
  try {
    const ownerEvents = await browser(owner.access_token, owner.user.id);
    const memberEvents = await browser(member.access_token, member.user.id);
    await request(owner.access_token, 'PUT', '/im/v1/team/settings', { public_application_enabled: true });
    const applicant = (await app.inject({ method: 'POST', url: '/im/v1/auth/register', payload: { username: 'applicant', password: 'password-123' } })).json();
    const counts = () => ownerEvents.filter(e => e.event_type === 'team.join_requests_changed').map(e => e.data?.pending_count);
    await expect.poll(counts).toEqual([1]);
    expect((await request(applicant.access_token, 'POST', '/im/v1/auth/ws-ticket', {})).statusCode).toBe(403);
    expect((await request(member.access_token, 'GET', '/im/v1/company/members?status=pending')).statusCode).toBe(403);
    expect((await request(member.access_token, 'POST', `/im/v1/company/members/${applicant.user.id}/reject`, {})).statusCode).toBe(403);
    await request(owner.access_token, 'PUT', '/im/v1/team/settings', { public_application_enabled: false });
    expect((await request(owner.access_token, 'GET', '/im/v1/auth/me')).json().team.pending_request_count).toBe(1);
    expect((await request(owner.access_token, 'POST', `/im/v1/company/members/${applicant.user.id}/reject`, {})).statusCode).toBe(200);
    await expect.poll(counts).toEqual([1, 0]);
    // A later settings event is a stream barrier for the ordinary member's negative assertion.
    await request(owner.access_token, 'PUT', '/im/v1/team/settings', { name: 'Admission checked' });
    await expect.poll(() => memberEvents.some(e => e.event_type === 'team.settings_changed' && e.data?.name === 'Admission checked')).toBe(true);
    expect(memberEvents.some(e => e.event_type === 'team.join_requests_changed')).toBe(false);
    memberEvents.length = 0;
    const direct = (await request(owner.access_token, 'POST', '/im/v1/company/invites', { max_uses: 1 })).json();
    const joined = await app.inject({ method: 'POST', url: '/im/v1/auth/register',
      payload: { username: 'invited', password: 'password-123', invite_code: direct.code } });
    expect(joined.statusCode).toBe(201);
    await expect.poll(() => memberEvents.some(e => e.event_type === 'contacts.changed')).toBe(true);
    const directory = await request(member.access_token, 'GET', '/im/v1/contacts');
    expect(directory.json().items).toContainEqual(expect.objectContaining({ user_id: joined.json().user.id }));
    const invite = (await request(owner.access_token, 'POST', '/im/v1/company/invites', { max_uses: 1 })).json();
    expect((await request(applicant.access_token, 'POST', '/im/v1/team/redeem-invite', { code: invite.code })).statusCode).toBe(200);
    expect((await request(applicant.access_token, 'POST', '/im/v1/auth/ws-ticket', {})).statusCode).toBe(200);
    expect((await app.inject({ url: '/im/v1/auth/invite-preview?code=' + invite.code })).json().valid).toBe(false);
  } finally {
    for (const socket of sockets) socket.terminate();
  }
});
