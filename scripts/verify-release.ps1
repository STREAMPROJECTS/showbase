param([Parameter(Mandatory=$true)][string]$Previous,[string]$Version)
$ErrorActionPreference='Stop'
if(!$Version){ $Version=(Get-Content -Raw -LiteralPath package.json | ConvertFrom-Json).version }
$assetsTask=Join-Path "artifacts/releases" ("v"+$Version)
$root=Join-Path $PWD ('dist/publication-audit/upgrade-'+[guid]::NewGuid().ToString('N'))
$env:SHOWBASE_INSTALL_TEST_ROOT=$root
if((Get-FileHash -LiteralPath $Previous).Hash.ToLowerInvariant() -ne '26a90b3e6913b7f7f7cede8174311c0be3d7dcfce99de8658d223ba04466236b'){throw 'Unexpected previous installer digest'}
foreach($setup in @((Resolve-Path -LiteralPath $Previous).Path,(Resolve-Path (Join-Path $assetsTask 'Showbase-Alpha-Setup.exe')).Path)){
 $result=Start-Process -FilePath $setup -ArgumentList '--verify-install' -PassThru -Wait -WindowStyle Hidden
 if($result.ExitCode){throw 'Installer failed'}
}
$versions=Get-ChildItem $root -Directory -Filter '0.*'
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
# Exercise the final launch gate independently of same-version rejection.
$verified.version='99.0.0'
$verified.expiresUtc='2001-01-01T00:00:00Z'
$denied=$false
try { $launch.Invoke($null,@('missing-test-installer',$verified)) } catch { $denied=$_.Exception.InnerException -is [IO.InvalidDataException] }
if(!$denied){throw 'Expired manifest passed launch gate'}
$verified.version=$Version
$verified.expiresUtc=[DateTime]::UtcNow.AddHours(1).ToString("yyyy-MM-ddTHH:mm:ssZ")
$denied=$false
try { $launch.Invoke($null,@('missing-test-installer',$verified)) } catch { $denied=$_.Exception.InnerException -is [IO.InvalidDataException] }
if(!$denied){throw 'Same-version installer passed launch gate'}
$verified.version='0.2.0'
$denied=$false
try { $launch.Invoke($null,@('missing-test-installer',$verified)) } catch { $denied=$_.Exception.InnerException -is [IO.InvalidDataException] }
if(!$denied){throw 'Downgrade passed launch gate'}
$verified.version='99.0.0'
$changed=Join-Path $root 'changed-candidate.bin'
[IO.File]::WriteAllBytes($changed,([byte[]](1,2,3)))
$verified.bytes=3
$denied=$false
try { $launch.Invoke($null,@([string]$changed,$verified)) } catch { $causeTask=$_.Exception.GetBaseException(); $denied=$causeTask -is [Security.Cryptography.CryptographicException]; if(!$denied){throw $causeTask} }
if(!$denied){throw 'Modified installer passed launch gate'}
$raw[4]=$raw[4] -bxor 1
$denied=$false
try{$null=$verify.Invoke($null,@($raw,$sig,('v'+$Version)))}catch{$denied=$true}
if(!$denied){throw 'Invalid signature accepted'}
$bad=Get-ChildItem $new.FullName -Recurse -File | Where-Object Name -Match '^(\.env(\..*)?|device\.key|invites\.json|.*\.sqlite.*|.*\.(pem|pfx)|host\.json|local-port|session-https-.*\.bin|join-route\.json)$'
if($bad){throw 'Private runtime data in release'}
Write-Output 'PASS two builds, previous program retained, signature accepted, edited manifest refused, private filenames absent'
$older=$versions | Where-Object Name -Like '0.2.0-*'
node scripts/desktop-rollback-test.mjs $older.FullName $new.FullName
if($LASTEXITCODE){throw 'Runtime rollback test failed'}
Write-Output $new.FullName
