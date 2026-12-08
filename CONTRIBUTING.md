# Contributing

## Workflow

1. Branch from `main`.
2. Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).
3. Run `npm run check` before pushing.
4. Open a pull request using the template. CI must pass.

## Running tests

Unit tests need nothing else:

```bash
npm test
```

Integration tests start a real NocoBase server against PostgreSQL or MySQL. The settings come from environment variables, then `.env.test` (git-ignored), then `.env.test.example`. Use a disposable database: the tests drop and recreate everything in it.

```bash
npm run test:integration
```

```bash
npm run test:mysql
```

Browser tests (Playwright) arrive with the user interface. They will run the whole flow against a real NocoBase 2.2.53 with the plugin installed. `scripts/e2e-app.sh` creates the app on first use, reinstalls its PostgreSQL database (default `mhd_e2e`, which must exist), copies the built plugin into it and starts it on port 13000. Run it before **every** test run: the tests expect an empty app.

```bash
scripts/e2e-app.sh ../nbapp
npm run test:e2e
```

Set `E2E_SCREENSHOTS=1` to write the documentation screenshots to `docs/screenshots/`, and `E2E_CHROMIUM_PATH` to use an already installed Chromium. On GitHub, the "Browser tests" workflow runs them on demand, and when the browser tests change.

## Releasing

1. Set the version in `package.json` (`npm version <x.y.z> --no-git-tag-version`), and rename the `[Unreleased]` section of `CHANGELOG.md` to `[x.y.z] - YYYY-MM-DD`.
2. Merge that change to `main`. The **Release** workflow sees a version without a release, runs `npm run check`, builds the archive with `npm run package`, and publishes a GitHub Release `vx.y.z` (it creates the tag) with the `.tgz` and its `.sha256`. Versions such as `1.0.0-beta.1` are marked as pre-releases. Pushes that keep the same version do nothing.

The workflow can also be started by hand: **Actions → Release → Run workflow**.

`npm run package` checks that the archive contains the server, both clients and no source maps. The browser tests install the plugin from this archive.

## Code rules

- TypeScript strict mode; no `any`.
- Stock rules and arithmetic live in `src/server/engine` as pure functions with tests. Database and NocoBase code call the engine; they never re-implement its rules.
- Quantities, costs and values use the fixed-point helpers in `src/server/engine/decimal.ts`, never JavaScript floating point.
- Every server action validates its input, checks permissions, and runs in a transaction.
- New behavior needs tests. The engine keeps at least 95% line coverage.
- User-facing text goes through i18n (English and Arabic).

## Layout

```
src/server/engine          Pure stock rules and fixed-point arithmetic
src/server/plugin.ts       NocoBase plugin: collections, resource, actions, ACL snippets
src/server/__integration__ Integration tests against a real NocoBase server
src/client                 Plugin for the main application
src/client-v2              Plugin for the standalone client-v2 application
docs/                      Plan, API reference and user documentation
```
