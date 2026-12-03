# Run from repository root with the original Host build and preview build present.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class PreviewMeasureWindow {
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")] public static extern IntPtr ReadText(IntPtr h, int msg, IntPtr size, System.Text.StringBuilder s);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h,int msg,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr handle, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr handle, IntPtr after, int x, int y, int w, int h, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle,int command);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[void][PreviewMeasureWindow]::SetProcessDPIAware()
$source = Get-ChildItem -Path dist/desktop-build -Recurse -Filter ShowbaseHost.exe | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (!$source) { throw 'Run pnpm run build:desktop first' }
$profile = Join-Path (Resolve-Path dist) ('compact-measure-' + [guid]::NewGuid().ToString('N'))
$env:SHOWBASE_PROFILE = $profile
$env:SHOWBASE_LOCAL_AUTH_TEST = '1'
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
$env:SHOWBASE_PLATFORM_PORT = [string]$listener.LocalEndpoint.Port
$listener.Stop()
$target = (Resolve-Path 'design/windows-preview/bin/Release/net48/ShowbasePreview.exe').Path
$out = (Resolve-Path 'docs/design-review/compact').Path
$started = @()
function Start-Window($exe) {
  $proc = Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe) -PassThru
  $proc.WaitForInputIdle(10000) | Out-Null
  for ($i=0; $i -lt 40; $i++) {
    $proc.Refresh()
    if ($proc.MainWindowHandle -ne 0) { return $proc }
    Start-Sleep -Milliseconds 250
  }
  throw 'Test window did not appear'
}
function Find-Button($root,$name) {
  $items=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
  foreach($element in $items) {
    if ($element.Current.ClassName -notlike 'WindowsForms10.BUTTON*') {continue}
    $caption=[Text.StringBuilder]::new(128)
    $handle=[IntPtr]$element.Current.NativeWindowHandle
    [void][PreviewMeasureWindow]::ReadText($handle,13,[IntPtr]128,$caption)
    if ($caption.ToString() -ceq $name) {return $element}
  }
}
function Invoke-Button($root,$name) {
  for ($i=0; $i -lt 25; $i++) {
    $button = Find-Button $root $name
    if ($button -and $button.Current.IsEnabled) {
      $handle=[IntPtr]$button.Current.NativeWindowHandle
      [void][PreviewMeasureWindow]::SendMessage($handle,0x201,[IntPtr]1,[IntPtr]655370)
      [void][PreviewMeasureWindow]::SendMessage($handle,0x202,[IntPtr]0,[IntPtr]655370)
      Start-Sleep -Milliseconds 450
      return
    }
    Start-Sleep -Milliseconds 200
  }
  throw "Missing expected control: $name"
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
function Capture($handle,$width,$height,$name) {
  [void][PreviewMeasureWindow]::SetWindowPos($handle,[IntPtr]::Zero,0,0,$width,$height,0x16)
  Start-Sleep -Milliseconds 900
  $bitmap = [Drawing.Bitmap]::new($width,$height)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $dc = $graphics.GetHdc()
  try { if (![PreviewMeasureWindow]::PrintWindow($handle,$dc,2)) {throw 'Window capture failed'} }
  finally {$graphics.ReleaseHdc($dc); $graphics.Dispose()}
  try {$bitmap.Save((Join-Path $out $name),[Drawing.Imaging.ImageFormat]::Png)} finally {$bitmap.Dispose()}
}
try {
  $old = Start-Window $source.FullName
  $started += $old
  $new = Start-Window $target
  $started += $new
  Start-Sleep -Seconds 4
  $hwnd = $new.MainWindowHandle
  Capture $hwnd 1280 720 'native-1280.png'
  Capture $hwnd 1920 1080 'native-1920.png'
  [void][PreviewMeasureWindow]::ShowWindow($hwnd,6)
  Start-Sleep -Milliseconds 300
  if ([PreviewMeasureWindow]::IsWindowVisible($hwnd)) {throw 'Preview did not hide when minimized'}
  [void][PreviewMeasureWindow]::ShowWindow($hwnd,9)
  $root = [Windows.Automation.AutomationElement]::FromHandle($old.MainWindowHandle)
  Invoke-Button $root 'Библиотека'
  Start-Sleep -Seconds 1
  $result = @(Measure-Window 'original-idle' $old; Measure-Window 'preview-idle' $new)
  if (!(Find-Button $root 'Создать лобби')) {
    Invoke-Button $root 'Открыть магазин'
    Invoke-Button $root 'Установить Счётчик'
    Invoke-Button $root 'Библиотека'
  }
  Invoke-Button $root 'Создать лобби'
  for ($i=0; $i -lt 60; $i++) {
    $invite = Get-ChildItem -LiteralPath $profile -Filter invites.json -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($invite) { break }
    Start-Sleep -Milliseconds 200
  }
  if (!$invite) {throw 'Test room did not start'}
  $env:SHOWBASE_BENCH_INVITES = $invite.FullName
  $driver = Start-Process -FilePath (Get-Command node).Source -ArgumentList 'design/windows-preview/round.mjs' -PassThru -WindowStyle Hidden
  Start-Sleep -Seconds 2
  if ($driver.HasExited) {throw 'Round driver exited before sampling'}
  $result += Measure-Window 'original-during-round' $old
  $result += Measure-Window 'preview-alongside-round' $new
  if (!$driver.WaitForExit(15000) -or $driver.ExitCode -ne 0) {throw 'Round verification failed'}
  $result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $out 'native-resources.json') -Encoding UTF8
  $result | Format-Table
} finally {
  foreach ($proc in $started) {
    if (!$proc.HasExited) {$proc.CloseMainWindow() | Out-Null}
  }
  foreach ($proc in $started) {
    if (!$proc.WaitForExit(3000)) {$proc.Kill()}
  }
}
