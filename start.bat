@echo off
cd /d "%~dp0"
echo Grok Nakamoto starting on http://localhost:5850  (Ctrl+C stops it cleanly)
node server.mjs
