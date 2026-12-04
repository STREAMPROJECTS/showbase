param([string]$Installer = "artifacts/Showbase-lotomal-lab-Setup.exe")
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('showbase-original-install-' + [guid]::NewGuid().ToString('N'))
$env:SHOWBASE_INSTALL_TEST_ROOT = $root
$exe = (Resolve-Path -LiteralPath $Installer).Path
$process = Start-Process -FilePath $exe -ArgumentList '--verify-install' -WindowStyle Hidden -Wait -PassThru
if ($process.ExitCode -ne 0) { throw 'Isolated Host installation failed' }
$versions = @(Get-ChildItem -LiteralPath (Join-Path $root 'lotomal-lab') -Directory | Where-Object Name -Match '^\d+\.\d+\.\d+-[0-9A-F]+$')
if ($versions.Count -ne 1) { throw 'Expected one installed local Host' }
$env:SHOWBASE_ORIGINAL_TEST_RUNTIME = Join-Path $versions[0].FullName 'runtime'
$csc = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$probe = Join-Path $root 'OriginalWindowCheck.exe'
$fixture = (Resolve-Path -LiteralPath 'tests/fixtures/OriginalWindowCheck.cs').Path
& $csc /codepage:65001 /nologo /r:System.Windows.Forms.dll /r:System.Core.dll ('/out:' + $probe) $fixture
if ($LASTEXITCODE -ne 0) { throw 'Native UI probe compilation failed' }
$env:SHOWBASE_PROFILE = Join-Path $root 'native-profile'
$env:SHOWBASE_PLATFORM_PORT = '0'
& $probe $versions[0].FullName
if ($LASTEXITCODE -ne 0) { throw 'Native library check failed' }
node --test tests/lotomal-original.e2e.mjs tests/lotomal-original-grants.mjs
if ($LASTEXITCODE -ne 0) { throw 'Original Lotomal regression failed' }
