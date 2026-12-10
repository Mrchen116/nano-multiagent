import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { FeatureShowcase } from './feature-showcase';

describe('FeatureShowcase bespoke visual-contrast stages', () => {
  beforeEach(() => {
    setLanguage('zh');
  });

  it('proves all 4 core selling points interactively with zero network calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<FeatureShowcase />);

    // Tab 1: 6 nagging popups vs 3 AI buddies self-coordinating.
    expect(screen.getByRole('heading', { name: /少花注意力.*多出生产力/ })).toBeInTheDocument();
    expect(screen.getByTestId('calm-contrast-stage')).toBeInTheDocument();
    expect(screen.getByTestId('calm-resolution-r1')).toHaveClass('is-linked');

    await userEvent.click(screen.getByTestId('calm-pane-p3'));
    expect(screen.getByTestId('calm-resolution-r2')).toHaveClass('is-linked');

    expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('待你拍板');
    await userEvent.click(screen.getByTestId('collab-approve-btn'));
    expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('已合并上线');
    await userEvent.click(screen.getByTestId('collab-reset-btn'));
    expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('待你拍板');

    // Tab 2: Blank amnesia thread vs persistent room memory across 3 short prompts.
    await userEvent.click(screen.getByTestId('showcase-tab-memory'));
    expect(screen.getByTestId('memory-amnesia-result')).toHaveTextContent(/Redis/);
    expect(screen.getByTestId('memory-recall-result')).toHaveTextContent(/pg-boss/);

    await userEvent.click(screen.getByTestId('memory-prompt-q2'));
    expect(screen.getByTestId('memory-recall-result')).toHaveTextContent(/tenantId/);

    // Tab 3: Closed laptop vs always-on machines overnight relay.
    await userEvent.click(screen.getByTestId('showcase-tab-relay'));
    expect(screen.getByTestId('relay-canvas')).toHaveAttribute('data-stop', 't2');
    await userEvent.click(screen.getByTestId('relay-next-btn'));
    expect(screen.getByTestId('relay-canvas')).toHaveAttribute('data-stop', 't3');
    expect(screen.getByTestId('relay-machine-proof')).toHaveTextContent(/PR #142/);

    // Tab 4: Trusted local Coding Agents + existing Coding Plans & Skills reused natively.
    await userEvent.click(screen.getByTestId('showcase-tab-native'));
    expect(screen.getByTestId('native-canvas')).toHaveTextContent('Coding Plan');
    expect(screen.getByTestId('native-canvas')).toHaveTextContent('Claude Pro / Max');
    expect(screen.getByTestId('native-command-bar')).toHaveTextContent(/claude/);
    await userEvent.click(screen.getByTestId('native-engine-codex'));
    expect(screen.getByTestId('native-canvas')).toHaveTextContent('ChatGPT Plus / Pro');
    expect(screen.getByTestId('native-command-bar')).toHaveTextContent(/codex/);

    const trustStrip = screen.getByTestId('zero-migration-trust-strip');
    expect(within(trustStrip).getAllByRole('listitem')).toHaveLength(4);

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('supports consecutive ArrowRight/ArrowLeft/Home/End keyboard navigation with roving focus and idiomatic English copy', async () => {
    setLanguage('en');
    render(<FeatureShowcase />);

    expect(screen.getByRole('heading', { name: /Less babysitting\.\s*Way more output/i })).toBeInTheDocument();
    const tab1 = screen.getByTestId('showcase-tab-calm');
    tab1.focus();
    expect(tab1).toHaveFocus();

    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByTestId('showcase-tab-memory')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('showcase-tab-memory')).toHaveFocus();
    expect(screen.getByTestId('memory-canvas')).toHaveTextContent(/pg-boss/i);

    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByTestId('showcase-tab-relay')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('showcase-tab-relay')).toHaveFocus();

    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByTestId('showcase-tab-native')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('showcase-tab-native')).toHaveFocus();

    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByTestId('showcase-tab-relay')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('showcase-tab-relay')).toHaveFocus();

    await userEvent.keyboard('{Home}');
    expect(screen.getByTestId('showcase-tab-calm')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('showcase-tab-calm')).toHaveFocus();

    await userEvent.keyboard('{End}');
    expect(screen.getByTestId('showcase-tab-native')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('showcase-tab-native')).toHaveFocus();
  });
});
