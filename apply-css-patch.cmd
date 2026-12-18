@echo off
setlocal
set "ORCA_DIR=%LOCALAPPDATA%\Programs\orca"
if not exist "%ORCA_DIR%\Orca.exe" (
  echo Orca executable not found in "%ORCA_DIR%".
  pause
  exit /b 1
)
set "ELECTRON_RUN_AS_NODE=1"
"%ORCA_DIR%\Orca.exe" "%~dp0css-patch.cjs" "%ORCA_DIR%\resources\app.asar" %*
pause
