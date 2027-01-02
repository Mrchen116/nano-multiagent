# Exercise Crewden-Desktop-Setup-x64.exe per-user installation, seed extraction,
# bundled official Node 24.22.3, and DSH readiness with stripped PATH.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '../../..')

$out = (Resolve-Path 'dist\desktop-windows-release').Path
$manifestPath = Join-Path $out 'manifest.desktop-win32-x64.json'
$manifest = Get-Content -Raw $manifestPath | ConvertFrom-Json
$installer = Join-Path $out 'Crewden-Desktop-Setup-x64.exe'

if ((Get-Item $installer).Length -ne $manifest.installer.size) {
    throw 'Installer size does not match manifest.desktop-win32-x64.json'
}
$actualSha = (Get-FileHash -Algorithm SHA256 $installer).Hash.ToLowerInvariant()
if ($actualSha -ne $manifest.installer.sha256) {
    throw 'Installer SHA-256 does not match manifest.desktop-win32-x64.json'
}

$legacyShortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Crewden Desktop.lnk'
$legacyDesktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Crewden Desktop.lnk'
New-Item -ItemType Directory -Force (Split-Path $legacyShortcut), (Split-Path $legacyDesktopShortcut) | Out-Null
Set-Content -LiteralPath $legacyShortcut -Value 'legacy'
Set-Content -LiteralPath $legacyDesktopShortcut -Value 'legacy'

$proc = Start-Process -FilePath $installer -ArgumentList '/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES' -Wait -PassThru
if ($proc.ExitCode -ne 0) {
    throw "Crewden-Desktop-Setup-x64.exe failed with exit code $($proc.ExitCode)"
}

$installedExe = Join-Path $env:LOCALAPPDATA 'CrewdenDesktop\bin\CrewdenDesktop.exe'
if (!(Test-Path $installedExe)) {
    throw "Installed binary missing at $installedExe"
}
$shortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Crewden.lnk'
if (!(Test-Path $shortcut)) {
    throw "Start Menu shortcut missing at $shortcut"
}
$desktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Crewden.lnk'
if (!(Test-Path $desktopShortcut)) {
    throw "Default Desktop shortcut missing at $desktopShortcut"
}
if ((Test-Path $legacyShortcut) -or (Test-Path $legacyDesktopShortcut)) {
    throw 'Legacy Crewden Desktop shortcuts were not removed during upgrade'
}
Remove-Item -LiteralPath $desktopShortcut -Force
$noIconProc = Start-Process -FilePath $installer -ArgumentList '/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES', '/MERGETASKS="!desktopicon"' -Wait -PassThru
if ($noIconProc.ExitCode -ne 0) {
    throw "Crewden-Desktop-Setup-x64.exe (!desktopicon) failed with exit code $($noIconProc.ExitCode)"
}
if (Test-Path $desktopShortcut) {
    throw "Desktop shortcut was unexpectedly recreated when /MERGETASKS=!desktopicon was passed"
}
$uriCmd = (Get-Item 'HKCU:\Software\Classes\crewden-desktop\shell\open\command').GetValue('')
if (!$uriCmd.Contains('CrewdenDesktop.exe')) {
    throw "URI protocol registration unexpected: $uriCmd"
}

$tmpBase = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
$isoRoot = Join-Path $tmpBase "CrewdenDesktopSmoke-$([guid]::NewGuid().ToString('N').Substring(0,8))"
$remoteIsoRoot = Join-Path $tmpBase "CrewdenDesktopRemoteSmoke-$([guid]::NewGuid().ToString('N').Substring(0,8))"
New-Item -ItemType Directory -Force $isoRoot, $remoteIsoRoot | Out-Null
$savedPath = $env:PATH
$savedFallback = $env:IM_OFFICIAL_RELEASE_FALLBACK
$hostProc = $null
$remoteProc = $null
try {
    $env:IM_OFFICIAL_RELEASE_FALLBACK = '0'
    $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\Wbem;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
    $errLog = Join-Path $isoRoot 'host-stderr.log'
    $hostProc = Start-Process -FilePath $installedExe -ArgumentList '--isolated-root', $isoRoot, '--headless-host' -RedirectStandardError $errLog -PassThru
    $stateFile = Join-Path $isoRoot 'desktop\host-state.json'
    $connection = $null
    $status = $null
    $lastProbeError = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(300)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($hostProc.HasExited) {
            $errText = if (Test-Path $errLog) { Get-Content -Raw $errLog } else { '' }
            throw "CrewdenDesktop headless host exited prematurely ($($hostProc.ExitCode)): $errText"
        }
        try {
            if (!$connection -and (Test-Path $stateFile)) {
                $connection = Get-Content -Raw $stateFile | ConvertFrom-Json
            }
            if ($connection) {
                $status = Invoke-RestMethod -TimeoutSec 2 -Headers @{ 'x-crewden-reload-token' = $connection.reload_token } -Uri "http://127.0.0.1:$($connection.port)/desktop/internal/status"
            }
        } catch {
            $lastProbeError = $_.Exception.Message
        }
        if ($status.seed_error) { throw "Desktop seed preparation failed: $($status.seed_error)" }
        if ($status.solo_startup_error) { throw "Desktop Solo startup failed: $($status.solo_startup_error)" }
        if ($status.ready) { break }
        Start-Sleep -Seconds 1
    }
    if (!$status.ready) { throw "Desktop Solo preparation timed out after 300s. Last probe error: $lastProbeError" }

    $soloLoopback = "http://127.0.0.1:$($connection.port)"
    $null = Invoke-WebRequest "$soloLoopback/desktop/bootstrap?nonce=$($connection.boot_nonce)" -UseBasicParsing -SessionVariable soloSession
    $soloCtx = Invoke-RestMethod "$soloLoopback/desktop/v1/context" -WebSession $soloSession
    if ($soloCtx.workspace_mode -ne 'solo' -or $soloCtx.solo_startup_state -ne 'ready') {
        throw "Expected default Solo workspace ready, got $($soloCtx | ConvertTo-Json -Compress)"
    }
    $soloPidPath = Join-Path $isoRoot 'nano\solo-im\.solo-im.pid'
    if (!(Test-Path $soloPidPath)) { throw "Expected Solo IM pid marker at $soloPidPath" }
    $soloPidObj = Get-Content -Raw $soloPidPath | ConvertFrom-Json

    $versionRoot = Join-Path $isoRoot "desktop\versions\$($manifest.sha256)"
    $bundledNode = Join-Path $versionRoot 'runtime\node.exe'
    if (!(Test-Path $bundledNode)) { throw "Unpacked bundled node.exe missing at $bundledNode" }

    $nodeVer = (& $bundledNode -v).Trim()
    if ($nodeVer -ne 'v24.22.3') { throw "Expected bundled Node v24.22.3, got $nodeVer" }

    & $bundledNode "$versionRoot\apps\node\lib\cli.js" --help | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Bundled Node CLI failed --help' }

    & $bundledNode "$versionRoot\runtime\layout.mjs" verify $versionRoot
    if ($LASTEXITCODE -ne 0) { throw 'Bundled layout.mjs verify failed' }

    $probeDir = Join-Path $isoRoot 'dsh-probe'
    New-Item -ItemType Directory -Force $probeDir | Out-Null
    Copy-Item 'packaging\windows\smoke.mjs' "$probeDir\probe.mjs" -Force
    & $bundledNode "$probeDir\probe.mjs" $versionRoot "$probeDir\home"
    if ($LASTEXITCODE -ne 0) { throw 'Bundled DSH probe failed' }

    $null = Start-Process -FilePath $installedExe -ArgumentList '--isolated-root', $isoRoot, '--stop' -Wait -PassThru
    if (!$hostProc.WaitForExit(45000)) { throw 'Desktop Solo host did not exit within 45s after --stop' }
    if (Test-Path $soloPidPath) { throw "Solo IM pid marker survived --stop: $soloPidPath" }
    if (Get-Process -Id $soloPidObj.pid -ErrorAction SilentlyContinue) {
        throw "Solo IM process $($soloPidObj.pid) survived --stop"
    }

    # Remote --im-origin regression: verify login viewport layout, native window bounds, and managed node lifecycle.
    $remoteErrLog = Join-Path $remoteIsoRoot 'host-stderr.log'
    $remoteProc = Start-Process -FilePath $installedExe -ArgumentList '--isolated-root', $remoteIsoRoot, '--im-origin', 'http://127.0.0.1:18799', '--headless-host' -RedirectStandardError $remoteErrLog -PassThru
    $remoteStateFile = Join-Path $remoteIsoRoot 'desktop\host-state.json'
    $remoteConn = $null
    $remoteStatus = $null
    $remoteDeadline = [DateTime]::UtcNow.AddSeconds(180)
    while ([DateTime]::UtcNow -lt $remoteDeadline) {
        if ($remoteProc.HasExited) {
            $errText = if (Test-Path $remoteErrLog) { Get-Content -Raw $remoteErrLog } else { '' }
            throw "CrewdenDesktop remote headless host exited prematurely ($($remoteProc.ExitCode)): $errText"
        }
        try {
            if (!$remoteConn -and (Test-Path $remoteStateFile)) {
                $remoteConn = Get-Content -Raw $remoteStateFile | ConvertFrom-Json
            }
            if ($remoteConn) {
                $remoteStatus = Invoke-RestMethod -TimeoutSec 2 -Headers @{ 'x-crewden-reload-token' = $remoteConn.reload_token } -Uri "http://127.0.0.1:$($remoteConn.port)/desktop/internal/status"
            }
        } catch {}
        if ($remoteStatus.seed_error) { throw "Remote seed preparation failed: $($remoteStatus.seed_error)" }
        if ($remoteStatus.ready) { break }
        Start-Sleep -Seconds 1
    }
    if (!$remoteStatus.ready) { throw 'Remote Desktop host preparation timed out' }

    & $bundledNode 'src/IM/frontend/tests/desktop-login-viewport.mjs' $remoteStateFile
    if ($LASTEXITCODE -ne 0) { throw 'Packaged Desktop login viewport regression' }

    $null = Start-Process -FilePath $installedExe -ArgumentList '--isolated-root', $remoteIsoRoot, '--stop' -Wait -PassThru
    if (!$remoteProc.WaitForExit(30000)) { throw 'Remote Desktop host did not exit within 30s after --stop' }

    & './packaging/desktop/windows/window-size-smoke.ps1' $installedExe $isoRoot
    & $bundledNode 'apps/desktop/tests/node-lifecycle.mjs' $installedExe $versionRoot
    if ($LASTEXITCODE -ne 0) { throw 'Desktop managed node lifecycle regression' }
} finally {
    $env:PATH = $savedPath
    if ($null -eq $savedFallback) { Remove-Item Env:\IM_OFFICIAL_RELEASE_FALLBACK -ErrorAction SilentlyContinue } else { $env:IM_OFFICIAL_RELEASE_FALLBACK = $savedFallback }
    if ($hostProc -and !$hostProc.HasExited) { Stop-Process -Id $hostProc.Id -Force -ErrorAction SilentlyContinue }
    if ($remoteProc -and !$remoteProc.HasExited) { Stop-Process -Id $remoteProc.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $isoRoot -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $remoteIsoRoot -Recurse -Force -ErrorAction SilentlyContinue
}

if ($env:RUNNER_ENVIRONMENT -eq 'github-hosted') {
    & "$PSScriptRoot/install-location.ps1"
}
