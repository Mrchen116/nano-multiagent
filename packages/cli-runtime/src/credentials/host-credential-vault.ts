import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { load as parseYaml } from 'js-yaml';
import {
  credentialDeliveryModeSchema,
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
  type CredentialDeliveryMode,
  type CredentialMountSpec,
  type CredentialTargetBinding,
} from '@nano/product-contracts';
import { SecretRedactionCore } from './redaction-core.js';
import { assertCliInvocationMatchesBinding, assertTargetBindingAndMountSpec, formatTargetDisplay } from './target-binding.js';
import { cliEnvironmentKey, mergeCliEnvironment } from '../drivers/cli-environment.js';
import { spawnWindowsSafe } from '../drivers/cli-process.js';
import { terminateRuntimeTree } from '../drivers/process-tree.js';
import { resolveWorkerExecutable } from '../drivers/worker-executable.js';
import {
  protectWindowsPrivateDirectory,
  protectWindowsPrivateDirectorySync,
  protectWindowsPrivateFileSync,
} from '../windows-acl.js';

const MAX_CLI_FIELD_LENGTH = 8192;
const DEFAULT_CLI_TIMEOUT_MS = 30_000;
const MAX_CLI_TIMEOUT_MS = 120_000;
const MAX_STREAM_BYTES = 64 * 1024;
const MAX_RECENT_ATTEMPTS = 8;

export interface HostCredentialSlotSummary {
  consumer_id: string;
  credential_slot: string;
  delivery_mode: CredentialDeliveryMode;
  target_display: string;
  configured: boolean;
  updated_at: string;
}

export interface HostResolvedCredentialSlot {
  agentId: string;
  consumerId: string;
  slotId: string;
  deliveryMode: CredentialDeliveryMode;
  targetDisplay: string;
  targetBinding: CredentialTargetBinding;
  values: Readonly<Record<string, string>>;
  updatedAt: string;
}

export interface HostSubmitAndVerifyInput {
  agent_id: string;
  consumer_id: string;
  credential_slot: string;
  delivery_mode: CredentialDeliveryMode;
  target_display?: string;
  target_binding: CredentialTargetBinding;
  mount_spec?: CredentialMountSpec;
  request_id: string;
  submit_attempt_id: string;
  card_seq: number;
  attempt_seq: number;
  values: Readonly<Record<string, string>>;
}

export interface HostSubmitAndVerifyResult {
  status: 'verified' | 'failed' | 'superseded';
  error_code?: string;
  message?: string;
  mounted_tools?: string[];
}

export interface HostAttemptStatusInput {
  agent_id: string;
  consumer_id: string;
  credential_slot: string;
  submit_attempt_id: string;
  card_seq: number;
  attempt_seq: number;
}

export interface HostAttemptStatusResult {
  status: 'in_progress' | 'verified' | 'failed' | 'superseded' | 'unknown';
  error_code?: string;
  message?: string;
  mounted_tools?: string[];
}

export interface HostControlledCliInput {
  agentId: string;
  consumerId: string;
  slotId: string;
  command: string;
  args: readonly string[];
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface HostControlledCliResult {
  exit_code: number | null;
  signal: string | null;
  timed_out: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

interface EncryptedEnvelope {
  version: 1;
  iv: string;
  tag: string;
  ciphertext: string;
}

interface SlotSecretMap {
  [compositeKey: string]: Record<string, string>;
}

interface SlotWatermark {
  clear_seq: number;
  cleared_through_card_seq: number;
  card_seq: number;
  attempt_seq: number;
  request_id: string | null;
}

interface SlotAttemptReceipt {
  attempt_id: string;
  request_id: string;
  card_seq: number;
  attempt_seq: number;
  committed_at_ms: number;
}

export interface HostCredentialVaultOptions {
  /** Node state directory (credentials live strictly under `<nodeStateDir>/credentials/`). */
  nodeStateDir: string;
  /** Shared exact-value secret redaction registry. */
  redaction?: SecretRedactionCore;
  /** Optional MCP probe/mount hooks called during `submitAndVerify` for `mcp_http`/`mcp_stdio`. */
  onVerifyMcpMount?: (params: {
    agentId: string;
    consumerId: string;
    slotId: string;
    targetBinding: CredentialTargetBinding;
    mountSpec: Extract<CredentialMountSpec, { kind: 'mcp_http' | 'mcp_stdio' }>;
    targetDisplay: string;
    values: Readonly<Record<string, string>>;
  }) => Promise<{ ok: true; toolNames: string[] } | { ok: false; message: string }>;
  onMountMcpAfterCommit?: (params: {
    agentId: string;
    consumerId: string;
    slotId: string;
    targetBinding: CredentialTargetBinding;
    mountSpec: Extract<CredentialMountSpec, { kind: 'mcp_http' | 'mcp_stdio' }>;
    targetDisplay: string;
  }) => Promise<string[]>;
  onUnmountMcpForSlot?: (agentId: string, consumerId: string, slotId: string) => Promise<void>;
  /** Optional legacy DSH home root (`<dirname(config.yaml)>/.dsh-runtime/<node_id>`) for automatic idempotent import. */
  legacyDshHomes?: () => readonly string[];
}

function compareCardAttempt(aCard: number, aAttempt: number, bCard: number, bAttempt: number): number {
  if (aCard !== bCard) return aCard - bCard;
  return aAttempt - bAttempt;
}

function agentFileHash(agentId: string): string {
  return createHash('sha256').update(agentId).digest('hex');
}

function slotCompositeKey(consumerId: string, slotId: string): string {
  return `${consumerId}\0${slotId}`;
}

function validateCliDeclarativeValues(
  values: Readonly<Record<string, string>>,
  mountSpec?: CredentialMountSpec,
): void {
  const entries = Object.entries(values);
  if (entries.length === 0) {
    throw new Error('At least one credential field value is required.');
  }
  const patterns = mountSpec?.kind === 'cli' ? mountSpec.validation_patterns ?? {} : {};
  for (const [key, val] of entries) {
    if (typeof val !== 'string' || !val.trim()) {
      throw new Error(`Credential field "${key}" must not be empty.`);
    }
    if (val.length > MAX_CLI_FIELD_LENGTH) {
      throw new Error(`Credential field "${key}" exceeds maximum allowed length (${MAX_CLI_FIELD_LENGTH}).`);
    }
    if (val.includes('\0')) {
      throw new Error(`Credential field "${key}" contains illegal NUL bytes.`);
    }
    const pattern = patterns[key];
    if (pattern) {
      let regex: RegExp;
      try {
        regex = new RegExp(pattern);
      } catch {
        throw new Error(`Invalid validation pattern configured for field "${key}".`);
      }
      if (!regex.test(val)) {
        throw new Error(`Credential field "${key}" does not match the expected format.`);
      }
    }
  }
}

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    protectWindowsPrivateDirectorySync(dir);
  } else {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Best-effort on exotic filesystems.
    }
  }
}

function writePrivateAtomic(path: string, data: Buffer | string): void {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    if (process.platform === 'win32') {
      // Create empty file exclusively and lock its NTFS DACL before writing secret bytes.
      const created = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      closeSync(created);
      protectWindowsPrivateFileSync(tmp);
      const fd = openSync(tmp, 'r+');
      try {
        writeFileSync(fd, data);
      } finally {
        closeSync(fd);
      }
    } else {
      writeFileSync(tmp, data, { mode: 0o600 });
      try {
        chmodSync(tmp, 0o600);
      } catch {
        // Ignore chmod failure on restricted mounts.
      }
    }
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, path);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (process.platform !== 'win32' || attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) {
          throw error;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * 2 ** attempt);
      }
    }
    if (process.platform !== 'win32') {
      try {
        chmodSync(path, 0o600);
      } catch {
        // Ignore.
      }
    }
  } finally {
    try { rmSync(tmp, { force: true }); } catch { /* Best-effort secret temp cleanup. */ }
  }
}

function buildTempCredentialParentDir(): string {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, 'NanoAssistant', 'cred-tmp');
  }
  return tmpdir();
}

function serializeCredentialFilePayload(values: Readonly<Record<string, string>>): string {
  const entries = Object.entries(values);
  if (entries.length === 1) return entries[0]![1];
  return JSON.stringify(values);
}

/**
 * Node-authoritative encrypted credential vault stored strictly outside `<agentHome>`
 * under `<nodeStateDir>/credentials/` (`0o700` dir; `vault.key`, `<sha256(agentId)>.enc.json`,
 * and `grants.sqlite3` all `0o600`).
 *
 * Automatically and idempotently imports legacy DSH `<partitionHome>/.credentials.yaml`
 * `nano-cred` v2 grant slots on startup/first access without ever modifying or deleting
 * the original DSH files.
 */
export class HostCredentialVault {
  readonly credentialsDir: string;
  readonly redaction: SecretRedactionCore;
  readonly activeTempDirs = new Set<string>();
  private readonly keyPath: string;
  private readonly dbPath: string;
  private readonly masterKey: Buffer;
  private readonly db: DatabaseSync;
  private readonly options: HostCredentialVaultOptions;
  private migrated = false;

  constructor(options: HostCredentialVaultOptions) {
    this.options = options;
    this.redaction = options.redaction ?? new SecretRedactionCore();
    this.credentialsDir = resolve(options.nodeStateDir, 'credentials');
    ensurePrivateDir(this.credentialsDir);
    this.keyPath = join(this.credentialsDir, 'vault.key');
    this.dbPath = join(this.credentialsDir, 'grants.sqlite3');
    this.masterKey = this.loadOrCreateMasterKey();
    this.db = new DatabaseSync(this.dbPath);
    if (process.platform !== 'win32') {
      try {
        chmodSync(this.dbPath, 0o600);
      } catch {
        // Ignore.
      }
    }
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS grants (
        agent_id TEXT NOT NULL,
        consumer_id TEXT NOT NULL,
        slot_id TEXT NOT NULL,
        delivery_mode TEXT NOT NULL,
        target_display TEXT NOT NULL,
        target_binding_json TEXT NOT NULL,
        cleared INTEGER NOT NULL DEFAULT 0,
        watermark_json TEXT NOT NULL,
        last_attempt_id TEXT,
        recent_attempts_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, consumer_id, slot_id)
      );
      CREATE TABLE IF NOT EXISTS attempts (
        submit_attempt_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        consumer_id TEXT NOT NULL,
        slot_id TEXT NOT NULL,
        card_seq INTEGER NOT NULL,
        attempt_seq INTEGER NOT NULL,
        state TEXT NOT NULL,
        error_code TEXT,
        message TEXT,
        mounted_tools_json TEXT,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS legacy_imports (
        source_path TEXT PRIMARY KEY,
        imported_at TEXT NOT NULL,
        imported_count INTEGER NOT NULL
      );
    `);
  }

  private loadOrCreateMasterKey(): Buffer {
    if (existsSync(this.keyPath)) {
      const raw = readFileSync(this.keyPath);
      if (raw.length === 32) return raw;
      const hex = raw.toString('utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
      throw new Error(`Invalid vault.key length at ${this.keyPath}`);
    }
    const key = randomBytes(32);
    writePrivateAtomic(this.keyPath, key);
    return key;
  }

  private encFilePath(agentId: string): string {
    return join(this.credentialsDir, `${agentFileHash(agentId)}.enc.json`);
  }

  private readAgentSecrets(agentId: string): SlotSecretMap {
    const filePath = this.encFilePath(agentId);
    if (!existsSync(filePath)) return {};
    const envelope = JSON.parse(readFileSync(filePath, 'utf8')) as EncryptedEnvelope;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.masterKey,
      Buffer.from(envelope.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(plain) as SlotSecretMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  }

  private writeAgentSecrets(agentId: string, secrets: SlotSecretMap): void {
    const filePath = this.encFilePath(agentId);
    if (Object.keys(secrets).length === 0) {
      if (existsSync(filePath)) rmSync(filePath, { force: true });
      return;
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(secrets), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const envelope: EncryptedEnvelope = {
      version: 1,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
    writePrivateAtomic(filePath, JSON.stringify(envelope) + '\n');
  }

  /**
   * Idempotently import legacy DSH `.credentials.yaml` `nano-cred` v2 grant slots across
   * ordinary and PA partition homes without modifying or deleting the original files.
   *
   * Args:
   *   extraHomes: Optional additional DSH partition directories to scan.
   * Returns:
   *   Total count of newly imported slots.
   */
  importLegacyDshCredentials(extraHomes: readonly string[] = []): number {
    const homes = new Set<string>([
      ...(this.options.legacyDshHomes?.() ?? []),
      ...extraHomes,
    ]);
    const yamlPaths = new Set<string>();
    for (const root of homes) {
      if (!root || !existsSync(root)) continue;
      const direct = join(root, '.credentials.yaml');
      if (existsSync(direct)) yamlPaths.add(direct);
      const paRoot = join(root, 'pa');
      if (existsSync(paRoot)) {
        try {
          for (const entry of readdirSync(paRoot, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const candidate = join(paRoot, entry.name, '.credentials.yaml');
            if (existsSync(candidate)) yamlPaths.add(candidate);
          }
        } catch {
          // Ignore unreadable PA subdirs.
        }
      }
    }

    let importedTotal = 0;
    const checkImported = this.db.prepare('SELECT source_path FROM legacy_imports WHERE source_path = ?');
    const markImported = this.db.prepare(
      'INSERT OR REPLACE INTO legacy_imports (source_path, imported_at, imported_count) VALUES (?, ?, ?)',
    );
    const hasGrant = this.db.prepare(
      'SELECT 1 FROM grants WHERE agent_id = ? AND consumer_id = ? AND slot_id = ?',
    );

    for (const filePath of yamlPaths) {
      if (checkImported.get(filePath)) continue;
      let importedCount = 0;
      try {
        const rawText = readFileSync(filePath, 'utf8');
        const parsed = parseYaml(rawText) as { records?: Record<string, unknown> } | null;
        const records = parsed && typeof parsed === 'object' && parsed.records && typeof parsed.records === 'object'
          ? parsed.records
          : {};
        for (const [key, record] of Object.entries(records)) {
          if (!key.startsWith('nano-cred/')) continue;
          if (!record || typeof record !== 'object') continue;
          const rec = record as { kind?: unknown; payload?: Record<string, unknown> };
          if (rec.kind !== 'grant' || !rec.payload || typeof rec.payload !== 'object') continue;
          const p = rec.payload;
          if (
            p.version !== 2 ||
            typeof p.agent_id !== 'string' ||
            typeof p.consumer_id !== 'string' ||
            typeof p.slot_id !== 'string' ||
            typeof p.cleared !== 'boolean'
          ) {
            continue;
          }
          const delivery = credentialDeliveryModeSchema.safeParse(p.delivery_mode);
          const binding = credentialTargetBindingSchema.safeParse(p.target_binding);
          if (!delivery.success || !binding.success) continue;
          if (hasGrant.get(p.agent_id, p.consumer_id, p.slot_id)) continue;

          const valuesObj: Record<string, string> | null =
            p.values && typeof p.values === 'object' && !Array.isArray(p.values)
              ? Object.fromEntries(
                  Object.entries(p.values as Record<string, unknown>).filter(
                    (entry): entry is [string, string] => typeof entry[1] === 'string',
                  ),
                )
              : null;

          const watermark: SlotWatermark = (p.watermark && typeof p.watermark === 'object'
            ? p.watermark
            : { clear_seq: 0, cleared_through_card_seq: 0, card_seq: 0, attempt_seq: 0, request_id: null }) as SlotWatermark;

          this.upsertGrantRow({
            agentId: p.agent_id,
            consumerId: p.consumer_id,
            slotId: p.slot_id,
            deliveryMode: delivery.data,
            targetDisplay: typeof p.target_display === 'string' && p.target_display ? p.target_display : formatTargetDisplay(binding.data),
            targetBinding: binding.data,
            cleared: p.cleared,
            watermark,
            lastAttemptId: typeof p.last_attempt_id === 'string' ? p.last_attempt_id : null,
            recentAttempts: Array.isArray(p.recent_attempts) ? (p.recent_attempts as SlotAttemptReceipt[]) : [],
            updatedAt: typeof p.updated_at === 'string' ? p.updated_at : new Date().toISOString(),
          });

          if (!p.cleared && valuesObj && Object.keys(valuesObj).length > 0) {
            const secrets = this.readAgentSecrets(p.agent_id);
            secrets[slotCompositeKey(p.consumer_id, p.slot_id)] = valuesObj;
            this.writeAgentSecrets(p.agent_id, secrets);
            this.redaction.registerValues(Object.values(valuesObj));
          }
          importedCount++;
        }
        markImported.run(filePath, new Date().toISOString(), importedCount);
        importedTotal += importedCount;
      } catch {
        // Skip unreadable or non-standard legacy files without failing node startup.
      }
    }
    this.migrated = true;
    return importedTotal;
  }

  private ensureMigrated(): void {
    if (!this.migrated) {
      this.importLegacyDshCredentials();
    }
  }

  private upsertGrantRow(row: {
    agentId: string;
    consumerId: string;
    slotId: string;
    deliveryMode: CredentialDeliveryMode;
    targetDisplay: string;
    targetBinding: CredentialTargetBinding;
    cleared: boolean;
    watermark: SlotWatermark;
    lastAttemptId: string | null;
    recentAttempts: SlotAttemptReceipt[];
    updatedAt: string;
  }): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO grants (
          agent_id, consumer_id, slot_id, delivery_mode, target_display, target_binding_json,
          cleared, watermark_json, last_attempt_id, recent_attempts_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        row.agentId,
        row.consumerId,
        row.slotId,
        row.deliveryMode,
        row.targetDisplay,
        JSON.stringify(row.targetBinding),
        row.cleared ? 1 : 0,
        JSON.stringify(row.watermark),
        row.lastAttemptId,
        JSON.stringify(row.recentAttempts.slice(-MAX_RECENT_ATTEMPTS)),
        row.updatedAt,
      );
  }

  /** List all non-secret slot metadata owned by an Agent (optionally filtered by consumer). */
  listSlots(agentId: string, consumerId?: string): HostCredentialSlotSummary[] {
    this.ensureMigrated();
    const stmt = consumerId
      ? this.db.prepare('SELECT * FROM grants WHERE agent_id = ? AND consumer_id = ? ORDER BY consumer_id, slot_id')
      : this.db.prepare('SELECT * FROM grants WHERE agent_id = ? ORDER BY consumer_id, slot_id');
    const rows = (consumerId ? stmt.all(agentId, consumerId) : stmt.all(agentId)) as Record<string, unknown>[];
    const secrets = this.readAgentSecrets(agentId);
    const out: HostCredentialSlotSummary[] = [];
    for (const row of rows) {
      const cId = String(row.consumer_id);
      const sId = String(row.slot_id);
      const cleared = Number(row.cleared) === 1;
      const vals = secrets[slotCompositeKey(cId, sId)];
      const configured = !cleared && Boolean(vals && Object.keys(vals).length > 0);
      if (configured && vals) this.redaction.registerValues(Object.values(vals));
      out.push({
        consumer_id: cId,
        credential_slot: sId,
        delivery_mode: row.delivery_mode as CredentialDeliveryMode,
        target_display: String(row.target_display),
        configured,
        updated_at: String(row.updated_at),
      });
    }
    return out;
  }

  /** Resolve one configured credential slot owned by `agentId` and register secrets for redaction. */
  resolveSlot(agentId: string, consumerId: string, slotId: string): HostResolvedCredentialSlot | undefined {
    this.ensureMigrated();
    const row = this.db
      .prepare('SELECT * FROM grants WHERE agent_id = ? AND consumer_id = ? AND slot_id = ?')
      .get(agentId, consumerId, slotId) as Record<string, unknown> | undefined;
    if (!row || Number(row.cleared) === 1) return undefined;
    const secrets = this.readAgentSecrets(agentId);
    const vals = secrets[slotCompositeKey(consumerId, slotId)];
    if (!vals || Object.keys(vals).length === 0) return undefined;
    this.redaction.registerValues(Object.values(vals));
    return {
      agentId,
      consumerId,
      slotId,
      deliveryMode: row.delivery_mode as CredentialDeliveryMode,
      targetDisplay: String(row.target_display),
      targetBinding: JSON.parse(String(row.target_binding_json)) as CredentialTargetBinding,
      values: { ...vals },
      updatedAt: String(row.updated_at),
    };
  }

  /** Verify and atomically commit one user-submitted credential handoff attempt. */
  async submitAndVerify(input: HostSubmitAndVerifyInput): Promise<HostSubmitAndVerifyResult> {
    this.ensureMigrated();
    this.redaction.registerValues(Object.values(input.values));

    const existingAttempt = this.db
      .prepare('SELECT * FROM attempts WHERE submit_attempt_id = ?')
      .get(input.submit_attempt_id) as Record<string, unknown> | undefined;
    if (existingAttempt && existingAttempt.state !== 'in_progress') {
      return {
        status: existingAttempt.state as 'verified' | 'failed' | 'superseded',
        ...(existingAttempt.error_code ? { error_code: String(existingAttempt.error_code) } : {}),
        ...(existingAttempt.message ? { message: String(existingAttempt.message) } : {}),
        ...(existingAttempt.mounted_tools_json
          ? { mounted_tools: JSON.parse(String(existingAttempt.mounted_tools_json)) as string[] }
          : {}),
      };
    }

    const deliveryMode = credentialDeliveryModeSchema.parse(input.delivery_mode);
    const targetBinding = credentialTargetBindingSchema.parse(input.target_binding);
    const mountSpec = input.mount_spec !== undefined ? credentialMountSpecSchema.parse(input.mount_spec) : undefined;
    assertTargetBindingAndMountSpec(targetBinding, mountSpec, deliveryMode);
    const targetDisplay = (input.target_display ?? '').trim() || formatTargetDisplay(targetBinding, mountSpec);

    const existingGrant = this.db
      .prepare('SELECT * FROM grants WHERE agent_id = ? AND consumer_id = ? AND slot_id = ?')
      .get(input.agent_id, input.consumer_id, input.credential_slot) as Record<string, unknown> | undefined;
    const watermark: SlotWatermark = existingGrant
      ? (JSON.parse(String(existingGrant.watermark_json)) as SlotWatermark)
      : { clear_seq: 0, cleared_through_card_seq: 0, card_seq: 0, attempt_seq: 0, request_id: null };

    if (
      input.card_seq <= watermark.cleared_through_card_seq ||
      compareCardAttempt(input.card_seq, input.attempt_seq, watermark.card_seq, watermark.attempt_seq) < 0
    ) {
      this.saveAttempt(input, 'superseded', 'superseded', 'A newer credential card or clear superseded this submission.');
      return { status: 'superseded', error_code: 'superseded', message: 'Superseded by a newer operation.' };
    }

    this.saveAttempt(input, 'in_progress');

    let mountedTools: string[] | undefined;
    try {
      if (deliveryMode === 'cli') {
        validateCliDeclarativeValues(input.values, mountSpec);
      } else if (mountSpec && (mountSpec.kind === 'mcp_http' || mountSpec.kind === 'mcp_stdio') && this.options.onVerifyMcpMount) {
        const probe = await this.options.onVerifyMcpMount({
          agentId: input.agent_id,
          consumerId: input.consumer_id,
          slotId: input.credential_slot,
          targetBinding,
          mountSpec,
          targetDisplay,
          values: input.values,
        });
        if (!probe.ok) {
          const msg = this.redaction.redactText(probe.message);
          this.saveAttempt(input, 'failed', 'verification_failed', msg);
          return { status: 'failed', error_code: 'verification_failed', message: msg };
        }
        mountedTools = probe.toolNames;
      }

      const nowIso = new Date().toISOString();
      const recent: SlotAttemptReceipt[] = existingGrant
        ? (JSON.parse(String(existingGrant.recent_attempts_json)) as SlotAttemptReceipt[])
        : [];
      recent.push({
        attempt_id: input.submit_attempt_id,
        request_id: input.request_id,
        card_seq: input.card_seq,
        attempt_seq: input.attempt_seq,
        committed_at_ms: Date.now(),
      });

      const secrets = this.readAgentSecrets(input.agent_id);
      secrets[slotCompositeKey(input.consumer_id, input.credential_slot)] = { ...input.values };
      this.writeAgentSecrets(input.agent_id, secrets);

      this.upsertGrantRow({
        agentId: input.agent_id,
        consumerId: input.consumer_id,
        slotId: input.credential_slot,
        deliveryMode,
        targetDisplay,
        targetBinding,
        cleared: false,
        watermark: {
          clear_seq: watermark.clear_seq,
          cleared_through_card_seq: watermark.cleared_through_card_seq,
          card_seq: input.card_seq,
          attempt_seq: input.attempt_seq,
          request_id: input.request_id,
        },
        lastAttemptId: input.submit_attempt_id,
        recentAttempts: recent,
        updatedAt: nowIso,
      });

      if (mountSpec && (mountSpec.kind === 'mcp_http' || mountSpec.kind === 'mcp_stdio') && this.options.onMountMcpAfterCommit) {
        mountedTools = await this.options.onMountMcpAfterCommit({
          agentId: input.agent_id,
          consumerId: input.consumer_id,
          slotId: input.credential_slot,
          targetBinding,
          mountSpec,
          targetDisplay,
        });
      }

      this.saveAttempt(input, 'verified', undefined, undefined, mountedTools);
      return { status: 'verified', ...(mountedTools ? { mounted_tools: mountedTools } : {}) };
    } catch (error) {
      const msg = this.redaction.redactText(error instanceof Error ? error.message : String(error));
      this.saveAttempt(input, 'failed', 'verification_failed', msg);
      return { status: 'failed', error_code: 'verification_failed', message: msg };
    }
  }

  private saveAttempt(
    input: HostSubmitAndVerifyInput,
    state: 'in_progress' | 'verified' | 'failed' | 'superseded',
    errorCode?: string,
    message?: string,
    mountedTools?: string[],
  ): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO attempts (
          submit_attempt_id, agent_id, request_id, consumer_id, slot_id,
          card_seq, attempt_seq, state, error_code, message, mounted_tools_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.submit_attempt_id,
        input.agent_id,
        input.request_id,
        input.consumer_id,
        input.credential_slot,
        input.card_seq,
        input.attempt_seq,
        state,
        errorCode ?? null,
        message ?? null,
        mountedTools ? JSON.stringify(mountedTools) : null,
        Date.now(),
      );
  }

  /** Query verification attempt status by `submit_attempt_id`. */
  attemptStatus(input: HostAttemptStatusInput): HostAttemptStatusResult {
    this.ensureMigrated();
    const row = this.db
      .prepare('SELECT * FROM attempts WHERE submit_attempt_id = ?')
      .get(input.submit_attempt_id) as Record<string, unknown> | undefined;
    if (!row) return { status: 'unknown' };
    return {
      status: row.state as HostAttemptStatusResult['status'],
      ...(row.error_code ? { error_code: String(row.error_code) } : {}),
      ...(row.message ? { message: String(row.message) } : {}),
      ...(row.mounted_tools_json
        ? { mounted_tools: JSON.parse(String(row.mounted_tools_json)) as string[] }
        : {}),
    };
  }

  /** Clear one credential slot and unmount any bound dynamic MCP servers. */
  async clearSlot(agentId: string, consumerId: string, slotId: string): Promise<{ cleared: boolean }> {
    this.ensureMigrated();
    const existing = this.db
      .prepare('SELECT * FROM grants WHERE agent_id = ? AND consumer_id = ? AND slot_id = ?')
      .get(agentId, consumerId, slotId) as Record<string, unknown> | undefined;

    const secrets = this.readAgentSecrets(agentId);
    const key = slotCompositeKey(consumerId, slotId);
    const hadSecrets = key in secrets;
    if (hadSecrets) {
      delete secrets[key];
      this.writeAgentSecrets(agentId, secrets);
    }

    if (existing) {
      const watermark = JSON.parse(String(existing.watermark_json)) as SlotWatermark;
      watermark.clear_seq += 1;
      watermark.cleared_through_card_seq = Math.max(watermark.cleared_through_card_seq, watermark.card_seq);
      this.db
        .prepare('UPDATE grants SET cleared = 1, watermark_json = ?, updated_at = ? WHERE agent_id = ? AND consumer_id = ? AND slot_id = ?')
        .run(JSON.stringify(watermark), new Date().toISOString(), agentId, consumerId, slotId);
    }

    if (this.options.onUnmountMcpForSlot) {
      await this.options.onUnmountMcpForSlot(agentId, consumerId, slotId).catch(() => {});
    }
    return { cleared: Boolean(existing || hadSecrets) };
  }

  /** Clear one credential slot from a remote IM clear fence while respecting newer card_seq grants. */
  async clearFromRemote(input: {
    agentId: string;
    consumer_id: string;
    credential_slot: string;
    clear_seq: number;
    cleared_through_card_seq: number;
  }): Promise<{ status: 'cleared' | 'superseded_by_newer_credential' }> {
    this.ensureMigrated();
    const existing = this.db
      .prepare('SELECT * FROM grants WHERE agent_id = ? AND consumer_id = ? AND slot_id = ?')
      .get(input.agentId, input.consumer_id, input.credential_slot) as Record<string, unknown> | undefined;
    if (existing) {
      const watermark = JSON.parse(String(existing.watermark_json)) as SlotWatermark;
      if (watermark.card_seq > input.cleared_through_card_seq) {
        return { status: 'superseded_by_newer_credential' };
      }
      watermark.clear_seq = Math.max(watermark.clear_seq, input.clear_seq);
      watermark.cleared_through_card_seq = Math.max(watermark.cleared_through_card_seq, input.cleared_through_card_seq);
      this.db
        .prepare('UPDATE grants SET cleared = 1, watermark_json = ?, updated_at = ? WHERE agent_id = ? AND consumer_id = ? AND slot_id = ?')
        .run(JSON.stringify(watermark), new Date().toISOString(), input.agentId, input.consumer_id, input.credential_slot);
    }
    const secrets = this.readAgentSecrets(input.agentId);
    const key = slotCompositeKey(input.consumer_id, input.credential_slot);
    if (key in secrets) {
      delete secrets[key];
      this.writeAgentSecrets(input.agentId, secrets);
    }
    if (this.options.onUnmountMcpForSlot) {
      await this.options.onUnmountMcpForSlot(input.agentId, input.consumer_id, input.credential_slot).catch(() => {});
    }
    return { status: 'cleared' };
  }

  /** Permanently purge all encrypted credentials and grants owned by a deleted Agent. */
  purgeAgent(agentId: string): void {
    this.db.prepare('DELETE FROM grants WHERE agent_id = ?').run(agentId);
    this.db.prepare('DELETE FROM attempts WHERE agent_id = ?').run(agentId);
    const filePath = this.encFilePath(agentId);
    if (existsSync(filePath)) {
      try {
        rmSync(filePath, { force: true, maxRetries: 6, retryDelay: 50 });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (process.platform === 'win32' && ['EBUSY', 'EPERM', 'EACCES'].includes(code)) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
          rmSync(filePath, { force: true, maxRetries: 6, retryDelay: 50 });
        } else {
          throw error;
        }
      }
    }
  }

  /**
   * Execute a single-invocation controlled CLI command with bound credential injection,
   * zero `shell: true`, 64 KiB in-memory capture, and exact-value secret redaction.
   */
  async runControlledCli(input: HostControlledCliInput): Promise<HostControlledCliResult> {
    const slot = this.resolveSlot(input.agentId, input.consumerId, input.slotId);
    if (!slot) {
      throw new Error(`Credential slot "${input.consumerId}/${input.slotId}" is not configured.`);
    }
    if (slot.targetBinding.kind !== 'cli') {
      throw new Error(`Credential slot "${input.consumerId}/${input.slotId}" is not bound for CLI execution.`);
    }
    assertCliInvocationMatchesBinding(slot.targetBinding, input.command, input.args);

    const cwd = input.cwd && input.cwd.trim() ? (isAbsolute(input.cwd) ? input.cwd : resolve(process.cwd(), input.cwd)) : process.cwd();
    const timeoutMs = Math.max(1_000, Math.min(MAX_CLI_TIMEOUT_MS, Math.trunc(input.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS)));

    const envOverrides: NodeJS.ProcessEnv = {};
    let effectiveArgs = [...input.args];
    let tempDir: string | undefined;
    let tempFile: string | undefined;

    try {
      if (slot.targetBinding.delivery === 'env') {
        const declared = slot.targetBinding.env_names ?? [];
        if (declared.length === 0) {
          throw new Error('CLI env delivery requires declared env_names on target_binding.');
        }
        const fieldEntries = Object.entries(slot.values);
        if (declared.length === 1 && fieldEntries.length === 1) {
          envOverrides[declared[0]!] = fieldEntries[0]![1];
        } else {
          for (const envName of declared) {
            const matched =
              slot.values[envName] ??
              slot.values[envName.toLowerCase()] ??
              fieldEntries.find(([k]) => k.toLowerCase() === envName.toLowerCase())?.[1];
            if (matched === undefined) {
              throw new Error(`Missing credential field value for declared env variable "${envName}".`);
            }
            envOverrides[envName] = matched;
          }
        }
      } else {
        const parentDir = buildTempCredentialParentDir();
        await mkdir(parentDir, { recursive: true, mode: 0o700 });
        tempDir = join(parentDir, `nano-cred-cli-${randomUUID()}`);
        await mkdir(tempDir, { mode: 0o700 });
        this.activeTempDirs.add(tempDir);
        if (process.platform === 'win32') {
          await protectWindowsPrivateDirectory(tempDir);
        } else {
          await chmod(tempDir, 0o700);
        }
        tempFile = join(tempDir, 'credential');
        await writeFile(tempFile, serializeCredentialFilePayload(slot.values), { encoding: 'utf8', mode: 0o600 });
        if (process.platform !== 'win32') await chmod(tempFile, 0o600);
        envOverrides.NANO_CREDENTIAL_FILE = tempFile;
        const placeholder = `\${credential_file:${input.slotId}}`;
        effectiveArgs = effectiveArgs.map(arg => (arg.includes(placeholder) ? arg.split(placeholder).join(tempFile!) : arg));
      }

      const childEnv = buildControlledCliEnvironment(process.env, envOverrides);
      const executable = await resolveControlledCliExecutable(input.command, childEnv);

      return await new Promise<HostControlledCliResult>((resolveResult, rejectResult) => {
        const proc = spawnWindowsSafe(executable, effectiveArgs, {
          cwd,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          detached: process.platform !== 'win32',
        });

        let stdoutBytes = 0;
        let stderrBytes = 0;
        let truncated = false;
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let timedOut = false;

        let treeKill: Promise<void> | undefined;
        const onAbort = () => {
          if (proc.pid && !treeKill) treeKill = terminateRuntimeTree(proc.pid).catch(() => {});
        };
        input.signal?.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
          timedOut = true;
          if (proc.pid && !treeKill) treeKill = terminateRuntimeTree(proc.pid).catch(() => {});
        }, timeoutMs);
        timer.unref();

        proc.stdout?.on('data', (chunk: Buffer) => {
          const remaining = MAX_STREAM_BYTES - stdoutBytes;
          if (remaining <= 0) {
            truncated = true;
            return;
          }
          if (chunk.length > remaining) {
            stdoutChunks.push(chunk.subarray(0, remaining));
            stdoutBytes += remaining;
            truncated = true;
          } else {
            stdoutChunks.push(chunk);
            stdoutBytes += chunk.length;
          }
        });
        proc.stderr?.on('data', (chunk: Buffer) => {
          const remaining = MAX_STREAM_BYTES - stderrBytes;
          if (remaining <= 0) {
            truncated = true;
            return;
          }
          if (chunk.length > remaining) {
            stderrChunks.push(chunk.subarray(0, remaining));
            stderrBytes += remaining;
            truncated = true;
          } else {
            stderrChunks.push(chunk);
            stderrBytes += chunk.length;
          }
        });

        proc.once('error', error => {
          clearTimeout(timer);
          input.signal?.removeEventListener('abort', onAbort);
          rejectResult(new Error(this.redaction.redactText(error.message)));
        });

        proc.once('close', (code, sig) => {
          clearTimeout(timer);
          input.signal?.removeEventListener('abort', onAbort);
          const finalize = () => {
            const sanitize = (raw: string) => {
              if (!raw) return '';
              if (raw.includes('\0')) return `[binary output omitted: ${Buffer.byteLength(raw, 'utf8')} bytes]`;
              return this.redaction.redactText(raw);
            };
            resolveResult({
              exit_code: code,
              signal: sig,
              timed_out: timedOut,
              stdout: sanitize(Buffer.concat(stdoutChunks).toString('utf8')),
              stderr: sanitize(Buffer.concat(stderrChunks).toString('utf8')),
              truncated,
            });
          };
          if (treeKill) void treeKill.finally(finalize);
          else finalize();
        });
      });
    } finally {
      if (tempFile) await rm(tempFile, { force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
        this.activeTempDirs.delete(tempDir);
      }
    }
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Build a normalized child environment for controlled CLI execution without duplicate
 * case-variant keys on Windows.
 *
 * Args:
 *   baseEnv: Ambient host environment.
 *   overrides: Injected credential or file variables.
 *   platform: Target OS platform.
 * Returns:
 *   Merged environment dictionary preserving target OS key casing semantics.
 */
export function buildControlledCliEnvironment(
  baseEnv: NodeJS.ProcessEnv,
  overrides: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const normalizedBase = platform === 'win32' ? mergeCliEnvironment({}, baseEnv, 'win32') : { ...baseEnv };
  return mergeCliEnvironment(normalizedBase, overrides, platform);
}

/**
 * Resolve a validated controlled CLI command to its concrete Windows `.exe`/`.cmd`/`.bat`
 * entry point before invoking `spawnWindowsSafe`.
 *
 * Args:
 *   command: Validated CLI command name or path.
 *   env: Effective child environment carrying `PATH`/`Path`.
 *   platform: Target OS platform.
 * Returns:
 *   Resolved executable path when found on Windows, or original `command`.
 */
export async function resolveControlledCliExecutable(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  if (platform !== 'win32') return command;
  const searchPath = env[cliEnvironmentKey(env, 'PATH', 'win32')] ?? '';
  return (await resolveWorkerExecutable(command, searchPath, 'win32')) ?? command;
}
