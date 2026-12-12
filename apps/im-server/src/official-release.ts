import { parseReleaseManifest, type ReleaseManifest } from '@nano/product-contracts';

const DEFAULT_API_URL = 'https://api.github.com/repos/Mrchen116/nano-multiagent/releases/latest';
export const OFFICIAL_RELEASE_BASE = 'https://github.com/Mrchen116/nano-multiagent/releases/download/';
const RELEASE_TAG_PATTERN = /^v((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))$/;
const SHA256_DIGEST_PATTERN = /^sha256:([a-f0-9]{64})$/;
const COMMIT_SHA_PATTERN = /^[a-f0-9]{40}$/;
const COMMIT_LINK_PATTERN = /\/commit\/([a-f0-9]{40})\b/;

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_TTL_MS = 15 * 60 * 1_000;
const DEFAULT_MIN_BACKOFF_MS = 60 * 1_000;
const DEFAULT_MAX_BACKOFF_MS = 15 * 60 * 1_000;
const MAX_API_BYTES = 512 * 1024;
const MAX_ASSET_BYTES = 64 * 1024;

type ReleasePlatformKey = 'unix' | 'win32-x64' | 'desktop-darwin-arm64' | 'desktop-win32-x64';

interface GitHubReleaseAsset {
  name?: unknown;
  size?: unknown;
  digest?: unknown;
  browser_download_url?: unknown;
}

interface GitHubReleasePayload {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  target_commitish?: unknown;
  body?: unknown;
  assets?: unknown;
}

/** Configuration options for the non-blocking official GitHub Release manifest resolver. */
export interface OfficialReleaseRegistryOptions {
  /** Override GitHub Releases API endpoint (primarily for isolated tests). */
  apiUrl?: string;
  /** Override fetch implementation (primarily for isolated tests). */
  fetchImpl?: typeof fetch;
  /** Per-request network timeout in milliseconds. */
  timeoutMs?: number;
  /** Cache TTL in milliseconds after a successful refresh. */
  ttlMs?: number;
  /** Initial failure backoff duration in milliseconds. */
  minBackoffMs?: number;
  /** Maximum failure backoff duration in milliseconds. */
  maxBackoffMs?: number;
  /** Clock function returning epoch milliseconds. */
  now?: () => number;
}

function platformKey(platform?: string): ReleasePlatformKey | null {
  if (platform === undefined) return 'unix';
  if (platform === 'win32-x64' || platform === 'desktop-darwin-arm64' || platform === 'desktop-win32-x64') {
    return platform;
  }
  return null;
}

function extractDigestSha256(asset: GitHubReleaseAsset | undefined): string | null {
  if (!asset || typeof asset.digest !== 'string') return null;
  const match = SHA256_DIGEST_PATTERN.exec(asset.digest.trim());
  return match ? match[1]! : null;
}

function extractReleaseNotes(body: string): string | undefined {
  const match = /##\s*本版变化\s*\r?\n([\s\S]*?)(?:\r?\n##\s|$)/.exec(body);
  const section = match?.[1]?.trim();
  return section ? section.slice(0, 2000) : undefined;
}

function inferMacDistribution(body: string): 'developer-id-notarized' | 'unnotarized' {
  return body.includes('已通过 Apple 公证') ? 'developer-id-notarized' : 'unnotarized';
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`response exceeds ${maxBytes} bytes`);
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error(`response exceeds ${maxBytes} bytes`);
    return JSON.parse(text);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`response exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
}

/** Resolve and cache verified official GitHub Release manifests without blocking server startup. */
export class OfficialReleaseRegistry {
  private readonly apiUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly ttlMs: number;
  private readonly minBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => number;
  private readonly shutdown = new AbortController();

  private cache = new Map<ReleasePlatformKey, ReleaseManifest>();
  private fetchedAt = 0;
  private nextAttemptAt = 0;
  private consecutiveFailures = 0;
  private initialSettled = false;
  private initialPromise: Promise<void> | null = null;
  private inFlight: Promise<void> | null = null;
  private closed = false;

  constructor(options: OfficialReleaseRegistryOptions = {}) {
    this.apiUrl = options.apiUrl ?? DEFAULT_API_URL;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.minBackoffMs = options.minBackoffMs ?? DEFAULT_MIN_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /** Start a non-blocking initial refresh when the server boots. */
  warmUp(): void {
    if (this.closed || this.initialPromise) return;
    const promise = this.refresh().finally(() => {
      this.initialSettled = true;
    });
    this.initialPromise = promise;
    void promise.catch(() => {});
  }

  /** Wait up to `timeoutMs` for the first warm-up attempt to settle so cold-start pages render real links. */
  async waitInitial(timeoutMs = 1_500): Promise<void> {
    if (this.closed || this.initialSettled) return;
    if (!this.initialPromise) this.warmUp();
    const pending = this.initialPromise;
    if (!pending) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        pending,
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Read the cached verified manifest for a platform, triggering a background refresh when stale. */
  get(platform?: string): ReleaseManifest | null {
    const key = platformKey(platform);
    if (!key) return null;
    if (!this.closed && !this.inFlight) {
      const current = this.now();
      const stale = this.fetchedAt === 0 || current - this.fetchedAt >= this.ttlMs;
      if (stale && current >= this.nextAttemptAt) {
        void this.refresh().catch(() => {});
      }
    }
    return this.cache.get(key) ?? null;
  }

  /** Abort in-flight requests and prevent further background refreshes on server shutdown. */
  close(): void {
    this.closed = true;
    this.initialSettled = true;
    this.shutdown.abort();
  }

  private async fetchJson(url: string, maxBytes: number): Promise<unknown> {
    const controller = new AbortController();
    const onShutdown = () => controller.abort();
    if (this.shutdown.signal.aborted) {
      controller.abort();
    } else {
      this.shutdown.signal.addEventListener('abort', onShutdown, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json, application/json',
          'User-Agent': 'crewden-im-server',
        },
        signal: controller.signal,
      });
      return await readBoundedJson(response, maxBytes);
    } finally {
      clearTimeout(timer);
      this.shutdown.signal.removeEventListener('abort', onShutdown);
    }
  }

  private async refresh(): Promise<void> {
    if (this.closed) return;
    if (this.inFlight) return this.inFlight;
    const run = this.performRefresh()
      .then(() => {
        this.consecutiveFailures = 0;
        this.fetchedAt = this.now();
        this.nextAttemptAt = this.fetchedAt + this.ttlMs;
      })
      .catch(() => {
        this.consecutiveFailures += 1;
        const backoff = Math.min(
          this.maxBackoffMs,
          this.minBackoffMs * 2 ** Math.max(0, this.consecutiveFailures - 1),
        );
        this.nextAttemptAt = this.now() + backoff;
      })
      .finally(() => {
        if (this.inFlight === run) this.inFlight = null;
      });
    this.inFlight = run;
    return run;
  }

  private async performRefresh(): Promise<void> {
    const raw = (await this.fetchJson(this.apiUrl, MAX_API_BYTES)) as GitHubReleasePayload;
    if (!raw || typeof raw !== 'object' || raw.draft === true || raw.prerelease === true) {
      throw new Error('release is not a published stable release');
    }
    if (typeof raw.tag_name !== 'string') throw new Error('missing release tag');
    const tagMatch = RELEASE_TAG_PATTERN.exec(raw.tag_name.trim());
    if (!tagMatch) throw new Error('release tag is not semantic vX.Y.Z');
    const tag = raw.tag_name.trim();
    const version = tagMatch[1]!;
    const base = `${OFFICIAL_RELEASE_BASE}${tag}/`;
    const body = typeof raw.body === 'string' ? raw.body : '';
    const releaseNotes = extractReleaseNotes(body);
    const macMode = inferMacDistribution(body);
    const assetsList = Array.isArray(raw.assets) ? (raw.assets as GitHubReleaseAsset[]) : [];
    const byName = new Map<string, GitHubReleaseAsset>();
    for (const asset of assetsList) {
      if (asset && typeof asset.name === 'string') byName.set(asset.name, asset);
    }

    const next = new Map<ReleasePlatformKey, ReleaseManifest>();
    const manifestAssets: Array<{ key: ReleasePlatformKey; assetName: string }> = [
      { key: 'unix', assetName: 'manifest.json' },
      { key: 'win32-x64', assetName: 'manifest.win32-x64.json' },
      { key: 'desktop-darwin-arm64', assetName: 'manifest.desktop-darwin-arm64.json' },
      { key: 'desktop-win32-x64', assetName: 'manifest.desktop-win32-x64.json' },
    ];

    // 1. Prefer verified manifest*.json assets directly uploaded on the Release.
    await Promise.all(
      manifestAssets.map(async ({ key, assetName }) => {
        const asset = byName.get(assetName);
        if (!asset || typeof asset.browser_download_url !== 'string') return;
        try {
          const parsed = parseReleaseManifest(await this.fetchJson(asset.browser_download_url, MAX_ASSET_BYTES));
          if (!parsed) return;
          const expectedPlatform = key === 'unix' ? undefined : key;
          if (parsed.platform === expectedPlatform && parsed.version === version) {
            next.set(key, parsed);
          }
        } catch {
          /* Fall through to descriptor synthesis below. */
        }
      }),
    );

    // 2. Synthesize verified manifests for releases that ship descriptors + installers without manifest*.json.
    let discoveredCommit: string | null = null;
    for (const value of next.values()) {
      if (value.source_commit && COMMIT_SHA_PATTERN.test(value.source_commit)) {
        discoveredCommit = value.source_commit;
        break;
      }
    }

    const splitSpecs: Array<{
      key: Exclude<ReleasePlatformKey, 'unix'>;
      descriptor: string;
      installer: string;
      desktop: boolean;
    }> = [
      { key: 'win32-x64', descriptor: 'windows-x64.json', installer: 'Crewden-Setup-x64.exe', desktop: false },
      { key: 'desktop-darwin-arm64', descriptor: 'desktop-darwin-arm64.json', installer: 'Crewden-Desktop-arm64.dmg', desktop: true },
      { key: 'desktop-win32-x64', descriptor: 'desktop-win32-x64.json', installer: 'Crewden-Desktop-Setup-x64.exe', desktop: true },
    ];

    await Promise.all(
      splitSpecs.map(async spec => {
        if (next.has(spec.key)) return;
        const descAsset = byName.get(spec.descriptor);
        const instAsset = byName.get(spec.installer);
        const descSha = extractDigestSha256(descAsset);
        const instSha = extractDigestSha256(instAsset);
        if (
          !descAsset ||
          !instAsset ||
          !descSha ||
          !instSha ||
          typeof descAsset.browser_download_url !== 'string' ||
          typeof descAsset.size !== 'number' ||
          typeof instAsset.size !== 'number'
        ) {
          return;
        }
        try {
          const descriptor = (await this.fetchJson(descAsset.browser_download_url, MAX_ASSET_BYTES)) as Record<string, unknown>;
          if (!descriptor || typeof descriptor !== 'object') return;
          if (typeof descriptor.source_commit === 'string' && COMMIT_SHA_PATTERN.test(descriptor.source_commit)) {
            discoveredCommit ??= descriptor.source_commit;
          }
          const candidate: Record<string, unknown> = {
            version,
            source_commit: descriptor.source_commit,
            package: spec.descriptor,
            platform: spec.key,
            sha256: descSha,
            size: descAsset.size,
            node_major: 24,
            pnpm_version: '11.7.0',
            updater_protocol: descriptor.updater_protocol,
            data_epoch: descriptor.data_epoch,
            download_url: base + spec.descriptor,
            installer: {
              download_url: base + spec.installer,
              size: instAsset.size,
              sha256: instSha,
            },
            ...(spec.desktop ? { shell_protocol: descriptor.shell_protocol } : {}),
            ...(spec.key === 'desktop-darwin-arm64' ? { macos_distribution: macMode } : {}),
            ...(spec.desktop && releaseNotes ? { release_notes: releaseNotes } : {}),
          };
          const verified = parseReleaseManifest(candidate);
          if (verified && verified.platform === spec.key) {
            next.set(spec.key, verified);
          }
        } catch {
          /* Skip malformed or unreachable descriptor without failing other platforms. */
        }
      }),
    );

    if (!next.has('unix')) {
      const unixAsset = byName.get('nano-node.tgz');
      const unixSha = extractDigestSha256(unixAsset);
      const targetCommit =
        discoveredCommit ??
        (typeof raw.target_commitish === 'string' && COMMIT_SHA_PATTERN.test(raw.target_commitish)
          ? raw.target_commitish
          : null) ??
        COMMIT_LINK_PATTERN.exec(body)?.[1] ??
        null;
      if (unixSha && targetCommit) {
        const verified = parseReleaseManifest({
          version,
          source_commit: targetCommit,
          package: 'nano-node.tgz',
          sha256: unixSha,
          node_major: 24,
          pnpm_version: '11.7.0',
          updater_protocol: 1,
          data_epoch: 1,
          download_url: base + 'nano-node.tgz',
        });
        if (verified && verified.platform === undefined) {
          next.set('unix', verified);
        }
      }
    }

    if (next.size === 0) {
      throw new Error('release contains no valid install manifests');
    }
    this.cache = next;
  }
}
