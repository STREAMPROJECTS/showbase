param([Parameter(Mandatory=$true)][string]$Previous,[string]$Version,[switch]$PublicChannel)
$ErrorActionPreference='Stop'
if(!$Version){ $Version=(Get-Content -Raw -LiteralPath package.json | ConvertFrom-Json).version }
$assetsTask=Join-Path "artifacts/releases" ("v"+$Version)
$root=Join-Path $PWD ('dist/publication-audit/upgrade-'+[guid]::NewGuid().ToString('N'))
$env:SHOWBASE_INSTALL_TEST_ROOT=$root
$previousSetup = (Resolve-Path -LiteralPath $Previous).Path
$candidateSetup = (Resolve-Path -LiteralPath (Join-Path $assetsTask 'Showbase-Alpha-Setup.exe')).Path
# The published 0.2.0 binary used 0.0.0.0 in its Windows version resource.
$legacyFixture = (Get-FileHash -LiteralPath $previousSetup).Hash -eq '26a90b3e6913b7f7f7cede8174311c0be3d7dcfce99de8658d223ba04466236b'
$previousVersion = if ($legacyFixture) { '0.2.0' } else { [Version]::Parse([Diagnostics.FileVersionInfo]::GetVersionInfo($previousSetup).FileVersion).ToString(3) }
if ([Version]$previousVersion -ge [Version]$Version) { throw 'Expected an older baseline' }
function Assert-SignedInstaller($path, $expectedVersion) {
 $folder = Split-Path -Parent $path
 $bytes = [IO.File]::ReadAllBytes((Join-Path $folder 'updates.json'))
 $signature = [IO.File]::ReadAllBytes((Join-Path $folder 'updates.sig'))
 $rsa = [Security.Cryptography.RSA]::Create()
 try {
  $rsa.FromXmlString((Get-Content -LiteralPath 'apps/desktop/assets/release-public.xml' -Raw))
  if (!$rsa.VerifyData($bytes,$signature,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)) { throw 'Invalid release manifest signature' }
 } finally { $rsa.Dispose() }
 $m = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
 if ($m.version -ne $expectedVersion -or $m.platform -ne 'windows-x64' -or $m.bytes -ne (Get-Item -LiteralPath $path).Length -or $m.sha256 -ne (Get-FileHash -LiteralPath $path).Hash) { throw 'Unexpected installer in release verification' }
}
# Retain the original standalone 0.2.0 regression fixture, pinned to its published digest.
if (!$legacyFixture) {
 Assert-SignedInstaller $previousSetup $previousVersion
}
Assert-SignedInstaller $candidateSetup $Version
foreach($setup in @($previousSetup,$candidateSetup)){
 $result=Start-Process -FilePath $setup -ArgumentList '--verify-install' -PassThru -Wait -WindowStyle Hidden
 if($result.ExitCode){throw 'Installer failed'}
}
$versions=@(Get-ChildItem $root -Directory | Where-Object { $_.Name -like ($Version+'-*') -or $_.Name -like ($previousVersion+'-*') })
if($versions.Count -ne 2){throw 'Previous installation missing'}
$new=$versions|Where-Object Name -Like ($Version+'-*')
$asm=[Reflection.Assembly]::LoadFile((Join-Path $new.FullName 'ShowbaseHost.exe'))
$verify=$asm.GetType('Showbase.Updates').GetMethod('Verify',[Reflection.BindingFlags]'Static, NonPublic')
$raw=[IO.File]::ReadAllBytes((Resolve-Path (Join-Path $assetsTask 'updates.json')))
$sig=[IO.File]::ReadAllBytes((Resolve-Path (Join-Path $assetsTask 'updates.sig')))
$verified=$verify.Invoke($null,@($raw,$sig,('v'+$Version)))
if($verified.sha256 -ne (Get-FileHash (Join-Path $new.FullName 'Showbase-Alpha-Setup.exe')).Hash.ToLowerInvariant()){throw 'Installed digest mismatch'}
$target=$asm.GetType('Showbase.Updates')
$flags=[Reflection.BindingFlags]'Static, NonPublic'
$launch=$target.GetMethod('LaunchVerified',$flags)
# Reflection does not fill optional parameters; 0.5.0 added the installer arguments.
$launchArgs={ param([string]$path,$m) if($launch.GetParameters().Count -eq 3){ ,@($path,$m,'') } else { ,@($path,$m) } }
# Exercise the final launch gate independently of same-version rejection.
$verified.version='99.0.0'
$verified.expiresUtc='2001-01-01T00:00:00Z'
$denied=$false
try { $launch.Invoke($null,(& $launchArgs 'missing-test-installer' $verified)) } catch { $denied=$_.Exception.InnerException -is [IO.InvalidDataException] }
if(!$denied){throw 'Expired manifest passed launch gate'}
$verified.version=$Version
$verified.expiresUtc=[DateTime]::UtcNow.AddHours(1).ToString("yyyy-MM-ddTHH:mm:ssZ")
$denied=$false
try { $launch.Invoke($null,(& $launchArgs 'missing-test-installer' $verified)) } catch { $denied=$_.Exception.InnerException -is [IO.InvalidDataException] }
if(!$denied){throw 'Same-version installer passed launch gate'}
$verified.version=$previousVersion
$denied=$false
try { $launch.Invoke($null,(& $launchArgs 'missing-test-installer' $verified)) } catch { $denied=$_.Exception.InnerException -is [IO.InvalidDataException] }
if(!$denied){throw 'Downgrade passed launch gate'}
$verified.version='99.0.0'
$changed=Join-Path $root 'changed-candidate.bin'
[IO.File]::WriteAllBytes($changed,([byte[]](1,2,3)))
$verified.bytes=3
$denied=$false
try { $launch.Invoke($null,(& $launchArgs $changed $verified)) } catch { $causeTask=$_.Exception.GetBaseException(); $denied=$causeTask -is [Security.Cryptography.CryptographicException]; if(!$denied){throw $causeTask} }
if(!$denied){throw 'Modified installer passed launch gate'}
$raw[4]=$raw[4] -bxor 1
$denied=$false
try{$null=$verify.Invoke($null,@($raw,$sig,('v'+$Version)))}catch{$denied=$true}
if(!$denied){throw 'Invalid signature accepted'}
$bad=Get-ChildItem $new.FullName -Recurse -File | Where-Object Name -Match '^(\.env(\..*)?|device\.key|invites\.json|.*\.sqlite.*|.*\.(pem|pfx)|host\.json|local-port|session-https-.*\.bin|join-route\.json)$'
if($bad){throw 'Private runtime data in release'}
Write-Output 'PASS two builds, previous program retained, signature accepted, edited manifest refused, private filenames absent'
$older=$versions | Where-Object Name -Like ($previousVersion+'-*')
if ($PublicChannel) {
 $previousAssembly = [Reflection.Assembly]::LoadFile((Join-Path $older.FullName 'ShowbaseHost.exe'))
 $check = $previousAssembly.GetType('Showbase.Updates').GetMethod('Check',$flags)
 $pending = $check.Invoke($null,@())
 $published = $pending.GetAwaiter().GetResult()
 if ($published.version -ne $Version -or $published.sha256 -ne (Get-FileHash -LiteralPath $candidateSetup).Hash) {
  throw 'Previous Windows client did not discover the published signed update'
 }
 Write-Output "PASS installed $previousVersion discovered the signed public $Version update"
}
node scripts/desktop-rollback-test.mjs $older.FullName $new.FullName
if($LASTEXITCODE){throw 'Runtime rollback test failed'}
node scripts/desktop-restore-test.mjs $new.FullName
if($LASTEXITCODE){throw 'Installed games did not come back after the update'}
Write-Output $new.FullName
