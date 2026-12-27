import { describe, expect, it, vi } from 'vitest';
import { ensureNodeDesktopControl } from '../src/node-control-helpers.js';

function makeContext(opts: {
  owned?: boolean;
  online?: boolean;
  updating?: boolean;
  request?: ReturnType<typeof vi.fn>;
}) {
  const request =
    opts.request ??
    vi.fn(async () => ({
      desktop_permissions: {
        platform: 'darwin' as const,
        available: true,
        state: 'needs_permissions' as const,
        accessibility: true,
        screen_recording: false,
        app_name: 'Cua Driver',
        install_source: 'bundled' as const,
      },
      recovered: true,
    }));
  const nodesMap = new Map(
    opts.online === false ? [] : [['node-1', { owner_id: 'owner-1', node_epoch: 1, socket: { readyState: 1 } }]],
  );
  return {
    request,
    ctx: {
      db: {
        prepare: (sql: string) => ({
          get: () => {
            if (sql.includes('FROM nodes')) {
              return opts.owned === false
                ? undefined
                : { node_id: 'node-1', owner_id: 'owner-1', status: 'online', revoked_at: null };
            }
            return undefined;
          },
          run: () => ({ changes: 0 }),
          all: () => [],
        }),
      },
      updates: opts.updating ? { gate: () => true } : undefined,
      gateway: {
        nodes: nodesMap,
        valid: () => opts.online !== false,
        request,
      },
    } as never,
  };
}

describe('ensureNodeDesktopControl', () => {
  it('forwards node.desktop_control.ensure and returns desktop_permissions', async () => {
    const { ctx, request } = makeContext({});
    const result = await ensureNodeDesktopControl(ctx, 'owner-1', 'node-1', { repair: true });
    expect(request).toHaveBeenCalledWith(
      'node-1',
      'node.desktop_control.ensure',
      { repair: true },
      expect.any(AbortSignal),
    );
    expect(result).toEqual({
      node_id: 'node-1',
      desktop_permissions: {
        platform: 'darwin',
        available: true,
        state: 'needs_permissions',
        accessibility: true,
        screen_recording: false,
        app_name: 'Cua Driver',
        install_source: 'bundled',
      },
      recovered: true,
    });
  });

  it('rejects non-owner with 404 before dispatching node RPC', async () => {
    const { ctx, request } = makeContext({ owned: false });
    await expect(ensureNodeDesktopControl(ctx, 'other-owner', 'node-1')).rejects.toMatchObject({ statusCode: 404 });
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects with 409 when node update is in progress', async () => {
    const { ctx, request } = makeContext({ updating: true });
    await expect(ensureNodeDesktopControl(ctx, 'owner-1', 'node-1')).rejects.toMatchObject({ statusCode: 409 });
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects with 503 when node is offline', async () => {
    const { ctx, request } = makeContext({ online: false });
    await expect(ensureNodeDesktopControl(ctx, 'owner-1', 'node-1')).rejects.toMatchObject({ statusCode: 503 });
    expect(request).not.toHaveBeenCalled();
  });

  it('maps RPC timeout errors to 504', async () => {
    const { ctx } = makeContext({
      request: vi.fn(async () => {
        throw Object.assign(new Error('timeout'), { statusCode: 504 });
      }),
    });
    await expect(ensureNodeDesktopControl(ctx, 'owner-1', 'node-1')).rejects.toMatchObject({ statusCode: 504 });
  });
});
