import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { FeatureShowcase } from './feature-showcase';

describe('FeatureShowcase Bento value architecture', () => {
  beforeEach(() => {
    setLanguage('zh');
  });

  it('shows all four core value pillars immediately on scroll without hiding behind tabs and handles local approval without network calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<FeatureShowcase />);

    expect(screen.queryByText(/不向服务器发送消息/)).not.toBeInTheDocument();
    expect(screen.getByTestId('bento-card-room')).toBeInTheDocument();
    expect(screen.getByTestId('bento-card-pa')).toBeInTheDocument();
    expect(screen.getByTestId('bento-card-specialist')).toBeInTheDocument();
    expect(screen.getByTestId('bento-card-node')).toBeInTheDocument();
    expect(within(screen.getByTestId('bento-card-room')).getByText('阿辰')).toBeInTheDocument();
    expect(within(screen.getByTestId('bento-card-specialist')).getByText('阿辰 · 专职研发')).toBeInTheDocument();

    expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('待你拍板');
    await userEvent.click(screen.getByTestId('collab-approve-btn'));
    expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('已由你确认');

    await userEvent.click(screen.getByTestId('collab-reset-btn'));
    expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('待你拍板');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('switches PA work/life boundary contexts and local node online/offline states inline', async () => {
    render(<FeatureShowcase />);

    const paPanel = screen.getByTestId('pa-context-panel');
    expect(paPanel).toHaveTextContent(/你与小满的私聊/);

    await userEvent.click(screen.getByTestId('pa-context-life'));
    expect(paPanel).toHaveTextContent(/团队群与同事完全不可见/);

    const nodeBox = screen.getByTestId('node-status-box');
    expect(nodeBox).toHaveTextContent('在线运行中');

    await userEvent.click(screen.getByTestId('node-state-offline'));
    expect(nodeBox).toHaveTextContent('离线自动暂停');
    expect(nodeBox).toHaveTextContent(/自动暂停/);
  });

  it('renders idiomatic English value copy when language switches to en', () => {
    setLanguage('en');
    render(<FeatureShowcase />);

    expect(screen.getByRole('heading', { name: /Built for ongoing work/i })).toBeInTheDocument();
    expect(screen.queryByText(/Sends nothing to any server/i)).not.toBeInTheDocument();
    const roomCard = screen.getByTestId('bento-card-room');
    expect(within(roomCard).getByText('Achen')).toBeInTheDocument();
    expect(within(roomCard).getByText('XM')).toBeInTheDocument();
    expect(within(roomCard).getByText('AC')).toBeInTheDocument();
    expect(within(roomCard).getByText('XH')).toBeInTheDocument();
    expect(within(screen.getByTestId('bento-card-specialist')).getByText('Achen · Specialist Dev')).toBeInTheDocument();
    expect(within(screen.getByTestId('bento-card-specialist')).getByText(/No prompt needed/i)).toBeInTheDocument();
    expect(within(screen.getByTestId('bento-card-node')).getByText('Claude Code')).toBeInTheDocument();
  });
});
