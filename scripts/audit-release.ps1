param(
    [Parameter(Mandatory)][string]$Assets,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Commit
)
$ErrorActionPreference = 'Stop'
$assetsRoot = (Resolve-Path -LiteralPath $Assets).Path
$manifest = Get-Content -Raw -LiteralPath (Join-Path $assetsRoot 'build-manifest.json') | ConvertFrom-Json
if ($manifest.commit -ne $Commit -or $manifest.dirty -ne $false) { throw 'Release provenance mismatch' }
$shallow = git rev-parse --is-shallow-repository
if ($LASTEXITCODE -ne 0 -or $shallow -ne 'false') { throw 'Full Git history is required' }
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/')
$work = Join-Path $tempRoot ('showbase-release-audit-' + [guid]::NewGuid().ToString('N'))
$previousRoot = $env:SHOWBASE_INSTALL_TEST_ROOT
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $zip = Join-Path $work 'gitleaks.zip'
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -OutFile $zip -Uri 'https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_windows_x64.zip'
    if ((Get-FileHash -LiteralPath $zip).Hash -ne 'd29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e') {
        throw 'Gitleaks download checksum mismatch'
    }
    Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $work 'tool')
    $scanner = Join-Path $work 'tool/gitleaks.exe'
    & $scanner git --redact=100 --no-banner "--log-opts=$Commit" .
    if ($LASTEXITCODE -ne 0) { throw 'Public Git ancestry scan failed' }

    $env:SHOWBASE_INSTALL_TEST_ROOT = Join-Path $work 'installed'
    $installed = Start-Process -FilePath (Join-Path $assetsRoot 'Showbase-Alpha-Setup.exe') -ArgumentList '--verify-install' -WindowStyle Hidden -PassThru -Wait
    if ($installed.ExitCode -ne 0) { throw 'Isolated installer verification failed' }
    $files = @(Get-ChildItem -LiteralPath $env:SHOWBASE_INSTALL_TEST_ROOT -Recurse -Force -File)
    if ('ShowbaseHost.exe' -notin $files.Name -or 'supervisor.mjs' -notin $files.Name) { throw 'Host payload missing' }
    $privateNames = '^(device\.key|invites\.json(?:\.tmp)?|\.env(?:\..*)?|\.dev\.vars(?:\..*)?|.*\.sqlite(?:3|-wal|-shm)?|session-https-.*\.bin|.*\.(?:dpapi|pfx|p12))$'
    if ($files.Name -match $privateNames) { throw 'Unexpected private configuration or room data in installer' }
    foreach ($folder in @($env:SHOWBASE_INSTALL_TEST_ROOT, $assetsRoot)) {
        & $scanner dir --redact=100 --no-banner --max-archive-depth 2 $folder
        if ($LASTEXITCODE -ne 0) { throw 'Packaged file scan failed' }
    }
    node scripts/scan-packaged-credentials.mjs $env:SHOWBASE_INSTALL_TEST_ROOT $assetsRoot
    if ($LASTEXITCODE -ne 0) { throw 'Packaged byte scan failed' }
    Write-Output "PASS Gitleaks 8.30.1, history through $Commit, $($files.Count) installed files and release assets"
} finally {
    $env:SHOWBASE_INSTALL_TEST_ROOT = $previousRoot
    $resolved = (Resolve-Path -LiteralPath $work).Path
    if ($resolved -ne $work -or (Split-Path -Parent $resolved) -ne $tempRoot) {
        throw 'Unexpected audit directory'
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
