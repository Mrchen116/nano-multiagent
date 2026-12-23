import { readFileSync } from 'node:fs';
import { inspectionTimeouts } from '@nano/product-contracts';
import { expect, it } from 'vitest';

it('budgets one Desktop proxy inspection for the managed Windows RPC deadline', () => {
  const host = readFileSync(new URL('../src/host_server/im_proxy.rs', import.meta.url), 'utf8');
  const seconds = host.match(/const WINDOWS_INSPECTION_RPC_SECS: u64 = ([\d_]+);/)?.[1];
  expect(Number(seconds?.replaceAll('_', '')) * 1000).toEqual(inspectionTimeouts(true).rpcMs);
});
