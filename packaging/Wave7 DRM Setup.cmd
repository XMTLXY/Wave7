@echo off
rem Wave7 DRM Setup - run once after installing (and again if songs stop playing after
rem an update). Apple Music and Spotify only send songs to apps with a "production VMP
rem signature". castLabs (who make the Electron build Wave7 runs on) give these out free:
rem this creates your own castLabs EVS account (or signs in to it) and signs Wave7.exe.
setlocal
title Wave7 DRM Setup
rem This script's folder without the trailing backslash. Not "%~dp0." : Wave7 started as
rem "...\Wave7\.\Wave7.exe" crashes or hangs under VxKex on Windows 7.
set "APPDIR=%~dp0"
set "APPDIR=%APPDIR:~0,-1%"
rem How to start Wave7.exe: Windows 7/8 (version 6.x) only start it through VxKex's loader.
set "WAVE7="%APPDIR%\Wave7.exe""
set "VXKEXLDR=%ProgramFiles%\VxKex\VxKexLdr.exe"
ver | findstr /r /c:"Version 6\." >nul && if exist "%VXKEXLDR%" set "WAVE7="%VXKEXLDR%" "%APPDIR%\Wave7.exe""
cls
echo ================================================================
echo   Wave7 DRM Setup
echo ================================================================
echo.
echo  Apple Music and Spotify only play songs in apps that carry a
echo  signature from castLabs. It's free; all you need is a castLabs
echo  account (and internet). This window walks you through it.
echo.

rem ---- Python: the portable one that ships in python\, else an installed 3.8+ ----------
set "PY="
set "USERFLAG=--user"
if exist "%APPDIR%\python\python.exe" (
  set "PY=%APPDIR%\python\python.exe"
  set "USERFLAG="
)
if not defined PY for /f "delims=" %%P in ('dir /b /ad /o-n "%LOCALAPPDATA%\Programs\Python\Python3*" 2^>nul') do (
  if not defined PY if exist "%LOCALAPPDATA%\Programs\Python\%%P\python.exe" set "PY=%LOCALAPPDATA%\Programs\Python\%%P\python.exe"
)
if not defined PY (
  py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >nul 2>&1 && set "PY=py -3"
)
if not defined PY (
  python -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >nul 2>&1 && set "PY=python"
)
if not defined PY (
  echo  Python 3.8 or newer is needed and wasn't found.
  echo.
  echo   Windows 7:     install Python 3.8.10 ^(the last version for Windows 7^)
  echo                  https://www.python.org/downloads/release/python-3810/
  echo   Windows 8-11:  install the latest Python from https://www.python.org/downloads/
  echo.
  echo  Then run Wave7 DRM Setup again.
  echo.
  pause
  exit /b 1
)
if "%PY:~0,1%"=="p" (set "RUN=%PY%") else (set "RUN="%PY%"")

rem castLabs' signing tool: install it once, into the portable Python (or, for an installed
rem Python, per user; the commands below run without -I, which would ignore per-user packages).
rem "cryptography" 43 and later need Windows 10 functions ("DLL load failed ... procedure
rem could not be found" on Windows 7); 42.x runs on 7-11, so it's always pinned.
%RUN% -W ignore -c "import castlabs_evs.vmp" >nul 2>&1
if not errorlevel 1 goto haveevs
echo  Installing castLabs' signing tool. This can take a minute or two;
echo  the window isn't stuck...
echo.
%RUN% -m pip install %USERFLAG% --disable-pip-version-check --no-warn-script-location castlabs-evs "cryptography<43"
if errorlevel 1 goto failed
%RUN% -W ignore -c "import castlabs_evs.vmp" >nul 2>&1
if errorlevel 1 goto failed
:haveevs

echo.
echo  ----------------------------------------------------------------
echo   castLabs account
echo  ----------------------------------------------------------------
echo.
echo    1 = Sign in    I already have a castLabs EVS account
echo    2 = Sign up    create a new account (free)
if exist "%USERPROFILE%\.config\evs\config.json" (
  echo    3 = Continue   use the account already signed in on this PC
  echo.
  choice /c 123 /n /m "  Press 1, 2 or 3: "
) else (
  echo.
  choice /c 12 /n /m "  Press 1 or 2: "
)
if errorlevel 255 goto failed
if errorlevel 3 goto sign
if errorlevel 2 goto signup
goto signin

:signup
echo.
echo  It will ask these, in this order. Press Enter after each one:
echo.
echo    1. E-mail Address    your real email (they send a code to it)
echo    2. First Name
echo    3. Last Name
echo    4. Organization      type:  Personal
echo    5. Account Name      a new user name, e.g.  myname-music
echo    6. Password          8+ characters with an UPPERCASE letter, a lowercase
echo                         letter, a number AND a symbol
echo                         (nothing shows on screen while you type it)
echo    7. Verify Password   the same password again
echo    8. Confirmation Code from the castLabs email (check spam too)
echo.
echo  Don't close this window before step 8 is done.
echo.
pause
%RUN% -W ignore -m castlabs_evs.account signup
if errorlevel 1 goto failed
goto sign

:signin
echo.
echo  It will ask for your castLabs Account Name and Password
echo  (nothing shows on screen while you type the password).
echo.
%RUN% -W ignore -m castlabs_evs.account reauth
if errorlevel 1 goto failed

:sign
echo.
echo  Signing Wave7 (this uploads Wave7.exe to castLabs; it takes a few minutes)...
rem -H Wave7: sign Wave7.exe. Without a name hint castLabs signs the first .exe it finds,
rem which in an installed copy is Uninstall.exe.
%RUN% -W ignore -m castlabs_evs.vmp sign-pkg -H Wave7 "%APPDIR%"
if not errorlevel 1 goto signed
if defined RETRIED goto failed
rem A saved sign-in can expire: sign in again, then retry once.
set RETRIED=1
echo.
echo  Please sign in to your castLabs account again.
%RUN% -W ignore -m castlabs_evs.account reauth
if errorlevel 1 goto failed
goto sign

:signed
echo.
echo ================================================================
echo   Done - Wave7 is signed.
echo ================================================================
echo.
rem The signature is only read when Wave7 starts, so restart it: "Wave7.exe --quit" quits a
rem running Wave7 fully (like tray, Quit), then this copy is started.
tasklist /fi "imagename eq Wave7.exe" 2>nul | find /i "Wave7.exe" >nul
if errorlevel 1 goto startapp
echo  Restarting Wave7 so the signature takes effect...
%WAVE7% --quit
set /a WAITED=0
:waitquit
tasklist /fi "imagename eq Wave7.exe" 2>nul | find /i "Wave7.exe" >nul
if errorlevel 1 goto startapp
if %WAITED% geq 15 goto stillopen
timeout /t 1 /nobreak >nul
set /a WAITED+=1
goto waitquit

:stillopen
rem It didn't close in 15 seconds (e.g. a crashed copy held open by Windows' "stopped
rem working" dialog): close it by force, then start it as normal.
echo  Wave7 didn't close by itself; closing it...
taskkill /f /t /im Wave7.exe >nul 2>&1
timeout /t 2 /nobreak >nul
goto startapp

:startapp
echo  Starting Wave7...
rem Started through WMI rather than "start": a Wave7 started from this window attaches to its
rem console, which then stays open (blank) for as long as Wave7 runs.
set "W7CMD=%WAVE7%"
set "W7DIR=%APPDIR%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "exit ([wmiclass]'Win32_Process').Create($env:W7CMD, $env:W7DIR, $null).ReturnValue" >nul 2>&1
if errorlevel 1 start "" %WAVE7%
echo.
echo  All set. This window closes in a few seconds.
timeout /t 5 >nul
exit /b 0

:failed
echo.
echo ================================================================
echo   Something went wrong (see the messages above). You can run
echo   Wave7 DRM Setup again at any time.
echo ================================================================
echo.
pause
exit /b 1
