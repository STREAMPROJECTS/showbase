param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [Parameter(Mandatory=$true)][string]$Screenshots,
    [switch]$Before,
    [switch]$LotomalLab
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class LauncherGallery {
    [DllImport("user32")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32")] public static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
    [DllImport("user32")] public static extern bool PostMessage(IntPtr window,uint message,IntPtr w,IntPtr l);
    [DllImport("user32")] public static extern bool GetWindowRect(IntPtr window,out Rect rect);
    [DllImport("user32")] public static extern bool SetProcessDPIAware();
    [DllImport("user32")] public static extern uint GetDpiForWindow(IntPtr window);
    public delegate bool Child(IntPtr hwnd,IntPtr state);
    [DllImport("user32")] static extern bool EnumChildWindows(IntPtr parent, Child callback,IntPtr state);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window,System.Text.StringBuilder name,int max);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window,uint msg,IntPtr w,string text);
    public static bool Search(IntPtr window,string value) {
        bool found=false;
        EnumChildWindows(window,delegate(IntPtr child,IntPtr state) {
            var name=new System.Text.StringBuilder(256); GetClassName(child,name,name.Capacity);
            if(name.ToString().IndexOf("EDIT",StringComparison.OrdinalIgnoreCase)<0) return true;
            SendMessage(child,12,IntPtr.Zero,value); found=true; return false;
        },IntPtr.Zero);return found;
    }
    public struct Rect { public int left, top, right, bottom; }
}
"@
[void][LauncherGallery]::SetProcessDPIAware()
$Executable=(Resolve-Path -LiteralPath $Executable).Path
$env:SHOWBASE_DIAGNOSTIC_MODULE='1'
$env:SHOWBASE_PROFILE=Join-Path (Resolve-Path .).Path ('dist/native-gallery-'+[Guid]::NewGuid().ToString('N'))
# Games install under runtime/dist/games. Give each run its own binaries as well as its own profile.
$runDir=[IO.Directory]::CreateDirectory((Join-Path $env:SHOWBASE_PROFILE 'app')).FullName
Copy-Item -LiteralPath (Join-Path (Split-Path $Executable) 'runtime') -Destination $runDir -Recurse
Copy-Item -LiteralPath (Join-Path (Split-Path $Executable) 'art') -Destination $runDir -Recurse
Copy-Item -LiteralPath $Executable -Destination $runDir
$Executable=Join-Path $runDir 'ShowbaseHost.exe'
foreach($file in @('index.js','ui.js')) {
    $copy=Join-Path $runDir ('runtime/dist/games/test-game/'+$file)
    if(Test-Path -LiteralPath $copy){[IO.File]::Delete($copy)}
}
$env:SHOWBASE_LOCAL_AUTH_TEST='1'
$env:SHOWBASE_PLATFORM_DATA=Join-Path $env:SHOWBASE_PROFILE 'platform'
$port=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$port.Start()
$env:SHOWBASE_PLATFORM_PORT=[string]$port.LocalEndpoint.Port
$port.Stop()
[void][IO.Directory]::CreateDirectory($Screenshots)
$process=Start-Process -FilePath $Executable -PassThru -WindowStyle Normal
function Element([string]$name,[bool]$enabled=$true) {
    $end=[DateTime]::UtcNow.AddSeconds(24)
    $filter=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$name)
    do {
        $process.Refresh()
        if ($process.HasExited) { throw 'Изолированный Host завершился.' }
        if ($process.MainWindowHandle -ne 0) {
            $window=[Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
            foreach($match in $window.FindAll([Windows.Automation.TreeScope]::Descendants,$filter)) {
                if(!$enabled -or $match.Current.IsEnabled) {return $match}
            }
        }
        Start-Sleep -Milliseconds 80
    } while([DateTime]::UtcNow -lt $end)
    $statuses=@($window.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } | Where-Object {$_ -match '^(Лобби|Локальное управление|Локальная комната|Процесс Host|Не удалось|Runtime недоступен|Превышено время|Host 0\.|Показать код|Подключённых участников нет|Открыть как игрок|Отозвать доступ|Создать лобби|На связи|●)'})
    throw "Не найден доступный элемент «$name». Состояние окна: $($statuses -join ' / ')"
}
function Click([string]$name) {
    $match=Element $name
    [void][LauncherGallery]::PostMessage([IntPtr]$match.Current.NativeWindowHandle,0xf5,[IntPtr]::Zero,[IntPtr]::Zero)
    Start-Sleep -Milliseconds 160
}
function Capture([string]$screen,[int]$width,[int]$height) {
    $handle=$process.MainWindowHandle
    $rect=[LauncherGallery+Rect]::new()
    $until=[DateTime]::UtcNow.AddSeconds(6)
    do {
        [void][LauncherGallery]::SetWindowPos($handle,[IntPtr]::Zero,0,0,$width,$height,0x16)
        Start-Sleep -Milliseconds 180
        if(![LauncherGallery]::GetWindowRect($handle,[ref]$rect)){throw 'GetWindowRect'}
        $actualWidth=$rect.right-$rect.left
        $actualHeight=$rect.bottom-$rect.top
        if($width -eq $actualWidth -and $height -eq $actualHeight){break}
    } while([DateTime]::UtcNow -lt $until)
    if($width -ne $actualWidth -or $height -ne $actualHeight){throw "Window size $actualWidth x $actualHeight instead of $width x $height for $screen"}
    $bitmap=[Drawing.Bitmap]::new($actualWidth,$actualHeight)
    $graphics=[Drawing.Graphics]::FromImage($bitmap)
    $dc=$graphics.GetHdc()
    try {if(![LauncherGallery]::PrintWindow($handle,$dc,2)){throw 'PrintWindow'}}
    finally {$graphics.ReleaseHdc($dc);$graphics.Dispose()}
    try {
        if($Before -and $screen -eq 'settings') {
            $private=Element (Join-Path $env:SHOWBASE_PROFILE 'data')
            $box=$private.Current.BoundingRectangle
            if($box.IsEmpty) {throw 'Не найдена строка пути для скрытия'}
            $mask=[Drawing.Graphics]::FromImage($bitmap)
            $brush=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(34,40,48))
            try {
                $mask.FillRectangle($brush,[int]($box.X-$rect.left),[int]($box.Y-$rect.top),[int]$box.Width,[int]$box.Height)
            } finally {$brush.Dispose();$mask.Dispose()}
        }
        $bitmap.Save((Join-Path $Screenshots "desktop-$screen-${width}x${height}.png"),[Drawing.Imaging.ImageFormat]::Png)
    } finally {$bitmap.Dispose()}
}
function Both([string]$screen) { Capture $screen 1280 720; Capture $screen 1920 1080 }
function ConfirmStop {
    $id=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,'6')
    $pidFilter=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,$process.Id)
    $end=[DateTime]::UtcNow.AddSeconds(5)
    do {
        foreach($win in [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children,$pidFilter)) {
            $yes=$win.FindFirst([Windows.Automation.TreeScope]::Descendants,$id)
            if($yes){[void][LauncherGallery]::PostMessage([IntPtr]$yes.Current.NativeWindowHandle,0xf5,[IntPtr]::Zero,[IntPtr]::Zero);return}
        }
        Start-Sleep -Milliseconds 90
    } while([DateTime]::UtcNow -lt $end)
    throw 'Не найден диалог остановки.'
}
try {
    Click 'Магазин'
    if ($LotomalLab) {
        Click 'Lotomal'
        [void](Element 'Установить Lotomal')
        Both 'lotomal-store'
        Click 'Установить Lotomal'
        [void](Element 'В библиотеку')
        Click 'Библиотека'
        [void](Element 'Создать лобби')
        Both 'lotomal-library'
        Click 'Создать лобби'
        [void](Element '●  На связи с relay')
        [void](Element 'Показать код')
        Both 'lotomal-room'
        Click 'Остановить лобби'
        ConfirmStop
        [void](Element 'Продолжить лобби')
        Write-Output 'PASS native Lotomal installation, room launch and stop'
        return
    }
    [void](Element 'Установить Счётчик')
    Both 'store'
    if (!$Before) {
        Click 'Lotomal'
        [void](Element 'В разработке')
        Click 'Счётчик'
    }
    Click 'Установить Счётчик'
    [void](Element 'В библиотеку')
    Click 'Библиотека'
    [void](Element $(if($Before){'Открыть лобби'}else{'Создать лобби'}))
    Both 'library'
    if(!$Before) {
        if(![LauncherGallery]::Search($process.MainWindowHandle,'No such module')){throw 'Нет поля поиска игр'}
        [void](Element 'Игры не найдены')
        [void][LauncherGallery]::Search($process.MainWindowHandle,'')
        Click 'Загрузки'
        [void](Element 'Проверить обновления')
        Both 'downloads'
        Click '‹'
        [void](Element $(if($Before){'Открыть лобби'}else{'Создать лобби'}))
        Click '›'
        [void](Element 'Проверить обновления')
        Click 'Эфиры'
        [void](Element 'Обновить эфиры')
        Both 'streams'
    }
    Click 'Настройки'
    [void](Element 'Выбрать папку')
    Both 'settings'
    Click 'Аккаунт'
    [void](Element 'Почта')
    Both 'account'
    if(!$Before) {
        Click 'Войти через Twitch'
        [void](Element 'Вход через Twitch недоступен. Проверьте подключение и настройку платформы.')
    }
    Click 'Лобби'
    if($Before) { Both 'lobby' }
    else {
        Click 'Создать лобби'
        [void](Element '●  На связи с relay')
        [void](Element 'Показать код')
        Both 'lobby'
        Click 'Участники'
        [void](Element 'Подключённых участников нет')
        $guest=Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList @('scripts/desktop-roster-guest.mjs',('"'+$env:SHOWBASE_PROFILE+'"')) -WindowStyle Hidden -PassThru
        try {
            Click 'Отключить участника'
            ConfirmStop
            [void](Element 'Подключённых участников нет')
            if(!$guest.WaitForExit(35000) -or $guest.ExitCode -ne 0){throw 'Гостевой браузер не подтвердил исключение из комнаты'}
        } finally {if(!$guest.HasExited){$guest.Kill()}}
        Click 'Вернуться в лобби'
        Click 'Остановить лобби'
        ConfirmStop
        [void](Element 'Продолжить лобби')
    }
    Write-Output ("PASS native gallery; profile isolated; DPI="+[LauncherGallery]::GetDpiForWindow($process.MainWindowHandle))
} catch {
    Write-Output $_.Exception.Message
    throw
} finally {
    $process.Refresh()
    if(!$process.HasExited) {
        [void]$process.CloseMainWindow()
        if(!$process.WaitForExit(2000)){try{ConfirmStop}catch{}}
        if(!$process.WaitForExit(7000)) { $process.Kill(); throw 'Тестовому Host потребовалась принудительная остановка.' }
    }
}
