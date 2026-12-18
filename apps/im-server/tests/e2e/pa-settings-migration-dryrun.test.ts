import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { sanitizeStaticToolAllowlist } from '@nano/product-contracts/capabilities';
import { candidateFingerprint, fromProfile } from '../../src/control.js';
import { readAgentProfile } from '../../src/configuration-records.js';
import { start } from './helpers.js';

it('verifies deployment-prompt.md dual-side migration dry-run across all 5 sample classes, snapshot cleanup, in-flight gate, idempotency, fingerprint parity, and rollback', async () => {
  const f = await start();
  const sandboxDir = mkdtempSync(join(tmpdir(), 'feat-995-mig-'));
  try {
    const dbCopy = join(sandboxDir, 'im.sqlite3');
    const dbBackup = join(sandboxDir, 'im.sqlite3.bak');
    copyFileSync(f.dbPath, dbCopy);
    const ts = new Date().toISOString();

    const db = new DatabaseSync(dbCopy);
    db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('n1','alice','Mac','online')").run();
    const samples = [
      { id: 'pa_enabled', owner: 'alice', bindingStatus: 'active', tools: ['read', 'task_graph', 'agent_creation', 'agent_management'] },
      { id: 'pa_disabled', owner: 'bob', bindingStatus: 'active', tools: ['read', 'task_graph', 'agent_creation'] },
      { id: 'pa_pending', owner: 'carol', bindingStatus: 'pending', tools: ['read', 'task_graph', 'agent_creation', 'agent_management'] },
      { id: 'ordinary_global', owner: 'alice', bindingStatus: null, tools: ['read', 'task_graph'] },
      { id: 'pa_already', owner: 'dave', bindingStatus: 'active', tools: ['read', 'task_graph', 'agent_creation', 'agent_management', 'node_management'] },
    ] as const;

    for (const s of samples) {
      db.prepare(`INSERT INTO agent_profiles(
        agent_id,owner_id,space_id,node_id,display_name,description,collaboration_scope,
        default_model,reasoning_effort,approval_mode,work_mode,main_runtime,worker_policy_json,
        workspace_root,workspace_is_default,profile_version,created_at,updated_at,
        heartbeat_json,skills_json,skills_selection_mode,tool_allowlist_json,model_fallbacks_json,features_json,is_stale
      ) VALUES(?,?,'company:default','n1',?, '', 'owner_only', 'gpt-5', 'medium', 'codex', 'global', 'dsh', null, '/tmp/ws', 1, 1, ?, ?, null, '[]', 'explicit_denylist', ?, '[]', '{}', 0)`).run(
        s.id, s.owner, s.id, ts, ts, JSON.stringify(s.tools),
      );
      if (s.bindingStatus) {
        db.prepare(`INSERT INTO personal_agent_bindings(
          binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at
        ) VALUES(?,?,?,?,?,1,?,?,?,?,?)`).run(
          `b_${s.id}`, s.owner, s.owner, s.id, 'n1', `c_${s.id}`, s.id, `rk_${s.id}`, s.bindingStatus, ts,
        );
      }
    }
    db.prepare(`INSERT INTO agent_settings_snapshots(
      agent_id,section,owner_id,node_id,node_epoch,workspace_root,profile_version,captured_at,data_json
    ) VALUES('pa_enabled','configuration','alice','n1',1,'/tmp/ws',1,?,'{}')`).run(ts);
    db.close();

    const gatewayJsonPath = join(sandboxDir, 'gateway.json');
    const gatewayBackupPath = join(sandboxDir, 'gateway.json.bak');
    writeFileSync(gatewayJsonPath, JSON.stringify({
      agents: Object.fromEntries(samples.map(s => [s.id, { tool_allowlist: [...s.tools] }])),
    }, null, 2), 'utf8');

    copyFileSync(dbCopy, dbBackup);
    copyFileSync(gatewayJsonPath, gatewayBackupPath);

    const runMigration = () => {
      const conn = new DatabaseSync(dbCopy);
      try {
        const inFlight = conn.prepare(
          "SELECT COUNT(*) AS cnt FROM agent_config_operations WHERE status IN ('pending','gateway_applied','compensating')",
        ).get() as { cnt: number };
        if (inFlight.cnt > 0) throw new Error('in_flight_config_operations');

        const gw = JSON.parse(readFileSync(gatewayJsonPath, 'utf8'));
        const changed: string[] = [];
        const rows = conn.prepare(`
          SELECT p.agent_id, p.tool_allowlist_json, p.main_runtime
          FROM personal_agent_bindings b
          JOIN agent_profiles p ON p.agent_id = b.agent_id
          WHERE b.status = 'active' AND p.is_stale = 0
        `).all() as Array<{ agent_id: string; tool_allowlist_json: string; main_runtime: string }>;
        for (const row of rows) {
          const list: string[] = JSON.parse(row.tool_allowlist_json);
          if (!list.includes('agent_management') || list.includes('node_management')) continue;
          const nextTools = sanitizeStaticToolAllowlist([...list, 'node_management'], 'global', 'personal', [], row.main_runtime as any);
          conn.prepare('UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id=?').run(JSON.stringify(nextTools), row.agent_id);
          conn.prepare("DELETE FROM agent_settings_snapshots WHERE agent_id=? AND section='configuration'").run(row.agent_id);
          if (gw.agents[row.agent_id]) gw.agents[row.agent_id].tool_allowlist = nextTools;
          changed.push(row.agent_id);
        }
        writeFileSync(gatewayJsonPath, JSON.stringify(gw, null, 2), 'utf8');
        return changed;
      } finally {
        conn.close();
      }
    };

    // In-flight config operation gate blocks migration before touching any data
    const gateDb = new DatabaseSync(dbCopy);
    gateDb.prepare(`INSERT INTO agent_config_operations(
      operation_id,agent_id,owner_id,node_id,operation_kind,status,candidate_json,candidate_fingerprint,created_at,updated_at
    ) VALUES('op-1','pa_enabled','alice','n1','update','pending','{}','fp-1',?,?)`).run(ts, ts);
    gateDb.close();
    expect(() => runMigration()).toThrow('in_flight_config_operations');

    const clearGateDb = new DatabaseSync(dbCopy);
    clearGateDb.prepare("DELETE FROM agent_config_operations WHERE operation_id='op-1'").run();
    clearGateDb.close();

    // First run migrates only active PA with agent_management enabled; second run is idempotent
    expect(runMigration()).toEqual(['pa_enabled']);
    expect(runMigration()).toEqual([]);

    const verifyDb = new DatabaseSync(dbCopy, { readOnly: true });
    const migratedProfile = readAgentProfile(verifyDb, 'pa_enabled')!;
    const gwAfter = JSON.parse(readFileSync(gatewayJsonPath, 'utf8'));
    expect(JSON.parse(migratedProfile.tool_allowlist_json)).toContain('node_management');
    expect(JSON.parse(readAgentProfile(verifyDb, 'pa_disabled')!.tool_allowlist_json)).not.toContain('node_management');
    expect(JSON.parse(readAgentProfile(verifyDb, 'pa_pending')!.tool_allowlist_json)).not.toContain('node_management');
    expect(JSON.parse(readAgentProfile(verifyDb, 'ordinary_global')!.tool_allowlist_json)).not.toContain('node_management');
    expect(JSON.parse(readAgentProfile(verifyDb, 'pa_already')!.tool_allowlist_json)).toContain('node_management');
    expect(verifyDb.prepare("SELECT COUNT(*) AS cnt FROM agent_settings_snapshots WHERE agent_id='pa_enabled' AND section='configuration'").get())
      .toEqual({ cnt: 0 });
    expect(gwAfter.agents.pa_enabled.tool_allowlist).toEqual(JSON.parse(migratedProfile.tool_allowlist_json));
    const imFp = candidateFingerprint(fromProfile(migratedProfile));
    const gwFp = candidateFingerprint({ ...fromProfile(migratedProfile), tool_allowlist: gwAfter.agents.pa_enabled.tool_allowlist });
    expect(gwFp).toBe(imFp);
    verifyDb.close();

    // Backup rollback restores original state including snapshot
    copyFileSync(dbBackup, dbCopy);
    copyFileSync(gatewayBackupPath, gatewayJsonPath);
    const rolledDb = new DatabaseSync(dbCopy, { readOnly: true });
    expect(JSON.parse(readAgentProfile(rolledDb, 'pa_enabled')!.tool_allowlist_json)).not.toContain('node_management');
    expect(rolledDb.prepare("SELECT COUNT(*) AS cnt FROM agent_settings_snapshots WHERE agent_id='pa_enabled' AND section='configuration'").get())
      .toEqual({ cnt: 1 });
    rolledDb.close();
  } finally {
    rmSync(sandboxDir, { recursive: true, force: true });
  }
}, 20_000);
