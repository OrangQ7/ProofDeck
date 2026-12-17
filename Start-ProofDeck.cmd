@echo off
setlocal
cd /d "%~dp0"
set "PUBLIC_ORIGIN="
set "PORT="
set "NODE_OPTIONS="
where node >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 24 LTS for Windows x64, then restart.
  pause
  exit /b 1
)
if not exist "node_modules\tsx\package.json" (
  echo GitHub source package: open Terminal in this folder and run npm ci once.
  echo For the offline demo, open ProofDeck-CN-Offline.html or ProofDeck-Demo.html directly.
  pause
  exit /b 1
)
set "VC_WEB_PORT=5228"
set "VC_GATEWAY_PORT=4328"
set "PD_AI_DATA="
rem This launcher runs from source. Always rebuild so the UI and gateway match.
echo ProofDeck AI -- building the current interface. Please keep this window open.
echo When ready, open http://127.0.0.1:5228/?lang=zh
if /i "%~1"=="--no-browser" (
  node --import tsx start.mjs
) else (
  node --import tsx start.mjs --open
)
set "PD_EXIT=%ERRORLEVEL%"
if not "%PD_EXIT%"=="0" pause
exit /b %PD_EXIT%
