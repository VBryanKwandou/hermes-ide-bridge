@echo off
setlocal enabledelayedexpansion
title Hermes IDE Bridge
color 0F
mode con: cols=78 lines=28 >nul 2>&1

rem ---------------------------------------------------------------------------
rem  Hermes IDE Bridge -- double-click / CMD installer for Windows.
rem  Zero admin rights required. Installs strictly under %USERPROFILE%\Hermes-IDE-Bridge.
rem  Pass --no-launch to download and unpack without starting the daemon.
rem ---------------------------------------------------------------------------

set "BASE=https://hermes-ide-bridge.vercel.app"
set "TARGET=%USERPROFILE%\Hermes-IDE-Bridge"
set "APPDIR=%TARGET%\app"
set "ZIPPATH=%TARGET%\hermes-ide-bridge.zip"
set "SHIMDIR=%LOCALAPPDATA%\hermes-bridge"
set "PORT=4789"
set "NO_LAUNCH=0"

for %%A in (%*) do (
    if /i "%%~A"=="--no-launch" set "NO_LAUNCH=1"
)

cls
echo.
echo   ==========================================================
echo      Hermes IDE Bridge
echo      Local. Zero API Billing. Direct IDE Session Orchestrator.
echo   ==========================================================
echo.
echo   Folder instalasi  /  Install directory:
echo     %TARGET%
echo.

rem --- 1. Check Node.js ------------------------------------------------------
echo   [1/3]  Memeriksa Node.js  /  Checking for Node.js
where node >nul 2>&1
if errorlevel 1 (
    echo         Belum ada. Memasang lewat winget... / Installing via winget...
    where winget >nul 2>&1
    if errorlevel 1 goto :no_winget
    winget install --id OpenJS.NodeJS.LTS --silent --accept-source-agreements --accept-package-agreements
    set "PATH=%PATH%;%ProgramFiles%\nodejs;%LOCALAPPDATA%\Programs\nodejs"
    where node >nul 2>&1
    if errorlevel 1 goto :node_needs_restart
)
for /f "tokens=*" %%v in ('node --version 2^>nul') do set "NODEVER=%%v"
for /f "tokens=*" %%p in ('where node 2^>nul') do if not defined NODEEXE set "NODEEXE=%%p"
echo         OK  Node.js !NODEVER!
for /f "tokens=1 delims=." %%m in ("!NODEVER:v=!") do set "NODEMAJOR=%%m"
if !NODEMAJOR! LSS 24 goto :node_old
echo.

rem --- 2. Download & unpack bundle -------------------------------------------
echo   [2/3]  Mengunduh paket aplikasi  /  Downloading bundle
if not exist "%TARGET%" mkdir "%TARGET%" 2>nul
if exist "%ZIPPATH%" del /q "%ZIPPATH%" 2>nul

curl -fsSL "%BASE%/hermes-ide-bridge.zip" -o "%ZIPPATH%"
if errorlevel 1 goto :download_failed
if not exist "%ZIPPATH%" goto :download_failed

if exist "%APPDIR%" rmdir /s /q "%APPDIR%" 2>nul
mkdir "%APPDIR%" 2>nul

powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%ZIPPATH%' -DestinationPath '%APPDIR%' -Force"
if errorlevel 1 goto :extract_failed
del /q "%ZIPPATH%" 2>nul

if not exist "%APPDIR%\bin\hermes-bridge.mjs" goto :extract_failed
echo         OK  %APPDIR%

if not exist "%SHIMDIR%" mkdir "%SHIMDIR%" 2>nul
>"%SHIMDIR%\hermes-bridge.cmd" echo @echo off
>>"%SHIMDIR%\hermes-bridge.cmd" echo "!NODEEXE!" "%APPDIR%\bin\hermes-bridge.mjs" %%*
>"%SHIMDIR%\hermes-bridge-mcp.cmd" echo @echo off
>>"%SHIMDIR%\hermes-bridge-mcp.cmd" echo "!NODEEXE!" "%APPDIR%\bin\mcp-server.mjs" %%*
echo         OK  CLI launchers updated in %SHIMDIR%
echo.

if "%NO_LAUNCH%"=="1" (
    echo   [3/3]  Mode --no-launch aktif. Instalasi selesai.
    exit /b 0
)

rem --- 3. Launch daemon & open dashboard -------------------------------------
echo   [3/3]  Membuka dashboard lokal  /  Launching dashboard
echo.
curl -fsS "http://127.0.0.1:%PORT%/api/health" >nul 2>&1
if not errorlevel 1 (
    echo   Daemon sudah berjalan di http://127.0.0.1:%PORT%
    "!NODEEXE!" "%APPDIR%\bin\hermes-bridge.mjs" desktop --port %PORT%
    exit /b 0
)

echo   ==========================================================
echo      Hermes IDE Bridge siap  /  Hermes IDE Bridge is ready
echo   ==========================================================
echo.
echo   Dashboard:   http://127.0.0.1:%PORT%
echo   OpenAI API:  http://127.0.0.1:%PORT%/v1
echo.
echo   BIARKAN JENDELA INI TERBUKA selama memakai Hermes IDE Bridge.
echo   KEEP THIS WINDOW OPEN while using Hermes IDE Bridge.
echo.

set "OPEN_URL=http://127.0.0.1:%PORT%"
start "" /min cmd /c "timeout /t 3 >nul & (if exist ""%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"" (start """" ""%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"" --app=%OPEN_URL% --window-size=1320,860) else (if exist ""%ProgramFiles%\Google\Chrome\Application\chrome.exe"" (start """" ""%ProgramFiles%\Google\Chrome\Application\chrome.exe"" --app=%OPEN_URL% --window-size=1320,860) else (start """" %OPEN_URL%)))"

cd /d "%APPDIR%"
"!NODEEXE!" bin\hermes-bridge.mjs start --port %PORT%

echo.
echo   Hermes IDE Bridge berhenti.  /  Hermes IDE Bridge has stopped.
echo.
pause
exit /b 0

:no_winget
echo.
echo   Node.js belum terpasang dan winget tidak tersedia.
echo   Pasang Node.js dari https://nodejs.org lalu jalankan berkas ini lagi.
echo.
if "%NO_LAUNCH%"=="0" pause
exit /b 1

:node_needs_restart
echo.
echo   Node.js sudah terpasang, tetapi PATH jendela ini belum diperbarui.
echo   Tutup jendela ini, lalu jalankan Hermes-IDE-Bridge.cmd sekali lagi.
echo.
if "%NO_LAUNCH%"=="0" pause
exit /b 1

:node_old
echo.
echo   Node.js !NODEVER! is too old. Version 24 or newer is required.
echo   Node.js !NODEVER! terlalu lama. Dibutuhkan versi 24 atau lebih baru.
echo   Run: winget upgrade OpenJS.NodeJS.LTS  then start this file again.
echo.
if "%NO_LAUNCH%"=="0" pause
exit /b 1

:download_failed
echo.
echo   Gagal mengunduh dari %BASE%/hermes-ide-bridge.zip
echo   Periksa koneksi internet Anda lalu coba lagi.
echo.
if "%NO_LAUNCH%"=="0" pause
exit /b 1

:extract_failed
echo.
echo   Gagal mengekstrak paket ke %APPDIR%
echo   Coba unduh ulang dari %BASE%/hermes-ide-bridge.zip
echo.
if "%NO_LAUNCH%"=="0" pause
exit /b 1
