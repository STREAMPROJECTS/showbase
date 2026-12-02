param([Parameter(Mandatory=$true)][string]$Previous,[string]$Version='0.2.0')
$ErrorActionPreference='Stop'
$root=Join-Path $PWD ('dist/publication-audit/upgrade-'+[guid]::NewGuid().ToString('N'))
$env:SHOWBASE_INSTALL_TEST_ROOT=$root
foreach($setup in @((Resolve-Path -LiteralPath $Previous).Path,(Resolve-Path 'artifacts/releases/Showbase-Alpha-Setup.exe').Path)){
 $result=Start-Process -FilePath $setup -ArgumentList '--verify-install' -PassThru -Wait -WindowStyle Hidden
 if($result.ExitCode){throw 'Installer failed'}
}
$versions=Get-ChildItem $root -Directory -Filter '0.*'
if($versions.Count -ne 2){throw 'Previous installation missing'}
$new=$versions|Where-Object Name -Like ($Version+'-*')
$asm=[Reflection.Assembly]::LoadFile((Join-Path $new.FullName 'ShowbaseHost.exe'))
$verify=$asm.GetType('Showbase.Updates').GetMethod('Verify',[Reflection.BindingFlags]'Static, NonPublic')
$raw=[IO.File]::ReadAllBytes((Resolve-Path 'artifacts/releases/updates.json'))
$sig=[IO.File]::ReadAllBytes((Resolve-Path 'artifacts/releases/updates.sig'))
$verified=$verify.Invoke($null,@($raw,$sig,('v'+$Version)))
if($verified.sha256 -ne (Get-FileHash (Join-Path $new.FullName 'Showbase-Alpha-Setup.exe')).Hash.ToLowerInvariant()){throw 'Installed digest mismatch'}
$raw[4]=$raw[4] -bxor 1
$denied=$false
try{$null=$verify.Invoke($null,@($raw,$sig,('v'+$Version)))}catch{$denied=$true}
if(!$denied){throw 'Invalid signature accepted'}
$bad=Get-ChildItem $new.FullName -Recurse -File | Where-Object Name -Match '^(\.env($|\.)|device\.key|invites\.json|.*\.sqlite.*|.*\.(pem|pfx)|host\.json|local-port|join-route\.json)$'
if($bad){throw 'Private runtime data in release'}
Write-Output 'PASS two builds, previous program retained, signature accepted, edited manifest refused, private filenames absent'
Write-Output $new.FullName
