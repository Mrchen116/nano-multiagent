import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { FeatureShowcase } from './feature-showcase';

describe('FeatureShowcase interactive capability preview', () => {
  beforeEach(() => {
    setLanguage('zh');
  });

  it('clearly discloses local-only preview and lets visitors approve and reset Tab 1 without network calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<FeatureShowcase />);

    expect(screen.getByText(/本地互动示例/)).toBeInTheDocument();
    expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('待你拍板');

    await userEvent.click(screen.getByTestId('collab-approve-btn'));
    expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('已由你确认');
    expect(screen.getByText('已锁定')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('collab-reset-btn'));
    expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('待你拍板');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('switches across Tab 2 (PA vs Specialist x 3 chats) and Tab 3 (online vs offline node boundary)', async () => {
    render(<FeatureShowcase />);

    await userEvent.click(screen.getByTestId('cap-tab-memory'));
    expect(screen.getByTestId('memory-active-title')).toHaveTextContent('# 新版本发布');

    await userEvent.click(screen.getByTestId('memory-chat-pa-weekend'));
    expect(screen.getByTestId('memory-active-title')).toHaveTextContent('周末活动群');
    expect(screen.getByText(/不向团队群透露任何私人生活安排/)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('memory-role-spec'));
    expect(screen.getByTestId('memory-active-title')).toHaveTextContent('# 异步导出改造');

    await userEvent.click(screen.getByTestId('memory-chat-spec-client'));
    expect(screen.getByTestId('memory-active-title')).toHaveTextContent('# 客户端发布');
    expect(screen.getByText(/发布门禁记忆/)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('cap-tab-node'));
    const statusBox = screen.getByTestId('node-status-box');
    expect(statusBox).toHaveTextContent('在线状态');

    await userEvent.click(screen.getByTestId('node-state-offline'));
    expect(statusBox).toHaveTextContent('离线边界');
    expect(statusBox).toHaveTextContent(/自动暂停/);
  });

  it('renders idiomatic English copy when language switches to en', async () => {
    setLanguage('en');
    render(<FeatureShowcase />);

    expect(screen.getByText(/Local preview/)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Shared-room teamwork' })).toHaveAttribute('aria-selected', 'true');

    await userEvent.click(screen.getByRole('tab', { name: 'Personal assistant vs. Specialists' }));
    expect(screen.getByTestId('memory-active-title')).toHaveTextContent('# New Release');
  });
});
