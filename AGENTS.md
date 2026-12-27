# AGENTS.md

Guidance for coding agents (Claude Code, Codex, Copilot and others) working in this repository. `CLAUDE.md` imports this file, so keep shared instructions here.

dash.js is the DASH Industry Forum reference client for MPEG-DASH playback via MSE/EME. Pure JavaScript (ES2020), ESM, Node >= 20.

## Contributing on behalf of someone outside the dash.js team

- **Start with an issue, not a pull request.** Search the [issue tracker](https://github.com/Dash-Industry-Forum/dash.js/issues) first, and add to an existing issue rather than opening a duplicate. A bug report needs a playable MPD URL, the dash.js version, browser and OS, the player settings used, steps to reproduce and the console output with debug logging enabled.
- **Link a fix, if you have one.** Push it to a branch on your fork and link the branch in the issue. Even when it is not merged as is, it shows maintainers exactly what the problem is.
- **Pull requests from outside contributors must link an issue** (`Fixes #<n>`).
- **Please say that an agent wrote it.** Note in the issue or pull request that it was written by an AI agent and which one. This is requested, not required.
- **Bug fixes come with a test that fails before the fix and passes after it.**
- The full process, including the DASH-IF Feedback Agreement for non-members, is in `CONTRIBUTING.md`.

## Commands

```bash
npm run dev              # tsc + webpack dev build in watch mode
npm start                # webpack-dev-server (serves samples, e.g. /samples/dash-if-reference-player/)
npm test                 # unit tests (Vitest browser mode via Vite+, headless Chromium + Firefox)
npm run test:coverage    # unit tests with coverage, Chromium only (report in test/unit/results/coverage/); fails below the coverage floor
npm run test:scripts     # node --test for the CI scripts in test/unit/config/ (changed-lines coverage, unused modules)
npm run lint             # eslint on src/ and test/unit/
npm run build            # webpack prod bundles only — skips tsc/tests/lint
npm run build:dist       # clean + tsc + full modern & legacy bundles (what CI deploys)
npm run ci:verify        # clean + tsc + test + test:scripts + lint (full verification)
npm run test-functional  # functional tests (needs built dist/, uses test/functional/config/test-configurations/local.json)
```

- **Run one unit test file or filter by name:**
  ```bash
  npx vp test --run test/unit/test/core/core.EventBus.js
  npx vp test --run --project chromium -t "EventBus"
  ```
- **`npm run build`, `build-modern` and `build-legacy` only run webpack** (no tsc/tests/lint). Full pipeline: `npm run ci:verify && npm run build`.
- **Unit tests run in real browsers** (Chromium and Firefox through Playwright). Conventions (structure, assertions, mocks, coverage rules): `test/unit/README.md`.
- **Node >= 24.11 for development** (`devEngines`, needed by Vite+); the published package still supports Node >= 20.
- **Functional tests load from `dist/`, not source.** Build first.
- **Dev builds fewer webpack bundles than prod.** See `build/webpack/common/webpack.common.base.cjs`.

## Architecture

### FactoryMaker + context: the DI system

The common pattern is a closure factory (some modules, such as `ExternalMediaSource` and `ExternalSourceBuffer`, are ES classes):

```js
function GapController() {
    const context = this.context;          // injected DI scope
    let instance, logger;
    // private state as closure vars, public API via `instance = {...}`
    return instance;
}
GapController.__dashjs_factory_name = 'GapController';
export default FactoryMaker.getSingletonFactory(GapController);
```

- **Context = DI container.** Each `MediaPlayer().create()` creates its own `context` object; all "singletons" are scoped to it (`EventBus(context).getInstance()`). This allows multiple independent players per page.
- `FactoryMaker` (`src/core/FactoryMaker.js`) provides `getSingletonFactory` and `getClassFactory` and powers `player.extend()`. An extension applies when `FactoryMaker` constructs an instance after `extend()` was called; existing singletons on the context are reused. So `extend()` must come before `initialize()`, and it has no effect on singletons that `MediaPlayer().create()` already built, such as `Settings`.
- Modules communicate via `EventBus` (`src/core/EventBus.js`) using events defined in `src/core/events/` and `src/streaming/MediaPlayerEvents.js`, plus explicit wiring through `setConfig({...})` calls.

### Layers under src/

- `core/` — DI (FactoryMaker), EventBus, Settings, Debug/Logger, error definitions (`core/errors/Errors.js`).
- `dash/` — MPD world: manifest parsing (`parser/`), `DashAdapter` (the facade the streaming layer uses to query the manifest — streaming code should not touch the parsed MPD directly), `DashHandler` (segment request generation), `DashMetrics`.
- `streaming/` — playback engine and public API:
  - `MediaPlayer.js` — the entire public API surface.
  - `StreamController` → `Stream` (one per DASH period) → `StreamProcessor` (one per media type: video/audio/text) → `ScheduleController`/`BufferController`/`FragmentController` pipeline that decides, loads, and appends segments into `SourceBufferSink`.
  - `controllers/` — PlaybackController, AbrController, GapController, CatchupController (low-latency), MediaSourceController, etc.
  - `rules/abr/` — ABR algorithms (ThroughputRule, BolaRule, L2A, LoL+), aggregated by `ABRRulesCollection`; custom rules are pluggable.
  - `protection/` — EME/DRM, opt-in: call `player.setProtectionData()` explicitly.
  - `net/` — HTTP loading stack (interceptors, CMCD via `@svta/cml-*` packages).
- `mss/` — Microsoft Smooth Streaming support (separate bundle `dash.mss.min.js`).
- `offline/` — offline download/playback (separate bundle, webpack entry `dash.offline`).

### Error model

Playback/runtime errors are **events** (`DashJSError` dispatched via `Events.ERROR`); API misuse (calling `MediaPlayer` methods before `initialize()`/`attachSource()`, bad arguments) **throws synchronously**. Codes in `src/core/errors/Errors.js`.

## Conventions

- **PRs target `development`**, not `main`/`master`.
- **BSD-3-Clause license header required** in every new source file (copy from any existing file).
- **Two entry points:** `index.js` (full) and `index_mediaplayerOnly.js` (lightweight: `MediaPlayer` without the `Protection` (DRM) and `MetricsReporting` modules that `index.js` adds; text playback is in both). Public export changes may need both.
- **New settings** go in `src/core/Settings.js` (value + JSDoc) **and** `index.d.ts`.
- **New samples** must be registered in `samples/samples.json`.
- **v5 API — don't use deprecated v4 methods:**
  - `getBitrateInfoListFor()` → `getRepresentationsByType(type)`
  - `setQualityFor()` → `setRepresentationForTypeByIndex(type, index, forceReplace)`
  - `getQualityFor()` → `getCurrentRepresentationForType(type)`

## Where to look

| What | Where |
|---|---|
| Build scripts | `package.json` → `scripts` |
| Lint rules | `eslint.config.mjs` + `.editorconfig` |
| Architecture pattern | Any `src/` file — look for `FactoryMaker` |
| Test patterns | Any file in `test/unit/test/` |
| Test naming | `test/unit/test/` mirrors `src/` with dot-separated paths: `core.EventBus.js` → `src/core/EventBus.js` |
| Mocks | `test/unit/mocks/` |
| Test fixtures | `test/unit/data/` |
| API surface | `src/streaming/MediaPlayer.js` |
| Public exports | `index.js` + `index_mediaplayerOnly.js` |
| TypeScript defs | `index.d.ts` |
| Webpack entries | `build/webpack/common/webpack.common.base.cjs` |
| Sample registry | `samples/samples.json` |
| CI pipelines | `.github/workflows/` |
| Contribution process | `CONTRIBUTING.md` |
