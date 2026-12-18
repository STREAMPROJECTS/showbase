param([string]$Installer="artifacts/Showbase-Alpha-Setup.exe", [string]$OutputDirectory="docs/product-ux", [switch]$LibraryInstall, [switch]$TwitchOnly, [switch]$OriginalLotomal, [switch]$PlayerCatalog)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing @"
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
using System.Collections.Generic;
public class PreviewMeasureWindow {
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public struct Startup {
    public int size; public string reserved,desktop,title; public int x,y,width,height,cols,rows,attrs,flags;
    public short show,reservedSize; public IntPtr reservedPtr,input,output,error;
  }
  [StructLayout(LayoutKind.Sequential)] public struct ChildProcess { public IntPtr process,thread; public uint pid,tid; }
  [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr devmode,uint flags,uint rights,IntPtr security);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string file,string command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out ChildProcess proc);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desktop,Callback cb,IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,System.Text.StringBuilder text,int limit);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out RECT rect);
  public static IntPtr TestDesktop;
  public static int StartHost(string exe) {
    string name="ShowbaseTest"+Guid.NewGuid().ToString("N");
    TestDesktop=CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0x1ff,IntPtr.Zero);
    if(TestDesktop==IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
    var startup=new Startup {size=Marshal.SizeOf(typeof(Startup)),desktop=name};
    ChildProcess child;
    if(!CreateProcess(exe,null,IntPtr.Zero,IntPtr.Zero,false,0,IntPtr.Zero,System.IO.Path.GetDirectoryName(exe),ref startup,out child))
      throw new System.ComponentModel.Win32Exception();
    CloseHandle(child.thread); CloseHandle(child.process);
    return (int)child.pid;
  }
  public static IntPtr HostWindow(int id) {
    IntPtr result=IntPtr.Zero;
    EnumDesktopWindows(TestDesktop,delegate(IntPtr h,IntPtr unused) {
      uint pid; GetWindowThreadProcessId(h,out pid);
      if(pid!=id || !IsWindowVisible(h)) return true;
      var name=new System.Text.StringBuilder(140);
      GetWindowText(h,name,140);
      if(!name.ToString().StartsWith("Showbase Host")) return true;
      result=h; return false;
    },IntPtr.Zero);
    return result;
  }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left,Top,Right,Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT rect);
  public delegate bool Callback(IntPtr h,IntPtr data);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent,Callback callback,IntPtr data);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,System.Text.StringBuilder name,int size);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr WriteText(IntPtr window,int message,IntPtr count,string text);
  public static bool FilterLibrary(IntPtr window,string text) {
    bool found=false;
    EnumChildWindows(window,delegate(IntPtr child,IntPtr state) {
      var cls=new System.Text.StringBuilder(128); GetClassName(child,cls,cls.Capacity);
      if(!IsWindowVisible(child) || !cls.ToString().StartsWith("WindowsForms10.EDIT")) return true;
      WriteText(child,12,IntPtr.Zero,text); found=true; return false;
    },IntPtr.Zero);
    return found;
  }
  public static IntPtr Button(IntPtr window,string label) { return Child(window,label,true); }
  public static IntPtr Child(IntPtr window,string label,bool buttonOnly) {
    IntPtr result=IntPtr.Zero;
    EnumChildWindows(window,delegate(IntPtr h,IntPtr unused) {
      var cls=new System.Text.StringBuilder(128); GetClassName(h,cls,128);
      if(!IsWindowVisible(h) || (buttonOnly && (!cls.ToString().StartsWith("WindowsForms10.BUTTON") || !IsWindowEnabled(h)))) return true;
      var name=new System.Text.StringBuilder(256); ReadText(h,13,(IntPtr)256,name);
      if(name.ToString()!=label) return true;
      result=h; return false;
    },IntPtr.Zero);
    return result;
  }
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")] public static extern IntPtr ReadText(IntPtr h, int msg, IntPtr size, System.Text.StringBuilder s);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h,int msg,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr handle, IntPtr after, int x, int y, int w, int h, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle,int command);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
}
"@
[void][PreviewMeasureWindow]::SetProcessDPIAware()
$out = [IO.Path]::GetFullPath($OutputDirectory)
$env:SHOWBASE_UX_OUTPUT = $out
[void][IO.Directory]::CreateDirectory($out)
$testRoot = Join-Path (Resolve-Path 'dist') ('product-host-' + [guid]::NewGuid().ToString('N'))
$env:SHOWBASE_INSTALL_TEST_ROOT = Join-Path $testRoot 'app'

$env:SHOWBASE_PLATFORM_DATA = Join-Path $testRoot 'platform'
$env:SHOWBASE_LOCAL_AUTH_TEST = '1'
# This script reads native WinForms controls; the WebView2 client has its own check in scripts/client-host-test.mjs.
$env:SHOWBASE_CLASSIC_UI = '1'
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
$env:SHOWBASE_PLATFORM_PORT = [string]$listener.LocalEndpoint.Port
$listener.Stop()
$setup = (Resolve-Path -LiteralPath $Installer).Path
$install = Start-Process -FilePath $setup -ArgumentList '--verify-install' -PassThru -WindowStyle Hidden -Wait
if ($install.ExitCode -ne 0) {throw 'Installer verification failed'}
$source = @(Get-ChildItem -LiteralPath $env:SHOWBASE_INSTALL_TEST_ROOT -Filter ShowbaseHost.exe -Recurse)
if ($source.Count -ne 1) {throw 'Expected one installed Showbase Host'}
function Start-Window($exe) {
  $appPid = [PreviewMeasureWindow]::StartHost($exe)
  $proc = Get-Process -Id $appPid
  # A program installed a second ago is scanned on its first start: slow is not broken, a process that ended is.
  $watch = [Diagnostics.Stopwatch]::StartNew()
  while ($watch.Elapsed.TotalSeconds -lt 60) {
    if ([PreviewMeasureWindow]::HostWindow($appPid) -ne [IntPtr]::Zero) {
      [Console]::WriteLine("Test window after $([Math]::Round($watch.Elapsed.TotalSeconds,1)) s")
      return $proc
    }
    if ($proc.HasExited) {throw "Host ended before its window appeared, code $($proc.ExitCode)"}
    Start-Sleep -Milliseconds 250
  }
  throw 'Test window did not appear in 60 s'
}
function Find-Button($name) {
  $proc.Refresh()
  return [PreviewMeasureWindow]::Button(([PreviewMeasureWindow]::HostWindow($proc.Id)),$name)
}
function Invoke-Button($name) {
  for ($i=0; $i -lt 40; $i++) {
    $button = Find-Button $name
    if ($button -ne [IntPtr]::Zero) {
      [void][PreviewMeasureWindow]::SendMessage($button,0xf5,[IntPtr]::Zero,[IntPtr]::Zero)
      Start-Sleep -Milliseconds 600
      return
    }
    Start-Sleep -Milliseconds 200
  }
  throw "Expected enabled control: $name"
}
function Tree-Sample($parentId) {
  $ids = @([int]$parentId)
  $all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId)
  for ($i=0; $i -lt $ids.Count; $i++) {
    $ids += @($all | Where-Object { $_.ParentProcessId -eq $ids[$i] -and $_.ProcessId -notin $ids } | ForEach-Object { [int]$_.ProcessId })
  }
  $items = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
  return @{ cpu=($items | Measure-Object CPU -Sum).Sum; bytes=($items | Measure-Object WorkingSet64 -Sum).Sum; processes=$items.Count }
}
function Measure-Window($tag,$proc) {
  $a = Tree-Sample $proc.Id
  $clock = [Diagnostics.Stopwatch]::StartNew()
  Start-Sleep -Seconds 6
  $b = Tree-Sample $proc.Id
  $clock.Stop()
  [pscustomobject]@{phase=$tag; processes=$b.processes; seconds=[math]::Round($clock.Elapsed.TotalSeconds,2); cpuOneCorePercent=[math]::Round(100*($b.cpu-$a.cpu)/$clock.Elapsed.TotalSeconds,2); workingSetMiB=[math]::Round($b.bytes/1MB,1)}
}
function Capture($width,$height,$name) {
  if (!$render) {return}
  $window = [PreviewMeasureWindow]::HostWindow($proc.Id)
  $rect = New-Object PreviewMeasureWindow+RECT
  $client = New-Object PreviewMeasureWindow+RECT
  [void][PreviewMeasureWindow]::GetWindowRect($window,[ref]$rect)
  [void][PreviewMeasureWindow]::GetClientRect($window,[ref]$client)
  $outerW = $width + $rect.Right - $rect.Left - $client.Right
  $outerH = $height + $rect.Bottom - $rect.Top - $client.Bottom
  if ($width -ge 1920) {$outerW=$width; $outerH=$height}
  [void][PreviewMeasureWindow]::SetWindowPos($window,[IntPtr]::Zero,0,0,$outerW,$outerH,0x14)
  Start-Sleep -Milliseconds 350
  $signals=$env:SHOWBASE_UX_SIGNALS
  $pending=Join-Path $signals 'request.tmp'
  [IO.File]::WriteAllText($pending,$name)
  [IO.File]::Move($pending,(Join-Path $signals 'capture.txt'))
  for($i=0;$i -lt 100;$i++) {
    $done=Join-Path $signals 'done.txt'
    if(Test-Path -LiteralPath $done) {
      if([IO.File]::ReadAllText($done) -ne $name) {throw 'Unexpected window capture'}
      [IO.File]::Delete($done)
      $image=[Drawing.Image]::FromFile((Join-Path $out $name))
      try {if($image.Width -ne $width -or $image.Height -ne $height){throw "Wrong dimensions for $name (expected ${width}x${height}, received $($image.Width)x$($image.Height))"}} finally {$image.Dispose()}
      Write-Output "Captured $name"
      return
    }
    if(Test-Path (Join-Path $signals 'failed.txt')) {throw "DrawToBitmap failed for $name"}
    Start-Sleep -Milliseconds 100
  }
  throw "Timed out drawing $name"
}
$env:SHOWBASE_UX_INSTALLED_EXE=$source[0].FullName
$env:SHOWBASE_UX_SIGNALS=Join-Path $testRoot 'signals'
[void][IO.Directory]::CreateDirectory($env:SHOWBASE_UX_SIGNALS)
$renderer=Join-Path $testRoot 'ProductUxCapture.exe'
$csc=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
& $csc /nologo /utf8output /codepage:65001 /target:winexe /r:System.Windows.Forms.dll /r:System.Drawing.dll "/out:$renderer" (Resolve-Path -LiteralPath "scripts/ProductUxCapture.cs").Path
if($LASTEXITCODE -ne 0){throw 'Capture helper compilation failed'}
if (!$PlayerCatalog) {$env:SHOWBASE_DIAGNOSTIC_MODULE='1'}
foreach($render in @($false,$true)) {
$env:SHOWBASE_PROFILE=Join-Path $testRoot ("profile-"+[int]$render)
$exe=if($render){$renderer}else{$source[0].FullName}
Write-Output $(if ($render) {"Capturing the installed WinForms assembly"} else {"Exercising the installed Host process"})
$proc = Start-Window $exe
try {
  Start-Sleep -Seconds 2
  $proc.Refresh()
  $handle = ([PreviewMeasureWindow]::HostWindow($proc.Id))

  Start-Sleep -Seconds 3
  if ($OriginalLotomal) {
    Invoke-Button 'Библиотека'
    if ((Find-Button 'Открыть Lotomal') -ne [IntPtr]::Zero) {throw 'Original game action shown for the default Counter'}
    Invoke-Button 'Lotomal'
    for ($i=0; $i -lt 100; $i++) {
      if ((Find-Button 'Открыть Lotomal') -ne [IntPtr]::Zero) { break }
      Start-Sleep -Milliseconds 200
    }
    foreach ($button in @('Открыть Lotomal','Игрок 1','Игрок 2','Пригласить игрока','Темы игры','Вернуть игрока по месту','Панель ведущего','Ссылка OBS')) {
      if ((Find-Button $button) -eq [IntPtr]::Zero) {throw "Missing local Lotomal control: $button"}
    }
    Add-Type -AssemblyName System.Windows.Forms
    $area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    # Reserve the native window frame and taskbar space on small Windows runners.
    $captureWidth = [Math]::Min(1280, $area.Width - 48)
    $captureHeight = [Math]::Min(720, $area.Height - 80)
    Write-Output "Testing original library at ${captureWidth}x${captureHeight} client pixels"
    Capture $captureWidth $captureHeight 'host-original-library.png'
    Invoke-Button 'Панель ведущего'
    $expectedNotice = 'Сначала создайте лобби в оригинальном Lotomal'
    for ($i=0; $i -lt 150; $i++) {
      $notice = [PreviewMeasureWindow]::Child([PreviewMeasureWindow]::HostWindow($proc.Id), $expectedNotice, $false)
      if ($notice -ne [IntPtr]::Zero) { break }
      Start-Sleep -Milliseconds 200
    }
    if ($notice -eq [IntPtr]::Zero) {
      throw 'Installed Host failed to explain the required room'
    }
    Write-Output 'Verified eight native original Lotomal controls and the supervisor response'
    continue
  }
  if ($PlayerCatalog) {
    if ((Find-Button 'Счётчик') -ne [IntPtr]::Zero) {throw 'Retired diagnostic in normal library'}
    foreach ($retired in @('Назад','Вперёд')) {
      if ((Find-Button $retired) -ne [IntPtr]::Zero) { throw "Retired navigation visible: $retired" }
    }
    if (![PreviewMeasureWindow]::FilterLibrary($handle,'нет такой игры')) {throw 'Native library search missing'}
    if ((Find-Button 'Lotomal') -ne [IntPtr]::Zero) {throw 'Library still shows a non-matching game'}
    [void][PreviewMeasureWindow]::FilterLibrary($handle,'lOt')
    Invoke-Button 'Lotomal'
    [void][PreviewMeasureWindow]::FilterLibrary($handle,'')
    Capture 1280 720 'host-library.png'
    Capture 1920 1080 'host-library-1920.png'
    Invoke-Button 'Showbase'
    Capture 1280 720 'host-home.png'
    Invoke-Button 'Магазин'
    Invoke-Button 'Lotomal'
    Capture 1280 720 'host-store.png'
    Invoke-Button 'Поле чудес'
    if ((Find-Button 'Установить Поле чудес') -ne [IntPtr]::Zero) {throw 'Announced game can be installed'}
    Capture 1280 720 'host-upcoming.png'
    Invoke-Button 'Страница игры'
    Capture 1280 720 'host-game.png'
    foreach ($view in @(@('Лобби','lobby'),@('Эфиры','streams'),@('Аккаунт','account'),@('Загрузки','downloads'),@('Настройки','settings'),@('События Host','events'))) {
      Invoke-Button $view[0]
      Capture 1280 720 ('host-'+$view[1]+'.png')
    }
    if ($LibraryInstall) {
      Invoke-Button 'Библиотека'
      if ((Find-Button 'Создать лобби') -eq [IntPtr]::Zero) {Invoke-Button 'Установить Lotomal'}
      Invoke-Button 'Создать лобби'
      Invoke-Button 'Лобби'
      for ($i=0; $i -lt 60 -and (Find-Button 'Показать код') -eq [IntPtr]::Zero; $i++) {Start-Sleep -Milliseconds 250}
      if ((Find-Button 'Показать код') -eq [IntPtr]::Zero) {throw 'Lotomal room did not start'}
      Capture 1280 720 'host-running.png'
      if ((Find-Button 'Ссылка для OBS') -ne [IntPtr]::Zero) {throw 'Technical links visible before disclosure'}
      Invoke-Button 'Ещё действия'
      if ((Find-Button 'Ссылка для OBS') -eq [IntPtr]::Zero) {throw 'Missing expanded OBS link'}
      Capture 1280 720 'host-room-actions.png'
      Invoke-Button 'Свернуть'
      Invoke-Button 'Участники'
      Capture 1280 720 'host-participants.png'
    }
    continue
  }
  Capture 1280 720 'host-home.png'
  if ($TwitchOnly) {
    Invoke-Button 'Аккаунт'
    if ((Find-Button 'Войти через Twitch') -eq [IntPtr]::Zero) { throw 'Twitch sign-in is missing from the installed Host' }
    foreach ($retired in @('Войти','Регистрация на сайте','Локальный аккаунт')) {
      if ((Find-Button $retired) -ne [IntPtr]::Zero) { throw 'Unexpected alternative account action' }
    }
    Capture 1280 720 'host-account.png'
  }
  Invoke-Button 'Магазин'
  Capture 1280 720 'host-store.png'
  if ($LibraryInstall) {
    Invoke-Button 'Библиотека'
    Invoke-Button 'Lotomal'
    # Selection is acknowledged by the installed Host before the library repaints.
    for ($i=0; $i -lt 50 -and (Find-Button 'Выпуск модуля') -eq [IntPtr]::Zero; $i++) {
      Start-Sleep -Milliseconds 200
    }
    if ((Find-Button 'Выпуск модуля') -eq [IntPtr]::Zero) {throw 'Missing module release in library'}
    Capture 1280 720 'host-module-release.png'
    Invoke-Button 'Счётчик'
  }
  if (!$render -or ((Find-Button 'Установить Счётчик') -ne [IntPtr]::Zero)) {Invoke-Button 'Установить Счётчик'}
  elseif ((Find-Button 'В библиотеку') -eq [IntPtr]::Zero -and (Find-Button 'Создать лобби') -eq [IntPtr]::Zero) {throw 'Expected the verified installed module'}
  Invoke-Button 'Библиотека'
  Capture 1280 720 'host-library-1280.png'
  Capture 1920 1080 'host-library-1920.png'
  Invoke-Button 'Страница игры'
  Capture 1280 720 'host-game.png'
  if (!$render) {$samples = @(Measure-Window 'installed-idle' $proc)}
  Invoke-Button 'Настройки'
  Capture 1280 720 'host-settings.png'
  Invoke-Button 'События Host'
  Capture 1280 720 'host-events.png'
  Invoke-Button 'Эфиры'
  Capture 1280 720 'host-streams.png'
  Invoke-Button 'Загрузки'
  Capture 1280 720 'host-updates.png'
  Invoke-Button 'Лобби'
  Capture 1280 720 'host-create.png'
  Invoke-Button 'Создать лобби'
  for ($i=0; $i -lt 75; $i++) {
    $invite = Get-ChildItem -LiteralPath $env:SHOWBASE_PROFILE -Filter invites.json -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($invite -and ((Find-Button 'Показать код') -ne [IntPtr]::Zero)) {break}
    Start-Sleep -Milliseconds 200
  }
  if (!$invite -or !((Find-Button 'Показать код') -ne [IntPtr]::Zero)) {throw 'Expected a running room with its code hidden'}
  Capture 1280 720 'host-lobby.png'
  $env:SHOWBASE_BENCH_INVITES = $invite.FullName
  $driver = Start-Process -FilePath (Get-Command node).Source -ArgumentList 'scripts/product-ux-round.mjs' -PassThru -WindowStyle Hidden
  Invoke-Button 'Участники'
  $hasPlayer = $false
  for ($i=0; $i -lt 80; $i++) {
    $hasPlayer = (Find-Button 'Отключить участника') -ne [IntPtr]::Zero
    if ($hasPlayer) {break}
    Start-Sleep -Milliseconds 250
  }
  if (!$hasPlayer) {throw 'The guest did not appear in the installed Host roster'}
  Capture 1280 720 'host-participants.png'
  if (!$render) {$samples += Measure-Window 'installed-during-round' $proc}
  # The driver waits for a durable acknowledgement after every one of the 40 clicks.
  if (!$driver.WaitForExit(90000)) {
    $driver.Kill()
    throw 'Timed out waiting for the guest, owner and OBS to confirm the final score'
  }
  if ($driver.ExitCode -ne 0) {throw "Browser round verification exited with code $($driver.ExitCode)"}
  if (!$render) {@{ dpi=[PreviewMeasureWindow]::GetDpiForWindow($handle); samples=$samples; score=40; installerSHA256=(Get-FileHash $setup).Hash } | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $out 'host-measurements.json') -Encoding utf8}
} finally {
  if (!$proc.HasExited) {$proc.CloseMainWindow() | Out-Null}
  if (!$proc.WaitForExit(3000)) {$proc.Kill()}
  [void][PreviewMeasureWindow]::CloseDesktop([PreviewMeasureWindow]::TestDesktop)
}
}
