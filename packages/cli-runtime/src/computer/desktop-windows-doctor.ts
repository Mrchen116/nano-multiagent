import type { DesktopInstallSource, DesktopPermissionsStatus } from './desktop-status.js';

interface DoctorProbeEntry {
  label?: string;
  name?: string;
  id?: string;
  status?: string;
  message?: string;
  detail?: string;
}

export interface WindowsDoctorEvaluation {
  status: DesktopPermissionsStatus;
  isSessionZero: boolean;
}

const SESSION_ZERO_MESSAGE =
  'Desktop control requires an interactive Windows user session (Session 0 is unsupported).';

/** Return true when text explicitly reports an unsupported Windows Session 0 context. */
export function isWindowsSessionZeroText(text: string | undefined): boolean {
  return typeof text === 'string' && /\bsession\s*[:=]?\s*0\b/i.test(text);
}

function failClosedStatus(
  installSource: DesktopInstallSource,
  appName: string,
  message: string,
  isSessionZero = false,
): WindowsDoctorEvaluation {
  return {
    status: {
      platform: 'win32',
      available: false,
      state: 'start_failed',
      app_name: appName,
      install_source: installSource,
      message,
    },
    isSessionZero,
  };
}

/** Parse Windows `cua-driver doctor --json` output fail-closed, preserving Session 0 diagnostics. */
export function evaluateWindowsDoctorResult(
  stdout: string,
  installSource: DesktopInstallSource,
  appName: string,
): WindowsDoctorEvaluation {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return failClosedStatus(installSource, appName, 'Desktop control doctor returned empty output.');
  }

  if (trimmed.startsWith('{')) {
    let rawParsed: unknown;
    try {
      rawParsed = JSON.parse(trimmed);
    } catch {
      if (isWindowsSessionZeroText(trimmed)) {
        return failClosedStatus(installSource, appName, SESSION_ZERO_MESSAGE, true);
      }
      return failClosedStatus(installSource, appName, 'Desktop control doctor returned invalid JSON output.');
    }

    if (typeof rawParsed !== 'object' || rawParsed === null || Array.isArray(rawParsed)) {
      return failClosedStatus(installSource, appName, 'Desktop control doctor returned invalid JSON output.');
    }

    const parsed = rawParsed as {
      ok?: unknown;
      session_id?: unknown;
      sessionId?: unknown;
      probes?: unknown;
      message?: unknown;
      error?: unknown;
    };

    const sessionId = parsed.session_id ?? parsed.sessionId;
    if (sessionId === 0) {
      return failClosedStatus(installSource, appName, SESSION_ZERO_MESSAGE, true);
    }

    const probes = Array.isArray(parsed.probes) ? (parsed.probes as DoctorProbeEntry[]) : null;
    if (probes) {
      // Real Windows cua-driver 0.87.0 reports Session 0 as `{ label: "interactive session", status: "warn", message: "running in Session 0 ..." }`.
      const sessionZeroProbe = probes.find((probe) => {
        if (!probe || typeof probe !== 'object') return false;
        const status = String(probe.status ?? '').toLowerCase();
        if (status === 'ok' || status === 'pass' || status === 'passed') return false;
        const label = String(probe.label ?? probe.name ?? probe.id ?? '').toLowerCase();
        const text = `${probe.message ?? ''} ${probe.detail ?? ''}`;
        return isWindowsSessionZeroText(text) || (label.includes('interactive session') && status !== 'ok');
      });
      if (sessionZeroProbe) {
        return failClosedStatus(
          installSource,
          appName,
          sessionZeroProbe.message || SESSION_ZERO_MESSAGE,
          true,
        );
      }

      // Direct-MCP bundled mode legitimately emits `warn` probes for daemon/PATH/autostart.
      // Only fatal error/fail probes block readiness.
      const fatal = probes.find((probe) => {
        if (!probe || typeof probe !== 'object') return false;
        const status = String(probe.status ?? '').toLowerCase();
        return status === 'error' || status === 'fail' || status === 'failed';
      });
      if (fatal) {
        const detail =
          fatal.message || fatal.detail || fatal.label || fatal.name || fatal.id || 'Desktop probe failed.';
        return failClosedStatus(installSource, appName, detail);
      }
    }

    if (!probes || probes.length === 0) {
      return failClosedStatus(
        installSource,
        appName,
        'Desktop control doctor output is missing probe results.',
      );
    }

    if (parsed.ok === false) {
      const detail =
        (typeof parsed.message === 'string' && parsed.message.trim()) ||
        (typeof parsed.error === 'string' && parsed.error.trim()) ||
        'Desktop control doctor reported an unhealthy environment.';
      return failClosedStatus(installSource, appName, detail);
    }

    const hasPositiveProbe = probes.some((probe) => {
      if (!probe || typeof probe !== 'object') return false;
      const status = String(probe.status ?? '').toLowerCase();
      return status === 'ok' || status === 'pass' || status === 'passed';
    });
    if (!hasPositiveProbe) {
      return failClosedStatus(
        installSource,
        appName,
        'Desktop control doctor did not report any passing probes.',
      );
    }

    return {
      status: {
        platform: 'win32',
        available: true,
        state: 'ready',
        app_name: appName,
        install_source: installSource,
      },
      isSessionZero: false,
    };
  }

  if (isWindowsSessionZeroText(trimmed)) {
    return failClosedStatus(installSource, appName, SESSION_ZERO_MESSAGE, true);
  }
  return failClosedStatus(
    installSource,
    appName,
    trimmed.slice(0, 240) || 'Desktop control doctor returned non-JSON output.',
  );
}

/** Parse Windows `cua-driver doctor --json` output into a normalized fail-closed readiness status. */
export function evaluateWindowsDoctorOutput(
  stdout: string,
  installSource: DesktopInstallSource,
  appName: string,
): DesktopPermissionsStatus {
  return evaluateWindowsDoctorResult(stdout, installSource, appName).status;
}
