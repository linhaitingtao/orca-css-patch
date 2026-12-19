@echo off
setlocal
set "SOURCE=%~dp0custom.css"
set "DEST_DIR=%APPDATA%\orca"
set "DEST=%DEST_DIR%\custom.css"

if not defined APPDATA (
  echo APPDATA is not set.
  pause
  exit /b 1
)

if not exist "%SOURCE%" (
  echo custom.css not found: "%SOURCE%"
  pause
  exit /b 1
)

if not exist "%DEST_DIR%" mkdir "%DEST_DIR%"
copy /Y "%SOURCE%" "%DEST%" >nul
if errorlevel 1 (
  echo Failed to copy custom.css to "%DEST%".
  pause
  exit /b 1
)

echo Synced custom.css to "%DEST%".
pause
