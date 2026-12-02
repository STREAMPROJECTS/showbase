param([Parameter(Mandatory=$true)][string]$Version,[string]$Assets="artifacts/releases")
$ErrorActionPreference='Stop'
if($Version -notmatch '^\d+\.\d+\.\d+$'){throw 'Invalid release version'}
$p=[Security.Cryptography.CspParameters]::new(24)
$p.KeyContainerName='Showbase.Alpha.ReleaseSigning'
$p.Flags=[Security.Cryptography.CspProviderFlags]::UseExistingKey
$signer=[Security.Cryptography.RSACryptoServiceProvider]::new($p)
try {
 if($signer.ToXmlString($false) -ne (Get-Content -LiteralPath 'apps/desktop/assets/release-public.xml' -Raw).Trim()){throw 'Signing key differs from the embedded release key'}
 $setup=Get-Item -LiteralPath (Join-Path $Assets 'Showbase-Alpha-Setup.exe')
 $m=[ordered]@{version=$Version;platform='windows-x64';bytes=$setup.Length;sha256=(Get-FileHash -LiteralPath $setup.FullName).Hash.ToLowerInvariant()}
 $data=[Text.Encoding]::UTF8.GetBytes(($m|ConvertTo-Json -Compress))
 $signature=$signer.SignData($data,'SHA256')
 if(!$signer.VerifyData($data,'SHA256',$signature)){throw 'Signature failed'}
 [IO.File]::WriteAllBytes((Join-Path (Resolve-Path $Assets) 'updates.json'),$data)
 [IO.File]::WriteAllBytes((Join-Path (Resolve-Path $Assets) 'updates.sig'),$signature)
 Write-Output "Signed $Version ($($m.bytes) bytes)"
} finally {$signer.Dispose()}
