param([Parameter(Mandatory=$true)][string]$Executable, [string]$ExpectedSite, [string]$ExpectedRelay)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Web.Extensions,System.Security
$env:SHOWBASE_PROFILE=Join-Path (Resolve-Path dist).Path ('native-session-test-'+[guid]::NewGuid().ToString('N'))
$assembly=[Reflection.Assembly]::LoadFrom((Resolve-Path $Executable).Path)
$type=$assembly.GetType('Showbase.HostWindow',$true)
$flags=[Reflection.BindingFlags]'NonPublic,Instance'
$static=[Reflection.BindingFlags]'NonPublic,Static'
$method=$type.GetMethod('Callback',$static)
$state='S'*43
$ticket='T'*110
function Callback([string]$request,[int]$port=42111,[string]$expected=$state) {
    return $method.Invoke($null,@($request,$port,$expected))
}
$valid="GET /callback?code=$ticket&state=$state HTTP/1.1`r`nHost: 127.0.0.1:42111`r`n`r`n"
if((Callback $valid) -cne $ticket){throw 'Callback rejected a valid bound request'}
foreach($request in @(
    $valid.Replace('127.0.0.1','localhost'),
    $valid.Replace(':42111',':42112'),
    $valid.Replace('GET ','POST '),
    $valid.Replace('/callback?','/other?'),
    $valid.Replace('state=','state=X'),
    $valid.Replace(' HTTP/1.1',"&state=$state HTTP/1.1"),
    $valid.Replace('Host:','Host: 127.0.0.1:42111'+"`r`nHost:"),
    $valid.Replace('code='+$ticket,'code=bad%2Fticket')
)){if(Callback $request){throw 'Callback accepted an unexpected request'}}
if(Callback $valid 42111 ('Z'*43)){throw 'Callback accepted another attempt'}
$nonce=$type.GetMethod('Nonce',$static)
$a=$nonce.Invoke($null,@());$b=$nonce.Invoke($null,@())
if($a -ceq $b -or $a -cnotmatch '^[A-Za-z0-9_-]{43}$'){throw 'Invalid challenge material'}
# Test the actual on-disk credential path with synthetic cookies. No web request or form is created.
$window=[Runtime.Serialization.FormatterServices]::GetUninitializedObject($type)
$uri=[Uri]$type.GetField('PublicSite',$static).GetRawConstantValue()
$deployment=Get-Content -Raw -LiteralPath (Join-Path (Split-Path $Executable) 'runtime/deployment.json') | ConvertFrom-Json
if($deployment.site -cne $uri.GetLeftPart([UriPartial]::Authority)){throw 'Native and supervisor origins differ'}
if($ExpectedSite -and $deployment.site -cne $ExpectedSite){throw 'Unexpected compiled site'}
if($ExpectedRelay -and $deployment.relay -cne $ExpectedRelay){throw 'Unexpected packaged relay'}
$require=$type.GetMethod('RequirePlatform',$flags)
[void]$require.Invoke($window,@($uri))
$rejected=$false
try { [void]$require.Invoke($window,@([Uri]'https://untrusted-fixture.invalid')) } catch [Management.Automation.MethodInvocationException] { $rejected=$true }
if(!$rejected){throw 'Native Host accepts an origin outside the selected deployment'}
$hash=[Security.Cryptography.SHA256]::Create()
try {$fingerprint=([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($uri.GetLeftPart([UriPartial]::Authority))))).Replace('-','').ToLowerInvariant().Substring(0,12)}
finally {$hash.Dispose()}
$cookie=[Net.Cookie]::new("__Host-showbase_$fingerprint",'test-cookie-never-a-real-session','/')
$cookie.Secure=$true;$cookie.HttpOnly=$true;$cookie.Expires=[DateTime]::UtcNow.AddMinutes(7)
$jar=[Net.CookieContainer]::new();$jar.Add($uri,$cookie)
$type.GetField('cookies',$flags).SetValue($window,$jar)
$type.GetField('accountId',$flags).SetValue($window,'fixture')
$type.GetField('sessionOrigin',$flags).SetValue($window,$uri)
$type.GetField('json',$flags).SetValue($window,[Web.Script.Serialization.JavaScriptSerializer]::new())
$save=$type.GetMethod('PersistSession',$flags)
[void]$save.Invoke($window,@())
$root=$assembly.GetType('Showbase.Profile',$true).GetField('Root').GetValue($null)
if($deployment.scope -and (Split-Path -Leaf $root) -cne $deployment.scope){throw 'Preview profile shares production storage'}
$file=Get-ChildItem -LiteralPath $root -Filter '*.bin'
if(@($file).Count -ne 1){throw 'Encrypted session not written'}
$data=[IO.File]::ReadAllBytes($file.FullName)
if([Text.Encoding]::UTF8.GetString($data).Contains($cookie.Value)){throw 'Cookie written in clear'}
$entropy=$type.GetField('sessionEntropy',$static).GetValue($null)
$payload=[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($data,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)) | ConvertFrom-Json
if($payload.($cookie.Name).Value -cne $cookie.Value -or $payload.($cookie.Name).ExpiresUtc -ne $cookie.Expires.ToUniversalTime().Ticks){throw 'DPAPI round trip or cookie expiry mismatch'}
# Windows has started and the network has not: the saved sign-in waits and comes back by itself. The window is built and
# never shown, no lobby process starts, and the site is answered from here.
Add-Type -ReferencedAssemblies System.Net.Http -TypeDefinition @'
using System.Net; using System.Net.Http; using System.Threading; using System.Threading.Tasks;
public class LateNetwork : HttpMessageHandler {
    public int Asked; public bool Online;
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token) {
        Asked++;
        if (!Online) { var lost = new TaskCompletionSource<HttpResponseMessage>(); lost.SetException(new HttpRequestException("no network")); return lost.Task; }
        return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { RequestMessage = request,
            Content = new StringContent("{\"user\":{\"id\":\"restored\",\"name\":\"Restored\",\"twitchLinked\":true},\"library\":[]}") });
    }
}
'@
# Only for this window: the check that follows in the same shell opens the program with its real client.
$classic=$env:SHOWBASE_CLASSIC_UI
$env:SHOWBASE_CLASSIC_UI='1'
$late=$null
try {
    $late=[Activator]::CreateInstance($type,$true)
    $network=[LateNetwork]::new()
    $type.GetField('http',$flags).SetValue($late,[Net.Http.HttpClient]::new($network))
    $restore=$type.GetMethod('RestoreOnce',$flags)
    function Restore { [void]$restore.Invoke($late,@()); $until=[DateTime]::UtcNow.AddSeconds(1); while([DateTime]::UtcNow -lt $until){[Windows.Forms.Application]::DoEvents();Start-Sleep -Milliseconds 20} }
    Restore
    $again=$type.GetField('restoreAfter',$flags)
    if($network.Asked -ne 1){throw "The saved sign-in was not tried: $($network.Asked)"}
    if($type.GetField('accountId',$flags).GetValue($late)){throw 'Signed in without the site'}
    if($again.GetValue($late) -le [DateTime]::UtcNow){throw 'No second attempt is planned'}
    if(!(Test-Path -LiteralPath $file.FullName)){throw 'The saved sign-in was lost with the network'}
    Restore
    if($network.Asked -ne 1){throw 'The site is asked without a pause'}
    $network.Online=$true
    $again.SetValue($late,[DateTime]::UtcNow.AddSeconds(-1))
    Restore
    if($network.Asked -ne 2 -or $type.GetField('accountId',$flags).GetValue($late) -cne 'restored'){throw 'The sign-in did not come back with the network'}
} finally { $env:SHOWBASE_CLASSIC_UI=$classic; if($late){$late.Dispose()} }
Write-Output 'PASS the saved sign-in waits for the network and comes back by itself'
$type.GetField('accountId',$flags).SetValue($window,'')
[void]$save.Invoke($window,@())
if(Test-Path -LiteralPath $file.FullName){throw 'Signed-out session persisted'}
Write-Output 'PASS native handoff callback binding, nonce generation, DPAPI session persistence, expiry and logout cleanup (synthetic cookies)'
