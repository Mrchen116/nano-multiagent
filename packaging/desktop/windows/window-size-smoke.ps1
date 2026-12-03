param([string]$InstalledExe, [string]$IsolatedRoot)
$ErrorActionPreference = 'Stop'

# WM_GETMINMAXINFO is what Windows asks a native window before dragging its border.
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CrewdenWindowBounds {
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, [Out] int[] rect);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, [Out] int[] rect);
    [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeoutW(
        IntPtr window, uint message, IntPtr wParam, [In, Out] int[] minMaxInfo,
        uint flags, uint timeout, out IntPtr result);
}
'@
Add-Type -AssemblyName System.Windows.Forms
$proc = Start-Process -FilePath $InstalledExe -ArgumentList '--isolated-root', $IsolatedRoot, '--im-origin', 'http://127.0.0.1:18712' -PassThru
$previousDpi = [CrewdenWindowBounds]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
try {
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        $proc.Refresh()
        if ($proc.HasExited) { throw "Desktop exited before creating its native window: $($proc.ExitCode)" }
        $window = $proc.MainWindowHandle
        if ($window -ne [IntPtr]::Zero -and $proc.MainWindowTitle -eq 'Crewden') {
            $bounds = [int[]]::new(10)
            $result = [IntPtr]::Zero
            if ([CrewdenWindowBounds]::SendMessageTimeoutW($window, 0x24, [IntPtr]::Zero, $bounds, 2, 3000, [ref]$result) -ne [IntPtr]::Zero) {
                $scale = [CrewdenWindowBounds]::GetDpiForWindow($window) / 96.0
                $work = [System.Windows.Forms.Screen]::FromHandle($window).WorkingArea
                $client = [int[]]::new(4)
                $frame = [int[]]::new(4)
                if (![CrewdenWindowBounds]::GetClientRect($window, $client) -or ![CrewdenWindowBounds]::GetWindowRect($window, $frame)) {
                    throw 'Could not measure the installed Desktop window frame'
                }
                $chromeWidth = $frame[2] - $frame[0] - $client[2]
                $chromeHeight = $frame[3] - $frame[1] - $client[3]
                $wantWidth = [Math]::Min($work.Width, [Math]::Round(900 * $scale) + $chromeWidth)
                $wantHeight = [Math]::Min($work.Height, [Math]::Round(600 * $scale) + $chromeHeight)
                if ([Math]::Abs($bounds[6] - $wantWidth) -le 1 -and [Math]::Abs($bounds[7] - $wantHeight) -le 1) {
                    Write-Host "Native minimum $($bounds[6])x$($bounds[7]) fits $($work.Width)x$($work.Height) at scale $scale"
                    return
                }
            }
        }
        Start-Sleep -Milliseconds 300
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Incorrect native window minimum or unresponsive window. Last WM_GETMINMAXINFO: $bounds"
} finally {
    [void][CrewdenWindowBounds]::SetThreadDpiAwarenessContext($previousDpi)
    if (!$proc.HasExited) {
        & $InstalledExe '--isolated-root' $IsolatedRoot '--stop'
        if (!$proc.WaitForExit(10000)) { $proc.Kill() }
    }
}
