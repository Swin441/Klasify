# Arohi AI — Phase 0 Repository Baseline

**Recorded:** 2026-12-05  
**Repository:** `Swin441/Klasify`  
**Default branch:** `main`  
**Baseline commit:** `d8cf1a6dd79f9b879011514daa9aa80c1f6f93c1`  
**Commit date:** 2026-09-09 18:32:20 UTC  
**Commit message:** `feat: trigger installment reminders after payments`

## Protection branches

Both branches were created from the exact baseline commit above:

- `backup/pre-arohi-ai-rebrand-2026-12-05`
- `feat/arohi-ai-rebrand`

The branch heads were checked after creation and both matched the baseline SHA. No application source, database migration, environment file, or production configuration was changed during branch creation.

## Runtime and package baseline

Values read from the root `package.json`:

| Item | Value |
|---|---|
| Package name | `klasify` |
| Package version | `1.0.0` |
| Node engine | `>=20.0.0` |
| Package manager | `npm@10.9.9` |
| Next.js | `16.2.12` |
| React / React DOM | `19.2.4` |
| TypeScript | `^6` |
| Vitest | `^4.1.10` |
| ESLint | `^9` |
| Supabase JS | `^2.107.0` |
| Supabase SSR | `^0.12.0` |
| Tailwind CSS | `^4` |
| next-intl | `^4.13.5` |

Root scripts:

- `npm run lint`
- `npm run typecheck`
- `npm test` (runs `vitest run`)
- `npm run build`

## CI configuration

The existing workflow is `.github/workflows/ci.yml`. It runs on pull requests targeting `main` and pushes to `main`. It uses Ubuntu, Node.js 20, npm cache and `npm ci`, followed by lint, typecheck, tests and production build.

## Dependency metadata discrepancy

The root `package.json` and `package-lock.json` currently disagree on package identity:

| Field | package.json | package-lock.json |
|---|---|---|
| name | `klasify` | `wacrm` |
| version | `1.0.0` | `0.8.0` |

The declared direct dependency and devDependency version ranges were checked and match between the two files. The metadata mismatch should be corrected deliberately in the rebrand work, with the lockfile regenerated using the repository's declared npm version. Do not update dependencies as part of that correction.

## Baseline execution status

At the time of recording, the repository's GitHub Actions API returned **zero workflow runs**. A local clone/build attempt from this execution environment could not resolve `github.com`, so dependency installation and local commands could not be run here.

Therefore, test and build outcomes are **not yet verified**. Do not interpret the existence of test files or a CI workflow as a passing baseline. The draft baseline pull request will be used to trigger the repository's existing CI checks without pushing to `main` or changing application code.

## Repository protection observation

The GitHub branch metadata reports that `main` is not protected and required status checks are disabled. Keep all Arohi implementation work on `feat/arohi-ai-rebrand`; do not push rebrand changes directly to `main`.

## Scope guard

This baseline record is documentation only. No source code, Supabase schema, migration, RLS policy, webhook, production secret, or application behavior was modified.
