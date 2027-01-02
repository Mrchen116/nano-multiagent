import type { SourceFinding } from './source.js';

// Opening a new transport requires enrolling its peer/operation check in the inventory.
// Wrappers using an established transport inherit its operation checks.
const owners = {
  websocket: [
    'apps/desktop/src/host_server/im_websocket.rs', 'apps/desktop/src/network_proxy/ws_tunnel.rs', 'apps/desktop/src/notifications.rs',
    'apps/im-server/src/gateway.ts', 'apps/im-server/src/trajectory.ts',
    'apps/node/src/worker-catalog-service.ts',
    'apps/node/src/node-command-handlers.ts',
    'apps/node/src/relay-session.ts',
    'apps/node/src/relay-inbound.ts',
    'apps/node/src/runtime-hosts.ts',
    'apps/node/src/runtime-recovery.ts',
    'apps/node/src/agent-lifecycle-host.ts',
    'apps/node/src/trajectory.ts', 'packages/channels/src/index.ts',
    'packages/personal-assistant/src/external-task-cards.ts', 'packages/personal-assistant/src/single-thread.ts',
    'src/IM/frontend/src/desktop/desktop-history-reader.ts',
    'src/IM/frontend/src/desktop/desktop-sidebar-stream.ts',
    'src/IM/frontend/src/desktop/desktop-terminal-stream.ts',
    'src/IM/frontend/src/desktop/desktop-work-stream.ts',
    'src/IM/frontend/src/features/settings/agents/agent-trajectory.tsx',
    'src/IM/frontend/src/realtime/user-stream/index.ts', 'src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts',
    'src/IM/ios/NanoIM/Client/UserStream.swift',
  ],
  ipc: [
    // Per-slot PR package transfer checked by test_mini_candidate.py.
    'scripts/mini_ios/candidate.py', 'scripts/mini_ios/worker.py',
    'scripts/mini_ios/source_cache.py', // Per-job archive transfer checked by test_mini_source_cache.py.
    'scripts/mini_ios/release_worker.py', // Local release ticket verified by test_mini_release.py.
    'apps/node/src/local-bridge.ts', 'apps/node/src/logical-clock.ts', 'scripts/proactivity_evidence.py',
    'packages/dsh-integration/src/evaluation.ts', 'packages/dsh-integration/src/evaluation/control.ts',
    'packages/dsh-integration/src/evaluation/dolphinbench.ts', 'packages/dsh-integration/src/evaluation/halo.ts',
    'packages/dsh-integration/src/local-workers/report-bridge.ts',
    'packages/cli-runtime/src/drivers/report-bridge.ts',
    'packages/cli-runtime/src/mcp/host-gateway.ts',
    'packages/cli-runtime/src/mcp/host-mcp-stdio.ts',
  ],
  'native-http': [
    'apps/desktop/src/generated_desktop_http.rs', 'apps/desktop/src/host_server/im_proxy.rs',
    'apps/desktop/src/updater/download.rs', 'apps/desktop/src/updater/installer_download.rs',
    'src/IM/ios/NanoIM/Client/Session.swift', 'src/IM/ios/NanoIM/Client/Transport.swift',
  ],
  'host-bridge': [
    // Private telemetry worker pair; real worker lifecycle/consent/ingest covered by usage-http.test.ts.
    'apps/im-server/src/usage.ts', 'apps/im-server/src/usage-worker.ts',
    'apps/desktop/src/host_server/boot_context.rs', 'apps/desktop/src/image_viewer_window.rs', 'apps/desktop/src/tray.rs', 'apps/desktop/src/sidebar_browser/macos.rs', 'apps/im-server/src/server.ts',
    'evals/ui/native.js', 'packages/dsh-trajectory-viewer/src/boot.jsx', 'packages/dsh-trajectory-viewer/src/transport.ts',
    // The viewer boot probe binds a test port and exercises the browser module loader.
    'packages/dsh-trajectory-viewer/src/static-modules.js', 'packages/dsh-trajectory-viewer/probes/viewer-boot.probe.ts',
    'packages/product-contracts/src/window-bridge.ts', 'src/IM/frontend/src/desktop/desktop-context.ts',
    'src/IM/frontend/src/desktop/desktop-sidebar-stream.ts', 'src/IM/frontend/src/desktop/desktop-terminal-stream.ts',
    'src/IM/frontend/src/features/auth/auth-session.ts', 'src/IM/frontend/src/features/auth/page-bootstrap.ts',
    'src/IM/frontend/src/features/home/public-download-section.tsx',
    'src/IM/frontend/src/features/home/showcase-videos.tsx',
    'src/IM/frontend/src/features/chat/attachments/html-preview-bridge.ts',
    'src/IM/frontend/src/features/chat/image-viewer/image-viewer-handoff.ts',
    'src/IM/frontend/src/features/chat/image-viewer/standalone-image-viewer-page.tsx',
    'src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/components/html-view.tsx',
    'src/IM/frontend/src/features/settings/agents/agent-trajectory.tsx',
    'src/IM/frontend/src/features/settings/agents/trajectory-frame-port.ts',
    'src/IM/frontend/src/realtime/user-stream/tab-coordinator.ts',
    'src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts',
    'src/IM/frontend/src/ios-interactive/bridge.ts',
    'src/IM/ios/NanoIM/Features/Chat/InteractiveCardPresentation.swift',
    'src/IM/ios/NanoIM/Features/Chat/InteractiveWebView.swift',
  ],
  'line-stream': [
    'packages/dsh-integration/src/rpc.ts',
    'packages/cli-runtime/src/mcp/host-mcp-stdio.ts',
  ],
} satisfies Record<string,string[]>;

export function unknownTransports(findings: readonly SourceFinding[]) {
  return findings.filter(row => !row.file.startsWith('packages/personal-assistant/assets/skills/') && Object.hasOwn(owners, row.boundary) &&
    !owners[row.boundary as keyof typeof owners].includes(row.file));
}
