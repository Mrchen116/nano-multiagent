import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';

/** Resolve Windows inbox bsdtar so Git Bash GNU tar never misparses drive letters. */
export function resolveTarBin(
  platform = process.platform,
  fileExists = existsSync,
  systemRoot = process.env.SystemRoot || 'C:\\Windows',
) {
  if (platform === 'win32') {
    const normalizedRoot = systemRoot.replace(/[\\/]+$/, '');
    const systemTar = `${normalizedRoot}\\System32\\tar.exe`;
    if (fileExists(systemTar)) return systemTar;
    const fallbackTar = 'C:\\Windows\\System32\\tar.exe';
    if (systemTar.toLowerCase() !== fallbackTar.toLowerCase() && fileExists(fallbackTar)) {
      return fallbackTar;
    }
  }
  return 'tar';
}

const repository = 'ghcr.io/mrchen116/crewden-im';
const source = 'https://github.com/Mrchen116/nano-multiagent';

function inspect(flag, reference) {
  return execFileSync('skopeo', ['inspect', '--no-creds', flag, 'docker://' + reference]);
}

/** Resolve the public tag once and verify each Linux child by digest. */
export function verifyImage(version, revision, read = inspect) {
  const index = read('--raw', repository + ':' + version);
  const { manifests } = JSON.parse(index);
  for (const arch of ['amd64', 'arm64']) {
    const children = manifests?.filter(({platform}) => platform?.os === 'linux' && platform.architecture === arch);
    if (children?.length !== 1) throw new Error(`Expected one linux/${arch} manifest`);
    const config = JSON.parse(read('--config', repository + '@' + children[0].digest));
    const labels = config.config.Labels;
    if (config.os !== 'linux' || config.architecture !== arch ||
        labels?.['org.opencontainers.image.version'] !== version ||
        labels['org.opencontainers.image.revision'] !== revision ||
        labels['org.opencontainers.image.source'] !== source) {
      throw new Error(`IM image linux/${arch} does not match ${source} ${version} ${revision}`);
    }
  }
  return repository + '@sha256:' + createHash('sha256').update(index).digest('hex');
}

/** Pin the release default while preserving the self-hosted override. */
export function releaseCompose(template, image) {
  const required = '${CREWDEN_IM_IMAGE:?Set CREWDEN_IM_IMAGE to the matching IM image}';
  if (!/^ghcr\.io\/mrchen116\/crewden-im@sha256:[a-f0-9]{64}$/.test(image) || !template.includes(required))
    throw new Error('Expected a verified IM digest and the matching Compose template');
  return template.replace(required, '${CREWDEN_IM_IMAGE:-' + image + '}');
}

/** Check the bytes consumed by the export command, independently of the outer manifest. */
export function verifyDesktopImage(archive, version, revision, image, tarBin = resolveTarBin()) {
  const meta = JSON.parse(execFileSync(tarBin, ['-xOf', archive, '.nano-release.json']));
  if (meta.version !== version || meta.source_commit !== revision || meta.im_image !== image)
    throw new Error(`Desktop archive does not match the release and IM image: ${archive}`);
}
