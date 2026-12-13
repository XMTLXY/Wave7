# Builds Wave7 from castLabs Electron 44 (Widevine build) + the app folder, and with
# -Release also the downloads: release\Wave7-Setup-<version>-x64.exe (installer) and
# Wave7-Portable-<version>-x64.exe.
# Works on Windows PowerShell 2.0 (stock Windows 7); needs the .NET Framework 4.5+ compiler
# that comes with Windows (for native\*.cs).
#
#   powershell -ExecutionPolicy Bypass -File build.ps1              # dist\x64\Wave7
#   powershell -ExecutionPolicy Bypass -File build.ps1 -Release     # + release\ downloads
#   ... -Release -ReleaseDir ..\Releases                             # downloads somewhere else
#   powershell -ExecutionPolicy Bypass -File build.ps1 -Sign        # + sign with YOUR castLabs account
#
# 64-bit only: castLabs Electron 44 has no 32-bit Windows build. It's built for Windows 10+;
# on Windows 7/8 Wave7 runs through VxKex's loader (see app\main.js).
#
# Builds are never signed unless you ask (-Sign), and a signed build is never packaged:
# a VMP signature belongs to the castLabs account that made it, so every user signs their
# own copy with "Wave7 DRM Setup" instead.
param([string]$Arch = "x64", [switch]$Release, [switch]$Sign, [string]$ReleaseDir = "release")

$ErrorActionPreference = "Stop"
if ($Release -and $Sign) { throw "-Release and -Sign can't be combined: a release must not carry your own castLabs signature." }

if ($Arch -ne "x64") { throw "Only -Arch x64 is supported: castLabs Electron 44 has no 32-bit Windows build." }
$root    = Split-Path -Parent $MyInvocation.MyCommand.Definition
$electron = "v44.11.6+wvcus"
$zipName = "electron-$electron-win32-$Arch.zip"
$base    = "https://github.com/castlabs/electron-releases/releases/download/" + [Uri]::EscapeDataString($electron) + "/"
$vendor  = Join-Path $root "vendor"
$zipPath = Join-Path $vendor $zipName
$outDir  = Join-Path $root "dist\$Arch\Wave7"
$objDir  = Join-Path $root "dist\obj"
$csc     = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"
$version = ([regex]::Match([IO.File]::ReadAllText((Join-Path $root "app\package.json")), '"version"\s*:\s*"([^"]+)"')).Groups[1].Value

# Portable Python for "Wave7 DRM Setup" (castLabs' signing tool is a Python package), so users
# don't have to install Python. 3.8.10 is the last Python for Windows 7 and runs on 7-11.
# SHA-256s of python.org's official zips (their MD5s match python.org's release page) and of
# PyPI's pip wheel (matches pypi.org/project/pip/24.3.1).
$pyArch  = if ($Arch -eq "ia32") { "win32" } else { "amd64" }
$pyZipName = "python-3.8.10-embed-$pyArch.zip"
$pyZipSha = @{ "amd64" = "abbe314e9b41603dde0a823b76f5bbbe17b3de3e5ac4ef06b759da5466711271";
               "win32" = "760dc79bcb434ee80b1001a30bb6f798287881851bac6d8137867894d40ef1fc" }[$pyArch]
$pipWhlName = "pip-24.3.1-py3-none-any.whl"
$pipWhlUrl = "https://files.pythonhosted.org/packages/ef/7d/500c9ad20238fcfcb4cb9243eede163594d7020ce87bd9610c9e02771876/$pipWhlName"
$pipWhlSha = "3790624780082365f47549d032f3770eeb2b1e8bd1f7b2e02dace1afa361b4ed"

function Fetch($url, $path) {
  # WinHTTP uses the system TLS 1.2 stack; .NET 3.5 under PowerShell 2.0 cannot.
  $w = New-Object -ComObject WinHttp.WinHttpRequest.5.1
  $w.SetTimeouts(30000, 30000, 30000, 600000)
  $w.Open("GET", $url, $false)
  $w.SetRequestHeader("User-Agent", "wave7-build")
  $w.Send()
  if ($w.Status -ne 200) { throw "HTTP $($w.Status) downloading $url" }
  [IO.File]::WriteAllBytes($path, [byte[]]$w.ResponseBody)
}

function Sha256($path) {
  $fs = [IO.File]::OpenRead($path)
  try { ([BitConverter]::ToString((New-Object Security.Cryptography.SHA256Managed).ComputeHash($fs)) -replace "-", "").ToLower() }
  finally { $fs.Close() }
}

# Console programs' output is piped through this rather than written straight to the console:
# on PowerShell 2.0, a program writing to the console that Write-Host also uses makes the next
# Write-Host fail ("The OS handle's position is not what FileStream expected"), which stopped
# builds halfway.
function Show { process { Write-Host $_ } }

function Compile($out, $source, $refs, $target = "winexe", $extra = @()) {
  $cscArgs = @("/nologo", "/target:$target", "/optimize+", "/out:$out")
  foreach ($r in $refs) { $cscArgs += "/r:$r" }
  foreach ($x in $extra) { $cscArgs += $x }
  $cscArgs += $source
  & $csc $cscArgs | Show
  if ($LASTEXITCODE -ne 0) { throw "Compiling $source failed." }
}

Write-Host "Wave7 $version ($Arch)"

# ---- Electron, checked against castLabs' published checksums ----
New-Item -ItemType Directory -Force $vendor | Out-Null
$sums = Join-Path $vendor "SHASUMS256-$electron.txt"
if (-not (Test-Path $sums)) { Write-Host "Downloading checksums..."; Fetch ($base + "SHASUMS256.txt") $sums }
if (-not (Test-Path $zipPath)) { Write-Host "Downloading $zipName (~100 MB)..."; Fetch ($base + [Uri]::EscapeDataString($zipName)) $zipPath }
$expected = ((Get-Content $sums) | Where-Object { $_ -match ([regex]::Escape($zipName) + '$') }) -replace '\s.*$', ''
$actual = Sha256 $zipPath
if (-not $expected -or $actual -ne $expected) {
  Remove-Item $zipPath
  throw "Checksum mismatch for $zipName (expected $expected, got $actual). Deleted it; run again."
}
Write-Host "Electron checksum OK."

# ---- portable Python + pip, checked against the official checksums ----
foreach ($dl in @(@($pyZipName, ("https://www.python.org/ftp/python/3.8.10/" + $pyZipName), $pyZipSha),
                  @($pipWhlName, $pipWhlUrl, $pipWhlSha))) {
  $path = Join-Path $vendor $dl[0]
  if (-not (Test-Path $path)) { Write-Host "Downloading $($dl[0])..."; Fetch $dl[1] $path }
  if ((Sha256 $path) -ne $dl[2]) { Remove-Item $path; throw "Checksum mismatch for $($dl[0]). Deleted it; run again." }
}
Write-Host "Python checksums OK."

# ---- native helpers ----
if (-not (Test-Path $csc)) { throw "The .NET Framework 4 compiler wasn't found at $csc." }
New-Item -ItemType Directory -Force $objDir | Out-Null
Write-Host "Compiling native helpers..."
Compile (Join-Path $objDir "xmenu.exe") (Join-Path $root "native\xmenu.cs") @("System.Drawing.dll", "System.Windows.Forms.dll")
$appIcon = Join-Path $root "app\icon.ico"   # the Wave7 icon: exe, Setup, tray (app uses it too)
Compile (Join-Path $objDir "Setup.exe") (Join-Path $root "native\setup.cs") @("System.Drawing.dll", "System.Windows.Forms.dll", "System.IO.Compression.dll") "winexe" @("/win32icon:$appIcon", ("/win32manifest:" + (Join-Path $root "native\setup.manifest")))
Compile (Join-Path $objDir "exeres.exe") (Join-Path $root "native\exeres.cs") @() "exe"

# ---- assemble ----
if (Get-Process Wave7 -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$outDir*" }) {
  throw "This build of Wave7 is running; quit it (tray icon > Quit) and build again."
}
if (Test-Path $outDir) { Remove-Item -Recurse -Force $outDir }
New-Item -ItemType Directory -Force $outDir | Out-Null

Write-Host "Extracting Electron..."
$shell = New-Object -ComObject Shell.Application
$shell.NameSpace($outDir).CopyHere($shell.NameSpace($zipPath).Items(), 0x14)   # no UI, yes to all

Rename-Item (Join-Path $outDir "electron.exe") "Wave7.exe"
# Give the exe Wave7's icon and name (Explorer, shortcuts, Task Manager). This changes the
# exe, so it must happen before any signing below; app\icon.ico is the icon.
& (Join-Path $objDir "exeres.exe") (Join-Path $outDir "Wave7.exe") $appIcon $version `
  "CompanyName=XMTLXY" "FileDescription=Wave7" "FileVersion=$version" "InternalName=Wave7" `
  "LegalCopyright=Copyright 2026 XMTLXY" "OriginalFilename=Wave7.exe" "ProductName=Wave7" "ProductVersion=$version" | Show
if ($LASTEXITCODE -ne 0) { throw "Setting Wave7's icon and name failed." }
# Widevine looks for the VMP signature next to the exe by name (Wave7.exe.sig). castLabs
# Electron 44 ships none (older versions shipped a public development one); every user makes
# their own with "Wave7 DRM Setup", which signs the exe as built.
$devSig = Join-Path $outDir "electron.exe.sig"
if (Test-Path $devSig) { Rename-Item $devSig "Wave7.exe.sig" }
$res = Join-Path $outDir "resources"
$defaultApp = Join-Path $res "default_app.asar"
if (Test-Path $defaultApp) { Remove-Item $defaultApp }
Copy-Item -Recurse (Join-Path $root "app") (Join-Path $res "app")
New-Item -ItemType Directory -Force (Join-Path $res "app\native") | Out-Null
Copy-Item (Join-Path $objDir "xmenu.exe") (Join-Path $res "app\native\xmenu.exe")
Copy-Item (Join-Path $root "packaging\Wave7 DRM Setup.cmd") $outDir
Copy-Item (Join-Path $root "LICENSE") (Join-Path $outDir "LICENSE.Wave7.txt")

# Portable Python in python\ (its own LICENSE.txt included): the embeddable zip, with
# "import site" switched on in python38._pth so packages in Lib\site-packages load, and pip
# unpacked there (a wheel is a zip; pip runs as "python -m pip"). DRM Setup installs
# castLabs' tool into it on first use.
Write-Host "Adding portable Python..."
$pyDir = Join-Path $outDir "python"
$sitePkgs = Join-Path $pyDir "Lib\site-packages"
New-Item -ItemType Directory -Force $sitePkgs | Out-Null
$shell.NameSpace($pyDir).CopyHere($shell.NameSpace((Join-Path $vendor $pyZipName)).Items(), 0x14)
$pipZip = Join-Path $objDir "pip.zip"   # Explorer only opens wheels named .zip
Copy-Item (Join-Path $vendor $pipWhlName) $pipZip -Force
$shell.NameSpace($sitePkgs).CopyHere($shell.NameSpace($pipZip).Items(), 0x14)
$pth = Join-Path $pyDir "python38._pth"
[IO.File]::WriteAllText($pth, ([IO.File]::ReadAllText($pth) -replace '#\s*import site', 'import site'))
# -B: write no compiled .pyc files; they'd carry this PC's build path into the downloads.
& (Join-Path $pyDir "python.exe") -B -c "import pip, site; print('pip ' + pip.__version__)" | Show
if ($LASTEXITCODE -ne 0) { throw "The portable Python doesn't run or can't find pip." }
Get-ChildItem $pyDir -Recurse -Force -Filter "__pycache__" | Where-Object { $_.PSIsContainer } | ForEach-Object { Remove-Item -Recurse -Force $_.FullName }

if ($Sign) {
  # For your own testing only: signs with the castLabs account on this PC (sign in first
  # with "Wave7 DRM Setup"). Uses the bundled Python, installing castLabs' tool into it.
  $py = Join-Path $pyDir "python.exe"
  & $py -W ignore -c "import castlabs_evs.vmp" 2>$null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "Installing castLabs' signing tool into the portable Python..."
    # cryptography 43+ needs Windows 10 functions; 42.x runs on 7-11 (and VxKex can make
    # Windows 7 report itself as 10), so always pin it.
    & $py -m pip install --disable-pip-version-check --no-warn-script-location castlabs-evs "cryptography<43" | Show
    if ($LASTEXITCODE -ne 0) { throw "Installing castlabs-evs failed." }
  }
  Write-Host "VMP-signing with your castLabs EVS account..."
  & $py -W ignore -m castlabs_evs.vmp sign-pkg -H Wave7 $outDir   # -H: sign Wave7.exe, not another .exe
  if ($LASTEXITCODE -ne 0) { throw "EVS signing failed." }
}
Write-Host "Built: $outDir\Wave7.exe"

# ---- downloads ----
if ($Release) {
  # Belt and braces: a release must not carry a personal signature. Any Wave7.exe.sig must be
  # castLabs' public development one from the zip (Electron 44's zip has none, so then none).
  $packedSig = Join-Path $outDir "Wave7.exe.sig"
  $zipSig = $shell.NameSpace($zipPath).ParseName("electron.exe.sig")
  if (Test-Path $packedSig) {
    if (-not $zipSig) { throw "Wave7.exe.sig isn't castLabs' original; refusing to package a personally signed build." }
    $tmp = Join-Path $objDir "sigcheck"
    if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
    New-Item -ItemType Directory -Force $tmp | Out-Null
    $shell.NameSpace($tmp).CopyHere($zipSig, 0x14)
    if ((Sha256 (Join-Path $tmp "electron.exe.sig")) -ne (Sha256 $packedSig)) {
      throw "Wave7.exe.sig isn't castLabs' original; refusing to package a personally signed build."
    }
  }

  $relDir = $ReleaseDir
  if (-not [IO.Path]::IsPathRooted($relDir)) { $relDir = Join-Path $root $relDir }
  New-Item -ItemType Directory -Force $relDir | Out-Null
  # Named like WhatsApp for Windows 7+'s downloads. Both are the same small program (native\
  # setup.cs) with the build packed in: the Setup installs it; the Portable unpacks it once
  # into %LOCALAPPDATA%\Wave7\Portable and runs it from there.
  $archName = if ($Arch -eq "ia32") { "ia32" } else { "x64" }
  $setup = Join-Path $relDir "Wave7-Setup-$version-$archName.exe"
  $portable = Join-Path $relDir "Wave7-Portable-$version-$archName.exe"
  Write-Host "Packing $setup..."
  & (Join-Path $objDir "Setup.exe") --pack $outDir $version $setup | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Packing the Setup failed." }
  Write-Host "Packing $portable..."
  & (Join-Path $objDir "Setup.exe") --pack-portable $outDir $version $portable | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Packing the Portable failed." }
  # No source download here: GitHub adds "Source code (zip / tar.gz)" to every Release.
  foreach ($f in @($setup, $portable)) { Write-Host ("  {0}  {1:N1} MB  SHA-256 {2}" -f (Split-Path -Leaf $f), ((Get-Item $f).Length / 1MB), (Sha256 $f)) }
}
