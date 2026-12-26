@echo off
cd /d C:\klasify
npm run build 2>&1
echo ERRORLEVEL=%errorlevel%