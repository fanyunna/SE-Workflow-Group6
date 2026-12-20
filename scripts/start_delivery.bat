@echo off
setlocal
chcp 65001 >nul
set "ENTRY=%~dp0.se-workflow\runtime\launch.py"
py -3 -c "import sys; raise SystemExit(sys.version_info < (3,10))" >nul 2>&1
if not errorlevel 1 goto run_py
python -c "import sys; raise SystemExit(sys.version_info < (3,10))" >nul 2>&1
if not errorlevel 1 goto run_python
set "BUNDLED=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if exist "%BUNDLED%" goto run_bundled
echo Python 3.10 or newer is required.
if not defined SE_DELIVERY_HEADLESS pause
exit /b 1

:run_py
py -3 -X utf8 "%ENTRY%"
goto finished

:run_python
python -X utf8 "%ENTRY%"
goto finished

:run_bundled
"%BUNDLED%" -X utf8 "%ENTRY%"

:finished
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" if not defined SE_DELIVERY_HEADLESS pause
exit /b %RESULT%
