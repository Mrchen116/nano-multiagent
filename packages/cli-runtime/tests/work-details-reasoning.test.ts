import { describe, expect, it } from 'vitest';
import type { RuntimeWorkerDetail } from '@nano/product-contracts';
import { WorkerTurnDetails, codexItem } from '../src/drivers/work-details.js';

describe('WorkerTurnDetails reasoning and intermediate messages', () => {
  it('captures Codex reasoning items into reasoning_content without overwriting lastAssistant', () => {
    const emitted: { id: string; detail: RuntimeWorkerDetail }[] = [];
    const details = new WorkerTurnDetails((id, detail) => emitted.push({ id, detail }));
    details.begin('turn-1', 'gpt-5-codex');

    codexItem(
      details,
      {
        id: 'rsn-1',
        type: 'reasoning',
        summary: [{ text: 'Check tests first' }, 'Then patch handler'],
      },
      true,
    );
    codexItem(
      details,
      {
        id: 'msg-1',
        type: 'agentMessage',
        text: 'Running unit tests now.',
      },
      true,
    );
    details.finalMessage('final-1', 'Running unit tests now.');

    const messages = emitted.filter(e => e.detail.fact.type === 'message');
    expect(messages).toHaveLength(2);
    expect(messages[0]!.detail.fact.payload).toMatchObject({
      role: 'assistant',
      reasoning_content: 'Check tests first\nThen patch handler',
    });
    expect(messages[1]!.detail.fact.payload).toMatchObject({
      role: 'assistant',
      text: 'Running unit tests now.',
    });
  });

  it('ignores incomplete Codex reasoning items until completed', () => {
    const emitted: RuntimeWorkerDetail[] = [];
    const details = new WorkerTurnDetails((_id, detail) => emitted.push(detail));
    details.begin('turn-2', 'gpt-5-codex');
    codexItem(details, { id: 'rsn-2', type: 'reasoning', summary: ['partial'] }, false);
    expect(emitted.filter(d => d.fact.type === 'message')).toHaveLength(0);
  });
});

it('distinguishes a native exit code from an interrupted tool without a result', () => {
  const ends: unknown[] = [];
  const details = new WorkerTurnDetails((_id, detail) => {
    if (detail.fact.type === 'tool_end') ends.push(detail.fact.payload);
  });
  details.begin('turn');
  codexItem(details, { id: 'test', type: 'commandExecution', command: 'test', exitCode: 17 }, true);
  codexItem(details, { id: 'retry', type: 'commandExecution', command: 'retry' }, false);
  details.end('failed', null, 'disconnected');
  expect(ends).toMatchObject([
    { call_id: 'test', handoff_terminal: 'result', exit_code: 17, is_error: true },
    { call_id: 'retry', handoff_terminal: 'synthetic', reason_code: 'failed', is_error: true },
  ]);
});
