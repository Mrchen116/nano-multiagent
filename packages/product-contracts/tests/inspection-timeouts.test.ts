import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inspectionTimeouts } from '../src/configuration-rpc.js';

describe('inspectionTimeouts', () => {
  it('bounds Windows cold-start fallback to 3 minutes and resident hits to 30 seconds', () => {
    const win = inspectionTimeouts(true);
    expect(win.residentMs).toBe(30_000);
    expect(win.startupMs + win.managedWorkerMs).toBe(180_000);
    expect(win.workerMs).toBe(30_000);
    expect(win.cleanupMs).toBe(10_000);
    expect(win.nodeMs).toBe(205_000);
    expect(win.rpcMs).toBe(210_000);
    expect(win.rpcMs).toBeGreaterThan(win.nodeMs);
  });

  it('keeps POSIX cold startup and resident budgets bounded', () => {
    const posix = inspectionTimeouts(false);
    expect(posix.startupMs).toBe(20_000);
    expect(posix.workerMs).toBe(12_000);
    expect(posix.managedWorkerMs).toBe(12_000);
    expect(posix.residentMs).toBe(15_000);
    expect(posix.cleanupMs).toBe(500);
    expect(posix.nodeMs).toBe(33_000);
    expect(posix.rpcMs).toBe(34_000);
    expect(posix.rpcMs).toBeGreaterThan(posix.nodeMs);
  });

  it('keeps iOS inspection request timeout strictly above POSIX rpcMs plus fallback model read', () => {
    const modelsSwift = readFileSync(
      new URL('../../../src/IM/ios/NanoIM/Features/Agents/AgentModels.swift', import.meta.url),
      'utf8',
    );
    const configSwift = readFileSync(
      new URL('../../../src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift', import.meta.url),
      'utf8',
    );
    const createSwift = readFileSync(
      new URL('../../../src/IM/ios/NanoIM/Features/Agents/AgentCreateView.swift', import.meta.url),
      'utf8',
    );
    const seconds = modelsSwift.match(/let agentInspectionRequestTimeout:\s*TimeInterval\s*=\s*(\d+)/)?.[1];
    expect(seconds).toBeDefined();
    // IM's /settings route may spend rpcMs on catalog inspection plus up to 3s on fallback readModels.
    expect(Number(seconds) * 1000).toBeGreaterThan(inspectionTimeouts(false).rpcMs + 3_000);
    expect(configSwift).toContain('timeout: agentInspectionRequestTimeout');
    expect(createSwift).toContain('timeout: agentInspectionRequestTimeout');
  });
});
