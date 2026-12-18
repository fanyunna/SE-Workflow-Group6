@echo off
chcp 65001 >nul
cd /d %~dp0
rem Machine may have several Pythons; plain `python` can land on 3.8, which lacks
rem Path.is_relative_to and friends. Prefer the py launcher's newest 3.x.
set "PYRUN=python"
py -3 -c "import sys" >nul 2>nul && set "PYRUN=py -3"
echo ============================================
echo   SE Workflow Prototype
echo   Open:  http://127.0.0.1:8000
echo   Keep this window open while demoing.
echo ============================================
%PYRUN% -c "import sys;print('   Python', sys.version.split()[0], '->', sys.executable)"
start "" /B cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:8000"
%PYRUN% app.py --port 8000
echo.
echo Server stopped. Press any key to close.
pause >nul
