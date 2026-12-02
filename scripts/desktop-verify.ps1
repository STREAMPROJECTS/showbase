param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [Parameter(Mandatory=$true)][string]$VerifyRoot,
    [Parameter(Mandatory=$true)][string]$Screenshots,
    [string]$Installer=(Join-Path (Get-Location) 'artifacts/Showbase-Alpha-Setup.exe'),
    [switch]$LiveDemo
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing,System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WindowApi {
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h,uint msg,IntPtr w,string text);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect bounds);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 public delegate bool ChildCallback(IntPtr child,IntPtr state);
 [DllImport("user32")] static extern bool EnumChildWindows(IntPtr parent,ChildCallback callback,IntPtr state);
 [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window,System.Text.StringBuilder name,int capacity);
 [DllImport("user32")] static extern int GetWindowLong(IntPtr window,int index);
 public static bool SetLoginField(IntPtr window,bool password,string value) {
     IntPtr match=IntPtr.Zero;
     int count=0;
     EnumChildWindows(window,delegate(IntPtr child,IntPtr state) {
         var name=new System.Text.StringBuilder(100);
         GetClassName(child,name,name.Capacity);
         bool edit=name.ToString().StartsWith("WindowsForms10.EDIT.",StringComparison.OrdinalIgnoreCase);
         if(edit && IsWindowVisible(child) && ((GetWindowLong(child,-16)&32)!=0)==password) {match=child;count++;}
         return true;
     },IntPtr.Zero);
     return count==1 && SendMessage(match,0x000c,IntPtr.Zero,value)!=IntPtr.Zero;
 }
 public struct Rect { public int left,top,right,bottom; }
}
"@
$VerifyRoot=[IO.Path]::GetFullPath($VerifyRoot)
if((Test-Path -LiteralPath $VerifyRoot) -and (Get-ChildItem -LiteralPath $VerifyRoot -Force | Select-Object -First 1)){throw 'Use a fresh verification profile'}
$Executable=(Resolve-Path -LiteralPath $Executable).Path
$env:SHOWBASE_PROFILE=$VerifyRoot

if(!$LiveDemo){
    # Installing and removing modules changes runtime/dist/games. Isolate this copy along with profile data.
    $env:SHOWBASE_LOCAL_AUTH_TEST='1'
    $expectedInstaller=(Get-FileHash -LiteralPath $Installer).Hash
    $app=[IO.Directory]::CreateDirectory((Join-Path $VerifyRoot 'application')).FullName
    $source=Split-Path $Executable
    foreach($part in @('runtime','art','ShowbaseHost.exe','Showbase-Alpha-Setup.exe')) {
        Copy-Item -LiteralPath (Join-Path $source $part) -Destination $app -Recurse
    }
    $Executable=Join-Path $app 'ShowbaseHost.exe'
    $listener=New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback),0
    $listener.Start()
    $testPort=$listener.LocalEndpoint.Port
    $listener.Stop()
    $env:SHOWBASE_PLATFORM_PORT=[string]$testPort
    $env:SHOWBASE_PLATFORM_DATA=Join-Path $VerifyRoot 'platform'
}
[IO.Directory]::CreateDirectory($Screenshots) | Out-Null
$process=Start-Process -FilePath $Executable -PassThru -WindowStyle Normal
$root=[System.Windows.Automation.AutomationElement]::RootElement
function Find-HostElement([string]$Name,[bool]$MustBeEnabled=$true) {
    $limit=[DateTime]::UtcNow.AddSeconds(20)
    $condition=New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::NameProperty),$Name
    while([DateTime]::UtcNow -lt $limit) {
        $process.Refresh()
        if($process.HasExited){throw 'Desktop process exited'}
        if($process.MainWindowHandle -ne 0) {
            $window=[System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
            $all=$window.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
            foreach($element in $all) {if(!$MustBeEnabled -or $element.Current.IsEnabled){return $element}}
        }
        Start-Sleep -Milliseconds 120
    }
    throw "Desktop control unavailable: $Name"
}
function Click-HostButton([string]$Name) {
    $element=Find-HostElement $Name
    $handle=[IntPtr]$element.Current.NativeWindowHandle
    if($handle -eq [IntPtr]::Zero){throw "Missing native button: $Name"}
    [void][WindowApi]::PostMessage($handle,0xf5,[IntPtr]::Zero,[IntPtr]::Zero)
    Start-Sleep -Milliseconds 300
}
function Capture-Host([string]$Name) {
    $process.Refresh()
    $bounds=New-Object WindowApi+Rect
    [void][WindowApi]::GetWindowRect($process.MainWindowHandle,[ref]$bounds)
    $image=New-Object Drawing.Bitmap ($bounds.right-$bounds.left),($bounds.bottom-$bounds.top)
    $graphics=[Drawing.Graphics]::FromImage($image)
    $dc=$graphics.GetHdc()
    try{if(![WindowApi]::PrintWindow($process.MainWindowHandle,$dc,2)){throw 'PrintWindow failed'}}
    finally{$graphics.ReleaseHdc($dc);$graphics.Dispose()}
    $image.Save((Join-Path $Screenshots "desktop-$Name.png"),[Drawing.Imaging.ImageFormat]::Png)
    $image.Dispose()
}
function Respond-Yes {
    $until=[DateTime]::UtcNow.AddSeconds(5)
    while([DateTime]::UtcNow -lt $until) {
        $pidFilter=New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::ProcessIdProperty),([int]$process.Id)
        $windows=$root.FindAll([System.Windows.Automation.TreeScope]::Children,$pidFilter)
        foreach($win in $windows) {
            $idFilter=New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::AutomationIdProperty),'6'
            $ok=$win.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$idFilter)
            if($ok){[void][WindowApi]::PostMessage([IntPtr]$ok.Current.NativeWindowHandle,0xf5,[IntPtr]::Zero,[IntPtr]::Zero);return}
        }
        Start-Sleep -Milliseconds 100
    }
    throw 'Missing confirmation dialog'
}
try{
if(!$LiveDemo){
    $testOrigin="http://127.0.0.1:$testPort"
    $until=[DateTime]::UtcNow.AddSeconds(10)
    while($true){try{Invoke-RestMethod "$testOrigin/api/session" -ErrorAction Stop | Out-Null;break}catch{if([DateTime]::UtcNow -gt $until){throw 'Test platform failed to start'};Start-Sleep -Milliseconds 150}}
    $downloadFile=Join-Path $VerifyRoot 'download-check.exe'
    Invoke-WebRequest "$testOrigin/download/Showbase-Alpha-Setup.exe" -UseBasicParsing -OutFile $downloadFile
    if((Get-FileHash -LiteralPath $downloadFile).Hash -ne $expectedInstaller){throw 'The installed portal delivered different installer bytes'}
    [IO.File]::Delete($downloadFile)
    Write-Output 'PASS stand-alone portal downloads the original installer bytes'
    $testMail=('host-'+[Guid]::NewGuid().ToString('N')+'@example.test')
    $testPass=[Guid]::NewGuid().ToString('N')
    $payload=@{email=$testMail;password=$testPass;name='Alpha Test'} | ConvertTo-Json -Compress
    Invoke-RestMethod "$testOrigin/api/register" -Method Post -Headers @{Origin=$testOrigin} -ContentType 'application/json' -Body $payload | Out-Null
}
    if(!$LiveDemo){
        $preferred=New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback),4317
        try{$preferred.Start()}catch [System.Net.Sockets.SocketException]{if($_.Exception.SocketErrorCode -ne 'AddressAlreadyInUse'){throw}}
    }
    Click-HostButton 'Магазин'
    [void](Find-HostElement 'Установить Счётчик' $false)
    Capture-Host 'store'
    Click-HostButton 'Установить Счётчик'
    [void](Find-HostElement 'В библиотеку')
    Click-HostButton 'Библиотека'
    [void](Find-HostElement 'Создать лобби')
    Capture-Host 'library'
    Click-HostButton 'Настройки'
    [void](Find-HostElement 'Выбрать папку')
    Capture-Host 'settings'
    Click-HostButton 'Аккаунт'
    [void](Find-HostElement 'Войти')
    Capture-Host 'account'
    if(!$LiveDemo){
        if(![WindowApi]::SetLoginField($process.MainWindowHandle,$false,$testMail) -or ![WindowApi]::SetLoginField($process.MainWindowHandle,$true,$testPass)){
            throw 'Could not identify the visible native recovery login fields'
        }
        Click-HostButton 'Войти'
        [void](Find-HostElement 'Alpha Test')
        Click-HostButton 'Магазин'
        Click-HostButton 'Добавить в аккаунт'
        [void](Find-HostElement 'Добавлено в библиотеку аккаунта.')
        Click-HostButton 'Профиль'
        [void](Find-HostElement 'В библиотеке аккаунта: Счётчик')
        Click-HostButton 'Выйти'
        [void](Find-HostElement 'Войти')
        Write-Output 'PASS native login, acquisition, account library and logout against isolated platform'
    }else{
        Click-HostButton 'Настройки'
        Click-HostButton 'Показывать запущенную комнату в локальном списке лобби'
    }
    Click-HostButton 'Лобби'
    Click-HostButton 'Создать лобби'
    [void](Find-HostElement '●  На связи с relay')
    Capture-Host 'lobby'
    Click-HostButton 'Ссылка игрока'
    [void](Find-HostElement 'Ссылка скопирована.')
    $player=[Windows.Forms.Clipboard]::GetText()
    if($player -notmatch '^http://127\.0\.0\.1:\d+/\?room=[0-9A-F]{8}$'){throw 'Invalid player link'}
    $journal=Get-Content -Raw -Encoding UTF8 (Join-Path $VerifyRoot 'data\recent-room.json') | ConvertFrom-Json
    if(!$LiveDemo){
        $code=([Uri]$player).Query.Substring(6)
        $route=Invoke-RestMethod "$testOrigin/api/resolve" -Method Post -Headers @{Origin=$testOrigin} -ContentType 'application/json' -Body (@{code=$code} | ConvertTo-Json -Compress)
        if($journal.port -eq 4317 -or $route.lobby.code -ne $code -or $route.lobby.port -ne $journal.port){throw 'Exact-code lookup routed to the wrong relay'}
        if((Invoke-RestMethod "$testOrigin/api/lobbies").lobbies.code -contains $code){throw 'Unlisted room was exposed in public catalog'}
        Write-Output 'PASS unlisted guest room resolves by exact code on a non-default port'
    }
    $game=Join-Path $VerifyRoot ('data\rooms\'+$journal.id)
    node scripts/desktop-game-test.mjs $game
    if($LASTEXITCODE -ne 0){throw 'Installed runtime did not complete the round'}
    if($LiveDemo){Write-Output "LIVE $player";$leaveRunning=$true;return}
    Click-HostButton 'Остановить лобби'
    Respond-Yes
    [void](Find-HostElement 'Продолжить лобби')
    [void]$process.CloseMainWindow()
    if(!$process.WaitForExit(7000)){throw 'Native client did not close cleanly'}
    $process=Start-Process -FilePath $Executable -PassThru -WindowStyle Normal
    Click-HostButton 'Лобби'
    Click-HostButton 'Продолжить лобби'
    [void](Find-HostElement '●  На связи с relay')
    node scripts/desktop-game-test.mjs $game '--check-restore'
    if($LASTEXITCODE -ne 0){throw 'Room restoration failed'}
    Click-HostButton 'Остановить лобби'
    Respond-Yes
    [void](Find-HostElement 'Продолжить лобби')
    Click-HostButton 'Магазин'
    Click-HostButton 'Настройки'
    Click-HostButton 'Разрешить вход по коду в новые комнаты'
    Click-HostButton 'Лобби'
    Click-HostButton 'Создать новое'
    [void](Find-HostElement '●  На связи с relay')
    $private=Get-Content -Raw -Encoding UTF8 (Join-Path $VerifyRoot 'data\recent-room.json') | ConvertFrom-Json
    if($private.guests -ne $false){throw 'Guest setting did not persist'}
    node scripts/desktop-game-test.mjs (Join-Path $VerifyRoot ('data\rooms\'+$private.id)) '--check-private'
    if($LASTEXITCODE -ne 0){throw 'Private room admission failed'}
    Click-HostButton 'Остановить лобби'
    Respond-Yes
    [void](Find-HostElement 'Продолжить лобби')
    Click-HostButton 'Магазин'
    Click-HostButton 'Удалить модуль'
    Respond-Yes
    [void](Find-HostElement 'Установить Счётчик')
    if(!(Test-Path (Join-Path $game 'room.sqlite'))){throw 'Module removal affected the room'}
    Write-Output 'PASS native desktop installation, module lifecycle, clipboard invite, gameplay and restored room'
} finally {
    if($preferred){$preferred.Stop()}
    $process.Refresh()

    if(!$leaveRunning -and !$process.HasExited){[void]$process.CloseMainWindow();if(!$process.WaitForExit(3000)){try{Respond-Yes}catch{};if(!$process.WaitForExit(5000)){$process.Kill()}}}
}
