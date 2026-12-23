$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$refs = @('/nologo', '/platform:x64', '/optimize+', '/codepage:65001', '/target:winexe',
  '/r:System.Web.Extensions.dll', '/r:System.Windows.Forms.dll', '/r:Microsoft.CSharp.dll', '/r:System.Management.dll')
& $csc @refs /out:apps\node\lib\GatewayHost.exe packaging\windows-host\GatewayHost.cs packaging\windows-host\WindowsHostContract.generated.cs
if ($LASTEXITCODE) { exit $LASTEXITCODE }
& $csc @refs /out:apps\node\lib\DesktopGatewayHost.exe packaging\desktop\windows\DesktopGatewayHost.cs packaging\windows-host\WindowsHostContract.generated.cs
if ($LASTEXITCODE) { exit $LASTEXITCODE }

# Vitest resolves paths beside the TypeScript source; spawned CLIs use compiled JS.
Copy-Item apps/node/lib/GatewayHost.exe,apps/node/lib/DesktopGatewayHost.exe apps/node/src/
