@echo off
echo started> f-start.txt
call npm run typecheck > f-tc.txt 2>&1
echo %ERRORLEVEL% > f-tc.done
call npm run lint > f-lint.txt 2>&1
echo %ERRORLEVEL% > f-lint.done
call npm run build > f-build.txt 2>&1
echo %ERRORLEVEL% > f-build.done
set "RUN_COACHING_RLS=true"
call npx vitest run src/lib/coaching/admissions-rls.integration.test.ts > f-rls.txt 2>&1
echo %ERRORLEVEL% > f-rls.done
