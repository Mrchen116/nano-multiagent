# Build Crewden Desktop Windows x64 installer (Crewden-Desktop-Setup-x64.exe) and split archives.
param(
    [string]$Version = $env:RELEASE_VERSION,
    [string]$SourceCommit = '',
    [string]$BaseUrl = '',
    [string]$DefaultImOrigin = $env:CREWDEN_DEFAULT_IM_ORIGIN,
    [string]$UsageReceiverUrl = $env:CREWDEN_USAGE_RECEIVER_URL,
    [string]$UsageChannel = $(if ($env:CREWDEN_USAGE_CHANNEL) { $env:CREWDEN_USAGE_CHANNEL } else { 'official' }),
    [string]$UsageWriteToken = $env:CREWDEN_USAGE_WRITE_TOKEN,
    [switch]$UsageAllowPrivateHttp,
    [string]$OutDir = 'dist\desktop-windows-release',
    [string]$ExtraAppNote = '',
    [string]$CuaDriverArchive = '',
    [switch]$SkipCuaDriver,
    [switch]$VersionedReleaseBase,
    [switch]$SkipHostTests,
    [switch]$CompileOnly,
    [string]$PrivateInstallerPath
)

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

function Checked([string]$exe, [string[]]$arguments) {
    & $exe @arguments
    if ($LASTEXITCODE -ne 0) { throw "$exe exited with $LASTEXITCODE" }
}

$rawCommit = if ($SourceCommit) { $SourceCommit } else { 'HEAD' }
$resolvedCommit = (& git rev-parse --verify "$rawCommit^{commit}" 2>$null).Trim().ToLowerInvariant()
if ($LASTEXITCODE -ne 0 -or $resolvedCommit -notmatch '^[a-f0-9]{40}$') {
    throw "Invalid --SourceCommit '$SourceCommit': expected a valid git revision resolving to a 40-character commit SHA"
}
$SourceCommit = $resolvedCommit

$build = 'dist\desktop-windows-build'
$seedDir = Join-Path $build 'seed-archives'
New-Item -ItemType Directory -Force $build, $seedDir, $OutDir | Out-Null

# Inno Setup 6.7.1 on the Windows builder does not install this translation.
$zhMessages = Join-Path $build 'ChineseSimplified.isl'
$zhHash = '7d544b9bb1d142cfa11f2e5d3cc8abe2e55f8e066c5124e3772675aa236e1278'
if (!(Test-Path $zhMessages) -or (Get-FileHash -Algorithm SHA256 $zhMessages).Hash -ne $zhHash) {
    Checked 'curl.exe' @('--proto', '=https', '--proto-redir', '=https', '--retry', '3',
        '-fsSL', 'https://raw.githubusercontent.com/jrsoftware/issrc/cfdf48923178df4b4f040e038b423aa555a61ffc/Files/Languages/Unofficial/ChineseSimplified.isl',
        '-o', $zhMessages)
    if ((Get-FileHash -Algorithm SHA256 $zhMessages).Hash -ne $zhHash) {
        throw 'Unexpected SHA-256 for the Simplified Chinese Inno Setup translation'
    }
}

# The frontend imports the compiled product contracts from the workspace.
if ($VersionedReleaseBase -or !(Test-Path 'apps\node\lib\cli.js') -or !(Test-Path 'packages\dsh-trajectory-viewer\dist\index.html')) {
    Checked 'pnpm.cmd' @('build')
}

if ($VersionedReleaseBase -or !(Test-Path 'src\IM\frontend\dist\index.html')) {
    if ($VersionedReleaseBase -or !(Test-Path 'src\IM\frontend\node_modules')) {
        Checked 'npm.cmd' @('--prefix', 'src/IM/frontend', 'ci')
    }
    Checked 'npm.cmd' @('--prefix', 'src/IM/frontend', 'run', 'build')
}

$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$ref = @(
    '/nologo', '/platform:x64', '/optimize+', '/codepage:65001',
    '/win32manifest:packaging\windows-host\long-path.manifest',
    '/r:System.Web.Extensions.dll', '/r:System.Windows.Forms.dll',
    '/r:Microsoft.CSharp.dll', '/r:System.Management.dll'
)
Checked $csc ($ref + @('/target:winexe', "/out:$build\DesktopGatewayHost.exe", 'packaging\desktop\windows\DesktopGatewayHost.cs', 'packaging\windows-host\WindowsHostContract.generated.cs'))
Copy-Item 'packaging\desktop\windows\DesktopGatewayHost.exe.config' "$build\DesktopGatewayHost.exe.config" -Force
Copy-Item "$build\DesktopGatewayHost.exe" 'apps\node\lib\DesktopGatewayHost.exe' -Force
Copy-Item "$build\DesktopGatewayHost.exe.config" 'apps\node\lib\DesktopGatewayHost.exe.config' -Force
$jobRunnerRef = @('/nologo', '/platform:x64', '/optimize+', '/codepage:65001', '/target:exe', '/r:System.Web.Extensions.dll')
New-Item -ItemType Directory -Force 'packages\cli-runtime\lib' | Out-Null
Checked $csc ($jobRunnerRef + @("/out:$build\WindowsJobRunner.exe", 'packaging\windows-host\WindowsJobRunner.cs'))
Copy-Item "$build\WindowsJobRunner.exe" 'packages\cli-runtime\lib\WindowsJobRunner.exe' -Force

# The overwrite/uninstall test registers a standalone task on the packaging runner.
if (!$SkipHostTests -or $PrivateInstallerPath) {
    New-Item -ItemType Directory -Force 'dist\windows-build' | Out-Null
    Checked $csc ($ref + @('/target:winexe', '/out:dist\windows-build\GatewayHost.exe', 'packaging\windows-host\GatewayHost.cs', 'packaging\windows-host\WindowsHostContract.generated.cs'))
    Copy-Item 'packaging\windows-host\GatewayHost.exe.config' 'dist\windows-build\GatewayHost.exe.config' -Force
}

if (!$SkipHostTests) {
    Checked 'node' @('--test', 'apps/node/tests/desktop-windows-host.test.mjs')
    Checked 'node' @('--test', 'tests/integration/windows-job-runner.test.mjs')
    Checked 'cargo' @('test', '--manifest-path', 'apps/desktop/Cargo.toml')
}

Checked 'cargo' @('build', '--locked', '--manifest-path', 'apps/desktop/Cargo.toml', '--release')
Copy-Item 'apps\desktop\target\release\crewden-desktop.exe' "$build\CrewdenDesktop.exe" -Force
if ($CompileOnly) { return }

$wv2Bootstrapper = Join-Path $build 'MicrosoftEdgeWebView2Setup.exe'
if (!(Test-Path $wv2Bootstrapper)) {
    Checked 'curl.exe' @(
        '--proto', '=https', '--proto-redir', '=https', '--retry', '3',
        '-fsSL', 'https://go.microsoft.com/fwlink/p/?LinkId=2124703',
        '-o', $wv2Bootstrapper
    )
    if ((Get-Item $wv2Bootstrapper).Length -lt 500KB) {
        throw 'Downloaded MicrosoftEdgeWebView2Setup.exe is unexpectedly small'
    }
}

$placeholderInstaller = Join-Path $build 'placeholder-setup.exe'
Copy-Item "$build\CrewdenDesktop.exe" $placeholderInstaller -Force

# PR overwrite coverage needs two distinct policies but the exact same compiled host.
function New-DesktopInstaller {
    param([switch]$PrivatePolicy)
    if ($PrivatePolicy) {
        $BaseUrl = 'http://crewden-ci.local/releases/'
        $DefaultImOrigin = 'http://127.0.0.1:18712'
        $UsageReceiverUrl = 'http://127.0.0.1:18712/im/v1/usage/ingest'
        $UsageChannel = 'internal'
        $UsageWriteToken = 'private-smoke'
        $UsageAllowPrivateHttp = $true
    }
    $pyArgs = @(
        'scripts/build-desktop-archives.py',
        '--platform', 'desktop-win32-x64',
        '--out-dir', $seedDir,
        '--installer', $placeholderInstaller
    )
    if ($Version) { $pyArgs += @('--version', $Version) }
    if ($SourceCommit) { $pyArgs += @('--source-commit', $SourceCommit) }
    if ($BaseUrl) { $pyArgs += @('--base-url', $BaseUrl) }
    if ($VersionedReleaseBase) { $pyArgs += '--versioned-release-base' }
    if ($DefaultImOrigin) { $pyArgs += @('--default-im-origin', $DefaultImOrigin) }
    if ($UsageReceiverUrl) { $pyArgs += @('--usage-receiver-url', $UsageReceiverUrl, '--usage-channel', $UsageChannel) }
    if ($UsageAllowPrivateHttp) { $pyArgs += '--usage-allow-private-http' }
    if ($ExtraAppNote) { $pyArgs += @('--extra-app-note', $ExtraAppNote) }
    if ($CuaDriverArchive) { $pyArgs += @('--cua-driver-archive', $CuaDriverArchive) }
    if ($SkipCuaDriver) { $pyArgs += '--skip-cua-driver' }
    $previousUsageToken = $env:CREWDEN_USAGE_WRITE_TOKEN
    try {
        $env:CREWDEN_USAGE_WRITE_TOKEN = $UsageWriteToken
        Checked 'python' $pyArgs
    } finally { $env:CREWDEN_USAGE_WRITE_TOKEN = $previousUsageToken }

    $iscc = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
    if (!(Test-Path $iscc)) {
        $iscc = Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'
    }
    if (!(Test-Path $iscc)) {
        throw 'Inno Setup 6 (ISCC.exe) was not found'
    }
    $appVer = if ($Version -and $Version -match '^[0-9]+\.[0-9]+\.[0-9]+$') { $Version } else { '1.0.0' }
    Checked $iscc @("/DMyAppVersion=$appVer", "/O$resolvedOut", 'packaging\desktop\windows\CrewdenDesktop.iss')

    if (!(Test-Path $finalExe)) {
        throw "Expected installer output missing: $finalExe"
    }
}

$resolvedOut = (Resolve-Path $OutDir).Path
$finalExe = Join-Path $resolvedOut 'Crewden-Desktop-Setup-x64.exe'
if ($PrivateInstallerPath) {
    New-DesktopInstaller -PrivatePolicy
    Move-Item -LiteralPath $finalExe -Destination $PrivateInstallerPath
}
New-DesktopInstaller

foreach ($assetName in @('desktop-runtime-win32-x64.tar.gz', 'desktop-app-win32-x64.tar.gz', 'desktop-win32-x64.json')) {
    Copy-Item (Join-Path $seedDir $assetName) (Join-Path $resolvedOut $assetName) -Force
}
foreach ($cuaAsset in @('desktop-cua-driver-win32-x64.zip', 'desktop-cua-driver-win32-x64.json')) {
    if (Test-Path (Join-Path $seedDir $cuaAsset)) {
        Copy-Item (Join-Path $seedDir $cuaAsset) (Join-Path $resolvedOut $cuaAsset) -Force
    }
}
if (Test-Path (Join-Path $seedDir 'desktop-defaults.json')) {
    Copy-Item (Join-Path $seedDir 'desktop-defaults.json') (Join-Path $resolvedOut 'desktop-defaults.json') -Force
} elseif (Test-Path (Join-Path $resolvedOut 'desktop-defaults.json')) {
    Remove-Item -LiteralPath (Join-Path $resolvedOut 'desktop-defaults.json')
}

$installerHash = (Get-FileHash -Algorithm SHA256 $finalExe).Hash.ToLowerInvariant()
$installerSize = (Get-Item $finalExe).Length
$manifestObj = Get-Content -Raw -Encoding UTF8 (Join-Path $seedDir 'manifest.desktop-win32-x64.json') | ConvertFrom-Json
$manifestObj.installer.sha256 = $installerHash
$manifestObj.installer.size = $installerSize
$manifestJson = ($manifestObj | ConvertTo-Json -Depth 6) + "`n"
[System.IO.File]::WriteAllText((Join-Path $resolvedOut 'manifest.desktop-win32-x64.json'), $manifestJson, [System.Text.UTF8Encoding]::new($false))
