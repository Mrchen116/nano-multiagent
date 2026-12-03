import type { ReleaseManifest } from '@nano/product-contracts/node-update';

export function desktopManifest(version: string): ReleaseManifest {
  const origin = 'https://releases.example.test/';
  return {
    platform:'desktop-darwin-arm64', package:'desktop-darwin-arm64.json', version,
    sha256:'a'.repeat(64), download_url:origin + 'desktop-darwin-arm64.json', size:1024,
    pnpm_version:'11.7.0', node_major:24, shell_protocol:1,
    installer:{download_url:origin + 'Crewden-Desktop-arm64.dmg',sha256:'b'.repeat(64),size:2048},
  };
}
