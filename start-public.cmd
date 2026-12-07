@echo off
rem Puts Grok Nakamoto live on its Netlify page from this PC. Keep this window open.
cd /d "%~dp0"
node tools\start-public.mjs
pause
