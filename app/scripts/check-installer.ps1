# Runs the installer that was just built, for one person and for all users: puts it over an earlier version whose app is
# open, over itself, and takes it away again. It changes the computer it runs on, so it only does so on a build server.
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'This installs and removes the app: it is for a build server only.' }
$app = Split-Path $PSScriptRoot
$setup = @(Get-ChildItem (Join-Path $app 'dist\Acai-windows-*.exe'))
if ($setup.Count -ne 1) { throw "expected one installer, found $($setup.Count)" }
$setup = $setup[0].FullName

# an installer as the first versions had it: another name on its pages, and electron-builder's own check
$old = Join-Path $env:RUNNER_TEMP 'old-installer'
New-Item -ItemType Directory -Force $old | Out-Null
Set-Content (Join-Path $old 'none.nsh') '; nothing of ours'
Push-Location $app
npx electron-builder --win nsis --x64 --publish never --prepackaged dist/win-unpacked "-c.directories.output=$old" "-c.nsis.include=$old\none.nsh" "-c.productName=Acai" "-c.compression=store"
if ($LASTEXITCODE) { throw 'the earlier installer was not built' }
Pop-Location
$oldSetup = (Get-ChildItem "$old\Acai-windows-*.exe").FullName

$env:ACAI_FAKE = '1'; $env:ACAI_BACKGROUND = '1'; $env:ACAI_USER_DATA = "$env:RUNNER_TEMP\acai-installer"
# every program started from here on, with who started it
Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStartTrace' -SourceIdentifier starts
Start-Sleep 2

function Invoke-Setup([string]$program, [string[]]$with) {
  $p = Start-Process $program $with -PassThru
  if (-not $p.WaitForExit(240000)) { throw "$program did not end" }
  if ($p.ExitCode) { throw "$program ended with code $($p.ExitCode)" }
  $p.Id
}
function Get-Entry {
  @(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'Açaí *' -or $_.DisplayName -like 'Acai *' })
}
function Start-App {
  $p = Start-Process $exe -PassThru
  Start-Sleep 15
  if ($p.HasExited) { throw 'the installed app did not stay open' }
  $p
}
function Assert-Installed([string]$name) {
  if (-not (Test-Path $exe)) { throw "the app is not in $folder" }
  $entry = Get-Entry
  if ($entry.Count -ne 1) { throw "Windows lists the app $($entry.Count) times" }
  if ($entry[0].DisplayName -notlike "$name *") { throw "Windows lists the app as $($entry[0].DisplayName)" }
}
# what a program started, and what those started in turn
function Get-Started([int]$id) {
  Start-Sleep 3
  $family = [System.Collections.Generic.HashSet[int]]::new(); [void]$family.Add($id)
  Get-Event -SourceIdentifier starts | ForEach-Object { $_.SourceEventArgs.NewEvent } | Sort-Object TIME_CREATED | ForEach-Object {
    if ($family.Contains([int]$_.ParentProcessID)) { [void]$family.Add([int]$_.ProcessID); $_.ProcessName }
  }
}
function Assert-Quiet([int]$id, [string]$what) {
  $names = @(Get-Started $id)
  "${what}: started $($names -join ', ')"
  # its own uninstaller, under the two names it runs by. Anything else, PowerShell above all, looks like an attack to an antivirus program
  $odd = $names | Where-Object { $_ -notmatch '^(old-uninstaller|Un_?[A-Z]?|Un)\.exe$' }
  if ($odd) { throw "$what started $($odd -join ', ')" }
  if (-not $names) { throw "${what}: no program was seen starting, so nothing was checked" }
}
# An update does all the work itself. The last check of this file proves that a program would have been seen
function Assert-Alone([int]$id, [string]$what) {
  $names = @(Get-Started $id)
  if ($names) { throw "$what started $($names -join ', ')" }
  "${what}: started nothing"
}
# nothing of the earlier version, and no copy of the installer, stays behind
function Assert-Clean {
  if (Test-Path "$folder\left-by-the-earlier-version.txt") { throw 'files of the earlier version were left' }
  if (Test-Path "$folder\previous-version") { throw 'the folder used during the update was left' }
  if (Test-Path "$env:LOCALAPPDATA\@acaiapp-updater") { throw 'a copy of the installer was left' }
  $links = @(Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs", "$env:ProgramData\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter '*.lnk' | Where-Object { $_.BaseName -in 'Acai', 'Açaí' })
  if ($links.Count -ne 1) { throw "the start menu has the app $($links.Count) times" }
}

foreach ($for in '/currentuser', '/allusers') {
  $folder = if ($for -eq '/allusers') { "$env:ProgramFiles\Acai" } else { "$env:LOCALAPPDATA\Programs\Acai" }
  $exe = "$folder\Acai.exe"

  $id = Invoke-Setup $oldSetup '/S', $for
  Assert-Installed 'Acai'
  Set-Content "$folder\left-by-the-earlier-version.txt" 'x'
  $open = Start-App
  $id = Invoke-Setup $setup '/S'
  if (-not $open.HasExited) { throw 'the update did not close the open app' }
  Assert-Installed 'Açaí'
  Assert-Alone $id "$for, over the earlier version"
  Assert-Clean

  $open = Start-App
  $id = Invoke-Setup $setup '/S'
  if (-not $open.HasExited) { throw 'installing again did not close the open app' }
  Assert-Installed 'Açaí'
  Assert-Alone $id "$for, over itself"
  Assert-Clean

  # the way the app starts it, with its window: it asks nothing, waits for the app to quit by itself, and opens it again
  $open = Start-App
  $setupRun = Start-Process $setup '--updated' -PassThru
  Start-Sleep 2
  if ($open.HasExited) { throw 'the update closed the app without giving it time to save' }
  Get-Process Acai -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Stop-Process -Force -ErrorAction SilentlyContinue
  if (-not $setupRun.WaitForExit(240000)) { throw 'the update started by the app waited for an answer' }
  if ($setupRun.ExitCode) { throw "the update started by the app ended with code $($setupRun.ExitCode)" }
  Assert-Installed 'Açaí'
  Assert-Clean
  for ($i = 0; $i -lt 30 -and -not ($again = @(Get-Process Acai -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })); $i++) { Start-Sleep 1 }
  if (-not $again) { throw 'the update did not open the app again' }
  $again | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep 3
  "$for, started by the app: asked nothing and opened the app again"

  # a file that another program holds: the update gives up, and the version that was there is whole
  $before = (Get-ChildItem $folder -Recurse -File).Count
  $held = [System.IO.File]::Open("$folder\resources\app.asar", 'Open', 'Read', 'Read')
  try {
    $p = Start-Process $setup '/S' -PassThru
    if (-not $p.WaitForExit(240000)) { throw 'the update did not end while a file was in use' }
    if ($p.ExitCode -ne 2) { throw "the update ended with code $($p.ExitCode) while a file was in use" }
  } finally { $held.Close() }
  if ((Get-ChildItem $folder -Recurse -File).Count -ne $before) { throw 'an update that gave up left the app incomplete' }
  Assert-Installed 'Açaí'
  if (-not (Get-Entry)[0].UninstallString) { throw 'an update that gave up left the app without a way to remove it' }

  $open = Start-App
  $id = Invoke-Setup "$folder\Uninstall Acai.exe" '/S', $for
  # the uninstaller goes on in a copy of itself
  for ($i = 0; $i -lt 60 -and ((Test-Path $exe) -or (Get-Entry).Count); $i++) { Start-Sleep 1 }
  if ((Test-Path $exe) -or (Get-Entry).Count) { throw 'the app was not removed' }
  if (-not $open.HasExited) { throw 'uninstalling did not close the open app' }
  Assert-Quiet $id "$for, uninstalling"
}

# from one person to all users: the version of that person goes away
$folder = "$env:ProgramFiles\Acai"; $exe = "$folder\Acai.exe"
$id = Invoke-Setup $oldSetup '/S', '/currentuser'
$id = Invoke-Setup $setup '/S', '/allusers'
Assert-Installed 'Açaí'
if (Test-Path "$env:LOCALAPPDATA\Programs\Acai\Acai.exe") { throw 'the version of one person was left' }
Assert-Quiet $id 'from one person to all users'
$id = Invoke-Setup "$folder\Uninstall Acai.exe" '/S', '/allusers'
for ($i = 0; $i -lt 60 -and ((Test-Path $exe) -or (Get-Entry).Count); $i++) { Start-Sleep 1 }
if ((Test-Path $exe) -or (Get-Entry).Count) { throw 'the app was not removed' }

# the watch itself: the earlier installer has to be caught starting PowerShell, or the checks above prove nothing
$id = Invoke-Setup $oldSetup '/S', '/currentuser'
$names = @(Get-Started $id)
if ($names -notcontains 'powershell.exe') { throw "the earlier installer was seen starting only: $($names -join ', ')" }
Unregister-Event starts
'ok: the installer updates and installs again without starting any program, and removes the app with only its own uninstaller'
