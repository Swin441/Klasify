@echo off
cd C:\klasify
npx next build 2>&1 > build-output.txt
echo BUILD COMPLETE >&2