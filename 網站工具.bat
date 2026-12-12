@echo off
rem gino-web site tool: double-click to open it in the browser
rem (layout / photos / update site / preview / publish). Close it with the button on the page.
if not "%~1"=="run" (
  start "gino-web site tool" /min cmd /c ""%~f0" run"
  exit /b
)
cd /d "%~dp0"
if not exist ".cache" mkdir ".cache"
uv run gino-web editor > ".cache\tool.log" 2>&1
if errorlevel 1 start "" notepad ".cache\tool.log"
