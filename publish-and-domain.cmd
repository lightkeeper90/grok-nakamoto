@echo off
rem Publishes the built page to Netlify (15 credits) and points grokamoto.xyz at it.
rem Everything it prints is also saved to data\publish.log
cd /d "%~dp0"
node tools\publish-all.mjs grokamoto.xyz
pause
