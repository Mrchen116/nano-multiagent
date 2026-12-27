import { useState } from 'react';
import { useTranslation } from '../../i18n';
import {
  describeOriginUnavailableReason,
  shouldGuideWindowsToDesktop,
} from './install-availability';
import type { PublicInstallMaterials, WindowsInstall } from './onboarding-api';
import './windows-install.css';

export type InstallPlatform = 'windows' | 'unix';
export const suggestedPlatform = (): InstallPlatform => /Windows/i.test(navigator.userAgent) ? 'windows' : 'unix';

export function InstallPlatformPicker({ value, onChange }: {value: InstallPlatform; onChange(value: InstallPlatform): void}) {
  const { t } = useTranslation();
  return <label className="computer-platform-picker">{t('computers.operatingSystem')}
    <select value={value} onChange={e => onChange(e.target.value as InstallPlatform)}>
      <option value="windows">Windows 10 / 11 · x64</option>
      <option value="unix">macOS / Linux / WSL</option>
    </select>
  </label>;
}

/** Download and protocol handoff are user gestures. Only the server can confirm a connection. */
export function WindowsInstallPanel({
  materials,
  install,
  onSwitchToDesktop,
  onRecheck,
  onStart,
  reconnect = false,
}: {
  materials?: WindowsInstall | null;
  install?: PublicInstallMaterials | null;
  onSwitchToDesktop?(): void;
  onRecheck(): void;
  onStart?(opened: boolean): void;
  reconnect?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const [phase, setPhase] = useState<'initial' | 'downloaded' | 'waiting'>(reconnect ? 'downloaded' : 'initial');
  if (!materials) {
    const originReason = describeOriginUnavailableReason(install, zh);
    if (originReason) {
      return <div className="computer-windows-install" role="status">
        <strong>{zh ? '当前服务未开放安装入口' : 'Installer is unavailable for this service address'}</strong>
        <p>{originReason}</p>
        <button className="computer-install-action" onClick={onRecheck}>{t('computers.windows.checkAgain')}</button>
      </div>;
    }
    if (shouldGuideWindowsToDesktop(install)) {
      const hasDesktop = Boolean(install?.desktop_win32_x64);
      return <div className="computer-windows-install" role="status">
        <strong>{zh ? 'Windows 请使用 Crewden Desktop 客户端' : 'Use Crewden Desktop on Windows'}</strong>
        <p>
          {hasDesktop
            ? (zh
                ? 'Windows 电脑请直接下载并连接 Crewden Desktop 客户端。'
                : 'Download and connect Crewden Desktop on Windows.')
            : (zh
                ? '当前服务暂未提供 Windows 客户端安装包。'
                : 'Windows installer is not available on this server yet.')}
        </p>
        <div className="computer-windows-actions">
          {hasDesktop && onSwitchToDesktop && (
            <button type="button" className="computer-install-action" data-primary="true" onClick={onSwitchToDesktop}>
              {zh ? '切换至 Windows Desktop 下载' : 'Switch to Windows Desktop'}
            </button>
          )}
          <button type="button" className="computer-install-action" onClick={onRecheck}>
            {t('computers.windows.checkAgain')}
          </button>
        </div>
      </div>;
    }
    return <div className="computer-windows-install" role="status"><strong>{t('computers.windows.unavailable')}</strong>
      <p>{t('computers.windows.unavailableHelp')}</p><button className="computer-install-action" onClick={onRecheck}>{t('computers.windows.checkAgain')}</button></div>;
  }
  const download = <a key="download" className="computer-install-action" data-primary={phase === 'initial'} href={materials.download_url} target="_blank" rel="noreferrer"
    onClick={() => { onStart?.(false); setPhase('downloaded'); }}>{t(phase === 'initial' ? 'computers.windows.download' : 'computers.windows.redownload')}</a>;
  const connect = <a key="connect" className="computer-install-action" data-primary={phase !== 'initial'} href={materials.connect_url}
    onClick={() => { onStart?.(true); setPhase('waiting'); }}>{t(phase === 'initial' ? 'computers.windows.alreadyInstalled' : phase === 'waiting' ? 'computers.windows.reopen' : 'computers.windows.open')}</a>;
  return <div className="computer-windows-install" aria-live="polite"><strong>{t(`computers.windows.${phase}Title`)}</strong>
    <p>{t(`computers.windows.${phase}Help`)}</p><div className="computer-windows-actions">
      {phase === 'initial' ? <>{download}{connect}</> : <>{connect}{download}</>}
    </div></div>;
}
