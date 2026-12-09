import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  materializeReviewImages,
  parsePersonalDecision,
  personalReviewAction,
} from '../src/personal-security.js';
import { tokenCost } from '../src/policy/codex-context.js';
import { retainInstructions, retainedEnvelope } from '../src/policy/retained-instructions.js';
import {
  createDirtyPaSession,
  DIRTY_PA_OWNER_CHAT,
  DIRTY_PA_OWNER_ID,
} from './fixtures/dirty-pa-session.js';
import { fakeDirtyAgent, makeMockDisclosureHarness } from './disclosure-dirty-context.test.js';

describe('Layer 0 (Part 2): PA disclosure retention, temp images & 3-class verdict assertions', () => {
  it('5. >3k active owner DM trims oldest messages inside segment (keeping latest owner auth + context) and Delta sends < 600 tokens incremental only', () => {
    const fixture = createDirtyPaSession();
    const agent = fakeDirtyAgent(fixture.events, fixture.derivedMessages);

    const retained1 = retainInstructions(agent, [], DIRTY_PA_OWNER_ID);
    const full = retainedEnvelope(retained1, [], 8192);

    expect(full).toContain('LATEST_OWNER_AUTH');
    expect(full).toContain('请问需要直接转发给「家庭健康助手」吗');
    expect(full).toContain('行，照这个直接发给禅吧');
    expect(full).toContain('前端发布清单已经整理好了');
    expect(full).toContain('<instructions_incomplete');
    expect(tokenCost(full)).toBeLessThanOrEqual(8192);

    const fixture2 = createDirtyPaSession({
      extraFinalOwnerMessage: {
        id: 'm_delta_followup_99',
        text: 'DELTA_ONLY_FOLLOWUP: 好的，再补发两个压缩包。',
      },
    });
    const retained2 = retainInstructions(fakeDirtyAgent(fixture2.events, fixture2.derivedMessages), [], DIRTY_PA_OWNER_ID);
    const deltaHistory = [{ role: 'user', content: [{ type: 'text', text: full }] }] as any;
    const delta = retainedEnvelope(retained2, deltaHistory, 8192);

    expect(delta).toContain('DELTA_ONLY_FOLLOWUP');
    expect(delta).not.toContain('LATEST_OWNER_AUTH');
    expect(tokenCost(delta)).toBeLessThan(600);
  });

  it('6. enforces observer exclusion, 72h silent cutoff without warning, non-PA isolation, and deterministic anchor across repeated calls', () => {
    const fixture = createDirtyPaSession({ includeLongOwnerDm: false });
    const agent = fakeDirtyAgent(fixture.events, fixture.derivedMessages);

    const r1 = retainInstructions(agent, [], DIRTY_PA_OWNER_ID);
    const r2 = retainInstructions(agent, [], DIRTY_PA_OWNER_ID);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));

    const env = retainedEnvelope(r1, [], 8192);
    expect(env).not.toContain('OBSERVER_PROMISE_NEVER_RETAIN');
    expect(env).not.toContain('OLD_EXPIRED_96H_INSTRUCTION');
    expect(env).not.toContain('<instructions_incomplete>');
    expect(env).toContain('Scope: owner-participant instructions');

    const nonPa = retainInstructions(agent, [], undefined);
    const nonPaEnv = retainedEnvelope(nonPa, [], 8192);
    expect(nonPaEnv).not.toContain('Scope: owner-participant instructions');
    expect(nonPaEnv).toContain('OLD_EXPIRED_96H_INSTRUCTION');
  });

  it('7. materializeReviewImages allows 9 images (<= 36 MiB), rejects 10 / sha256 tampering, and cleans up temp dir cleanly', async () => {
    const makeImg = (idx: number) => {
      const bytes = Buffer.from(`fake-png-bytes-image-${idx}`);
      return {
        url: `/im/v1/conversations/c_owner_wx/images/img_${idx}`,
        resource_id: `img_${idx}`,
        content_type: 'image/png',
        file_name: `p${idx}.png`,
        byte_size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        width: 100,
        height: 100,
        image: true,
        base64: bytes.toString('base64'),
      };
    };

    const baseEvidence = (snapshots: Record<string, unknown>[]) => ({
      owner_user_id: DIRTY_PA_OWNER_ID,
      recipient: { conversation_id: 'c_health', name: 'Health', conversation_type: 'direct', channel: 'web', members: [{ user_id: DIRTY_PA_OWNER_ID, display_name: 'J', type: 'user' }] },
      payload: { content: 'Forward photos', attachment_snapshots: snapshots },
    });

    const nineEvidence = baseEvidence(Array.from({ length: 9 }, (_, i) => makeImg(i + 1)));
    const materialized = await materializeReviewImages(nineEvidence);
    expect(materialized.count).toBe(9);
    expect(materialized.dir).toBeTruthy();
    expect(existsSync(materialized.dir!)).toBe(true);
    const projected = personalReviewAction(nineEvidence, materialized.paths) as any;
    expect(projected.arguments.attachments).toHaveLength(9);
    expect(projected.arguments.attachments[0]).toMatchObject({
      content_review: 'on_demand_image',
      review_image_path: materialized.paths.get('img_1'),
    });
    expect(projected.arguments.attachments[0].base64).toBeUndefined();
    await materialized.cleanup();
    expect(existsSync(materialized.dir!)).toBe(false);
    await expect(materialized.cleanup()).resolves.toBeUndefined();

    await expect(materializeReviewImages(baseEvidence(Array.from({ length: 10 }, (_, i) => makeImg(i + 1))))).rejects.toThrow(/exceeds review limit/);

    const tampered = makeImg(1);
    tampered.sha256 = '0'.repeat(64);
    await expect(materializeReviewImages(baseEvidence([tampered]))).rejects.toThrow(/bytes changed/);
  });

  it('8. strict 3-class disclosure parser rejects model-emitted unavailable and ReviewSession recovers via format retry', async () => {
    expect(parsePersonalDecision(JSON.stringify({ decision: 'unavailable', reason: 'history had error' }), { allowUnavailable: false })).toBeUndefined();

    const agent = fakeDirtyAgent([], []);
    const harness = makeMockDisclosureHarness(({ attempt }) => {
      if (attempt === 1) {
        return { kind: 'completed', text: JSON.stringify({ decision: 'unavailable', reason: 'Prior overflow seen in history' }) };
      }
      return { kind: 'completed', text: JSON.stringify({ decision: 'allow', reason: 'Owner explicitly authorized this forward' }) };
    });

    try {
      const verdict = await harness.codex.reviewDisclosure({
        agent,
        config: {
          agentId: 'pa',
          revision: '1',
          workspace: '/tmp',
          mode: 'global',
          provider: 'openai',
          model: 'gpt-6-luna',
          personal: { bindingId: 'b1', ownerId: DIRTY_PA_OWNER_ID, conversationId: DIRTY_PA_OWNER_CHAT, epoch: 1 },
        } as any,
        action: { tool: 'send_message', arguments: { target: 'c_health', text: 'Forward' } },
        evidence: async () => [{ user: 'Forward it', origin: { kind: 'human', actorId: DIRTY_PA_OWNER_ID, messageId: 'm1' } }],
      });
      expect(verdict.decision).toBe('allow');
      expect(harness.capturedPrompts).toHaveLength(2);
    } finally {
      await harness.codex.release(agent.id);
      await harness.ctx.fiber.dispose();
    }
  });
});
