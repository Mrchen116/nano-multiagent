# Run after the default-location smoke on a disposable Windows account.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable Windows user required' }
if ($env:NANO_INSTALL_ROOT -or $env:CREWDEN_DESKTOP_HOME -or $env:CREWDEN_WEBVIEW_DATA_DIR) {
    throw 'Storage overrides would hide an installation regression'
}
$out = (Resolve-Path 'dist/desktop-windows-release').Path
$installer = Join-Path $out 'Crewden-Desktop-Setup-x64.exe'
$flags = @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART')
$registration = 'HKCU:\Software\Crewden\Desktop'
$default = Join-Path $env:LOCALAPPDATA 'CrewdenDesktop\bin'
$base = "D:\Crewden Test $([guid]::NewGuid().ToString('N').Substring(0,6))"
$data = Join-Path $base 'data'
$exe = Join-Path $base 'CrewdenDesktop.exe'
function Run-Setup($file, $extra = @(), [switch]$reject) {
    $p = Start-Process $file -ArgumentList ($flags + $extra) -PassThru -Wait
    if (($p.ExitCode -ne 0) -ne $reject.IsPresent) { throw "Unexpected exit $($p.ExitCode) from $file $extra" }
}
function Wait-Desktop($previousPid) {
    $deadline = [datetime]::UtcNow.AddMinutes(4)
    do {
        $state = Get-Content -Raw "$data\desktop\host-state.json" -ErrorAction SilentlyContinue | ConvertFrom-Json
        if ($state.ready -and $state.pid -ne $previousPid -and (Get-Process -Id $state.pid).Path -eq $exe -and
            (Test-Path "$data\nano\connections\solo-local\config.yaml") -and (Test-Path "$data\webview\EBWebView")) {
            Write-Host "Ready pid=$($state.pid) location=$exe"
            return $state
        }
        Start-Sleep -Milliseconds 500
    } while ([datetime]::UtcNow -lt $deadline)
    throw 'Installed Desktop did not start in the selected location'
}

# Existing default installation without a layout key must stay in place.
Run-Setup $installer @('/DIR="' + $base + '"') -reject
Run-Setup $installer
if (!(Test-Path "$default\CrewdenDesktop.exe") -or (Test-Path $exe)) { throw 'Default installation moved' }
Run-Setup "$default\unins000.exe"
$occupied = New-Item -Type Directory -Path "$env:RUNNER_TEMP\occupied"
$acl = (Get-Acl $occupied.FullName).Sddl
Run-Setup $installer @('/DIR="' + $occupied.FullName + '"') -reject
if ((Get-Acl $occupied.FullName).Sddl -ne $acl) { throw 'Installer changed an existing folder ACL' }
Set-Content "$occupied\keep.txt" 'unrelated'
Run-Setup $installer @('/DIR="' + $occupied.FullName + '"') -reject
if ((Get-Content "$occupied\keep.txt") -ne 'unrelated') { throw 'Unrelated directory changed' }
$fsKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem'
$hadLongPaths = $null -ne (Get-ItemProperty $fsKey -Name LongPathsEnabled -ErrorAction SilentlyContinue)
$prevLongPaths = if ($hadLongPaths) { (Get-ItemPropertyValue $fsKey -Name LongPathsEnabled) } else { $null }
$tooLongRoot = "D:\CrewdenLong-$([guid]::NewGuid().ToString('N').Substring(0,6))"
$tooLong = "$tooLongRoot\" + ('a' * 40) + '\' + ('b' * 40) + '\bin'
$over248 = "$tooLongRoot\" + ('a' * 90) + '\' + ('b' * 90) + '\' + ('c' * 90) + '\bin'
try {
    Set-ItemProperty -Path $fsKey -Name LongPathsEnabled -Type DWord -Value 0
    $hostExe = (Resolve-Path 'dist/desktop-windows-build/DesktopGatewayHost.exe').Path
    foreach ($candidate in @($tooLong, $over248)) {
        $probe = Start-Process $hostExe -ArgumentList @('prepare-install', $candidate) -PassThru -Wait
        if ($probe.ExitCode -ne 2) { throw "Expected exit code 2 for long path ($($candidate.Length) chars), got $($probe.ExitCode)" }
    }
    Run-Setup $installer @('/DIR="' + $tooLong + '"') -reject
    if (Test-Path $tooLongRoot) { throw 'Installer created an overly long directory while LongPathsEnabled is off' }
} finally {
    if ($hadLongPaths) { Set-ItemProperty -Path $fsKey -Name LongPathsEnabled -Type DWord -Value $prevLongPaths }
    else { Remove-ItemProperty -Path $fsKey -Name LongPathsEnabled -ErrorAction SilentlyContinue }
    if (Test-Path $tooLongRoot) { Remove-Item -LiteralPath $tooLongRoot -Recurse -Force -ErrorAction SilentlyContinue }
}

$env:IM_OFFICIAL_RELEASE_FALLBACK = '0'
$env:IM_NODE_RELEASE_DIR = (New-Item -Type Directory -Path "$env:RUNNER_TEMP\location-release").FullName
try {
    Run-Setup $installer @('/DIR="' + $base + '"')
    if ((Get-ItemPropertyValue $registration DataRoot) -ne $data) { throw 'Incorrect data registration' }
    $app = Start-Process $exe -PassThru
    $state = Wait-Desktop 0
    $conn = "$data\nano\connections\solo-local"
    $config = "$conn\config.yaml"
    $owner = (Get-Content -Raw "$data\desktop\sessions.json" | ConvertFrom-Json).by_origin.'solo://local'.owner_id
    if (!$owner) { throw 'Expected a signed-in Solo account' }
    $identity = (Select-String -Path $config -Pattern 'node_id:').Line
    if (!$identity -or !(Test-Path "$data\nano\solo-im\im_service.sqlite3") -or
        !(Test-Path "$data\nano\solo-im\uploads") -or !(Test-Path "$data\desktop\runtimes\*") -or
        !(Test-Path "$data\desktop\versions\*\runtime\node.exe") -or !(Test-Path "$data\desktop\sessions.json")) {
        throw 'Missing custom installation runtime or Solo data'
    }
    $ws = & node --input-type=module -e "import {NodeConfiguration} from './apps/node/lib/configuration.js'; console.log((await NodeConfiguration.read(process.argv[1])).defaultWorkspace('fixture'))" "$config"
    if ($LASTEXITCODE -or $ws -ne "$conn\workspaces\fixture") { throw "Default workspace used $ws" }
    $workspace = New-Item -ItemType Directory -Force $ws
    Set-Content "$workspace\keep.txt" 'workspace'
    # Advertise a shell update on the disposable local IM. Use the real verified
    # installer from cache, avoiding downloads and any contact with production.
    $manifest = Get-Content -Raw "$out\manifest.desktop-win32-x64.json" | ConvertFrom-Json
    $manifest.shell_protocol++
    $cache = New-Item -ItemType Directory -Force "$data\desktop\cache\installers"
    Copy-Item $installer "$cache\$($manifest.installer.sha256)-Crewden-Desktop-Setup-x64.exe"
    $offer = "$env:IM_NODE_RELEASE_DIR\manifest.desktop-win32-x64.json"
    $manifest | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8NoBOM $offer
    $url = "http://127.0.0.1:$($state.port)"
    $null = Invoke-WebRequest "$url/desktop/bootstrap?nonce=$($state.boot_nonce)" -SessionVariable web
    $post = @{WebSession=$web; Method='Post'; ContentType='application/json'}
    $snapshot = Invoke-RestMethod "$url/desktop/v1/updater/check" @post -Body '{"manual":true}'
    if ($snapshot.phase -ne 'installer_ready') { throw "Installer not ready: $($snapshot.phase) $($snapshot.error_code)" }
    Remove-Item $offer
    $null = Invoke-RestMethod "$url/desktop/v1/updater/open-installer" @post -Body '{}'
    if (!$app.WaitForExit(60000)) { throw 'Update failed to stop original Desktop' }
    $new = Wait-Desktop $state.pid
    if ((Get-Content -Raw "$data\desktop\sessions.json" | ConvertFrom-Json).by_origin.'solo://local'.owner_id -ne $owner -or
        (Select-String -Path $config -Pattern 'node_id:').Line -ne $identity -or
        (Get-Content "$workspace\keep.txt") -ne 'workspace' -or (Test-Path "$default\CrewdenDesktop.exe")) {
        throw 'Update lost the original node, workspace or program location'
    }
    Write-Host 'Installer update reopened on D: with the same Solo node and workspace'
    $stop = Start-Process $exe -ArgumentList '--stop' -Wait -PassThru
    if ($stop.ExitCode) { throw 'Custom installation failed to stop' }
    Run-Setup "$base\unins000.exe"
    if ((Test-Path $exe) -or (Test-Path "$conn\.desktop-active.json") -or
        !(Test-Path $config) -or !(Test-Path "$workspace\keep.txt") -or
        (Get-ItemProperty $registration -Name DataRoot -ErrorAction SilentlyContinue)) { throw 'Bad custom uninstall' }
    Write-Host 'Uninstall removed custom ownership and retained data'
} finally {
    Remove-Item Env:\IM_NODE_RELEASE_DIR, Env:\IM_OFFICIAL_RELEASE_FALLBACK -ErrorAction SilentlyContinue
}
