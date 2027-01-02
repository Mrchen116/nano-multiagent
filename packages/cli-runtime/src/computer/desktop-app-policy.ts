import { basename } from 'node:path';

/** Reject macOS desktop targets whose normal control surface belongs to the browser or shell tools. */
export function checkDesktopRole(info: {
  CFBundleIdentifier?: string;
  LSApplicationCategoryType?: string;
  CFBundleURLTypes?: { CFBundleURLSchemes?: string[] }[];
}) {
  const identifier = info.CFBundleIdentifier?.toLowerCase();
  if (!identifier) throw new Error('The application bundle identity is unavailable.');
  const schemes = new Set(
    (info.CFBundleURLTypes ?? []).flatMap((type) => type.CFBundleURLSchemes ?? []).map((s) => s.toLowerCase()),
  );
  if (
    schemes.has('http') ||
    schemes.has('https') ||
    /^(com\.apple\.safari|com\.google\.chrome|org\.mozilla\.firefox|com\.microsoft\.edgemac|com\.brave\.browser|org\.chromium\.chromium)(\.|$)/.test(
      identifier,
    )
  ) {
    throw new Error('Use the browser surface for this browser; native control is unavailable.');
  }
  const codeApps = new Set([
    'com.apple.terminal',
    'com.apple.scripteditor2',
    'com.apple.automator',
    'com.apple.shortcuts',
    'com.apple.dt.xcode',
    'com.googlecode.iterm2',
    'com.mitchellh.ghostty',
    'dev.warp.warp-stable',
    'net.kovidgoyal.kitty',
    'org.alacritty',
    'com.github.wez.wezterm',
    'org.hammerspoon.hammerspoon',
    'com.microsoft.vscode',
    'com.microsoft.vscodeinsiders',
    'com.todesktop.230313mzl4w4u92',
    'dev.zed.zed',
  ]);
  if (
    codeApps.has(identifier) ||
    info.LSApplicationCategoryType === 'public.app-category.developer-tools' ||
    ['ssh', 'telnet', 'applescript'].some((scheme) => schemes.has(scheme))
  ) {
    throw new Error(
      'Use the task’s approved shell tools for terminal, scripting and development applications.',
    );
  }
}

const WINDOWS_BROWSER_EXECUTABLES = new Set([
  'chrome.exe',
  'msedge.exe',
  'firefox.exe',
  'brave.exe',
  'opera.exe',
  'arc.exe',
  'vivaldi.exe',
  'chromium.exe',
  'iexplore.exe',
  'browser.exe',
]);

const WINDOWS_CODE_EXECUTABLES = new Set([
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'windowsterminal.exe',
  'wt.exe',
  'conhost.exe',
  'openconsole.exe',
  'wsl.exe',
  'bash.exe',
  'sh.exe',
  'mintty.exe',
  'git-bash.exe',
  'code.exe',
  'code - insiders.exe',
  'cursor.exe',
  'windsurf.exe',
  'devenv.exe',
  'idea64.exe',
  'pycharm64.exe',
  'webstorm64.exe',
  'goland64.exe',
  'rider64.exe',
  'clion64.exe',
  'zed.exe',
  'wscript.exe',
  'cscript.exe',
  'mshta.exe',
  'autohotkey.exe',
  'autohotkey32.exe',
  'autohotkey64.exe',
  'autohotkeyu64.exe',
  'wezterm-gui.exe',
  'alacritty.exe',
  'kitty.exe',
]);

function extractWindowsBasename(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/^"|"$/g, '');
  if (!trimmed) return '';
  const normalized = trimmed.replaceAll('\\', '/');
  return basename(normalized).toLowerCase();
}

/** Reject macOS display names targeting browsers, terminals, scripting hosts, or IDEs in launch_app. */
export function checkMacDesktopNameRole(app: string): void {
  const normalized = app
    .trim()
    .replace(/\.app$/i, '')
    .toLowerCase();
  if (
    /^(?:safari|google chrome|chrome|chromium|firefox|mozilla firefox|microsoft edge|edge|brave|brave browser|arc|opera|vivaldi|orion|duckduckgo|tor browser|waterfox|zen|zen browser)$/.test(
      normalized,
    )
  ) {
    throw new Error('Use the browser surface for this browser; native control is unavailable.');
  }
  if (
    /^(?:terminal|iterm|iterm2|ghostty|warp|kitty|alacritty|wezterm|hyper|tabby|rio|script editor|applescript editor|automator|shortcuts|hammerspoon|xcode|visual studio code|visual studio code - insiders|vs code|code|cursor|windsurf|zed|intellij idea|pycharm|webstorm|goland|clion|rider|android studio|sublime text)$/.test(
      normalized,
    )
  ) {
    throw new Error(
      'Use the task’s approved shell tools for terminal, scripting and development applications.',
    );
  }
}

/** Reject Windows desktop targets belonging to browsers, terminals/IDEs/scripting hosts, or raw UWP frame hosts. */
export function checkWindowsDesktopRole(info: {
  app?: string;
  name?: string;
  launchPath?: string;
  aumid?: string;
}): void {
  const candidates = [
    extractWindowsBasename(info.launchPath),
    extractWindowsBasename(info.app),
    extractWindowsBasename(info.name),
  ].filter(Boolean);
  const rawApp = (info.app ?? '').trim().toLowerCase();
  const rawName = (info.name ?? '').trim().toLowerCase();
  const rawAumid = (info.aumid ?? (rawApp.includes('!') ? rawApp : '')).trim().toLowerCase();
  const withExe = (token: string) => (token.endsWith('.exe') ? token : `${token}.exe`);

  if (
    candidates.includes('applicationframehost.exe') &&
    !rawAumid &&
    (!rawApp || extractWindowsBasename(rawApp) === 'applicationframehost.exe')
  ) {
    throw new Error('Target the specific application or AUMID rather than ApplicationFrameHost.exe.');
  }

  if (
    candidates.some((item) => WINDOWS_BROWSER_EXECUTABLES.has(item) || WINDOWS_BROWSER_EXECUTABLES.has(withExe(item))) ||
    /^(?:microsoft\.microsoftedge|chrome|google\.chrome|mozilla\.firefox|brave\.browser|opera\.|thebrowsercompany\.arc)/i.test(
      rawAumid,
    ) ||
    /^(?:google chrome|microsoft edge|mozilla firefox|brave|chromium|arc|vivaldi|opera)$/i.test(rawName)
  ) {
    throw new Error('Use the browser surface for this browser; native control is unavailable.');
  }

  if (
    candidates.some((item) => WINDOWS_CODE_EXECUTABLES.has(item) || WINDOWS_CODE_EXECUTABLES.has(withExe(item))) ||
    /^(?:microsoft\.windowsterminal|microsoft\.powershell|microsoft\.vscode|canonicalgroup|ubuntu|debian)/i.test(
      rawAumid,
    ) ||
    /^(?:windows terminal|command prompt|windows powershell|powershell|visual studio code|cursor|windsurf|zed)$/i.test(
      rawName,
    )
  ) {
    throw new Error(
      'Use the task’s approved shell tools for terminal, scripting and development applications.',
    );
  }
}
