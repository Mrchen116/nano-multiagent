import {mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {expect, it} from 'vitest';
import {compareWindowBridgeSources} from '../../../scripts/contract-inventory/window-bridge.js';
import {discoverNative} from '../../../scripts/contract-inventory/native.js';
import {discoverTypeScript} from '../../../scripts/contract-inventory/typescript.js';

it('reports a window handoff with a missing or unknown endpoint in the actual senders and receivers', () => {
  const root = mkdtempSync(join(tmpdir(),'nano-window-contract-'));
  const ui='src/IM/frontend/src/';
  const viewer='packages/dsh-trajectory-viewer/src/';
  const wk='src/IM/ios/NanoIM/Features/Chat/';
  const main=ui+'ios-interactive/main.tsx';
  const ts = ['apps/im-server/src/html-preview-bridge.ts',viewer+'boot.jsx',viewer+'transport.ts',main,...[
    'app/shell/app-shell.tsx','features/auth/auth-session.ts','desktop/use-desktop-updater.ts','desktop/desktop-local-computer-card.tsx',
    'desktop/desktop-server-switch-modal.tsx','features/chat/attachments/html-preview-bridge.ts','features/chat/components/message-pane.tsx','ios-interactive/attachment-image.tsx','ios-interactive/resources.ts',
    'features/chat/interactive/open-intelligent-ui/components/html-view.tsx','features/settings/agents/agent-trajectory.tsx','features/settings/agents/trajectory-frame-port.ts',
  ].map(f=>ui+f)];
  const native = ['apps/desktop/src/tray.rs',wk+'InteractiveRuntime.swift',wk+'InteractiveWebView.swift'];
  try {
    symlinkSync(resolve('node_modules'),join(root,'node_modules'),'junction');
    for (const file of [...native,...ts]) {
      mkdirSync(dirname(join(root,file)),{recursive:true});
      writeFileSync(join(root,file),readFileSync(file));
    }
    const baseline = [...discoverNative(root,native),...discoverTypeScript(root,ts)];
    expect(compareWindowBridgeSources(baseline)).toEqual([]);
    writeFileSync(join(root,main),readFileSync(main,'utf8').replace("nativeRequest({type: 'height', height})","nativeRequest({type: 'height-renamed', height})"));
    const changed = [...baseline.filter(row => row.file !== main), ...discoverTypeScript(root,[main])];
    expect(compareWindowBridgeSources(changed)).toEqual(expect.arrayContaining([expect.stringContaining('missing consumer wk height'),expect.stringContaining('unknown wk height-renamed')]));
  } finally { rmSync(root,{recursive:true,force:true}); }
},120_000);
