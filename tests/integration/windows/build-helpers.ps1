$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$refs = @('/nologo', '/platform:x64', '/optimize+', '/codepage:65001', '/target:winexe',
  '/win32manifest:packaging\windows-host\long-path.manifest',
  '/r:System.Web.Extensions.dll', '/r:System.Windows.Forms.dll', '/r:Microsoft.CSharp.dll', '/r:System.Management.dll')
& $csc @refs /out:apps\node\lib\GatewayHost.exe packaging\windows-host\GatewayHost.cs packaging\windows-host\WindowsHostContract.generated.cs
if ($LASTEXITCODE) { exit $LASTEXITCODE }
& $csc @refs /out:apps\node\lib\DesktopGatewayHost.exe packaging\desktop\windows\DesktopGatewayHost.cs packaging\windows-host\WindowsHostContract.generated.cs
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Copy-Item packaging/windows-host/GatewayHost.exe.config apps/node/lib/GatewayHost.exe.config -Force
Copy-Item packaging/desktop/windows/DesktopGatewayHost.exe.config apps/node/lib/DesktopGatewayHost.exe.config -Force
$jobRefs = @('/nologo', '/platform:x64', '/optimize+', '/codepage:65001', '/target:exe', '/r:System.Web.Extensions.dll')
New-Item -ItemType Directory -Force packages\cli-runtime\lib | Out-Null
& $csc @jobRefs /out:packages\cli-runtime\lib\WindowsJobRunner.exe packaging\windows-host\WindowsJobRunner.cs
if ($LASTEXITCODE) { exit $LASTEXITCODE }

# Vitest resolves paths beside the TypeScript source; spawned CLIs use compiled JS.
Copy-Item apps/node/lib/GatewayHost.exe,apps/node/lib/GatewayHost.exe.config,apps/node/lib/DesktopGatewayHost.exe,apps/node/lib/DesktopGatewayHost.exe.config apps/node/src/
Copy-Item packages/cli-runtime/lib/WindowsJobRunner.exe packages/cli-runtime/src/
