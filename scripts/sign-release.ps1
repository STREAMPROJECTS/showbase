param([Parameter(Mandatory=$true)][string]$Version,[string]$Assets)
$ErrorActionPreference='Stop'
if(!$Assets){$Assets=Join-Path "artifacts/releases" ("v"+$Version)}
$expectedVersion=(Get-Content -Raw -LiteralPath package.json | ConvertFrom-Json).version
if($Version -ne $expectedVersion){throw 'Version differs from package.json'}
if($Version -notmatch '^\d+\.\d+\.\d+$'){throw 'Invalid release version'}
$p=[Security.Cryptography.CspParameters]::new(24)
$p.KeyContainerName='Showbase.Alpha.ReleaseSigning'
$p.Flags=[Security.Cryptography.CspProviderFlags]::UseExistingKey
$signer=[Security.Cryptography.RSACryptoServiceProvider]::new($p)
try {
 if($signer.ToXmlString($false) -ne (Get-Content -LiteralPath 'apps/desktop/assets/release-public.xml' -Raw).Trim()){throw 'Signing key differs from the embedded release key'}
 $setup=Get-Item -LiteralPath (Join-Path $Assets 'Showbase-Alpha-Setup.exe')
 # The site gives the same file under a plain name.
 $plain=Join-Path $Assets 'Showbase-Setup.exe'
 if((Get-FileHash -LiteralPath $plain).Hash -ne (Get-FileHash -LiteralPath $setup.FullName).Hash){throw 'The two installers differ'}
 $binaryVersion=[Version]::Parse([Diagnostics.FileVersionInfo]::GetVersionInfo($setup.FullName).FileVersion)
 if($binaryVersion.ToString(3) -ne $Version){throw 'Installer version differs from manifest'}
 $m=[ordered]@{version=$Version;expiresUtc=[datetime]::UtcNow.AddDays(180).ToString("yyyy-MM-ddTHH:mm:ssZ");platform='windows-x64';bytes=$setup.Length;sha256=(Get-FileHash -LiteralPath $setup.FullName).Hash.ToLowerInvariant()}
 $data=[Text.Encoding]::UTF8.GetBytes(($m|ConvertTo-Json -Compress))
 $signature=$signer.SignData($data,'SHA256')
 if(!$signer.VerifyData($data,'SHA256',$signature)){throw 'Signature failed'}
 [IO.File]::WriteAllBytes((Join-Path (Resolve-Path $Assets) 'updates.json'),$data)
 [IO.File]::WriteAllBytes((Join-Path (Resolve-Path $Assets) 'updates.sig'),$signature)
 Write-Output "Signed $Version ($($m.bytes) bytes)"
} finally {$signer.Dispose()}
