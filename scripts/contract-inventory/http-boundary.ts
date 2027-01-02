import type { SourceFinding } from './source.js';

// These modules own a network transport. Application features call them through their domain API.
const transportModules = new Set([
  'packages/product-contracts/src/im-http-wire.ts',
  'src/IM/frontend/src/features/auth/auth-fetch.ts', // Desktop requests also carry the browser session.
  'src/IM/frontend/src/desktop/desktop-api.ts',
  'apps/node/src/update-worker.ts', // Desktop loopback reload after a verified update.
  'src/IM/frontend/src/features/chat/attachments/attachment-preview-modal.tsx', // External preview URLs.
  'packages/dsh-integration/src/web.ts',
  'apps/im-server/src/gmail-authorization.ts', // Legacy Google OAuth exchange during mixed-version upgrades.
  'apps/node/src/gmail-authorization.ts', // Node-owned PKCE exchange and profile lookup.
  'apps/im-server/src/audio-transcriptions.ts', // OpenAI file transcription for IM voice drafts.
  'apps/im-server/src/mailer.ts', // Resend transactional email HTTP API.
  'apps/im-server/src/oauth.ts', // GitHub OAuth profile and verified email lookup.
  'apps/im-server/src/official-release.ts', // Official GitHub Releases fallback metadata sync.
  'packages/personal-assistant/src/gmail-event-source.ts',
  'packages/channels/src/wechat/ilink.ts',
  'packages/channels/src/wechat/inbound.ts',
  'packages/channels/src/wechat/outbound.ts',
  'apps/im-server/src/open-intelligent-resources/street-route.ts',
  'apps/im-server/src/open-intelligent-resources/image-search.ts',
  'apps/im-server/src/open-intelligent-resources/wiki.ts',
]);

/** Locate direct IM fetches and unowned network access in the shipped TypeScript code. */
export function findFetchBypasses(findings: readonly SourceFinding[]): SourceFinding[] {
  return findings.filter(row => {
    if (row.boundary !== 'raw-fetch') return false;
    if (row.operation.startsWith('/im/')) return true;
    const shipped = /^(?:apps\/[^/]+\/src|packages\/[^/]+\/src|src\/IM\/frontend\/src|src\/IM\/ios\/Runtime)\//.test(row.file);
    return shipped && !transportModules.has(row.file);
  });
}
