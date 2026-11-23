# Dodge Unit Test Requirements

This document maps the requirements of the Dodge module, and of the changes Dodge makes to dash.js's own code, to the unit tests that verify them.

The module carries out an extended manifest: for each representation, a defended plan of cycles built so that
every member of an anonymity set puts the same (or identically distributed) requests on the wire, in the same
order, at the same times. Every requirement below serves one of three ends: the module carries out the plan and
nothing else; nothing about the content reaches the traffic, its order or its timing, except through the plan;
and where it cannot do both, it refuses the source or stalls the stream rather than fetch undefended.
The last section tests the second criterion whole, with members of a set played side by side.

- Settings and logging: CFG-1 to CFG-7
- The extended manifest: MAN-1 to MAN-12
- Accepting a source as defended, or refusing it: SRC-1 to SRC-12
- Traffic outside the plan, and settings to prevent it: POL-1 to POL-9
- Which streams the plan covers: COV-1 to COV-8
- Requests from cycles: REQ-1 to REQ-14
- Request URLs and wire size: WIRE-1 to WIRE-8
- From responses to buffered segments: REL-1 to REL-10
- When a cycle cannot be carried out: STALL-1 to STALL-5
- When requests go out: PACE-1 to PACE-13
- Keeping playback whole: PLAY-1 to PLAY-4
- ABR, switches, and seeks: SW-1 to SW-8
- The end of the plan: END-1 to END-11
- Plans generated during playback: PROG-1 to PROG-5
- What the members of a set share: SET-1 to SET-5

Requirements are numbered within their section.

In the tables, File is the test file in `test/unit/test/dodge/` (`dash.*` files are in `test/unit/test/dash/`
and `streaming.*` files in `test/unit/test/streaming/`); Suite is the chain of `describe` blocks below the file's
top-level one, joined with `>` (the top-level block itself where the test sits directly in it); and Test is the
title karma reports, marked pending where the test states a requirement the runtime does not meet yet.

---

## Settings and logging

### CFG-1 - Dodge logs through the player's own `Debug` instance

`dash.dodge` is built from its own webpack entry with no externals, so it carries private copies
of the dash.js core modules, `FactoryMaker` among them. A `Debug(context)` call made from inside the
bundle therefore searches a singleton registry the player never wrote to, finds nothing, and builds a
fresh `Debug` with no `settings`. Nothing reaches the console and no LOG event is dispatched, so
every Dodge warning and error is discarded in the build a deployer actually loads.

`DodgeHandler` takes the player's `Debug` from `mediaPlayer.getDebug()` and records it in
`utils/DodgeDebug.js`, keyed by context so two players on a page keep their own log levels. The
registry and the overrides read it back from there. Anything constructed before `DodgeHandler` runs,
and the unit tests, fall back to this bundle's own instance.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | logger wiring | logs through the player's Debug instance, not the copy in the Dodge bundle |
| `dodge.DodgeHandler.js` | logger wiring | the defense registry logs through that same instance |
| `dodge.DodgeHandler.js` | logger wiring | falls back to the context Debug when the player exposes none |

### CFG-2 - Every Dodge module reads the player's own `Settings` instance

The bundle split described in CFG-1 applies to `Settings` too. A `Settings(context).getInstance()`
call made from inside `dash.dodge` builds a fresh instance holding nothing but defaults, so every
`dodge.*` value a deployer configures is discarded. A deployer who raises `paddingLengthBase` because
their URLs are long keeps the default 1024, and every request above that then goes out with no padding
at all, announcing its real size, with only a warning to say so. `strictMode: false` is likewise
ignored by the request generator, which keeps blocking undefended representations.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | reads the Settings it is given, not one it resolves itself | honors strictMode from the given Settings |
| `dodge.DodgeDashHandlerOverride.js` | reads the Settings it is given, not one it resolves itself | honors queryParam from the given Settings |
| `dodge.RequestPadding.js` | Loader overrides read the injected Settings | DodgeXHRLoaderOverride pads to the injected paddingLengthBase, not the one it would resolve |
| `dodge.RequestPadding.js` | Loader overrides read the injected Settings | DodgeFetchLoaderOverride pads to the injected paddingLengthBase, not the one it would resolve |
| `dodge.DodgeHandler.js` | logger wiring | records the player's Settings for the loader overrides |

### CFG-3 - `dodge.strictMode` is validated and fails closed

`dodge.strictMode` is the module's master enforcement switch, and `Settings` performs
no value validation of any kind. Every consumer compares it against exact tokens, so an
unrecognized value - `'Manifest'`, `'strict'`, `'representation '`, `true` - needs to be
explicitly detected by Dodge.

`createStrictModeReader(settings, logger)` in `src/dodge/utils/StrictMode.js` resolves the
setting to one of the four values listed in `src/dodge/constants/DodgeConstants.js`
(`STRICT_MODE.NONE`, which is the boolean `false`, `REPRESENTATION`, `MANIFEST`, `MAX`).
Accepted values pass through unchanged; anything else, including a missing `dodge` block,
becomes `MAX`. The value is rendered with `JSON.stringify` in a warning.

The warn-once flag lives in the reader's closure, not at module scope, so each consumer
warns independently and tests do not depend on which file ran first.

| File | Suite | Test |
|---|---|---|
| `dodge.StrictMode.js` | accepted values pass through unchanged | false is returned as the boolean, not coerced |
| `dodge.StrictMode.js` | accepted values pass through unchanged | representation is returned unchanged |
| `dodge.StrictMode.js` | accepted values pass through unchanged | manifest is returned unchanged |
| `dodge.StrictMode.js` | accepted values pass through unchanged | max is returned unchanged |
| `dodge.StrictMode.js` | unrecognized values fail closed to max | wrong case becomes max |
| `dodge.StrictMode.js` | unrecognized values fail closed to max | unknown token becomes max |
| `dodge.StrictMode.js` | unrecognized values fail closed to max | trailing whitespace becomes max |
| `dodge.StrictMode.js` | unrecognized values fail closed to max | boolean true becomes max |
| `dodge.StrictMode.js` | unrecognized values fail closed to max | empty string becomes max |
| `dodge.StrictMode.js` | unrecognized values fail closed to max | zero becomes max |
| `dodge.StrictMode.js` | unrecognized values fail closed to max | null becomes max |
| `dodge.StrictMode.js` | unrecognized values fail closed to max | undefined becomes max |
| `dodge.StrictMode.js` | unrecognized values fail closed to max | a missing dodge settings block becomes max |
| `dodge.StrictMode.js` | diagnostic | names the setting, quotes the value, and states the fallback |
| `dodge.StrictMode.js` | diagnostic | warns once per reader, however many times it is read |
| `dodge.StrictMode.js` | diagnostic | each reader warns independently |

### CFG-4 - An invalid `strictMode` enforces as `'max'` at both levels

Failing closed has to hold at the manifest level and the representation level, since they
are separate consumers. At the manifest level, an unrecognized value aborts on a source that
is not a valid extended manifest, and also rejects side channels, which is what distinguishes
`'max'` from `'manifest'`. At the representation level, it blocks undefended representations
rather than delegating to the vanilla `DashHandler`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | strictMode value validation | a wrong-case value is rejected and treated as max |
| `dodge.DodgeHandler.js` | strictMode value validation | a boolean true is rejected and treated as max |
| `dodge.DodgeHandler.js` | strictMode value validation | a value with trailing whitespace is rejected and treated as max |
| `dodge.DodgeHandler.js` | strictMode value validation | an invalid value gets max side-channel rejection, not just manifest abort |
| `dodge.DodgeHandler.js` | strictMode value validation | an invalid value warns, naming the setting and the fallback |
| `dodge.DodgeHandler.js` | strictMode value validation | an invalid value warns only once across repeated calls |
| `dodge.DodgeHandler.js` | strictMode value validation | each accepted value is honored and warns nothing about validity |
| `dodge.DodgeHandler.js` | strictMode value validation | a valid non-strict value still degrades a plain MPD rather than aborting |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = invalid value (fails closed) | with extended manifest loaded but unknown label, getInitRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = invalid value (fails closed) | with extended manifest loaded but unknown label, getNextSegmentRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = invalid value (fails closed) | with a known label, defended requests are still generated normally |

### CFG-5 - The numeric `dodge` settings are validated and fail closed

`resolveNumericSetting()` accepts a non-negative finite number and rejects everything
else, resolving the rejected value to 0 and returning the warning its caller logs. It covers
`scheduleWaitBase`, `scheduleWaitRandom`, `paddingLengthBase`, and `paddingLengthRandom`.
It lives alongside `createStrictModeReader()` in `src/dodge/utils/StrictMode.js`, since
both are readers for the same settings block and both fail closed.

Rejected values resolve to 0, not to the documented default, because 0 is the "this defense
is off" value for each of these settings and `paddingLengthBase = 0` is already reported by
strict mode (WIRE-8). Falling back to the default would paper over the misconfiguration and
leave the operator believing their value took effect.

The warn-once flag belongs to the caller so that one consumer's warning cannot mask another's.
`DodgeHandler` and `DodgeScheduleControllerOverride` each hold per-instance flags;
`applyRequestPadding` is a plain function and holds its flags at module scope.

| File | Suite | Test |
|---|---|---|
| `dodge.StrictMode.js` | non-negative finite numbers pass through unchanged | 0 is returned unchanged with no message |
| `dodge.StrictMode.js` | non-negative finite numbers pass through unchanged | 1 is returned unchanged with no message |
| `dodge.StrictMode.js` | non-negative finite numbers pass through unchanged | 32 is returned unchanged with no message |
| `dodge.StrictMode.js` | non-negative finite numbers pass through unchanged | 1024 is returned unchanged with no message |
| `dodge.StrictMode.js` | non-negative finite numbers pass through unchanged | 0.5 is returned unchanged with no message |
| `dodge.StrictMode.js` | unusable values resolve to 0 | negative resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | NaN resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | Infinity resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | -Infinity resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | numeric string resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | non-numeric string resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | empty string resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | null resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | undefined resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | boolean true resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | object resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | empty array resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | single-element array resolves to 0 and is reported as invalid |
| `dodge.StrictMode.js` | unusable values resolve to 0 | a missing dodge settings block resolves to 0 |
| `dodge.StrictMode.js` | diagnostic message | names the setting and states the fallback |
| `dodge.StrictMode.js` | diagnostic message | quotes a string value so it is distinguishable from the number |
| `dodge.StrictMode.js` | diagnostic message | shows NaN as NaN rather than as null |
| `dodge.StrictMode.js` | diagnostic message | reads the setting named in the call, not a fixed one |

### CFG-6 - The module runs wherever the player loads a source

`MediaPlayer` finds the module on the global `dashjs` object and registers its overrides through `FactoryMaker.extend` before any stream processor exists. `attachView()` does it for a player given its element first; `preload()`, which loads a source before there is an element, does it too, so a preloaded source is defended, or refused, as any other.

`FactoryMaker.extend` keeps the first extension of a name, so an application that extends `DashHandler`, `BufferController`, `ScheduleController`, `GapController`, `XHRLoader` or `FetchLoader` before the module registers leaves that part of the defense out without a word: no plan, no padding, no pacing. `registerExtensions()` checks that each of the six is the module's own and reports the ones that are not; `tryProcessExtendedManifest` then refuses an extended manifest under every strict mode, and warns under `strictMode: false`.

| File | Suite | Test |
|---|---|---|
| `streaming.MediaPlayer.js` | MediaPlayer: the Dodge module | preload() detects the module before it loads the source |
| `dodge.DodgeHandler.js` | overrides an application registered first | a source is accepted when every override is the module's |
| `dodge.DodgeHandler.js` | overrides an application registered first | an extended manifest is refused when an application extended the XHR loader first |
| `dodge.DodgeHandler.js` | overrides an application registered first | strictMode false warns and plays on |

### CFG-7 - The strict mode a defended source was accepted under holds until the source is dropped

The checks a defended source passes when it is accepted, on the extended manifest, the settings, and the parsed MPD, run once. Afterwards, only the per-request checks read `dodge.strictMode` again: whether a representation without an entry is requested (COV-1), whether a request the padding cannot completely cover goes out (WIRE-2), and whether a manifest request is padded (WIRE-7). A mode lowered during playback would lift those and keep the others. `tryProcessExtendedManifest` therefore records in the registry the mode it accepted the source under, and both readers, the handler's and the DashHandler override's, return the stricter of the setting and that mode until the registry is reset, by a teardown or by the next source. Raising the setting takes effect at once; lowering it, at the next source.

| File | Suite | Test |
|---|---|---|
| `dodge.StrictMode.js` | the mode a defended source was accepted under | is not lowered by the setting |
| `dodge.StrictMode.js` | the mode a defended source was accepted under | is raised by the setting |
| `dodge.StrictMode.js` | the mode a defended source was accepted under | is the setting when no source was accepted |
| `dodge.StrictMode.js` | the mode a defended source was accepted under | an unrecognized setting is still max |
| `dodge.DefenseRegistry.js` | instance | keeps the strict mode its defense set was accepted under until reset |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest > strictMode changed after a source was accepted | lowered, the source keeps the mode it was accepted under |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest > strictMode changed after a source was accepted | raised, the new mode applies at once |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest > strictMode changed after a source was accepted | once the source is torn down, the setting alone applies |
| `dodge.DodgeDashHandlerOverride.js` | strictMode lowered after the defense set was accepted | a representation without an entry is still not requested |

---

## The extended manifest

### MAN-1 - Structural validation rejects malformed manifests

`isValidExtendedManifest()` validates the top-level structure of extended manifest files: `start.mpd` and `start.base_uri` must be present and strings, and `start.base_uri` must additionally be an **absolute HTTP(S) URL whose path ends in `/`**; `streams` must be a non-empty array where each entry has a `label` and at least one of `init` or `data`. It does **not** gate on the embedded MPD's `@type`; that check lives in SRC-8, which reads the parsed value. Data cycle fields are validated: `index` must parse to a non-negative integer, `range` must be a well-formed string, `padding` must be a boolean (or a string parseable to boolean) or absent, `buffer` must be a boolean (or a string parseable to boolean), an array of non-negative integers (selective buffer), or absent, and `quality` is optional - when present, it must be either a non-empty string (representation ID, resolved lazily in the override against `adapter.getVoRepresentations(mediaInfo)`) or a non-negative JSON number (index into the same array). Numeric strings are kept as strings and treated as representation IDs; a warning is logged to flag the ambiguity. Use a JSON number if an index is intended.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | structural validation > rejected | null is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | missing start is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | missing start.mpd is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | missing start.base_uri is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | missing streams is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | empty streams array with valid start is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | non-array streams with valid start is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | stream missing label is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | stream with both init and data absent is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | stream with empty init and empty data is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with non-integer index is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with non-numeric string index is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with non-string range is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with range start > end is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with an omitted range start is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with an empty range is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with a zero range is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with non-boolean padding is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with non-parseable string padding is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with buffer = [1, -1] (negative index in array) is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with buffer = [1.5] (non-integer in array) is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with buffer = ["abc"] (non-numeric in array) is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with buffer = [5] referencing unseen index is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with buffer = [0, 3] where index 3 has not appeared is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with non-parseable string buffer is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with buffer = 1 (number) is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with quality = -1 (negative integer) is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with quality = 1.5 (non-integer number) is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with quality = "" (empty string) is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with quality = true (boolean) is rejected |
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with quality = [] (array) is rejected |
| `dodge.DefenseRegistry.js` | structural validation > accepted | valid manifest is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | dynamic MPD is accepted, not gated by structural validation |
| `dodge.DefenseRegistry.js` | structural validation > accepted | stream missing init (data-only stream) is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | stream missing data (init-only stream) is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | stream with empty init array (self-initializing stream) is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | stream with empty data array (init-only stream) is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with string integer index is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with valid range is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with an omitted range end is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with an absent range is accepted as unranged |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with padding = true is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with padding = false is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with padding string "true" is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with padding string "false" is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with buffer = [0, 2] (array of non-negative integers) is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with buffer = [] (empty array) is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with buffer string "true" is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with buffer string "false" is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with quality = string (representation id) is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with quality = 0 (non-negative integer) is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with quality = 2 (positive integer) is accepted |
| `dodge.DefenseRegistry.js` | structural validation > accepted | data cycle with quality = "3" (numeric string) is accepted and kept as string (treated as representation ID), warning emitted |
| `dodge.DefenseRegistry.js` | structural validation > diagnostics | an omitted range start is reported as a suffix range, with the value quoted |
| `dodge.DefenseRegistry.js` | base_uri validation > rejected | empty string is rejected |
| `dodge.DefenseRegistry.js` | base_uri validation > rejected | a bare word is rejected |
| `dodge.DefenseRegistry.js` | base_uri validation > rejected | a phrase that is not a URL is rejected |
| `dodge.DefenseRegistry.js` | base_uri validation > rejected | no trailing slash is rejected |
| `dodge.DefenseRegistry.js` | base_uri validation > rejected | path absolute, no scheme or host is rejected |
| `dodge.DefenseRegistry.js` | base_uri validation > rejected | scheme relative is rejected |
| `dodge.DefenseRegistry.js` | base_uri validation > rejected | a non-HTTP scheme is rejected |
| `dodge.DefenseRegistry.js` | base_uri validation > rejected | a non-string is still rejected |
| `dodge.DefenseRegistry.js` | base_uri validation > accepted | https with a path is accepted |
| `dodge.DefenseRegistry.js` | base_uri validation > accepted | https at the root is accepted |
| `dodge.DefenseRegistry.js` | base_uri validation > accepted | plain http is accepted |
| `dodge.DefenseRegistry.js` | base_uri validation > accepted | a port is accepted |
| `dodge.DefenseRegistry.js` | base_uri validation > accepted | a query string is accepted |
| `dodge.DefenseRegistry.js` | base_uri validation > diagnostics | a missing trailing slash says so, and does not blame the URL syntax |
| `dodge.DefenseRegistry.js` | base_uri validation > diagnostics | a relative value is reported as not absolute |
| `dodge.DefenseRegistry.js` | base_uri validation > diagnostics | the offending value is quoted |

### MAN-2 - Init cycle validation enforces range, padding, and buffer flag rules

`checkInitCycles()` validates that each init cycle has a valid range string (`"start-end"` where start <= end) or absent, with an **explicit start**; that `padding` is a boolean (or a string parseable to boolean) or absent; and that `buffer` is a boolean (or a string parseable to boolean) or absent (array buffer is never valid on init cycles). Buffer flags are allowed on non-last init cycles (per-run termination semantics).

Both bounds must be **plain decimal digits**, the end optionally empty.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with non-string range is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with non-string range (number) is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with range start > end is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with an omitted range start is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with an empty range is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with array buffer is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with non-parseable string buffer is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with non-boolean buffer (number) is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with non-parseable string padding is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > rejected | init cycle with non-boolean padding (number) is rejected |
| `dodge.DefenseRegistry.js` | init cycle validation > accepted | init cycle with an omitted range end is accepted |
| `dodge.DefenseRegistry.js` | init cycle validation > accepted | init cycle buffer flag on non-last cycle is accepted (per-run termination) |
| `dodge.DefenseRegistry.js` | init cycle validation > accepted | init cycle buffer flag on last cycle only is accepted |
| `dodge.DefenseRegistry.js` | init cycle validation > accepted | init cycles with no buffer flags at all are accepted |
| `dodge.DefenseRegistry.js` | init cycle validation > accepted | init cycle with buffer string "true" is accepted |
| `dodge.DefenseRegistry.js` | init cycle validation > accepted | init cycle with buffer string "false" is accepted |
| `dodge.DefenseRegistry.js` | init cycle validation > accepted | init cycle with padding = true is accepted |
| `dodge.DefenseRegistry.js` | init cycle validation > accepted | init cycle with padding string "true" is accepted |
| `dodge.DefenseRegistry.js` | init cycle validation > accepted | init cycle with padding string "false" is accepted |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | hexadecimal is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | exponent notation is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | a fractional bound is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | a leading space is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | an explicit plus sign is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | Infinity is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | binary notation is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | a fractional backwards range is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | an exponent backwards range is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | plain digits are still accepted |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | an omitted end is still accepted |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | a non-numeric end is rejected on an init cycle |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | a hexadecimal end is rejected on an init cycle |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | a fractional end is rejected on an init cycle |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | an Infinity end is rejected on an init cycle |

### MAN-3 - Init cycle quality validation and explicit buffer requirement

Init cycles may carry a `quality` field with the same semantics as on data cycles (non-empty string matched against representation ID, or non-negative integer index into the adaptation set). Numeric strings are accepted as representation IDs with a warning. `buffer` is designer-owned; if no cycle carries a `quality` override and no cycle has `buffer: true`, the last init cycle is auto-buffered.

`full` is derived per quality group via a backward scan: the last cycle of each group is `full`, **unless that group contains no non-padding cycle**, in which case no cycle in it is `full`. Padding cycles are deliberately *not* excluded from the scan, which is where the init side departs from `computeDataCycleFull` (MAN-4). A trailing padding init cycle carrying `full` is the intended shape: it holds the init segment's release until after the padding, and `_onFragmentLoadingCompleted` never accumulates a padding response, so only the earlier real pieces of that group are assembled.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | init cycle quality validation and explicit buffer requirement | rejects init cycle with empty string quality |
| `dodge.DefenseRegistry.js` | init cycle quality validation and explicit buffer requirement | rejects init cycle with negative integer quality |
| `dodge.DefenseRegistry.js` | init cycle quality validation and explicit buffer requirement | rejects init cycle with non-integer number quality |
| `dodge.DefenseRegistry.js` | init cycle quality validation and explicit buffer requirement | rejects init cycle with non-string, non-number quality |
| `dodge.DefenseRegistry.js` | init cycle quality validation and explicit buffer requirement | accepts init cycle with valid string quality (with explicit buffer flags) |
| `dodge.DefenseRegistry.js` | init cycle quality validation and explicit buffer requirement | accepts init cycle with valid numeric quality (with explicit buffer flags) |
| `dodge.DefenseRegistry.js` | init cycle quality validation and explicit buffer requirement | multi-representation init without buffer flags: no default (designer-owned) |
| `dodge.DefenseRegistry.js` | init cycle quality validation and explicit buffer requirement | single primary init group without buffer: defaults buffer: true on last cycle |
| `dodge.DefenseRegistry.js` | init cycle quality validation and explicit buffer requirement | explicit multi-representation init: each buffer-flagged cycle is full |
| `dodge.DefenseRegistry.js` | init cycle full computation with padding cycles | a trailing padding cycle carries full for its group |
| `dodge.DefenseRegistry.js` | init cycle full computation with padding cycles | only the last of several trailing padding cycles is full |
| `dodge.DefenseRegistry.js` | init cycle full computation with padding cycles | each quality group ends at its own last cycle |
| `dodge.DefenseRegistry.js` | init cycle full computation with padding cycles | an all-padding init list marks no cycle full |
| `dodge.DefenseRegistry.js` | init cycle full computation with padding cycles | a home padding cycle is not full when only an override cycle is real |
| `dodge.DefenseRegistry.js` | init cycle full computation with padding cycles | an override padding cycle with no real cycle of its own is not full |
| `dodge.DefenseRegistry.js` | init cycle full computation with padding cycles | the same holds for a numeric quality key |
| `dodge.DefenseRegistry.js` | init cycle full computation with padding cycles | a padding cycle that is not full still keeps its default buffer flag |

### MAN-4 - Data cycle validation enforces index validity, computes `maxNoPad`, and precomputes `cycle.full`

`checkDataCycles()` validates that data cycle indices are non-negative integers, computes `stream.maxNoPad` as the index of the last non-padding cycle, and precomputes `cycle.full` for each data cycle via a right-to-left scan.

A valid index is **normalized to a number in place**, alongside `padding`, `buffer` and each element of a selective buffer array. `checkDataCycleFields` is shared by the full-manifest, `appendDataCycles`, and `finalizeStream` paths, so all three normalize.

The scan marks one cycle per **assembly group**. `DodgeHandler._concatPartialSegments` matches accumulated pieces by segment index *and* by representation, so a cycle carrying a `quality` override forms its own group; `markAssemblyGroups()` keys on `_initQualityKey(cycle) + '|' + index`, the same way `checkInitCycles` (MAN-3) and `checkRangeContiguity` (MAN-5) do. Marking one cycle per index instead leaves the other group's responses accumulated in `partialSegments` and never assembled, where they stay for the life of the stream.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | structural validation > rejected | data cycle with negative index is rejected |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | sets stream.maxNoPad to the last non-padding cycle index |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | sets stream.maxNoPad excluding trailing padding cycles |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: last non-padding occurrence of each index is full |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full correctly with interleaved indices |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: buffer = true forces full even when same index appears later |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: selective buffer array forces full even when same index appears later |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: a quality override forms its own assembly group |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: the last cycle of each quality group is the full one |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: a numeric and a string quality are separate groups |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: an override group flushed by a later directive |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | rejects an override group fetched after its index was flushed |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: multiple buffer windows each get independent full marks |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: selective buffer only marks target indices, remainder marked at next flush |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: empty buffer array does not force full |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | precomputes cycle.full: padding cycles are never full |
| `dodge.DefenseRegistry.js` | data cycle index normalization | a string index is stored as a number |
| `dodge.DefenseRegistry.js` | data cycle index normalization | a string index with a selective buffer array is accepted |
| `dodge.DefenseRegistry.js` | data cycle index normalization | full flags with string indices match the numeric equivalent |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getCycleIndexBySegmentIndex finds a cycle authored with a string index |
| `dodge.DefenseRegistry.js` | data cycle index normalization > progressive runtime paths | appendDataCycles normalizes a string index |
| `dodge.DefenseRegistry.js` | data cycle index normalization > progressive runtime paths | finalizeStream normalizes a string index on a trailing padding cycle |
| `dodge.DefenseRegistry.js` | data cycle index normalization | a numeric index is unchanged |
| `dodge.DefenseRegistry.js` | data cycle index normalization | a non-numeric string index is still rejected |
| `dodge.DefenseRegistry.js` | data cycle index normalization | a fractional index is still rejected |
| `dodge.DefenseRegistry.js` | data cycle index normalization | a negative index is still rejected |
| `dodge.DefenseRegistry.js` | data cycle index normalization | a numeric-string quality is still stored as a string |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | a non-numeric end is rejected on a data cycle |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | a hexadecimal end is rejected on a data cycle |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | a fractional end is rejected on a data cycle |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest > a range must be plain decimal digits | an Infinity end is rejected on a data cycle |

### MAN-5 - Assembled byte ranges must leave no gap

`DodgeHandler._concatPartialSegments` sizes the assembled segment from the lowest range start to the highest range end and writes each piece at its own offset. A span no cycle covers is therefore appended to the SourceBuffer as zeros, with nothing reported. `checkRangeContiguity()` rejects a manifest whose cycle ranges leave such a hole, in both init and data cycles, and in a progressive batch appended through `appendDataCycles`.

**Overlap is accepted.** Pieces are written over each other, and redundant coverage is an important defense mechanism, so only a hole is an error.

**What this cannot check** is whether the ranges cover the *whole* segment. Segment sizes come from measurement, not from the MPD (SRC-9), so under-coverage at the end is indistinguishable from a segment that is exactly that long. Only interior holes are detectable.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | range contiguity validation > rejected | data cycle ranges with a gap are rejected |
| `dodge.DefenseRegistry.js` | range contiguity validation > rejected | data cycle ranges with a one-byte gap are rejected |
| `dodge.DefenseRegistry.js` | range contiguity validation > rejected | a gap that only a padding cycle covers is rejected |
| `dodge.DefenseRegistry.js` | range contiguity validation > rejected | a gap in one segment index is rejected even if another index covers those bytes |
| `dodge.DefenseRegistry.js` | range contiguity validation > rejected | a gap beside an empty range is still rejected |
| `dodge.DefenseRegistry.js` | range contiguity validation > rejected | init cycle ranges with a gap are rejected |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | data cycle ranges that tile the segment are accepted |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | data cycle ranges that meet with no byte between them are accepted |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | data cycle ranges that overlap are accepted |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | data cycle ranges given out of order that still tile are accepted |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | a single ranged cycle is accepted |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | a cycle without a range is accepted |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | an open-ended range is accepted as covering everything after it |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | ranges grouped per assembly, not per stream, are accepted |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | quality override cycles in a group of their own are accepted |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | init cycle ranges that tile are accepted |

### MAN-6 - Every segment index is flushed by a buffer directive

`cycle.full` assembles the pieces accumulated for an assembly group. What releases the assembled chunk to the SourceBuffer is the buffer directive, and there is no end-of-stream flush anywhere in `DodgeHandler`: the only two things that drain `pendingInit` and `pendingMedia` are a later cycle whose buffer directive is active (REL-4) and a home representation switch (SW-5). A segment index still pending when a stream's data cycles run out is therefore downloaded, assembled, and parked in `pendingMedia` for the life of the stream, holding its bytes and reaching no buffer.

`computeDataCycleFull` rejects the manifest instead. This covers both shapes it can take, which fail differently but in the same way:

- The index is the stream's own content and no directive ever names it. Playback stops short of the
  end with nothing logged, which is the worse of the two because it looks like a stall.
- The index was flushed earlier and a later cycle fetches it again at another quality. Nothing is
  missing from playback, but the sibling's bytes are assembled and then held for nothing.

The second shape is the one a defense might actually want, and the way to express it is a padding cycle, whose response is never accumulated (REL-2). `padding` and `quality` compose, so a padding fetch of a sibling's segment costs no accumulation, no assembly, and no queue entry.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | every segment index is flushed | a stream whose last content index is never flushed, false |
| `dodge.DefenseRegistry.js` | every segment index is flushed | a stream that flushes nothing at all, false |
| `dodge.DefenseRegistry.js` | every segment index is flushed | a selective buffer that never names an index it introduced, false |
| `dodge.DefenseRegistry.js` | every segment index is flushed | names every unflushed index in the rejection message |
| `dodge.DefenseRegistry.js` | every segment index is flushed | a stream whose last content cycle carries the buffer flag, true |
| `dodge.DefenseRegistry.js` | every segment index is flushed | trailing padding after the last flush does not leave an index pending, true |
| `dodge.DefenseRegistry.js` | every segment index is flushed | a padding cycle carrying the buffer flag closes the window, true |
| `dodge.DefenseRegistry.js` | every segment index is flushed | a fetch after the flush expressed as a padding cycle, true |
| `dodge.DefenseRegistry.js` | every segment index is flushed | a stream with no data cycles at all, true |
| `dodge.DefenseRegistry.js` | every segment index is flushed | an index refetched and reflushed in a later window, true |
| `dodge.DefenseRegistry.js` | isValidExtendedManifest | rejects an override group fetched after its index was flushed |
| `dodge.DefenseRegistry.js` | progressive flag validation | a complete manifest is held to the same rule as a progressive batch |

### MAN-7 - Period field validation

The optional `period` field on stream entries must be a non-negative integer when present. Null or absent values are accepted. Strings that parse to non-negative integers are coerced in place (following the same `Number()` pattern as `data[i].index`). Floats, negative numbers, and non-numeric strings are rejected.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | period validation > rejected | stream with negative period is rejected |
| `dodge.DefenseRegistry.js` | period validation > rejected | stream with non-integer period is rejected |
| `dodge.DefenseRegistry.js` | period validation > rejected | stream with non-numeric string period is rejected |
| `dodge.DefenseRegistry.js` | period validation > accepted | stream with valid period (non-negative integer) is accepted |
| `dodge.DefenseRegistry.js` | period validation > accepted | stream with period = null (absent) is accepted |
| `dodge.DefenseRegistry.js` | period validation > accepted | stream with numeric string period is accepted and coerced to integer |

### MAN-8 - A stream may declare how far ahead it fetches (`prefetchBursts`)

`prefetchBursts` is an optional non-negative integer on a stream entry: how many bursts (groups of cycles ending in a buffer directive) before the one whose buffer directive releases a segment the stream may fetch a piece of it. Without it, a resume walks back from the segment's earliest piece to the start of its cycle group (SW-3). With it, the resume goes back that many bursts before the burst releasing the segment, a point read off buffer directive alone. A plan whose anonymity set members carry pieces into earlier groups by different amounts needs it, or members resume at different places; it declares the set's value, not one member's. The validator rejects a declaring stream with a real cycle further ahead than it declares (`checkPrefetchBursts`), and `appendDataCycles` checks each progressive batch as its buffer directives arrive.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | prefetchBursts | is optional, and a stream without it is not limited |
| `dodge.DefenseRegistry.js` | prefetchBursts | must be a non-negative integer |
| `dodge.DefenseRegistry.js` | prefetchBursts | rejects a stream that fetches a segment earlier than it declares |
| `dodge.DefenseRegistry.js` | prefetchBursts | rejects a progressive batch whose buffer directive releases a segment fetched earlier than declared |

### MAN-9 - The registry stores and retrieves extended manifests by label

`addExtendedManifest()` validates and stores manifests. `getDefendedStreamInfo()` retrieves a stream entry by label. `hasContent()` reflects whether any manifests are stored. `reset()` clears all state.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | instance | addExtendedManifest with a valid manifest, returns true |
| `dodge.DefenseRegistry.js` | instance | addExtendedManifest with null, returns false |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo finds a registered stream by label |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo returns null for an unknown label |
| `dodge.DefenseRegistry.js` | instance | reset clears all manifests, getDefendedStreamInfo returns null after reset |

### MAN-10 - Period-scoped stream lookup for multi-period MPDs

`getDefendedStreamInfo(label, periodIndex)` matches streams by label and, when the stream has a `period` field, also by period index. Streams without a `period` field match any period. When no stream matches the given period, returns null. When `periodIndex` is not passed, the first label match is returned regardless of period.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo with periodIndex, matches stream with matching period field |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo with periodIndex, returns null when no period matches |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo with periodIndex, stream without period field matches any period |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo without periodIndex, matches stream with period field |

### MAN-11 - Cycle index lookup

`getCycleIndexBySegmentIndex()` returns the index of the first non-padding cycle matching a given segment index, or `-1` if not found. Callers resolve a playback time to a segment index through `segmentsController.getSegmentByTime()` first, since segment durations are not uniform under SegmentTimeline.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | getCycleIndexBySegmentIndex | returns the first cycle index for segment 0 |
| `dodge.DefenseRegistry.js` | getCycleIndexBySegmentIndex | returns the first cycle index for segment 1 (skipping earlier cycles for segment 0) |
| `dodge.DefenseRegistry.js` | getCycleIndexBySegmentIndex | returns -1 when segment index is not in the stream |
| `dodge.DefenseRegistry.js` | getCycleIndexBySegmentIndex | skips padding cycles when searching by index |

### MAN-12 - A real data cycle at another representation needs that representation's init segment among its stream's init cycles

A real data cycle whose `quality` names another representation is appended between that representation's init segment and the home representation's (REL-6), and the buffer controller has them only if the stream's own init cycles fetched them (REL-7). Missing either, the stream stalls when that cycle's segment is released, part way into playback. `isValidExtendedManifest` therefore refuses a stream in which a real data cycle names a representation that no real init cycle of the stream names, or which fetches no init segment of its own (an init cycle without `quality`, or one naming the stream's own label), and `appendDataCycles` refuses such a batch the same way, changing nothing (PROG-2).

A quality is matched as written, an ID to an ID and an index to an index. Resolving an index takes the MPD, which the registry validates a manifest without and an appended batch never has, so a plan names a representation the same way wherever it names it. A padding cycle is never appended and needs neither: a padding cycle taken from another representation needs no init segment.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > rejected | a representation no init cycle fetches |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > rejected | a representation whose only init cycle is padding |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > rejected | a representation the init cycles name by index where the data cycle names it by ID |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > rejected | a representation the init cycles name by ID where the data cycle names it by index |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > rejected | a stream that fetches the other representation's init segment but not its own |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > rejected | a data-only stream with a quality override |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > accepted | a representation an init cycle names by ID |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > accepted | a representation an init cycle names by index |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > accepted | a padding cycle at a representation no init cycle fetches |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > accepted | a data cycle that names the stream's own representation |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > accepted | a home init cycle that names the stream's own representation |
| `dodge.DefenseRegistry.js` | a real data cycle at another representation needs its init segment > diagnostics | the refusal names the stream, the segment and the quality |

---

## Accepting a source as defended, or refusing it

### SRC-1 - `tryProcessExtendedManifest` parses JSON and returns MPD data or gracefully degrades

Without strict mode, invalid JSON or invalid extended manifests return `null` (graceful degradation). Valid extended manifests return `{ mpd, baseUri }`. Successive calls are independent.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | input that is not valid JSON returns null |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | valid JSON with invalid extended manifest returns null |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | valid extended manifest JSON returns { mpd, baseUri } matching embedded values |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | two successive valid manifests: each returns its own mpd and baseUri independently |

### SRC-2 - `strictMode` `'manifest'` or `'max'` refuses a source that is not an extended manifest

When `strictMode` is `'manifest'` or `'max'`, non-JSON or invalid extended manifest input causes `tryProcessExtendedManifest` to return `false` and fire `INTERNAL_MANIFEST_LOADED` with `DODGE_STRICT_MODE_ERROR_CODE`. The error message includes the source URL. Valid extended manifests still succeed normally. `'max'` inherits `'manifest'`'s abort behavior: it must not silently degrade to vanilla DASH on an undefendable source. A source handed to the player as a parsed manifest object, not a URL, reaches neither `tryProcessExtendedManifest` nor the post-parse gates, so to Dodge it is a plain MPD: `MediaPlayer` asks `rejectManifestObject()`, which refuses it under `'manifest'` and `'max'` with the same error, and loads it otherwise.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest with strictMode = manifest | non-JSON input: returns false and fires INTERNAL_MANIFEST_LOADED with error |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest with strictMode = manifest | invalid extended manifest JSON: returns false and fires INTERNAL_MANIFEST_LOADED with error |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest with strictMode = manifest | error message includes the URL |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest with strictMode = manifest | valid extended manifest: returns { mpd, baseUri } and does not fire error |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest with strictMode = max | non-JSON input: returns false and fires INTERNAL_MANIFEST_LOADED with error |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest with strictMode = max | invalid extended manifest JSON: returns false and fires INTERNAL_MANIFEST_LOADED with error |
| `dodge.DodgeHandler.js` | rejectManifestObject | is refused under strictMode manifest, and the application told |
| `dodge.DodgeHandler.js` | rejectManifestObject | is refused under strictMode max, and the application told |
| `dodge.DodgeHandler.js` | rejectManifestObject | plays as a plain MPD under strictMode false |
| `dodge.DodgeHandler.js` | rejectManifestObject | plays as a plain MPD under strictMode "representation" |
| `streaming.MediaPlayer.js` | MediaPlayer: the Dodge module | a manifest object the module refuses is not loaded |
| `streaming.MediaPlayer.js` | MediaPlayer: the Dodge module | a manifest object the module accepts is loaded |

### SRC-3 - Below `'manifest'`, a source that is not an extended manifest raises no error

When strict mode is `'representation'` or `false`, non-JSON input returns `null` without firing any error event, and dash.js plays it as a plain MPD.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest without strictMode = manifest | non-JSON input: returns null (no error) |

### SRC-4 - Turning strict mode off is reported

When `strictMode` is set to `false`, `tryProcessExtendedManifest` logs a warning that undefended representations will fall back to vanilla dash.js without any defense.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | strictMode false: warns that strict mode is disabled |

### SRC-5 - A refusal is reported to the application, not only to the log

Every strict mode refusal, from the source-level gates and from the ones that run on the parsed manifest, funnels through `_triggerStrictModeError`, which raises two events. `INTERNAL_MANIFEST_LOADED` carries the error and stops the load. `Events.ERROR` carries the same `DashJSError` to the application, because dash.js reports an error to the application only when something calls `errHandler.error`, and `ManifestUpdater` does that for `MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE` alone. A Dodge refusal is not one, so without the second event a refused source is indistinguishable from a player that hung. `ErrorHandler.error` is a trigger of `Events.ERROR`, and Dodge has no errHandler of its own, so it raises the event directly. The order follows `ManifestUpdater`, which reports after the internal event. A source that is accepted raises neither.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | strict mode error reporting | a refusal fires the public ERROR event, not only the internal one |
| `dodge.DodgeHandler.js` | strict mode error reporting | the public error carries the same message as the internal one |
| `dodge.DodgeHandler.js` | strict mode error reporting | a manifest that is refused after parsing also reports |
| `dodge.DodgeHandler.js` | strict mode error reporting | a source that is accepted reports nothing |

### SRC-6 - A new source replaces the defense set

`MediaPlayer.attachSource()` on an already-initialized player calls `_resetPlaybackControllers()`, which resets fifteen controllers and not this module. `DefenseRegistry.reset()` otherwise runs only from `MediaPlayer.reset()`.

`tryProcessExtendedManifest` resets the registry and clears `streamState` once the payload has parsed as JSON, before the manifest is stored. *After* the parse, so it only fires for something that is actually an extended manifest. That deliberately leaves a payload which is **not** an extended manifest alone, because a manifest refresh re-enters this same path and must not be mistaken for a new source.

A source whose manifest is a plain MPD never parses as JSON, so it never reaches the reset, and the previous source's registry outlives it. `hasContent()` stays true, so under any strict mode every representation of the new source is blocked - none of them has an entry - and the scheduler retries forever with nothing reported to the application. Under `strictMode: false` it is worse: a representation ID that happens to match an entry from the previous source is shaped by that entry's byte ranges, which describe different content.

`_onStreamTeardownComplete` closes that half. `STREAM_TEARDOWN_COMPLETE` means the player has torn the current source down and nothing else: `StreamController.reset()` is the only thing that fires it, and `MediaPlayer._resetPlaybackControllers()` is that method's only caller, reached from `attachSource()`, `attachView()` and `MediaPlayer.reset()`. A manifest refresh does not go through it, so the refresh case above is untouched. `Events.extend(MediaPlayerEvents)` runs in
`MediaPlayer.setup()`, long before `_detectDodge()`, so the constant is always defined and the listener is never registered against `undefined`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest > a new source replaces the defense set | a label from the previous source no longer resolves |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest > a new source replaces the defense set | a colliding label resolves to the new source, not the old one |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest > a new source replaces the defense set | the new source's own streams still resolve |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest > a new source replaces the defense set | an invalid extended manifest does not leave the previous defense in place |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest > a new source replaces the defense set | a payload that is not an extended manifest leaves the defense intact |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest > a new source replaces the defense set | tearing down the source drops the defense set |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest > a new source replaces the defense set | tearing down the source drops what the partial segment queues hold |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest > a new source replaces the defense set | a refresh-shaped reload without a teardown keeps the defense |

An application can ask for a manifest without attaching it. `MediaPlayer.retrieveManifest()` loads one for the application's callback, and dash.js also hands it, on the same internal event, to the attached source's `ManifestUpdater`, which takes it as an update of the source that plays; `refreshManifest()` loads the attached source's manifest again. An extended manifest reaching `tryProcessExtendedManifest` either way is a new source here, so the plan, the partial segments and the playhead clock of the source that plays would be dropped in the middle of playback. While a defended source is in force, `MediaPlayer` asks `refuseManifestReload()` first: under every strict mode it refuses, before anything is requested, with `DODGE_STRICT_MODE_ERROR_CODE` passed to the application's callback, and raises no `ERROR` event, since the source that plays is not the one refused; under `strictMode: false` it warns and the manifest is loaded. The loader `retrieveManifest()` makes is made without the module in any case, so an extended manifest retrieved with no defended source in force reaches dash.js's parser as text and never the registry, where a plain source attached next would have found its plan.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | refuseManifestReload | with no defended source, goes ahead |
| `dodge.DodgeHandler.js` | refuseManifestReload | under representation, a defended source in force refuses it, naming the manifest |
| `dodge.DodgeHandler.js` | refuseManifestReload | under manifest, a defended source in force refuses it, naming the manifest |
| `dodge.DodgeHandler.js` | refuseManifestReload | under max, a defended source in force refuses it, naming the manifest |
| `dodge.DodgeHandler.js` | refuseManifestReload | under strictMode false, goes ahead |
| `dodge.DodgeHandler.js` | refuseManifestReload | once the source is torn down, goes ahead |
| `streaming.MediaPlayer.js` | MediaPlayer: the Dodge module | retrieveManifest() the module refuses requests nothing and reports the refusal |
| `streaming.MediaPlayer.js` | MediaPlayer: the Dodge module | refreshManifest() the module refuses requests nothing and reports the refusal |
| `streaming.MediaPlayer.js` | MediaPlayer: the Dodge module | refreshManifest() the module lets through is requested |
| `streaming.MediaPlayer.js` | MediaPlayer: the Dodge module | retrieveManifest() loads without the module |

### SRC-7 - One post-parse gate is exposed to the dash.js core

`ManifestLoader` calls a single function, `DodgeHandler.rejectParsedManifest()`, immediately after `parser.parse(data)`, and aborts the load when it returns true. The composition of the individual gates lives in `DodgeHandler`, so a new check that needs the parsed manifest is added inside Dodge with no further edits to the dash.js core. It reports the side channels first (POL-3), which only warn, and then runs the gates that can refuse: the dynamic MPD (SRC-8), MPD features that shape the plan's traffic (SRC-11), byte-range discovery (POL-2), unshaped tracks (POL-1), and the extended manifest against the MPD (SRC-9, SRC-10).

Gates run in order and stop at the first rejection. A manifest that is already refused will not be played, so the remaining gates have nothing to report on and do not add a second diagnostic for the same source.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | runs the dynamic gate |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | runs the gate for MPD features that shape the plan's traffic |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | runs the range discovery gate |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | a static manifest with explicit ranges passes both gates |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | stops at the first rejection |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | a non-blocking warning still lets the manifest through |

### SRC-8 - A dynamic (live) MPD is rejected after parsing, in every strict mode

Extended manifests describe a fixed cycle array. Live content keeps adding segments that have no cycle in it, so there is no defense to run and no partial defense to degrade to.

The check reads `manifest.type` after `DashParser` has run, via `DodgeHandler.rejectIfDynamic()`, reached through `rejectParsedManifest()` (SRC-7) and only when Dodge processed the source.

On rejection, the handler clears the registry, so a defense registered before the parse cannot survive into a later load, and fires `INTERNAL_MANIFEST_LOADED` with `DODGE_DYNAMIC_MANIFEST_ERROR` (301), and reports the same error to the application with `Events.ERROR`, as every other refusal is reported (SRC-5).

An absent `@type` means static, per the DASH spec, and is not rejected.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | a dynamic manifest is rejected |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | a static manifest passes |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | a manifest with no type passes |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | a null manifest passes |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | rejection fires INTERNAL_MANIFEST_LOADED with the dynamic manifest error code |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | rejection is reported to the application with the dynamic manifest error code |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | the error is distinct from the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | the error message includes the URL |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | is fatal under strictMode false |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | is fatal under strictMode "representation" |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | is fatal under strictMode "manifest" |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | is fatal under strictMode "max" |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate | registry content is cleared so no stale defense survives the rejection |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate > every legal spelling is caught once dash.js has parsed it | double quotes is rejected |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate > every legal spelling is caught once dash.js has parsed it | single quotes is rejected |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate > every legal spelling is caught once dash.js has parsed it | spaces around the equals sign is rejected |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate > every legal spelling is caught once dash.js has parsed it | type as the last attribute is rejected |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate > every legal spelling is caught once dash.js has parsed it | an equivalent static MPD is not rejected |
| `dodge.DodgeHandler.js` | rejectIfDynamic, post-parse dynamic MPD gate > every legal spelling is caught once dash.js has parsed it | an MPD with no type attribute is not rejected |

### SRC-9 - The extended manifest's references into the MPD are verified at load

1. Every `label` names a Representation, scoped by period exactly as the runtime scopes it:
   an entry with a `period` is looked up only in that period, one without matches any.
2. Every Representation that reaches `DashHandler` has a stream entry, checked through
   `getDefendedStreamInfo()`. Thumbnail and non-fragmented text adaptations are excluded. A
   thumbnail track bypasses `DashHandler`; a non-fragmented text track does not: `StreamProcessor`
   asks `DashHandler.getInitRequest` for the whole file, so a plan with init cycles for it shapes it
   (REQ-3), and without an entry it is blocked under every strict mode (COV-4) rather than refused here.
3. `stream.period` is within the MPD's period count.
4. Every init and data cycle `quality` resolves against the siblings of the representation
   its stream names - a string against their IDs, an integer against their count.

**Only references are checkable.** Cycle byte ranges are built from measured segment sizes, which the MPD does not carry, so nothing here can confirm them. They remain the defense designer's responsibility.

Unlike the side-channel gates, this is fatal in every mode that enforces anything, because a mismatch is a playback failure rather than a leak. Under `strictMode: false`, the module is inert by design, and the check does not run at all. All findings are reported in one message.

The representation lists read here are the ones `DashParser` produced. `CapabilitiesFilter` later removes representations the device cannot decode, mutating the same manifest, but it runs from `StreamController` well after this gate. Checking before it is deliberate: the verdict is a property of the manifest rather than of the device it was opened on. What the device then removes is checked after the filter (SRC-12).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a manifest whose labels and coverage match is accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a label naming no representation is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a representation with no stream entry is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a period index beyond the manifest is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | an entry scoped to the wrong period is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | an entry without a period matches any period |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a string quality naming no sibling is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a string quality naming a sibling is accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | an integer quality beyond the sibling count is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | an integer quality within the sibling count is accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | an init cycle quality is checked too |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a thumbnail representation needs no stream entry |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a sidecar text representation needs no stream entry |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | manifest and max reject it as well |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | strictMode false performs no check at all |

### SRC-10 - Cycle segment indices must be ones the MPD can supply

`rejectIfManifestMismatch` verifies the extended manifest's references into the MPD. A cycle's segment index is one of those references: an index past the end of a representation resolves to no segment, so no request is ever built for it and STALL-2 stalls the stream. Refusing at load turns that into a diagnosable failure before playback starts.

The count is the one dash.js computes for itself: `SegmentURL` entries for a SegmentList, the sum over `<S>` entries for a SegmentTimeline, and `ceil(periodDuration / segmentDuration)` for a SegmentTemplate with `@duration`, with period durations taken from `getRegularPeriods` so they match what the segment getters will use. Segment elements are resolved with the Representation over AdaptationSet over Period inheritance the spec defines.

Where the MPD does not settle a count, the check does not run: a SegmentBase representation whose indices come from a `sidx` the client has not fetched, a timeline with a negative `@r` running to the period end, or a template with neither a duration nor a timeline. Guessing there would refuse manifests that are correct, so the gate stays silent instead.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | cycles within the declared segment count are accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a cycle naming a segment index past the end of the presentation is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | the refusal names the index and the count |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | trailing padding past the end is rejected like any other cycle |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a SegmentList count comes from its SegmentURL entries |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a cycle past the end of a SegmentList is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a template that declares no segment count is not checked |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a SegmentTimeline count comes from its entries and their repeats |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a cycle past the end of a SegmentTimeline is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a SegmentTimeline that repeats to the period end is not checked |

### SRC-11 - MPD features that would make the plan's own traffic depend on the title are refused

The plan fixes what a defended stream sends; dash.js still decides from the MPD when to send it and through which loader, and some MPD features make that a property of one title rather than of its set. `rejectIfTitleShapesTraffic()` refuses them in every mode that enforces anything, as SRC-8 refuses a dynamic MPD, and reports every finding in one message:

- Low-latency mode, which dash.js keeps on for a static MPD too when a representation's segments are declared incomplete (`availabilityTimeComplete="false"` on a segment element or a BaseURL) or split into parts (`@k` above 1). The scheduler then polls without waiting, leaves the segment duration out of its buffer test, and media goes through the Fetch API. A DVB low-latency property is accepted: dash.js turns the mode on when it initializes a track carrying one and recomputes it from those two attributes when it selects the track's first representation, before any request. On a text track, which initializes after video and audio and whose switches recompute nothing, the mode lasts until the first quality switch, alike in every member that declares the property.
- Manifest refresh (`MPD@minimumUpdatePeriod`), which dash.js runs for a static MPD too: requests at an interval the title chooses, and a refreshed extended manifest would replace the defense in the middle of playback (SRC-6). A `Location` or a `PatchLocation` is accepted: dash.js reads them only when it refreshes, to choose where the refresh fetches from, so they act only when something else makes dash.js refresh.
- A ServiceDescription entry that acts on a static presentation under the settings in force when the MPD is parsed. `ClientDataReporting` turns CMCD on with `streaming.cmcd.applyParametersFromMpd` (the default), whatever `streaming.cmcd.enabled` says, and chooses the requests that carry it while CMCD is on (POL-6 reads only the setting). `ContentSteering` names a steering server while `streaming.applyContentSteering` is on, the default. Neither acts with `streaming.applyServiceDescription` off, and both are accepted when the settings make them inert. `OperatingBandwidth`, which sets ABR's bounds and its start, is accepted: like the bitrate ladder, every member of a set can declare the same one. `Latency` and `PlaybackRate` act on live presentations only and are accepted.
- The MPD's own `ContentSteering` element, which dash.js prefers to a ServiceDescription's, while `streaming.applyContentSteering` is on: `streaming.applyServiceDescription` does not reach it.
- A SegmentTimeline whose segments are not one duration (the last may be shorter). The scheduler's buffer test, the mock buffer (PACE-6) and the switch guard (SW-8) read a representation's segment duration as nominal, and a timeline's changes with every segment (REQ-8).

Thumbnail and sidecar text tracks are left to POL-1. It runs right after SRC-8 in `rejectParsedManifest()` (SRC-7).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > low-latency mode | a segment template whose segments are declared incomplete is refused |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > low-latency mode | a BaseURL whose segments are declared incomplete is refused |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > low-latency mode | a segment template split into parts is refused |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > low-latency mode > a DVB low-latency property | on a video track is accepted |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > low-latency mode > a DVB low-latency property | on a text track is accepted |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > low-latency mode | segments declared complete, in one part, are accepted |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > manifest refresh | MPD@minimumUpdatePeriod is refused |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > manifest refresh | a Location is accepted |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > manifest refresh | a PatchLocation is accepted |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > service description | an operating bandwidth, which every member of a set can declare alike, is accepted |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > service description | client data reporting, which turns CMCD on with the MPD's parameters, is refused |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > service description | client data reporting is refused while CMCD is on: it chooses the requests that carry it |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > service description | client data reporting is accepted with CMCD off and the MPD's parameters not applied |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > service description | content steering is refused while content steering is applied |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > service description | content steering is accepted while content steering is not applied |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > service description | both are accepted while service descriptions are not applied |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > service description | latency and playback rate, which act on live presentations only, are accepted |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > content steering on the MPD | is refused while content steering is applied |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > content steering on the MPD | is refused while content steering is applied, whether service descriptions are or not |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > content steering on the MPD | is accepted while content steering is not applied |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > segment durations | a timeline whose segments are not one duration is refused |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > segment durations | a timeline of one duration and a shorter last segment is accepted |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic > segment durations | a timeline whose last segment is longer is refused |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic | the plain static MPD is accepted in every mode |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic | manifest and max refuse as well |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic | strictMode false checks nothing |
| `dodge.DodgeHandler.js` | rejectIfTitleShapesTraffic, MPD features that shape the plan's own traffic | the refusal names every finding in one message and fires the strict mode error |

### SRC-12 - A defended source the device cannot decode in full is refused

`CapabilitiesFilter` removes the representations this device cannot decode (by codec, resolution, frame rate and HDR metadata, through the Media Capabilities API or `isTypeSupported`), and whole adaptation sets with them, after the post-parse gates have run: SRC-9 reads the MPD as parsed, so its verdict is the manifest's. A title's codec and resolution are its own, though, so on some devices one member of a set loses a rung its set-mates keep. ABR then plays another ladder than its set, with another top quality and so another buffer target, and a quality override naming the removed representation, or an index the removal moved to another representation, fetches what the plan did not measure (REQ-11 stalls the first; the second fetches the plan's ranges from the wrong file).

Once the filter has run, `StreamController` asks `DodgeHandler.rejectIfFilteredRepresentations()`, which compares what is left with the representations the post-parse gate read: every representation a stream entry names must remain, every string quality must remain among its siblings, and every index quality must still name the representation it named in the MPD. On a finding it logs every one in one message, reports `DODGE_STRICT_MODE_ERROR` to the application with `Events.ERROR`, and `StreamController` composes no streams, so nothing is fetched. It runs in every mode that enforces anything, and not under `strictMode: false`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfFilteredRepresentations, after the device's capability check | nothing removed: accepted |
| `dodge.DodgeHandler.js` | rejectIfFilteredRepresentations, after the device's capability check | a defended representation the device cannot decode is refused, and the application told |
| `dodge.DodgeHandler.js` | rejectIfFilteredRepresentations, after the device's capability check | a quality override naming a removed representation is refused |
| `dodge.DodgeHandler.js` | rejectIfFilteredRepresentations, after the device's capability check | an index quality the removal moves to another representation is refused |
| `dodge.DodgeHandler.js` | rejectIfFilteredRepresentations, after the device's capability check | strictMode false checks nothing |

---

## Traffic outside the plan, and settings to prevent it

### POL-1 - Unshaped tracks and references are detected after parsing

Thumbnail tracks, sidecar text tracks, XLink references, and event streams with network side effects all fetch bytes without passing through `DashHandler`, so no cycle describes them: `ThumbnailTracks` uses its own loader, a sidecar subtitle is one request for a whole file (it goes through `DashHandler` as an init request, so init-only cycles can shape it, REQ-3, and strict mode blocks it without them), XLink resolution fetches external XML before playback starts, and the callback and reload event schemes fire a request at a content-relative time chosen by the manifest author. A DVB text track can also name a font, which dash.js hands to the browser (`FontFace`) to fetch, unpadded, from an address the title chooses. `rejectIfUnshapedTracks()` reports all five from the manifest `DashParser` produced, rejecting under `'max'`, warning under `'representation'` and `'manifest'`, and doing nothing when strict mode is off. Every finding is reported in a single message naming the periods and representations involved.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > text tracks | a fragmented text track is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > text tracks | a sidecar text track is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > text tracks | a sidecar text track warns rather than rejects below max |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > thumbnail tracks | a thumbnail track is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > thumbnail tracks | a plain video track is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > XLink | an xlink:href on a Period is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > XLink | the literal text "xlink:href" inside an element is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > event streams with network side effects | a callback EventStream is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > event streams with network side effects | a reload EventStream is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > event streams with network side effects | a callback InbandEventStream is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > event streams with network side effects | an InbandEventStream on a Representation is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > event streams with network side effects | an SCTE-35 EventStream is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > event streams with network side effects | an ID3 metadata InbandEventStream is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > event streams with network side effects | the reload scheme with a value other than 1 is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > event streams with network side effects | an event stream warns rather than rejecting below max |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > DVB font downloads | a text track whose font is downloaded is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > DVB font downloads | a text track whose font is downloaded warns rather than rejects below max |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > warn rather than reject below max | thumbnails warn under representation |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > warn rather than reject below max | thumbnails warn under manifest |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > warn rather than reject below max | XLink warns under representation |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > warn rather than reject below max | several findings are reported in one message |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > strict mode gradation | max rejects and fires the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > strict mode gradation | strictMode false neither warns nor rejects |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest leaves MPD structure to the post-parse gate | a thumbnail manifest is accepted under max and judged after parsing |

### POL-2 - Representations needing byte-range discovery are reported, and refused under `'max'`

When an MPD does not pin `Initialization@range`, `SegmentBaseLoader` fetches bytes 0-1500, then 0-3000, then 0-4500, and so on until it finds `moov`. When it does not pin `SegmentBase@indexRange`, a comparable walk runs for `sidx`, with start offsets taken from the file's own box layout. Either way, the request sequence is a function of where those boxes sit in that particular file.

The requests themselves *are* padded: `SegmentBaseLoader` builds its loader through `FactoryMaker` (`URLLoader`), so it inherits the Dodge loader overrides. Their count leaks, though, and their byte ranges in the case of `sidx` walk. None of it is under cycle control; it comes from `SegmentsController` at representation setup, not from `DashHandler`, so the extended manifest cannot shape it.

`DodgeHandler.rejectIfRangeDiscovery()` walks the parsed manifest and reports every representation that would trigger either probe, rejecting under `'max'`, warning under `'representation'` and `'manifest'`, and doing nothing when strict mode is off. The fix on the manifest side is to publish explicit ranges, which reduces this to one `sidx` fetch per representation with a range that is (hopefully) already part of the anonymity set. That residual fetch is not shaped, and its response size scales with the segment count.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > detection | SegmentBase with neither index range nor initialization range |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > detection | SegmentBase with an index range but no initialization range |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > detection | SegmentBase with an initialization range but no index range |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > detection | a BaseURL-only representation |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > detection | SegmentBase inherited from the AdaptationSet |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > detection | one unranged representation among several ranged ones |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > representations that need no discovery | SegmentBase with both an index range and an initialization range |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > representations that need no discovery | SegmentTemplate with an initialization attribute |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > representations that need no discovery | SegmentList with an Initialization sourceURL |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > representations that need no discovery | no error is fired and nothing is warned |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > strict mode gradation | max blocks and fires the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > strict mode gradation | manifest warns and does not block |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > strict mode gradation | representation warns and does not block |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > strict mode gradation | strictMode false is silent |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > strict mode gradation | the diagnostic names the affected representation |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, unranged SegmentBase detection > strict mode gradation | the diagnostic names every affected representation |

### POL-3 - Side channels are reported but never rejected

DRM license traffic and DVB reporting each emit their own requests, but they go to platform-wide endpoints and are unlikely to identify the content on their own. `_warnAboutSideChannels()` warns about both in every mode except `false`, and never rejects, in any mode including `'max'`. It runs before the rejecting gates in `rejectParsedManifest` so its findings are reported even when a gate below rejects the manifest. Content steering, whose server can also move media between hosts, is not among them: it is refused while it can act (SRC-11).

Detection reads the parsed manifest: `ContentProtection` elements at period, adaptation, or representation level, and any `Metrics` entry carrying a `Reporting` child.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > side channels warn but never reject | ContentProtection warns about DRM |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > side channels warn but never reject | a urn:uuid: value outside ContentProtection does not warn about DRM |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > side channels warn but never reject | ContentSteering does not warn |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > side channels warn but never reject | nothing warns when strictMode is false |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and side-channel warnings, post-parse > side channels warn but never reject | DVB Reporting warns |

### POL-4 - A DRM key session during defended playback is reported

DRM license requests may leak content-identifying information through a channel Dodge cannot intercept. When a DRM key session is created during defended playback (`defenseRegistry.hasContent()` is true) and strict mode is enabled, DodgeHandler logs a warning. This is a diagnostic signal only - DRM is unlikely to be a particularly useful vector for passive traffic analysis. Key session error events (failed sessions) are ignored.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | DRM key session detection | does not fire ERROR when key session created during defended playback (warn only) |
| `dodge.DodgeHandler.js` | DRM key session detection | no extended manifest loaded: ignores key session event |
| `dodge.DodgeHandler.js` | DRM key session detection | key session error events are ignored |

### POL-5 - `NEED_KEY` warns but does not block DRM in any mode

DodgeHandler listens for the internal `NEED_KEY` event. In all strict modes (including `'max'`), when a defense is active, a warning is logged but DRM is not blocked. When strict mode is off or no defense is active, the event is ignored. `_onNeedKey` never fires an error or sets `ignoreEmeEncryptedEvent`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | DRM NEED_KEY interception | does not fire ERROR on NEED_KEY during defended playback |
| `dodge.DodgeHandler.js` | DRM NEED_KEY interception | no extended manifest loaded: ignores NEED_KEY |

### POL-6 - CMCD during defended playback is reported

When CMCD is enabled during Dodge playback, a warning is logged because client telemetry may leak content-identifying information. The warning serves as a diagnostic signal for the defense designer.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD enabled with strict mode off: no CMCD warning |
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD enabled with strict mode representation: warns about CMCD |
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD disabled: no warning |

### POL-7 - `cacheInitSegments` changes nothing a defended stream sends

With `streaming.cacheInitSegments` on, dash.js keeps the init segments it appends and, when a representation needs its init segment again (a switch back to it, a seek), appends the cached copy instead of requesting it. A defended stream's init segments reach the wire as its init cycles, which a switch or a seek replays (SW-3, SW-6), and `StreamProcessor` asks dash.js's cache only once none of them is left to send: while one is, it is requested, whatever dash.js holds. A cached copy goes in only for a stream with no init cycle left, which puts nothing on the wire either way; a defended stream's append does not re-arm the schedule timer (PACE-13) and a cached init segment has no response to re-arm it, so `StreamProcessor` arms it there. The setting therefore changes nothing a defended stream sends, and `tryProcessExtendedManifest` does not report it. Quality overrides do not depend on it either (REL-7).

| File | Suite | Test |
|---|---|---|
| `streaming.StreamProcessor.js` | Dodge: an init segment dash.js holds in its cache | a defended stream with init cycles left requests them, whatever dash.js has cached |
| `streaming.StreamProcessor.js` | Dodge: an init segment dash.js holds in its cache | a defended stream with none left appends the cached init segment and arms the schedule timer |
| `streaming.StreamProcessor.js` | Dodge: an init segment dash.js holds in its cache | a stream no defense covers appends the cached init segment and leaves the timer to its append |
| `dodge.DodgeHandler.js` | cacheInitSegments in tryProcessExtendedManifest | cacheInitSegments enabled, multiple representations, strict: no warning |
| `dodge.DodgeHandler.js` | cacheInitSegments in tryProcessExtendedManifest | cacheInitSegments enabled, strict max: no warning |
| `dodge.DodgeHandler.js` | cacheInitSegments in tryProcessExtendedManifest | cacheInitSegments disabled, multiple representations: no warning |
| `dodge.DodgeHandler.js` | cacheInitSegments in tryProcessExtendedManifest | strictMode off: no warning even with cache enabled |

### POL-8 - A defended stream's long-form buffer target follows the length of its plan, not its declared duration

dash.js 5 raises the buffer target at the top quality from `streaming.buffer.bufferTimeAtTopQuality` (30 s) to `bufferTimeAtTopQualityLongForm` (60 s) when the MPD declares at least `longFormContentDurationThreshold` seconds (600), and it is on by default. Burst timing would then depend on the title's declared duration, which the members of an anonymity set need not share. For a defended stream, `ScheduleController` compares the plan's length with the threshold instead (`DodgeDashHandlerOverride.getDefendedPlanDurationInSeconds`): its segments and its trailing buffer directives, each of which the mock buffer credits a segment duration, at the representation's segment duration, which trailing padding makes the same in every member. The long-form target applies when that length is greater than the threshold. A stream generated during playback has no known length where playback starts, so the long-form target never applies to it, finalized or not, rather than start applying at the finalize, mid-playback. A stream no defense covers keeps dash.js's rule, and `tryProcessExtendedManifest` has nothing to report.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | long-form buffer target in tryProcessExtendedManifest | threshold set to Infinity: no warning |
| `dodge.DodgeHandler.js` | long-form buffer target in tryProcessExtendedManifest | long-form target equal to the top-quality target: no warning |
| `dodge.DodgeHandler.js` | long-form buffer target in tryProcessExtendedManifest | strictMode off: no warning |
| `streaming.controllers.ScheduleController.js` | getBufferTarget() > for type video > Dodge: a defended stream | buffers to bufferTimeAtTopQualityLongForm when its plan is longer than the threshold, whatever the declared duration |
| `streaming.controllers.ScheduleController.js` | getBufferTarget() > for type video > Dodge: a defended stream | buffers to bufferTimeAtTopQuality when its plan is not longer than the threshold, whatever the declared duration |
| `streaming.controllers.ScheduleController.js` | getBufferTarget() > for type video > Dodge: a defended stream | buffers to bufferTimeAtTopQuality when its plan's length is not known |
| `streaming.controllers.ScheduleController.js` | getBufferTarget() > for type video > Dodge: a defended stream | reads the length of the plan of the representation playing |
| `streaming.controllers.ScheduleController.js` | getBufferTarget() > for type video > Dodge: a defended stream | a stream no defense covers buffers to bufferTimeAtTopQualityLongForm for long-form content |
| `dodge.DodgeDashHandlerOverride.js` | the length of a defended plan | is the segments at the segment duration when no buffer directive trails |
| `dodge.DodgeDashHandlerOverride.js` | the length of a defended plan | counts each trailing buffer directive as a segment |
| `dodge.DodgeDashHandlerOverride.js` | the length of a defended plan | is the same for a shorter member whose trailing buffer directives make up its segments |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | getDefendedPlanDurationInSeconds() is NaN while progressive and after finalizeStream |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getDefendedPlanDurationInSeconds() with no defended stream info, returns NaN |
| `dash.DashHandler.js` | Dodge override stubs | getDefendedPlanDurationInSeconds() is present and NaN |
| `dodge.DodgeHandler.js` | long-form buffer target in tryProcessExtendedManifest | the dash.js defaults, strict: no warning |
| `dodge.DodgeHandler.js` | long-form buffer target in tryProcessExtendedManifest | the dash.js defaults, strict max: no warning |

---

### POL-9 - Under `'max'`, the player's own settings that add requests are reported and left as the application set them

Three dash.js settings add requests no defense describes: segment retries (`streaming.retryAttempts`, 3 by default), which an attacker who drops a response sees as a second request; a background clock synchronization after a segment download error (`streaming.utcSynchronization.enableBackgroundSyncAfterSegmentDownloadError`), on by default and set off the same way; and content steering (`streaming.applyContentSteering`, on by default), whose requests the MPD's own steering element would start (SRC-11 refuses such an MPD while the setting is on). Under strict mode `'max'`, `tryProcessExtendedManifest` warns about each one that is on when a defended source loads and changes none of them, since the application owns the player's settings. No other strict mode reports them.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | strictMode max reports the player's own settings that add requests | segment retries are reported and left as set |
| `dodge.DodgeHandler.js` | strictMode max reports the player's own settings that add requests | a background UTC synchronization after a download error is reported and left on |
| `dodge.DodgeHandler.js` | strictMode max reports the player's own settings that add requests | content steering is reported and left on |
| `dodge.DodgeHandler.js` | strictMode max reports the player's own settings that add requests | none of them is reported once the application has turned them off |
| `dodge.DodgeHandler.js` | strictMode max reports the player's own settings that add requests | none of them is reported, or changed, under false |
| `dodge.DodgeHandler.js` | strictMode max reports the player's own settings that add requests | none of them is reported, or changed, under "representation" |
| `dodge.DodgeHandler.js` | strictMode max reports the player's own settings that add requests | none of them is reported, or changed, under "manifest" |

## Which streams the plan covers

### COV-1 - A representation is defended when the registry holds its label

`updateDefendedStreamInfo()` looks up the representation's ID in the defense registry. Returns `true` when found. `reset()` clears override state and delegates to the parent.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | updateDefendedStreamInfo() returns true when stream is found |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | reset() clears state; with strictMode = false, subsequent getInitRequest() falls back to parent |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | updateDefendedStreamInfo() returns false for unknown label |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | updateDefendedStreamInfo() with same label across multiple calls preserves defense |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsDefended() returns true when defended stream info is set |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsDefended() returns false after reset with strictMode false |

### COV-2 - The lookup is scoped to the representation's period

`updateDefendedStreamInfo(representation)` passes `representation.adaptation.period.index` to `getDefendedStreamInfo()`, enabling correct per-period defense data resolution in multi-period MPDs. When two periods share the same representation ID, each period's override instance receives its own defense data.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Multi-period support | updateDefendedStreamInfo resolves correct stream for each period |
| `dodge.DodgeDashHandlerOverride.js` | Multi-period support | updateDefendedStreamInfo returns false for unmatched period |
| `dodge.DodgeDashHandlerOverride.js` | Multi-period support | stream without period field matches any period |

### COV-3 - With no defense in force, every request method delegates to dash.js

When no extended manifest is loaded and strict mode does not apply, every request generation function calls through to the parent DashHandler and returns its result. `getIsTrailing()` returns `false`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getInitRequest() with null representation, delegates to parent |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getInitRequest() with representation but no defended stream info, calls parent and returns its result |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getNextSegmentRequest() with no defended stream info, calls parent and returns its result |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getSegmentRequestForTime() with no defended stream info, calls parent and returns its result |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | isLastSegmentRequested() with no defended stream info, calls parent and returns its result |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getIsTrailing() with no defended stream info, returns false |

### COV-4 - `strictMode = representation` blocks undefended representations when an extended manifest is active

When `strictMode` is `'representation'` and `defenseRegistry.hasContent()` is true, request generation functions return `null` and `isLastSegmentRequested` returns `false` for representations without a matching defended stream info entry. When no extended manifest is loaded (`hasContent() = false`), all functions fall back to the parent. When the label is known, the defense works normally.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with no extended manifest loaded, falls back to parent (hasContent() = false) |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with no extended manifest loaded, getNextSegmentRequestIdempotent falls back to parent (hasContent() = false) |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with extended manifest loaded but unknown label, getInitRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with extended manifest loaded but unknown label, getNextSegmentRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with extended manifest loaded but unknown label, getSegmentRequestForTime returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with extended manifest loaded but unknown label, isLastSegmentRequested returns false without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with extended manifest loaded but unknown label, getNextSegmentRequestIdempotent returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with extended manifest loaded and known label, defense still works normally |

### COV-5 - `strictMode = manifest` blocks undefended representations identically

`strictMode = manifest` behaves the same as `representation` at the per-representation level for defense-in-depth (the manifest-level check is in `tryProcessExtendedManifest`, see SRC-2). All request generation functions return `null` for unknown labels, and the defense works normally for known labels.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, getInitRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, getNextSegmentRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, getSegmentRequestForTime returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, isLastSegmentRequested returns false without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, getNextSegmentRequestIdempotent returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded and known label, defense still works normally |

### COV-6 - `strictMode = max` blocks undefended representations identically

`strictMode = max` behaves the same as `representation` and `manifest` at the per-representation level for defense-in-depth. The `'max'` level additionally refuses unshaped tracks and byte-range discovery (POL-1, POL-2) and warns about side channels (POL-3).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with no extended manifest loaded, falls back to parent (hasContent() = false) |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded but unknown label, getInitRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded but unknown label, getNextSegmentRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded but unknown label, isLastSegmentRequested returns false without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded and known label, defense still works normally |

### COV-7 - Audio, fragmented text, and muxed streams are defended as video is

Video is the media type every other requirement is written and tested against, so it has no tests of its own here. Defended audio streams and fragmented text streams (init and data cycles both) behave identically to video across all request generation functions, and fall back to dash.js when no extended manifest is loaded. Muxed representations, audio and video in the same segments, would be defended by their single representation ID, which the tests below pin; dash.js itself refuses a multiplexed adaptation set before any request (`Stream._isMediaSupported`, `MANIFEST_ERROR_ID_MULTIPLEXED_CODE`), so none is ever played. Text that is not fragmented has init cycles alone (REQ-3), a self-initialized stream has data cycles alone (REQ-4), and a sidecar text track bypasses `DashHandler` altogether (POL-1).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Audio streams | defended audio stream: getNextSegmentRequest() returns cycle request without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | Audio streams | defended audio stream: isLastSegmentRequested() returns false while cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | Audio streams | defended audio stream: isLastSegmentRequested() returns true after all cycles consumed |
| `dodge.DodgeDashHandlerOverride.js` | Audio streams | defended audio stream: getInitRequest() returns cycle request without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | Audio streams | defended audio stream: getSegmentRequestForTime() returns cycle request without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | Audio streams | audio stream with no defended stream info (no extended manifest loaded): getNextSegmentRequest() delegates to parent |
| `dodge.DodgeDashHandlerOverride.js` | Audio streams | audio stream with no defended stream info (no extended manifest loaded): getInitRequest() delegates to parent |
| `dodge.DodgeDashHandlerOverride.js` | Fragmented text streams | defended fragmented text stream: getNextSegmentRequest() returns cycle request without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | Fragmented text streams | defended fragmented text stream: isLastSegmentRequested() returns false while cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | Fragmented text streams | defended fragmented text stream: isLastSegmentRequested() returns true after all cycles consumed |
| `dodge.DodgeDashHandlerOverride.js` | Fragmented text streams | defended fragmented text stream: getInitRequest() returns cycle request without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | Fragmented text streams | defended fragmented text stream: getSegmentRequestForTime() returns cycle request without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | Fragmented text streams | fragmented text stream with no defended stream info (no extended manifest): getNextSegmentRequest() delegates to parent |
| `dodge.DodgeDashHandlerOverride.js` | Fragmented text streams | fragmented text stream with no defended stream info (no extended manifest): getInitRequest() delegates to parent |
| `dodge.DodgeDashHandlerOverride.js` | Muxed audio/video streams | defended muxed stream: getNextSegmentRequest() returns cycle request without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | Muxed audio/video streams | defended muxed stream: getInitRequest() returns cycle request without calling parent |

### COV-8 - `isDodgeActive` and `isDodgeTrailing` report defense status

`isDodgeActive()` returns `true` when at least one active stream processor's DashHandler reports `getIsDefended() === true`. `isDodgeTrailing()` returns `true` when at least one is in the trailing phase: its DashHandler reports `getIsTrailing() === true`, or its buffer controller is still holding the phase open until the final padding response arrives (END-10, END-8); it is `false` once the active stream has finished buffering. Both return `false` when `streamController` is null or has no active processors, and when no processor is defended or trailing.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeActive returns false when no stream processors are active |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing returns false when no stream processors are active |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeActive returns false when no SP is defended |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeActive returns true when any SP is defended |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing returns false when no SP is trailing |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing returns true when any SP is trailing |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeActive returns false when streamController is null |

---

## Requests from cycles

### REQ-1 - Init cycles are downloaded in sequence with correct flags

Each call to `getInitRequest()` advances `lastInitIndex` and sets `full = false, buffer = false` until the last init cycle, which sets `full = true, buffer = true`. Returns `null` without calling the parent for data-only (self-initialized) streams. This applies to the case where only one init segment is downloaded.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getInitRequest() does not call parent, returns a request object |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getInitRequest() sets full = false and buffer = false when more init cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getInitRequest() sets full = true and buffer = true on the last init cycle |
| `dodge.DodgeDashHandlerOverride.js` | Init-only streams (non-fragmented text) | getInitRequest() advances through init cycles normally |
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | getInitRequest() returns null without calling parent |

### REQ-2 - Data cycles are downloaded in sequence with correct flags

Each call to `getNextSegmentRequest()` advances `lastCycleIndex` and reflects the cycle's `buffer`, `padding`, and `trail` fields on the returned request. When `buffer` is a boolean, `request.buffer` is coerced to boolean. When `buffer` is an array of segment indices (selective buffer), `request.buffer` preserves the array value. `getSegmentRequestForTime()` also returns cycle requests for the matching segment.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getNextSegmentRequest() does not call parent, returns a request for cycle 0 segment |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getNextSegmentRequest() at a cycle without buffer, sets buffer = false on the request |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getNextSegmentRequest() at a cycle with buffer flag, sets buffer = true on the request |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getNextSegmentRequest() at a cycle with padding flag, sets padding = true on the request |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getNextSegmentRequest() at a trailing padding cycle sets trail = true |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getSegmentRequestForTime() in non-trailing state returns cycle request |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getSegmentRequestForTime() returns null when no segment exists for the requested time |
| `dodge.DodgeDashHandlerOverride.js` | Selective buffer (array buffer on data cycles) | getNextSegmentRequest() at a cycle with buffer = [0], sets buffer = [0] on the request |
| `dodge.DodgeDashHandlerOverride.js` | Selective buffer (array buffer on data cycles) | getNextSegmentRequest() at a cycle with buffer = [], sets buffer = [] on the request |

### REQ-3 - Init-only (non-fragmented text) streams

Streams with no data array: `getNextSegmentRequest()` returns `null` without calling the parent and sets `mediaHasFinished = true`; `isLastSegmentRequested()` reflects that.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Init-only streams (non-fragmented text) | getNextSegmentRequest() returns null without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | Init-only streams (non-fragmented text) | isLastSegmentRequested() returns false before getNextSegmentRequest() is called |
| `dodge.DodgeDashHandlerOverride.js` | Init-only streams (non-fragmented text) | isLastSegmentRequested() returns true after getNextSegmentRequest() sets mediaHasFinished |

### REQ-4 - Data-only (self-initialized) streams

Streams with no init array: `getRemainingInitCycles()` returns 0 so the scheduler skips init; `getNextSegmentRequest()` and `isLastSegmentRequested()` behave normally.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | getRemainingInitCycles() returns 0 |
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | getNextSegmentRequest() returns a request object normally |
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | isLastSegmentRequested() returns false while cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | isLastSegmentRequested() returns true after all cycles consumed |

### REQ-5 - `_generateInitRequest` constructs init requests correctly

The internal `_generateInitRequest` function builds a `FragmentRequest` for init segments. `DashManifestModel` substitutes `$Bandwidth$` and `$RepresentationID$` into `representation.initialization` at parse time, so in practice this pass only resolves the `$$` escape, but it runs the same `processUriTemplate` call vanilla `DashHandler` makes rather than assuming that (see REQ-9). For SegmentBase representations (`representation.initialization = null`), there is no init URL to expand at all. Range overrides set `request.range` and `request.partial = true`; without a range override, `representation.range` is used with `partial = false`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | SegmentTemplate init: request has correct type, mediaType, and representation |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | init cycle with range override: sets request.range and partial = true |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | init cycle without range: uses representation.range and partial = false |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | SegmentBase init (initialization = null): still returns a valid request |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | init cycle with padding flag: sets request.padding = true |

### REQ-6 - `_getRequestForSegment` constructs data requests correctly

The internal `_getRequestForSegment` function builds a `FragmentRequest` for media segments. Returns `null` for null segments. Token expansion is covered by REQ-9. For SegmentBase (`segment.media = null`), `segment.media` is null so expansion is a no-op. When `homeRepresentation` is provided, sets `homeRepresentationId` on the request.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | data request has correct type and mediaType |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | null segment returns null |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | SegmentBase data request (segment.media = null): still returns valid request |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | homeRepresentation provided: sets homeRepresentationId on request |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | no homeRepresentation: homeRepresentationId not set |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | data request with range override: sets range and partial = true |

### REQ-7 - SegmentBase (byte range) content

SegmentBase representations (used by WebM and single-file MP4 content) store all segments in a single monolithic file, differentiated by byte range. Unlike SegmentTemplate, `segment.media` is `null`, and the URL is resolved entirely from BaseURL. The override explicitly handles this: when `segment.media` is null, template expansion is skipped and the URL resolves to the base URL, carrying the cache-busting query parameter like any other request. Byte ranges from `cycle.range` override `segment.mediaRange` (partial request) or fall back to the full segment range. Init segments similarly resolve from BaseURL when `representation.initialization` is null, using `representation.range` as the byte range.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | SegmentBase (byte-range) content | getInitRequest() resolves URL from BaseURL when initialization is null |
| `dodge.DodgeDashHandlerOverride.js` | SegmentBase (byte-range) content | getInitRequest() full init cycle uses representation.range when no explicit range |
| `dodge.DodgeDashHandlerOverride.js` | SegmentBase (byte-range) content | getNextSegmentRequest() produces correct URL and byte range for SegmentBase |
| `dodge.DodgeDashHandlerOverride.js` | SegmentBase (byte-range) content | getNextSegmentRequest() with cycle.range overrides segment.mediaRange |
| `dodge.DodgeDashHandlerOverride.js` | SegmentBase (byte-range) content | getNextSegmentRequest() URL has padding query parameter |
| `dodge.DodgeDashHandlerOverride.js` | SegmentBase (byte-range) content | getSegmentRequestForTime() works with SegmentBase segments |
| `dodge.DodgeDashHandlerOverride.js` | SegmentBase (byte-range) content | getNextSegmentRequest() sets full/buffer/trail flags correctly for SegmentBase |
| `dodge.DodgeDashHandlerOverride.js` | SegmentBase (byte-range) content | fallback to parent when no defense is active on SegmentBase representation |

### REQ-8 - SegmentTimeline content is addressed by index

`SegmentsController.getSegmentByIndex()` routes SegmentTimeline to a getter that takes no index: `TimelineSegmentsGetter.getSegmentByIndex()` reads the fourth argument (`lastSegment`) and returns the segment after it, falling back to the segment at time 0 when there is none. An index-based call therefore resolves to segment 0 for every cycle. Cycles address arbitrary indices and padding cycles repeat them, so a forward cursor is not a substitute, and `<S>` entries carry per-entry `@d`, so no arithmetic converts an index to a time.

`_getSegmentByIndex()` passes through to `segmentsController.getSegmentByIndex()` unchanged for every other addressing mode. For SegmentTimeline, it steps the getter's own cursor until the requested index is reached, returning `null` when the walk runs past the end of the timeline, and memoizes what the getter returns in a `WeakMap` keyed on the representation object (not its ID, which a multi-period MPD can reuse across periods with different timelines). Extended manifests reject dynamic MPDs, so a resolved timeline never changes underneath the cache.

The getter writes `representation.segmentDuration` on every match, so a cache hit restores it from the resolved segment. `DodgeBufferControllerOverride` does mock buffer arithmetic with that value and the trailing seek guard compares against it, and timeline segment durations are not uniform.

These tests drive a real `SegmentsController` and a real `TimelineSegmentsGetter` over a non-uniform `<S>` list.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | a cycle that jumps forward resolves to that segment index |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | a cycle that jumps backward resolves to the earlier segment index |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | a padding cycle repeating an earlier index resolves to that segment |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | representation.segmentDuration tracks the resolved segment, including on repeat lookups |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | representation.segmentDuration tracks the resolved segment when a cycle repeats the last index |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index past the end of the timeline stalls without advancing |

### REQ-9 - Media URL tokens are expanded by the upstream template processor

Both request paths call `processUriTemplate` from `src/dash/utils/SegmentsUtils.js`, the same function vanilla `DashHandler` uses, which since dash.js 5.2.0 delegates to `@svta/cml-dash`.

The second pass is load-bearing. `ListSegmentsGetter` overwrites `segment.media` with the raw `SegmentURL@media` after `getIndexBasedSegment()` has run, and never passes `mediaUrl`, so a SegmentList segment reaches the handler with its tokens unexpanded. For time-based getters, the template is already resolved and this pass is a no-op, which is also why vanilla makes the same call twice.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | SegmentList media carrying $RepresentationID$ is expanded |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | $Bandwidth$ is expanded from the representation |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | $SubNumber$ is expanded from segment.replacementSubNumber |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | $$ is a literal dollar, not the start of a token |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | a format tag zero-pads the substituted value |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | a token with no corresponding value is left intact |

### REQ-10 - Index lookups never request partial segments

`SegmentsController.getSegmentByIndex()` forwards its `subNumberOfPartialSegmentToRequest` argument only on the SegmentTemplate branch. Vanilla `DashHandler` passes `NaN` there to mean "not a partial segment request", and `TemplateSegmentsGetter` turns that into subNumber 0.

Dodge addresses segments by index for every cycle and never requests DASH partial segments, so it passes `NaN` for the same reason. Passing `-1` instead is not equivalent: the getter keeps any value below `SegmentTemplate@k` as given, so `-1` selects partial segment −1, which places the segment one partial duration before the period start and substitutes a literal `-1` into `$SubNumber$`. This needs only `@k` on a representation, not a dynamic MPD, so the extended manifest's rejection of dynamic MPDs does not prevent it.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | SegmentTemplate with @k (partial segments) | @k present: $SubNumber$ resolves to the first partial segment |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTemplate with @k (partial segments) | @k present: the request starts at the segment start, not before it |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTemplate with @k (partial segments) | @k = 1: still resolves to partial segment 0 |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTemplate with @k (partial segments) | @k absent: the full-segment path is used and start time is unchanged |

### REQ-11 - Per-cycle quality override on data cycles

When a data cycle carries an optional `quality` field, `DodgeDashHandlerOverride._resolveCycleRepresentation(currentRep, cycle)` resolves an alternate sibling representation via `adapter.getVoRepresentations(currentRep.mediaInfo)` - by ID for strings, or by array index for numbers. Both `getNextSegmentRequest` and `getSegmentRequestForTime` then re-query `segmentsController.getSegmentByIndex(effectiveRep, ...)` so that URL template expansion (`$Bandwidth$`, `$RepresentationID$`) and the request's `representation` / `bandwidth` fields reflect the alternate quality. This lets a defense conceal a large segment's size by fetching it at a lower quality. The `lastSegment` cache reuse guard requires both the absence of `cycle.quality` and `lastSegment.representation.id === representation.id`, so a stale segment from a previous override cannot poison a subsequent non-override cycle at the same segment index.

On any resolution failure - no sibling representations available, string ID not found, integer index out of range, or the alternate representation has no segment for `cycle.index` - the override logs at error level and **stalls** by returning `null` from `getNextSegmentRequest` / `getSegmentRequestForTime`. `lastCycleIndex` and `lastSegment` are not advanced, mirroring the "no segment found" behavior for non-override cycles (STALL-1). The override MUST NOT fall back to the current representation, which would silently corrupt the defense (wrong wire size, wrong range semantics, wrong URL template expansion). This stall behavior is independent of `dodge.strictMode` - a failed quality override is always a defense design bug and always fatal.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | cycle without quality uses the current representation |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | cycle with string quality resolves to the matching sibling representation |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | cycle with integer quality resolves to the representation at that index |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | cycle with out-of-range integer quality stalls (returns null, does not fall back) |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | cycle with unknown string quality stalls (returns null, does not fall back) |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | cycle with quality override whose alt rep has no segment for the index stalls |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | failed quality override does not advance lastCycleIndex |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | quality override does not poison lastSegment cache for a subsequent same-index cycle |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getSegmentRequestForTime with unresolvable quality override stalls (returns null) |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getSegmentRequestForTime honors quality override via re-lookup |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | cycle quality override with no siblings available stalls (returns null) |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | cycle with quality: null uses the current representation (no override) |

### REQ-12 - A quality override request is tagged with its home representation

`DodgeDashHandlerOverride` sets `request.homeRepresentationId` to the current (home) representation's ID when a data cycle's `quality` field resolves to a different representation. This tag propagates through `DodgeHandler._createDataChunk` to the `DataChunk`, enabling `DodgeBufferControllerOverride` to detect quality override segments. Cycles without a quality override do not set this field.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getNextSegmentRequest sets homeRepresentationId when quality override resolves to a different representation |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getNextSegmentRequest does not set homeRepresentationId when no quality override |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getNextSegmentRequest does not set homeRepresentationId when quality matches home rep |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getSegmentRequestForTime sets homeRepresentationId when quality override is active |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getSegmentRequestForTime does not set homeRepresentationId when no quality override |

### REQ-13 - `getLastSegment()` returns the override's segment during defended playback

The parent DashHandler's `lastSegment` is never updated during defended playback (the override's `getNextSegmentRequest` updates only the override's closure variable). Without this override, callers like `AbrController` and `StreamProcessor._handleDifferentSwitchTypes` receive `null`. The override's `getLastSegment()` returns the most recent non-padding segment from the cycle sequence.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | getLastSegment during defended playback | before any cycles consumed, returns null |
| `dodge.DodgeDashHandlerOverride.js` | getLastSegment during defended playback | after non-padding cycle, returns that cycle's segment |
| `dodge.DodgeDashHandlerOverride.js` | getLastSegment during defended playback | after padding cycle, returns the last non-padding segment |

### REQ-14 - `getNextSegmentRequestIdempotent` suppresses CMCD `nor`/`nrr` during defended playback

`DodgeDashHandlerOverride` overrides `getNextSegmentRequestIdempotent` to return `null` during defended playback. This function is called by `StreamProcessor.probeNextRequest()` -> `CmcdModel._probeNextRequest()` to populate the CMCD `nor` (Next Object Request) and `nrr` (Next Range Request) fields. Advertising the next cycle's URL or byte range is not desirable during defended playback. Returning `null` causes `CmcdModel` to omit both fields. Falls back to the parent when no extended manifest is active.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | getNextSegmentRequestIdempotent during defended playback | with no defended stream, delegates to parent |
| `dodge.DodgeDashHandlerOverride.js` | getNextSegmentRequestIdempotent during defended playback | with defended stream, returns null to suppress CMCD nor/nrr leak |
| `dodge.DodgeDashHandlerOverride.js` | getNextSegmentRequestIdempotent during defended playback | with defended stream, returns null consistently across multiple calls |
| `dodge.DodgeDashHandlerOverride.js` | getNextSegmentRequestIdempotent during defended playback | transitions from defended to undefended after reset restore parent delegation |

---

## Request URLs and wire size

### WIRE-1 - Every request URL carries a cache-busting query value

`_setRequestUrlWithCacheBuster()` resolves the request URL against the BaseURL the way vanilla `DashHandler._setRequestUrl()` does, then sets `queryParams[dodge.queryParam]` (default `padding`) to a short random string. `HTTPLoader` merges `queryParams` into the URL, and `applyRequestPadding()` later extends that same parameter to normalize wire size (WIRE-2).

The value is attached for **every** URL shape, including an absolute `SegmentTemplate@media` or `SegmentURL@media` and the single-file case where the resolved media URL is the BaseURL itself. Dodge re-requests the same segment across cycles, so without a value that differs per request, the browser cache can satisfy a padding cycle and it never reaches the wire.

Each request owns its `queryParams` object: the BaseURL's is cloned, never aliased, because `HTTPLoader`'s retry path appends `request.queryParams` to `request.url` and a shared object would produce duplicate parameters on the wire.

No URL length equalization is performed. Wire size is normalized in full by WIRE-2, which also covers the `Range` header and CMCD.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Request URL query parameter | relative template URL, queryParams.padding is set on the request |
| `dodge.DodgeDashHandlerOverride.js` | Request URL query parameter | absolute media URL: request carries the cache-busting query parameter |
| `dodge.DodgeDashHandlerOverride.js` | Request URL query parameter | media URL identical to the BaseURL: request carries the cache-busting query parameter |
| `dodge.DodgeDashHandlerOverride.js` | Request URL query parameter | request.queryParams is not the BaseURL.queryParams object (cloned, not aliased) |
| `dodge.DodgeDashHandlerOverride.js` | Request URL query parameter | baseURL.queryParams is not mutated by request generation |
| `dodge.DodgeDashHandlerOverride.js` | Request URL query parameter | request.queryParams.padding is stable across subsequent generated requests against the same BaseURL |

### WIRE-2 - Request padding normalizes HTTP wire size to `[paddingLengthBase, paddingLengthBase + paddingLengthRandom]`

`applyRequestPadding()` measures the URL + headers wire size and extends a query parameter (configurable via `dodge.queryParam`, default `'padding'`) so that the total equals `paddingLengthBase + Math.round(Math.random() * paddingLengthRandom)`. Disabled when `paddingLengthBase <= 0`. When the padding query parameter doesn't already exist in the URL, it is added and the overhead of `?key=` / `&key=` is accounted for. URLs are resolved before they are measured, and one that cannot be resolved at all is reported at error level (WIRE-4). Both length settings are read through `resolveNumericSetting()` (CFG-5), so an unusable value - negative, NaN, or a quoted number - resolves to 0 and is logged once per module load (misconfiguration is visible but not fatal). An unusable `paddingLengthBase` therefore disables padding through the same `<= 0` branch as an explicit 0,.

The tests compute the expected size from a written-out HTTP/1.1 request (request line, `Host`, the headers, the blank line), not from the measure the implementation uses.

The target is drawn from `[paddingLengthBase, paddingLengthBase + paddingLengthRandom]`, so only a request no longer than `paddingLengthBase`, its padding parameter included, reaches every draw; a longer one goes out at its own length on some draws or on all, and that length is the member's own URL and `Range` header. `applyRequestPadding()` reports whether the request reaches every draw (a URL it cannot resolve does not), and the loader overrides ask `DodgeHandler.refuseUnpaddedRequest()` about one that does not. Under `'max'` it is not sent: a media or init request stalls its stream, as a failed download does (STALL-3), and a manifest request refuses the source. Below `'max'` it goes out with a warning, as before.

| File | Suite | Test |
|---|---|---|
| `dodge.RequestPadding.js` | applyRequestPadding | paddingLengthBase = 0: URL is not modified |
| `dodge.RequestPadding.js` | applyRequestPadding | non-numeric paddingLengthBase: URL is not modified |
| `dodge.RequestPadding.js` | applyRequestPadding | NaN paddingLengthBase: URL is not modified |
| `dodge.RequestPadding.js` | applyRequestPadding | numeric string paddingLengthBase: URL is not modified |
| `dodge.RequestPadding.js` | applyRequestPadding | paddingLengthBase < 0: URL is not modified |
| `dodge.RequestPadding.js` | applyRequestPadding | request with pad > 0: URL is extended by exactly pad bytes |
| `dodge.RequestPadding.js` | applyRequestPadding | after padding, wire size equals paddingLengthBase (paddingLengthRandom = 0) |
| `dodge.RequestPadding.js` | applyRequestPadding | headers contribute to the measured size |
| `dodge.RequestPadding.js` | applyRequestPadding | existing padding value is preserved as prefix of the extended value |
| `dodge.RequestPadding.js` | applyRequestPadding | with paddingLengthRandom > 0, wire size is in [paddingLengthBase, paddingLengthBase + paddingLengthRandom] |
| `dodge.RequestPadding.js` | applyRequestPadding | with paddingLengthRandom < 0, clamps to 0 |
| `dodge.RequestPadding.js` | applyRequestPadding | with a non-numeric paddingLengthRandom, wire size is deterministically paddingLengthBase |
| `dodge.RequestPadding.js` | applyRequestPadding | with paddingLengthRandom = 0, wire size is deterministically paddingLengthBase |
| `dodge.RequestPadding.js` | applyRequestPadding | pad = 0 (already at paddingLengthBase): URL is not modified |
| `dodge.RequestPadding.js` | applyRequestPadding | request already exceeds paddingLengthBase: warns and does not modify URL |
| `dodge.RequestPadding.js` | applyRequestPadding | custom queryParam name: padding applied to the correct parameter |
| `dodge.RequestPadding.js` | applyRequestPadding | an unusable paddingLengthBase is warned about once per page, not once per request |
| `dodge.RequestPadding.js` | applyRequestPadding | requests of different lengths padded to one target are the same size on the wire |
| `dodge.RequestPadding.js` | applyRequestPadding | an unusable paddingLengthRandom is warned about once per page, not once per request |
| `dodge.RequestPadding.js` | whether every draw is reached | a request well under paddingLengthBase: yes |
| `dodge.RequestPadding.js` | whether every draw is reached | a request between paddingLengthBase and the largest draw: no, though this draw pads it |
| `dodge.RequestPadding.js` | whether every draw is reached | a request longer than every draw: no |
| `dodge.RequestPadding.js` | whether every draw is reached | padding turned off: nothing to refuse here (WIRE-8 decides) |
| `dodge.RequestPadding.js` | a request the XHR loader cannot pad to every draw | is not sent when the handler refuses it |
| `dodge.RequestPadding.js` | a request the XHR loader cannot pad to every draw | is sent when the handler lets it through |
| `dodge.RequestPadding.js` | a request the Fetch loader cannot pad to every draw | is not sent when the handler refuses it |
| `dodge.RequestPadding.js` | a request the Fetch loader cannot pad to every draw | is sent when the handler lets it through |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest | under max, a media request is refused and its stream stalled |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest | under max, a manifest request is refused and the source with it |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest | under representation, the request goes out |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest | under manifest, the request goes out |

### WIRE-3 - Both loaders pad a request before dispatching it

`DodgeXHRLoaderOverride.load()` and `DodgeFetchLoaderOverride.load()` pad the request, when the `DodgeHandler` selects it (WIRE-7), and then hand it to dash.js's loader with the arguments they were given. They run after `HTTPLoader` has merged the query parameters and CMCD, set the `Range` header, and applied any request interceptor the application registered, so what they measure is what goes out. The request's headers are kept as they were. dash.js picks the fetch loader only for media segments the MPD marks as low latency (`availabilityTimeComplete` false) and the XHR loader for everything else, so both are covered.

| File | Suite | Test |
|---|---|---|
| `dodge.RequestPadding.js` | DodgeFetchLoaderOverride | delegates to parent.load() |
| `dodge.RequestPadding.js` | DodgeFetchLoaderOverride | extends URL before calling parent.load() when paddingLengthBase is set |
| `dodge.RequestPadding.js` | DodgeFetchLoaderOverride | preserves original request headers after padding |
| `dodge.RequestPadding.js` | DodgeFetchLoaderOverride | passes through config argument to parent.load() |
| `dodge.RequestPadding.js` | DodgeXHRLoaderOverride | delegates to parent.load() |
| `dodge.RequestPadding.js` | DodgeXHRLoaderOverride | extends URL before calling parent.load() when paddingLengthBase is set |
| `dodge.RequestPadding.js` | DodgeXHRLoaderOverride | preserves original request headers after padding |
| `dodge.RequestPadding.js` | DodgeXHRLoaderOverride | passes through config argument to parent.load() |

### WIRE-4 - A relative request URL is resolved before it is measured and padded

A page may hand `attachSource` a relative manifest URL, and that request reaches the loader written the way the page wrote it. `applyRequestPadding` resolves every URL against `window.location.href` before measuring it, and puts the resolved URL back on the request.

A URL that cannot be resolved even against the document is reported at error level and names the request. An unpadded request is a defense failure.

| File | Suite | Test |
|---|---|---|
| `dodge.RequestPadding.js` | applyRequestPadding | relative URL: padded to the target size |
| `dodge.RequestPadding.js` | applyRequestPadding | a relative URL and its absolute equivalent reach the same wire size |
| `dodge.RequestPadding.js` | applyRequestPadding | a URL that cannot be parsed at all is reported as an error naming it |
| `dodge.RequestPadding.js` | applyRequestPadding | a path with no scheme is resolved and padded, not treated as invalid |

### WIRE-5 - A retried request is measured after its duplicate query parameters are collapsed

`HTTPLoader._updateRequestUrlAndHeaders()` guards `_addExtUrlQueryParameters()` with `request.retryAttempts === 0` but does not guard `_addPathwayCloningParameters()`, which appends `request.queryParams` to `request.url` in place. Dodge attaches its cache-busting value through exactly that field (WIRE-1), so a retried request arrives at the loader carrying one copy of the parameter per attempt: four copies at the default of three retries.

`applyRequestPadding()` collapses them with `searchParams.set()` before it measures, so the measured size is the size of one copy and the padded result is identical to the first attempt's. The final `searchParams.set()` that appends the zeros is what adds the parameter when it is absent,
so a request that never carried one is unaffected by the collapse.

| File | Suite | Test |
|---|---|---|
| `dodge.RequestPadding.js` | applyRequestPadding | duplicate copies of the query parameter left by a retry are collapsed to one |
| `dodge.RequestPadding.js` | applyRequestPadding | a retried request is padded to the same wire size as its first attempt |
| `dodge.RequestPadding.js` | applyRequestPadding | duplicates do not push a request under paddingLengthBase past the oversize branch |
| `dodge.RequestPadding.js` | applyRequestPadding | the cache-busting value survives the collapse as the prefix |

### WIRE-6 - A `blob:` or `data:` source is never padded

An application that builds the extended manifest in the page hands it to `initialize()` as an object URL. That request is a local read: there is no HTTP wire size to normalize, so padding it adds nothing to the defense. It also cannot be padded. Browsers resolve a `blob:` URL by exact lookup and refuse one that carries a query string, so extending the `padding` parameter turns the manifest load into a network error (dash.js error 25, `MANIFEST_LOADER_LOADING_FAILURE`) and playback never starts. A `data:` URL is treated the same way: its query would be parsed as part of the payload.

`applyRequestPadding()` returns before measuring when the resolved URL's scheme is `blob:` or `data:`, without warning: this is the expected shape of an in-page manifest, not a misconfiguration. Requests over a network scheme are padded as WIRE-2, WIRE-4 and WIRE-7 describe.

| File | Suite | Test |
|---|---|---|
| `dodge.RequestPadding.js` | applyRequestPadding | a blob: URL is not padded: it never reaches the wire and cannot carry a query string |
| `dodge.RequestPadding.js` | applyRequestPadding | a data: URL is not padded |

### WIRE-7 - Only a defended source's requests are padded

A request is padded only when `DodgeHandler.shouldPadRequest()` selects it: every request while the source is an extended manifest, from the moment `tryProcessExtendedManifest()` accepts it until the source is torn down (`STREAM_TEARDOWN_COMPLETE`) or the player is reset, so a defended source's requests, an index segment's and any side channel's among them, are padded; and a manifest request when `strictMode` is `'manifest'` or `'max'`, which play nothing but extended manifests, so the request that fetches one is padded before it arrives. Under `'representation'` (the default) or `false` the manifest request goes out unpadded, since nothing marks it as the start of a defended source until its response is parsed; an application that builds the extended manifest in the page hands it over as a `blob:` URL, which is never padded (WIRE-6).

A plain source's requests are left as they are. The padding is a `padding` query parameter of random length, so a padded URL is new to any cache keyed on the whole URL, and a CDN in front of plain playback would miss on every segment.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | shouldPadRequest | a plain source: neither the manifest nor a segment is padded |
| `dodge.DodgeHandler.js` | shouldPadRequest | while an extended manifest is in force: every request is padded |
| `dodge.DodgeHandler.js` | shouldPadRequest | once the source is torn down: nothing is padded |
| `dodge.DodgeHandler.js` | shouldPadRequest | strictMode manifest or max: the manifest request is padded before it arrives, a segment is not |
| `dodge.DodgeHandler.js` | shouldPadRequest | strictMode representation or off: the manifest request is not padded |
| `dodge.RequestPadding.js` | Loader overrides pad only the requests the DodgeHandler selects | DodgeXHRLoaderOverride leaves a request the DodgeHandler does not select as it is (a plain source) |
| `dodge.RequestPadding.js` | Loader overrides pad only the requests the DodgeHandler selects | DodgeXHRLoaderOverride asks about the request HTTPLoader passed on |
| `dodge.RequestPadding.js` | Loader overrides pad only the requests the DodgeHandler selects | DodgeXHRLoaderOverride with no DodgeHandler leaves the request as it is |
| `dodge.RequestPadding.js` | Loader overrides pad only the requests the DodgeHandler selects | DodgeFetchLoaderOverride leaves a request the DodgeHandler does not select as it is (a plain source) |
| `dodge.RequestPadding.js` | Loader overrides pad only the requests the DodgeHandler selects | DodgeFetchLoaderOverride asks about the request HTTPLoader passed on |
| `dodge.RequestPadding.js` | Loader overrides pad only the requests the DodgeHandler selects | DodgeFetchLoaderOverride with no DodgeHandler leaves the request as it is |

### WIRE-8 - An unset `dodge.paddingLengthBase` is reported

Wire size normalization is the only request-side defense Dodge performs, so `paddingLengthBase <= 0` leaves URL, `Range` header, and CMCD lengths varying with the content being requested. `tryProcessExtendedManifest()` reports it alongside the side-channel scans: a warning under `'representation'` and `'manifest'`, rejection under `'max'`, and silence when `strictMode` is `false`. The default is 1024, so this fires only on a deliberate override.

The gate reads the setting through `resolveNumericSetting()` (CFG-5) rather than comparing the raw value. Every value that disables padding has to trip it, and a raw `<= 0` comparison catches only the literal 0 and negatives: `'abc' <= 0` and `NaN <= 0` are both false, so an unusable value would pass the one check that exists to catch "padding is off" and be accepted even under `'max'`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | paddingLengthBase 0 under representation: warns and still accepts |
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | paddingLengthBase 0 under manifest: warns and still accepts |
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | paddingLengthBase 0 under max: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | negative paddingLengthBase is treated as disabled: warns |
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | non-numeric paddingLengthBase under max: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | NaN paddingLengthBase under max: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | numeric string paddingLengthBase under max: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | non-numeric paddingLengthBase under representation: warns and still accepts |
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | paddingLengthBase set under max: accepted without warning |
| `dodge.DodgeHandler.js` | paddingLengthBase warning in tryProcessExtendedManifest | strictMode off: no warning even with paddingLengthBase 0 |

---

## From responses to buffered segments

### REL-1 - `_onFragmentLoadingCompleted` routes events based on cycle type

The handler intercepts all `FRAGMENT_LOADING_COMPLETED` events. Vanilla requests (both successful and errored) pass through unchanged (sender stays non-null). Errored Dodge requests are intercepted (sender set to null) to prevent `StreamProcessor._handleFragmentLoadingError` from generating a corrupted retry that would advance or reset `lastCycleIndex`/`lastInitIndex`; playback stalls to preserve the defense (STALL-3). For successful Dodge cycles: full segments with `buffer` fire `MEDIA_FRAGMENT_LOADED`; full segments without `buffer` fire `MEDIA_FRAGMENT_PARTIAL` and queue `MEDIA_FRAGMENT_LOADED`; partial segments fire `MEDIA_FRAGMENT_PARTIAL` and queue data locally; padding cycles fire `PADDING_LOADED`. When a buffer cycle has pending full segments, they are flushed as secondary events before the primary event fires.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | vanilla request: sender stays non-null, no Dodge events fired |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | errored Dodge request: sender set to null to prevent corrupted retry, no Dodge events fired |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | errored vanilla request: sender stays non-null |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | full segment with buffer flag: MEDIA_FRAGMENT_LOADED fires |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | full segment without buffer flag: MEDIA_FRAGMENT_PARTIAL fires, MEDIA_FRAGMENT_LOADED queued |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | partial segment: MEDIA_FRAGMENT_PARTIAL fires, segment data queued |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | padding cycle: PADDING_LOADED fires |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | buffer with two full segments: flushes pending as secondary, then fires primary |

### REL-2 - `_concatPartialSegments` assembles byte ranges correctly

The internal `_concatPartialSegments` function combines accumulated partial responses into a single buffer. It matches pieces by `index` (with `NaN` for init segments), `mediaType`, and `representation.id`.

It assembles through a `Uint8Array` view but returns that view's `ArrayBuffer`, because `chunk.bytes` has to hold the same type the vanilla path puts there: `FragmentController.createDataChunk()` is handed the loader's response, which is an `ArrayBuffer`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | single piece without range info: assembles using 0 to byteLength - 1 |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | assembled bytes are an ArrayBuffer, the type the vanilla path produces |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | assembled bytes can back a DataView, which is what the text path builds |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | multiple pieces with contiguous ranges: merged correctly |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | multiple pieces with non-contiguous ranges: gap filled with zeros |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | pieces placed by range offset regardless of insertion order |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | NaN index matching for init segments |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | unmatched pieces are not consumed: different mediaType is not assembled |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | originalRange is used when available, range overrides it |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | matched pieces are removed from partialSegments array |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | a padding cycle carrying full assembles the earlier real pieces and not its own bytes |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted | a padding cycle response is not accumulated as a partial |

### REL-3 - `_createDataChunk` populates DataChunk correctly

The internal `_createDataChunk` function constructs a `DataChunk` from the assembled bytes and request metadata. All fields are copied directly from the request; `end` is computed as `start + duration`. `homeRepresentationId` defaults to `null` when undefined on the request.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | _createDataChunk via _onFragmentLoadingCompleted | populates chunk fields from request properties |
| `dodge.DodgeHandler.js` | _createDataChunk via _onFragmentLoadingCompleted | homeRepresentationId defaults to null when not set on request |
| `dodge.DodgeHandler.js` | _createDataChunk via _onFragmentLoadingCompleted | homeRepresentationId is set when present on request |
| `dodge.DodgeHandler.js` | _createDataChunk via _onFragmentLoadingCompleted | endFragment is true for full buffered segments |

### REL-4 - Selective buffer: an array buffer directive flushes only the matching pending segments

When `buffer` on a data cycle is an array of segment indices, only pending media events whose segment index is in the array are flushed as secondary events. Non-matching pending media events remain queued. The current segment itself is only buffered (fires `MEDIA_FRAGMENT_LOADED`) if its index is in the array; otherwise, it is queued and fires `MEDIA_FRAGMENT_PARTIAL`. Pending init events are never flushed by selective buffer arrays (no index to match). An empty array behaves as `buffer: false` (no flush, full segment queued). Boolean `buffer: true` flushes all pending segments.

On padding events, two separate fields are set: `bufferFlag` reflects `enableQualityCheck` (true whenever the buffer directive is active, SW-2), while `buffer` is `request.buffer === true && !hasDataSecondary` (only true for boolean `true` with no secondary events flushed - used for the mock buffer increment, END-7). With a selective buffer (a non-empty array), `bufferFlag` is `true` whether or not a data secondary is flushed. Pending media event flush uses `homeRepresentationId` (falling back to `representationId`) for matching, so quality override cycles with different representation IDs are correctly flushed together.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | selective buffer [0]: flushes only pending index 0, leaves index 1 queued; current segment (not in array) also queued |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | selective buffer [1]: flushes only pending index 1, leaves index 0 queued; current segment (not in array) also queued |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | selective buffer [0, 1]: flushes both pending segments; current segment index 2 (not in array) queued |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | selective buffer [0, 2]: current segment index 2 is in array, so it is buffered |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | selective buffer [99]: no pending segments match, current segment not in array, queued |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | selective buffer []: empty array behaves as buffer = false |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | selective buffer: padding event with nothing pending has bufferFlag true and buffer false (array buffer is not boolean true) |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | selective buffer: padding event has bufferFlag true when data secondary flushed, buffer false |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | selective buffer: pending init events are not flushed |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | boolean buffer true flushes all pending segments |

### REL-5 - Segments are released to the buffer in segment order, not download order

A defense may schedule cycles so that a segment downloads before one with a lower index. Download order is a defense mechanism; release order is not. At a flush, the pending events and the flushing cycle's own segment form one release set, which is sorted by segment index before any event is fired: init events carry index `NaN` and always lead, and media events follow in ascending index order. Sorting is stable, so entries that tie keep completion order.

Every event in the set carries the request that fetched its own segment, because `BufferController._onAppended` gates the mock buffer correction on `e.request` and every released segment enters the playback buffer (PACE-6). The request must be the segment's own: `SourceBufferSink` records it as `lastRequestAppended`, which is what a `SOURCE_BUFFER_ERROR` reports and what the append log names.

The `buffer` and `trail` flags on each of those requests are overwritten from the flushing request before the event fires. They describe the flush, not the fetch, with one exception: a media segment is never marked trailing, since it is content even when a trailing-position padding cycle releases it (END-7). The last event after sorting is fired unsuppressed and the rest suppressed.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | out-of-order download: releases in segment order, not completion order |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | out-of-order download: several pending segments are sorted by index |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | release order: every released event carries its own segment request |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | release: the buffer and trail flags of the flush are applied to every request |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | release: real segments released by a trailing-position padding flush are not trailing |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | release: a padding-driven flush still delivers a request per segment |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | release order: pending init segments still lead the media segments |

### REL-6 - A quality override segment is appended between init segment switches

When a media chunk carries a `homeRepresentationId` (set by `DodgeDashHandlerOverride` when a data cycle uses a `quality` override), `DodgeBufferControllerOverride._onMediaFragmentLoaded` sandwiches the media append between init segment switches: it appends the alternate representation's cached init segment, appends the media chunk, then appends the home representation's cached init segment. When `changeType()` is available (both `capabilities.supportsChangeType()` and `streaming.buffer.useChangeType` are true), each init append is preceded by a `changeType()` call to reset the MSE parser state. When `changeType()` is not available, the init-media-init sequence is still appended but without `changeType()` calls. If either init segment is missing from the cache, the override stalls (does not append) to preserve the defense. Non-override chunks are appended directly through the parent's `appendToBuffer`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | appends non-override chunks through the parent appendToBuffer |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | sandwiches quality override chunk with changeType() + init segments when both inits are cached |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | skips changeType calls when useChangeType is disabled in settings |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | skips changeType calls when capability is not supported |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | stalls when alternate init is not cached |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | stalls when home init is not cached |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | stalls when both inits are not cached |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | handles consecutive quality overrides correctly |

### REL-7 - Dodge keeps every init segment it is handed, cleared only by `reset`

`DodgeBufferControllerOverride` keeps every init segment it is handed in a `Map<representationId, chunk>`: an alternate representation's (`chunk.homeRepresentationId` set), which it caches and does not append, and the home representation's, which it caches and hands on to dash.js to append. The map is filled whatever `streaming.cacheInitSegments` says and is cleared only by `reset`. The sandwich (REL-6) reads both init segments from it, and the hole closer reads a representation's track timing from it (PLAY-2), each falling back to dash.js's `InitCache`, which holds anything only when `cacheInitSegments` is on. Quality overrides therefore do not need `cacheInitSegments`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | _onInitFragmentLoaded | delegates to parent for home init (no homeRepresentationId) |
| `dodge.DodgeBufferControllerOverride.js` | _onInitFragmentLoaded | alternate init is cached locally and does not delegate to parent |
| `dodge.DodgeBufferControllerOverride.js` | _onInitFragmentLoaded | home init is both cached locally and delegated to parent |
| `dodge.DodgeBufferControllerOverride.js` | _onInitFragmentLoaded | sandwich retrieves alternate init from the local cache (parent cache never consulted for alt) |
| `dodge.DodgeBufferControllerOverride.js` | _onInitFragmentLoaded | local cache does not depend on streaming.cacheInitSegments - sandwich succeeds regardless |
| `dodge.DodgeBufferControllerOverride.js` | _onInitFragmentLoaded | a quality override segment queued before a home representation switch is still appended |
| `dodge.DodgeBufferControllerOverride.js` | _onInitFragmentLoaded | a cached alternate init stays usable across repeated home representation switches |
| `dodge.DodgeBufferControllerOverride.js` | _onInitFragmentLoaded | reset clears the local cache |

### REL-8 - The sandwich re-records the home representation as soon as the alternate init is appended

The sandwich (REL-6) appends a sibling representation's init segment to the real SourceBuffer. `StreamProcessor._onBytesAppended` reacts to every init append by recording that init's representation as the one the buffer is initialized for and starting the schedule timer. Between that append and the home init going back in at the end of the sandwich, `ScheduleController` holds the *alternate* representation, so `_getNextFragment` reads the home representation as still needing
an init segment, finds its init cycles used up, and calls `restartInitCycles()` (SW-6). The whole init sequence is then replayed on the wire. With `dodge.scheduleWaitBase` and `scheduleWaitRandom` at 0, the timer fires before the append completes and the replay is reliable.

`DodgeBufferControllerOverride` therefore records the home representation immediately after the alternate init append, through `DodgeHandler.setLastInitializedRepresentation`, reached off the context the way the schedule and gap overrides reach the handler. That call runs in the microtask following the append, so it happens ahead of any timer the append started.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | records the home representation as last initialized before appending the override media |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | does not record a representation for a plain append that is not a quality override |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | does not record a representation when the sandwich stalls on a missing init |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | completes the sandwich when no Dodge handler is registered on the context |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | setLastInitializedRepresentation routes to the ScheduleController of the named media type |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | setLastInitializedRepresentation is a no-op for a media type with no stream processor |

### REL-9 - Releases are appended one at a time

The event bus does not await its handlers, so a flush that releases several segments (REL-5) starts every `_onMediaFragmentLoaded` back to back. Because the quality override sandwich (REL-6) is asynchronous, unserialized handlers interleave: both `changeType` calls run before either append, media lands under the alternate codec rather than its own, and an ordinary segment released alongside an override is appended *inside* that override's sandwich and ahead of it in the buffer, defeating REL-5.

`DodgeBufferControllerOverride` therefore chains every append on one promise per buffer controller (releases, init segments, and the better copies of SW-7), so each release - override sandwich or ordinary segment - completes before the next begins, and the append order is the order the events were fired in. A release that throws is caught and logged so it cannot poison the chain for subsequent segments. The chain is reset in `setup()` and `reset`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | two overrides released together: each sandwich completes before the next begins |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | override plus ordinary segment: the ordinary segment does not land inside the sandwich |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | a failed sandwich does not stop the next release from being appended |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | two ordinary segments released together: the second is not appended until the first settles |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | an init released while a media append is in flight lands after it |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | an init released mid-sandwich does not land inside it |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | an init released on an idle chain still appends |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | an alternate init is cached without appending, and does not stall the chain |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: each segment of a flush is measured on its own | two segments released together are each measured by their own append |

### REL-10 - `getStreamStats` returns correct counts

The public `getStreamStats(streamId)` method returns `{ partialSegments, pendingInit, pendingMedia }` counts for a given stream. For unknown stream IDs, a new empty state is created and zeros are returned. Each stream ID is tracked independently.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | getStreamStats | returns zeros for unknown streamId |
| `dodge.DodgeHandler.js` | getStreamStats | returns correct counts after partials and pending segments accumulate |
| `dodge.DodgeHandler.js` | getStreamStats | tracks streams independently by streamId |

---

## When a cycle cannot be carried out

### STALL-1 - Request generation stalls without advancing when URL resolution fails

The index/`lastSegment` invariants are advanced only *after* a request is successfully built. When the final request builder fails to produce a request - `_generateInitRequest` / `_getRequestForSegment` return `undefined` because `_setRequestUrlWithCacheBuster` could not resolve an absolute URL - the override returns `null` (stall) **without** advancing `lastInitIndex` / `lastCycleIndex` or mutating `lastSegment`. This ensures the scheduler retries the *same* cycle rather than skipping it, preserving the defense traffic pattern (mirroring the "no segment found" stall). Applies to all three request generation methods.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getNextSegmentRequest() stalls without advancing the cycle when URL resolution fails |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getInitRequest() stalls without advancing the init cycle when URL resolution fails |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getSegmentRequestForTime() stalls without advancing the cycle when URL resolution fails |

### STALL-2 - A cycle that names a segment the presentation does not contain stalls the stream

`_getSegmentByIndex` returns null for an index outside the period, because dash.js's segment getters refuse a segment whose presentation time falls outside it. `getNextSegmentRequest` returns null in that case, which retries the cycle rather than skipping it (STALL-1 relies on that for URL resolution failures). For an index the presentation does not contain, retrying is both useless and harmful, so the override records the stall through `DodgeHandler.recordStall()` on the first failure, and STALL-5 enforces it from there.

This is defense-in-depth. SRC-10 refuses such a manifest at load, before playback; this catches what that gate cannot see, such as a representation the device dropped after the check ran.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index that does not resolve stalls the stream at once |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index past the end of the timeline stalls without advancing |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index that does not resolve stalls the stream for good, through the player's DodgeHandler |

### STALL-3 - A failed download stalls the stream without corrupting state

When `_onFragmentLoadingCompleted` receives an errored Dodge request (`e.error` truthy with `full` or `padding` defined), the download stalls permanently. `HTTPLoader` has already exhausted its retries, so the segment is genuinely unavailable and rescheduling would only fail again. No Dodge events are fired and no partial segments are accumulated. Vanilla errored requests (no Dodge-specific fields) pass through unchanged.

`e.error` is deliberately left intact. `FRAGMENT_LOADING_COMPLETED` is a public event and an application listening for download failures must still see them.

Nulling those two fields is not on its own enough to make the stall permanent; STALL-5 covers what restarts the schedule timer without reading either.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | errored Dodge request does not fire any Dodge events |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | errored Dodge request does not accumulate partial segments |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | errored vanilla request passes through without sender nulling |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | errored Dodge media request: StreamProcessor's error handler guard cannot fire |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | errored Dodge init request: StreamProcessor's error handler guard cannot fire |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | errored Dodge request leaves e.error intact for application listeners |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | errored vanilla request keeps its service location |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | successful Dodge request keeps its service location |

### STALL-4 - A response longer or shorter than its declared range stalls the stream

An origin that ignores the `Range` header answers a ranged request with the whole resource and a 200. `HTTPLoader` accepts it: it tests for 2xx, never for 206, and reads no `Content-Range`. Two things then go wrong, and the second is the serious one.

`_concatPartialSegments` sizes its output buffer from the declared range, so writing a longer body into it throws a `RangeError` out of `_onFragmentLoadingCompleted`. `EventBus.trigger` has no try/catch around handler invocation, so the throw skips every remaining listener and wedges the player. More importantly, if ranges are not being served then every cycle is fetching the whole segment: the range-based defense is not running and the wire pattern is the undefended one, while playback looks healthy.

A shorter response is the same failure from the other side. A range that runs past the end of the resource is answered with a short 206 by a well-behaved origin, and so is a request to a file changed since its sizes were measured; either way, the response's size on the wire is not the one the plan sent for it, and every other member of the set sends the plan's. An empty 2xx response is the shortest case.

`_onFragmentLoadingCompleted` therefore compares the response length against the declared range as soon as the response arrives, before any state is touched, and stalls when they differ: it logs at error level and returns with `e.sender` already nulled, firing no events and accumulating no partial. This mirrors REQ-11, where an unresolvable quality override stalls rather than falling back.

Returning stops this response but not the next request, so the stall is also recorded against the stream and media type, exactly as a download failure records it (STALL-3, STALL-5). Without that, `StreamProcessor._onFragmentLoadingCompleted` would restart the schedule timer for a fragmented text stream on the way out, and a seek or `PLAYBACK_STARTED` would restart it for any media type. An origin that ignores `Range` ignores it for every cycle, so a stream that carried on would fetch whole segments for the rest of playback.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | a full request whose response exceeds its range does not throw |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | a partial request whose response exceeds its range does not throw |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | an over-length response fires no fragment loaded event |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | an over-length response logs an error naming the URL and both sizes |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | an over-length response stalls by nulling e.sender |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | an over-length response is not accumulated as a partial |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | a response exactly matching the declared range is accepted |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | a response shorter than its declared range stalls the stream, as a longer one does |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | a padding response shorter than its declared range stalls the stream too |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | an empty response stalls the stream |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | an open-ended range pins no length and is not checked |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | a request with no range at all is not checked |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | an explicit start of 0 is checked from 0 |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | originalRange is checked when range is absent |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | range overrides originalRange for the check |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | an over-length response records the stall for its stream and media type |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | the stall from an over-length response is scoped to the media type that failed |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | a text response that exceeds its range records the stall like any other media type |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | a response within its declared range records no stall |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | an init segment whose response exceeds its range is rejected |
| `dodge.DodgeHandler.js` | Range-ignoring origin detection, _onFragmentLoadingCompleted | a vanilla request is not checked and keeps its sender |

### STALL-5 - A stalled stream is never scheduled again

STALL-3 stalls an errored Dodge request by nulling `e.sender` and `e.request.serviceLocation`, which stops everything that reads either. `StreamProcessor._onFragmentLoadingCompleted` reads neither before it restarts the schedule timer for `currentMediaInfo.isText`.

The failure is therefore recorded against the stream and media type, and enforced in `DodgeScheduleControllerOverride._shouldClearScheduleTimer()`, which `_schedule()` consults before it generates anything. It outranks both the parent's verdict and the trailing keep-alive of END-3: a stream that gave up is finished, padding included. The override reaches the flag through the `DodgeHandler` on the context, as `DodgeGapControllerOverride` does, so nothing outside `src/dodge` changes. The flag lives with the rest of the per-stream state, so a teardown, a `reset()`, or a new extended manifest clears it; nothing else does, matching the permanence STALL-3 specifies.

A download failure is not the only thing that records it. STALL-4 records the same flag when an origin answers a ranged request with the whole resource, which is a stall for the same reason and needs the same enforcement.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | errored Dodge request records the stall for its stream and media type |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | the stall is scoped to the media type that failed |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | the stall is scoped to the stream that failed |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | a text download failure records the stall like any other media type |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | a successful Dodge request records no stall |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | an errored vanilla request records no stall |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | reset clears the recorded stalls |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | a stalled stream clears the timer even when the parent would keep it |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | a stalled stream clears the timer even during trailing |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | an unstalled stream is unaffected, trailing still keeps the timer |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | no DodgeHandler on the context: falls back to parent result without crashing |

---

## When requests go out

### PACE-1 - Schedule delay is bounded to `[scheduleWaitBase, scheduleWaitBase + scheduleWaitRandom]`

`_getScheduleWait()` returns `scheduleWaitBase + Math.round(Math.random() * scheduleWaitRandom)`. With `scheduleWaitRandom = 0`, the delay is deterministically equal to `scheduleWaitBase`. Both settings are read through `resolveNumericSetting()` (CFG-5), so an unusable value - negative, NaN, or a quoted number - resolves to 0 and is logged once per `DodgeScheduleControllerOverride` instance.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | delay passed to startScheduleTimer is within [scheduleWaitBase, scheduleWaitBase + scheduleWaitRandom] |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | a partial segment event consumes exactly one random draw |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | the delay is the draw itself, not the larger of two draws |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with value between base and max: keeps the value when the draw is smaller |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with value between base and max: takes the draw when it is larger |

### PACE-2 - The random walk delay is enforced on all scheduling paths during defended playback

`DodgeScheduleControllerOverride.startScheduleTimer(value)` enforces a minimum delay of `_getScheduleWait()` whenever `dashHandler.getIsDefended()` returns true. This ensures that restarts from outside Dodge's `_scheduleAll`, such as StreamProcessor's and an init segment served from dash.js's cache, still receive a random walk delay; a defended stream's append does not restart the timer (PACE-13). When the requested delay already exceeds the minimum, the larger value is preserved. When no defense is active, the value passes through unchanged. While a response of the stream's media type is pending, every restart aims at the response's time plus one draw of the minimum (PACE-13).

Two restarts inside `ScheduleController` call its own `startScheduleTimer` rather than the instance's, so the override never sees them: the poll after a tick that found nothing to fetch, at `scheduling.defaultTimeout` (500 ms), and the restart on `PLAYBACK_STARTED`, at 0, which dash.js makes only when `scheduling.scheduleWhilePaused` is off. With the default settings, neither changes when a request goes out: the poll is longer than any wait the override would enforce, and `scheduleWhilePaused` is on. A deployment that sets a wait above the poll timeout, or turns `scheduleWhilePaused` off, would get no wait on those paths. The tests with the override merged into the real `ScheduleController` pin both paths as they are, beside the restart from outside, which gets the drawn wait.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | not defended: passes value through to parent unchanged |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with value = 0: enforces minimum random delay |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with value larger than max delay: keeps the larger value |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with scheduleWaitRandom = 0: delay is exactly scheduleWaitBase |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with scheduleWaitRandom < 0: clamps to scheduleWaitBase and warns exactly once |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with scheduleWaitBase < 0: clamps to 0 and warns exactly once |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with a non-numeric scheduleWaitBase: treats as 0 and warns exactly once |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with a non-numeric scheduleWaitRandom: clamps to scheduleWaitBase |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with undefined value: treats as 0 and enforces minimum delay |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | dashHandler absent: passes value through to parent unchanged |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | a restart from outside waits the drawn delay before the next segment is asked for |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | every restart from outside draws its own delay |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | an undefended stream asks at once |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | a tick that finds the buffer full polls again after scheduleTimeout, without a drawn delay |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | the poll keeps its period while the buffer stays full |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | PLAYBACK_STARTED with scheduleWhilePaused off asks at once, without a drawn delay |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | PLAYBACK_STARTED with scheduleWhilePaused on, the default, schedules nothing |

### PACE-3 - Scheduling is scoped to the event's media type

`_schedule()` finds the stream processor matching the event's `mediaType` and calls `startScheduleTimer` and `setShouldCheckPlaybackQuality` only on that processor. A video event does not affect the audio stream processor's schedule or quality check state.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | _schedule only targets the stream processor matching the event mediaType |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | audio event targets audio SP, does not affect video SP |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | padding event for video does not route to audio buffer controller |

### PACE-4 - Suppressed events skip scheduling

Suppressed partial segments and padding cycles do not trigger `startScheduleTimer`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | MEDIA_FRAGMENT_PARTIAL (suppressed): startScheduleTimer not called |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | PADDING_LOADED (suppressed): startScheduleTimer not called |

### PACE-5 - `_onPaddingLoaded` routes the event to the buffer controller

After scheduling, `_onPaddingLoaded` calls `onPaddingLoaded()` on the stream processor's buffer controller so the mock buffer state is updated.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | PADDING_LOADED: routes event to buffer controller onPaddingLoaded |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | PADDING_LOADED: routes event with all expected fields to buffer controller |

### PACE-6 - The mock buffer accumulates the duration variance of every buffered segment

`onBufferCycleLoaded()` adds `segmentDuration - actualDuration` to `mockBuffer`, accounting for the difference between the MPD's nominal segment duration and the actual content duration (significant for the last segment). The reported buffer level is `realBuffer + mockBuffer`, and `_shouldScheduleNextRequest` gates on it, so any content-dependent residue left in it becomes a content-dependent term in when the plan advances.

The correction fires once per *buffered segment*, not once per cycle. A buffer directive can flush more than one segment - a selective array, or a directive that releases queued segments alongside its own - and each of them enters the playback buffer with its own duration, so each needs its own correction. REL-5 is what makes that possible: every released event carries a request, and the flags the gate reads describe the flush.

The duration is measured in `BufferController._onAppended`, for a media segment released with a buffer directive and not trailing: the first positive step of `SourceBufferSink`'s measurement trace (`getTotalBufferedTime()`, PACE-7) that is shorter than twice the nominal duration. The trace is stamped when a chunk is *enqueued*, not when it is appended. Segments enqueued before any of their appends complete therefore share one window, and `_onAppended` reads the same first positive delta for each of them, crediting every segment in the flush with the first one's increment. REL-9 is what keeps that from happening: releases are appended one at a time, so each segment gets a window of its own. The tests drive `_onAppended` through the real `BufferController` and `SourceBufferSink` over a simulated SourceBuffer, so the trace they read is the one the sink writes.

Until a released segment's append ends, the level counts it at its nominal duration instead (PACE-13), so the level does not move when the variance is added. The variance is signed. A segment longer than its nominal duration makes it negative, and it accumulates as it is; only what is reported is clamped (PACE-8). A segment that arrives after a seek out of the trailing phase sets the mock buffer to 0 before its variance is added (END-9); the last content segment, whose append can end in the phase, adds its variance to what the phase carries (END-8).

What the variance adds up to is where the buffered media ends against where the released segments end nominally, since a gap the gap controller jumps counts as buffered (PACE-7). A seek to where nothing is buffered breaks that: dash.js clears the buffer around the target, and the media appended from there on starts wherever its first segment does, so the variance of the media cleared would stay in the level for the rest of playback, by each member's own amount. `StreamProcessor` calls `prepareForPlaybackSeek()` only for such a seek, and the override then has the next release set the mock buffer to its segment's nominal end less the end of the buffered range it ends, holes counted as buffered as above. A release that does not end its range went in behind media kept through the seek, which the variance banked still describes, and adds its variance as before. Until that first release, the playhead clock is told where the buffer ends without the variance banked, and the seek drops the credit of a release still being appended (PACE-13), whose append dash.js aborts: a player without holes stands at the target (PACE-11).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | increments mockBuffer by (segmentDuration - actualDuration) and syncs to parent |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | can produce a negative mockBuffer when actualDuration exceeds segmentDuration |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | accumulates across multiple calls |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | zero variance when actualDuration equals segmentDuration |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | resets mockBuffer before accumulating when a seek has left the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | large negative variance is accepted |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | large positive variance accumulates correctly |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | is passed on to the parent |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | the first release after it sets the variance from its media's end against its nominal end |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | a release whose media starts late after it banks where its media ends |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | later releases accumulate again |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | a release that does not end its buffered range accumulates as before |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | without a seek, a release accumulates whatever its range |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | hands the buffer controller the growth of the buffered time the append produced |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | skips a step of two nominal durations or more and takes the first one under it |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | skips a step of nothing and takes the next |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for a segment that did not grow the buffer |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for an init segment |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for a trailing release |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for an append whose request carries no buffer directive |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for a chunk that does not end its fragment |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: each segment of a flush is measured on its own | two segments released together are each measured by their own append |

### PACE-7 - A gap the gap controller will jump counts as buffered in the measured duration

The duration PACE-6 corrects for is the growth of `SourceBufferSink.getTotalBufferedTime()` across the append. Where encodes do not share frame boundaries, a rung change leaves a hole of a frame or so before the next segment, and a sum over the buffered ranges alone would read that segment as shorter by the hole. The mock buffer would bank the difference as content, seconds of it over a session that switches quality, and dash.js would declare the period buffered segments before the end of the plan (END-6 holds the completion as well). Gaps between ranges up to `smallGapLimit`, the ones the gap controller jumps (PLAY-1), therefore count as buffered; a wider gap, or any gap when gap jumping is off, does not.

A seek of the viewer's asks the same question of the buffer. `StreamProcessor.prepareInnerPeriodPlaybackSeeking` keeps the buffer where the seek points to in media and otherwise clears it and fetches from there, and dash.js's `hasBufferAtTime` counts the ranges alone, so a member with a hole at the target would fetch again where another, with no hole there, plays on. For a defended stream, the override counts a hole the gap controller jumps as buffered there too: `hasBufferAtTime` answers dash.js's answer, or whether `getRangeAt` finds a range within `smallGapLimit` of the time, and the playhead then crosses the hole as it crosses any other (PLAY-1).

| File | Suite | Test |
|---|---|---|
| `streaming.controllers.SourceBufferSink.js` | Method getTotalBufferedTime, read by the Dodge mock buffer | sums disjoint ranges |
| `streaming.controllers.SourceBufferSink.js` | Method getTotalBufferedTime, read by the Dodge mock buffer | counts a gap the gap controller will jump as buffered |
| `streaming.controllers.SourceBufferSink.js` | Method getTotalBufferedTime, read by the Dodge mock buffer | counts a gap at smallGapLimit as buffered and a wider one as missing |
| `streaming.controllers.SourceBufferSink.js` | Method getTotalBufferedTime, read by the Dodge mock buffer | counts every gap as missing when gap jumping is off |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | a hole the gap controller jumps counts as buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | a defended stream counts a time in a hole the gap controller jumps as buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | a defended stream counts a time in no range and in no such hole as not buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | a defended stream counts what dash.js counts as buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | a stream that is not defended gets dash.js's answer |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | with gap jumping off, dash.js's answer |

### PACE-8 - The reported buffer level is never negative

The mock buffer is a *signed* correction: `onBufferCycleLoaded` adds `segmentDuration - actualDuration` per buffered cycle, which is negative whenever a segment runs longer than the MPD says (PACE-6 pins that). It stays signed so it accumulates correctly across cycles.

The level `BufferController._updateBufferLevel()` reports is a duration, and dash.js already clamps the real part of it. Adding a signed correction to a clamped real part is not enough: when a negative correction outweighs the real buffer ,the reported level goes negative, which is the state right after a seek prunes the buffer while a negative correction is still outstanding. The sum is therefore clamped as well, and `BUFFER_LEVEL_UPDATED` carries the clamped value.

Only what is reported is clamped. `DodgeBufferControllerOverride` keeps its own `currentMockBuffer` signed, so a segment that overran is still paid back by the next one that underran.

| File | Suite | Test |
|---|---|---|
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | never reports a negative level for a negative correction |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | never reports a negative level for a large negative correction |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | still adds a positive correction to the reported level |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | reports zero when no correction is set |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | announces the same non-negative level on BUFFER_LEVEL_UPDATED |

### PACE-9 - The reported buffer level is refreshed on every schedule tick of a defended stream

The mock buffer only reaches the scheduler through `BUFFER_LEVEL_UPDATED`, which `BufferController` fires from its own `_updateBufferLevel`. The callers of that are appends and the media element's `timeupdate`, and both stop once the real content has been consumed. During the trailing phase, the level the scheduler compares against its target would therefore be whatever was recorded before playback ended, which is near zero, so every tick would decide to fetch and the padding cycles would go out back-to-back at the random walk floor instead of at content pace. `_shouldClearScheduleTimer` runs at the top of every tick, which is where the decision is made, so it refreshes the level there.

**On every tick of a defended stream, not only while trailing**. During playback `timeupdate` fires about every quarter second, so at a tick the level is a fraction of that old and reads high, and a tick can miss a crossing that has already happened.

The audio scheduler's target is the video level plus a second (`ScheduleController._getBufferTargetForAudio`), read from the level the video stream last reported, at moments of its own: its appends, the element's `timeupdate`. At an audio tick the override refreshes the video stream's level first (`DodgeHandler.getBufferController`), so the target is the video level against the playhead clock at that tick, as the video scheduler would read it, and an audio burst goes out at the same poll in every member.

Before it reads a level, the override checks that the buffer can be read: the sink's `SourceBuffer` must still be one of its MediaSource's `sourceBuffers`, and the MediaSource must not be closed (an ended one keeps its buffers attached). `SourceBuffer.buffered` throws once the buffer is removed from its MediaSource, and `SourceBufferSink.getAllBufferRanges` reports that at error level.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | refreshes the buffer level during the trailing phase |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | refreshes on every tick of the phase, not only the first |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | refreshes the buffer level during ordinary defended playback |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | refreshes the level before the parent decides |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | does not read a SourceBuffer its MediaSource no longer holds |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | does not read the buffer of a closed MediaSource |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | reads the buffer of an ended MediaSource, whose SourceBuffers stay attached |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | leaves the buffer level alone when no defense is active |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | does not refresh a stalled stream, which is finished |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | an audio tick refreshes the video level its target is read from, before the parent decides |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | a video tick refreshes its own level alone |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | an audio tick leaves a video buffer it cannot read alone |

### PACE-10 - A playhead standstill leaves the level alone

A playhead standstill leaves the mock buffer alone: it carries the duration variance (PACE-6) alone, and in the trailing phase the credit alone, floored at 0 (END-8). A gap seek holds the real playhead for about 0.15 s while the decoder restarts (PLAY-1), and a title's holes are its own, so a correction in the mock buffer for that time would carry each title's own remainder into request timing, enough for request timing alone to name members of anonymity sets that switch quality. PACE-11 keeps the standstills out of the level instead, by measuring it against a playhead clock that seeks do not move.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | a playhead standing still while playing leaves the mock buffer alone |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | a playhead jumping forward leaves the mock buffer alone |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | a cycle load hands the parent the duration variance alone |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | the trailing phase hands the parent its credit alone |

### PACE-11 - A defended stream's level is measured against the playhead a player without holes would have

The scheduler sends the next burst once the level, the buffered end less the playhead, falls below its target, and it looks every 500 ms (PACE-9). A gap seek holds the real playhead for about 0.15 s while some browsers' (e.g., Chrome's) video decoders restart (PLAY-1), and a title's holes are its own, so a level read off the real playhead would move each member's bursts by its own holes, and request timing alone would name members of sets that switch quality.

`DodgeHandler` keeps one playhead clock for the player (`utils/PlayheadClock.js`, `getPlayheadClock()`). It starts where playback is asked for (`PLAYBACK_STARTED`: dash.js's `play()`, the element's `play`), a moment the plan sets in every member, since dash.js asks once the level reaches the start level; the element starts playing once its own appends are in, later by what each member's segments take, which the clock does not follow. `PLAYBACK_PLAYING` anchors it only where `play` did not, and otherwise resumes it. It runs on the wall clock at the playback rate. A rate of 0, which a synthetic stall sets when a member's own media runs out (PLAY-3), it does not follow: it stops where the buffer ends instead. It stops only where a player without holes would: on a pause, and where the buffer ends, until the next append. An internal seek, which is how the gap controller jumps a hole, never reaches it. A seek of the viewer's (`PLAYBACK_SEEKING`) moves it to the seek's target at once, running or paused as it was, where it waits until a stream reports media past the target: from the response that releases the target's segment (PACE-13), a moment the plan sets, as at startup, where the element plays again only once each member's own appends of that segment are in. Until it does, `isUnderWay()` answers false, as before playback starts, for the two guards that ask whether the decoder has read anything where the playhead stands (PLAY-4, SW-7). A seek before playback starts, a torn-down source, and a new extended manifest start it again. `DodgeBufferControllerOverride.updateBufferLevel` tells it where each defended stream's buffer ends: the buffered end, holes the gap controller jumps counted as buffered, plus the duration variance (PACE-6) and the credit of a release whose append has not ended (PACE-13), which is where a player without holes would stop; in the trailing phase, the end of the real media, where the real playhead stands while the credit drains (END-8). The clock waits at the lowest end any stream reports, since the streams share the playhead. `BufferController._updateBufferLevel` subtracts what `_getPlayheadLag()` returns, which the override answers with how far the clock runs ahead of the real playhead (0 before playback starts and for a stream that is not defended), and the trailing drain counts the clock standing still. The mock buffer is untouched (PACE-10).

| File | Suite | Test |
|---|---|---|
| `dodge.PlayheadClock.js` | Dodge playhead clock | has no time before playback starts |
| `dodge.PlayheadClock.js` | Dodge playhead clock | starts where playback starts and runs on the wall clock |
| `dodge.PlayheadClock.js` | Dodge playhead clock | keeps its own time when playback resumes after a seek of the runtime's |
| `dodge.PlayheadClock.js` | Dodge playhead clock | stands still while paused and runs on from where it stopped |
| `dodge.PlayheadClock.js` | Dodge playhead clock | waits where the buffer ends, and runs on from there once it grows |
| `dodge.PlayheadClock.js` | Dodge playhead clock | waits at the lowest end any media type reports |
| `dodge.PlayheadClock.js` | Dodge playhead clock | never runs back when an end is reported below it |
| `dodge.PlayheadClock.js` | Dodge playhead clock | runs at the playback rate |
| `dodge.PlayheadClock.js` | Dodge playhead clock | forgets everything on a new source, and starts again where playback resumes |
| `dodge.PlayheadClock.js` | Dodge playhead clock | goes to the target of a seek of the viewer's at once, and waits there for media past it |
| `dodge.PlayheadClock.js` | Dodge playhead clock | goes back to the target of a seek of the viewer's behind it |
| `dodge.PlayheadClock.js` | Dodge playhead clock | stays paused through a seek of the viewer's made while paused |
| `dodge.PlayheadClock.js` | Dodge playhead clock | is under way once playback starts, and after a seek of the viewer's again only once it resumes |
| `dodge.PlayheadClock.js` | Dodge playhead clock | has no time after a seek before playback starts, and starts where playback is asked for |
| `dodge.DodgeHandler.js` | the playhead clock | starts where playback starts |
| `dodge.DodgeHandler.js` | the playhead clock | starts where playback is asked for, not where the element starts playing |
| `dodge.DodgeHandler.js` | the playhead clock | stands still while playback is paused |
| `dodge.DodgeHandler.js` | the playhead clock | runs at the playback rate |
| `dodge.DodgeHandler.js` | the playhead clock | a seek of the viewer's moves it to the target at once, where it waits for media |
| `dodge.DodgeHandler.js` | the playhead clock | a seek before playback starts leaves it to start where playback is asked for |
| `dodge.DodgeHandler.js` | the playhead clock | a torn-down source forgets it |
| `dodge.DodgeHandler.js` | the playhead clock | a new extended manifest forgets it |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a standstill of the real playhead is lag, and the lag stays once it moves on |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | no lag before playback starts |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | no lag for a stream that is not defended |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | outside the trailing phase a player without holes stops at the buffered end plus the duration variance |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | after a seek to where nothing is buffered, it waits at the target for the first release |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | in the trailing phase it stops at the end of the real media |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | the trailing drain counts the simulated playhead standing still, not the real one |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | measures against the real playhead unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | subtracts the lag of the playhead the level is measured against |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | never reports a negative level for a lag larger than the level |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a buffered end that grows lets the clock run on from when it grew, not from before |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a released segment whose append has not ended counts toward where it stops |

### PACE-12 - `reset()` or leaving the trailing phase zeroes the mock buffer, and without a playback controller or DashHandler, the level is dash.js's own

`reset()` sets the mock buffer to zero, forgets the trailing phase's clock, and delegates to the parent. `updateBufferLevel` manages the mock buffer only when it has both a playback controller and a DashHandler, and calls the parent's `updateBufferLevel` either way, so without them the level is the one dash.js reports. Leaving the trailing phase through a seek back into content sets the mock buffer to zero as well (END-9).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | reset | resets internal state and delegates to parent.reset() |
| `dodge.DodgeBufferControllerOverride.js` | reset | resets mockBuffer to zero after accumulation |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | skips mock buffer logic when dashHandler is undefined, still calls parent |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | skips mock buffer logic when playbackController is undefined, still calls parent |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | resets mockBuffer when a seek leaves the trailing phase |

### PACE-13 - The tick after a response, and the level it reads, do not depend on the appends that follow it

`DodgeHandler` records, for each stream and media type, when the last response of a cycle arrived (`getResponseTimeInMs`), and the schedule override clears it at the next schedule tick (`clearResponseTime`). While it is set, every `startScheduleTimer` on a defended stream aims at one moment, the response's time plus one draw of the wait (PACE-1), drawn at the first restart after the response: a restart as the response arrives waits the whole draw, one after an append waits the rest of it, one as long after the response as the draw goes at once, and a longer delay asked for still wins. With no response pending, a restart waits a whole draw of its own. A request dash.js makes on its own, not a cycle, records nothing.

The timer is re-armed at every cycle's response, one that releases its own segment included (`DodgeHandler._schedule`), and never when a defended stream's append ends (`StreamProcessor._onBytesAppended`): an append ends when the member's own segment has gone in, which differs between the members of a set. So one tick follows each response, and no request goes out while the one before it is in flight, however long an append takes. An init segment released at a response is recorded as the one the SourceBuffer is initialized for (`setLastInitializedRepresentation`) before that tick can come, so the tick does not take its representation for one still needing its init segment and replay the init cycles (SW-6); one appended from dash.js's own cache, with no response behind it, is recorded and the timer armed where it is appended. Both go to the stream the response belongs to: dash.js loads a multi-period presentation's next period while the one before it plays, and that period's responses re-arm its own scheduler and reach its own buffer controller, never the playing period's, which has finished buffering and, re-armed in its place, left the next period without a request.

The level that tick reads counts a released segment from its release. The buffer controller override credits each segment a buffer directive releases its nominal duration until its append ends, the credit giving way by what the append adds to the buffered end as it goes in, since a browser may report the segment buffered before the append ends; once it ends, the duration variance takes the rest of its place (PACE-6), and the level does not move. Whether a member's append has ended by the tick does not decide whether the tick fetches or what ABR reads. A release that never goes in gives its credit back.

So what a member appends after a response (its segment's bytes, the hole closer's rewrite, a quality override's sandwich of three appends and two codec changes, or in the trailing phase nothing) moves neither its next request nor the level its scheduler and ABR read, however long it takes. Nor does its first segment's: the element starts playing once that has gone in, but the playhead clock starts where playback is asked for (PACE-11).

Nothing else holds a defended stream's request back. BOLA asks the schedule controller to delay the next request (`setTimeToLoadDelay`) when it would overfill the buffer at a lower quality, and HTTPLoader would send it that much later, by an amount that follows BOLA's state of the member, whose events are its own (its releases, not its set's). `StreamProcessor` leaves a defended stream's request without that delay; BOLA's choice of quality stands.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | records when each media type's last response arrived, until it is cleared |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | records nothing for a request dash.js handles on its own |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | a partial response re-arms the loading period's scheduler |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | a padding response re-arms the loading period's scheduler and goes to its buffer controller |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | an init response re-arms the loading period's scheduler and records its init there |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a restart as the response arrives waits the whole draw |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a restart after an append waits what is left of the draw |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a restart as long after the response as the draw goes at once |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a restart with no response pending waits the whole draw |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a longer delay asked for still wins |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a tick ends the wait after the response, for its own stream and type |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | restarts after one response aim at one moment: the wait is drawn once |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a tick ends the draw: the next response draws its own |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: a released segment is in the level from its release | counts a released segment in the level as soon as it is released |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: a released segment is in the level from its release | the level does not move when the released segment's append ends |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: a released segment is in the level from its release | a release that never goes in gives its credit back |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: a released segment is in the level from its release | a segment no buffer directive released, or of a stream no defense covers, waits for its append |
| `dodge.AnonymitySet.js` | the time a member's appends take | sends the request after a buffer directive the wait after its response, however long the append |
| `dodge.AnonymitySet.js` | the time a member's appends take | sends one request at a time when an append outlasts the wait |
| `streaming.StreamProcessor.js` | Dodge: the end of an append | a defended stream: the schedule timer is not restarted |
| `streaming.StreamProcessor.js` | Dodge: the end of an append | a defended stream: an init segment is still recorded as the one the SourceBuffer is initialized for |
| `streaming.StreamProcessor.js` | Dodge: the end of an append | a stream no defense covers: the schedule timer restarts at once |
| `streaming.StreamProcessor.js` | Dodge: BOLA's delay before a request | a defended stream's request is not held back |
| `streaming.StreamProcessor.js` | Dodge: BOLA's delay before a request | a stream no defense covers is held back as BOLA asks |

---

## Keeping playback whole

### PLAY-1 - A defended stream crosses a gap in the time the skipped media takes to play, then seeks across it

dash.js jumps a static stream's gap at once, up to `gaps.threshold` before it, so the playhead gains the gap and what was left of the range. A defended stream waits the media time to the gap end instead (`_gapJumpWaitMs`: the time until the gap end, at the playback rate), so playback goes on through the hole, and then seeks across it.

The seek is needed even though the playhead is usually across by then. Some browsers (e.g., Chrome) play the sound on through a hole in the video alone, and its video decoder waits at the hole until something seeks: without the seek, the picture stands still for the rest of the session. A seek to where the playhead already stands does nothing, so the seek goes to the gap end or a millisecond past the playhead, whichever is later. A hole the playhead crossed between two of the gap controller's checks, with no jump scheduled, is sought across the same way at the next check (`_shouldSeekCrossedGap`), and only once: the controller remembers where the playhead stood at the last seek and looks for a range start it has passed since. A hole a seek crossed, and a range the playhead was already inside, need nothing.

Each seek holds the real playhead for about 0.15 s while the decoder restarts. PACE-11 keeps that out of request timing, and PLAY-2 closes the holes it can, so that no seek is needed there. Without a defended stream, dash.js's own behavior is unchanged.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeGapControllerOverride.js` | _gapJumpWaitMs | defended static stream: waits the time to the gap end at the playback rate |
| `dodge.DodgeGapControllerOverride.js` | _gapJumpWaitMs | defended dynamic stream: waits the same, not dash.js's value |
| `dodge.DodgeGapControllerOverride.js` | _gapJumpWaitMs | no defended stream: dash.js's wait |
| `streaming.controllers.GapController.js` | Method _gapJumpWaitMs, which the Dodge gap override replaces | jumps a static stream's gap at once |
| `streaming.controllers.GapController.js` | Method _gapJumpWaitMs, which the Dodge gap override replaces | waits for a dynamic stream until 0.1 s before the gap end |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | waits the media time to the gap end, then seeks across it though playback has played into it |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | still seeks when the wait ends with the playhead on the gap end, a millisecond past it |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | seeks across it from a playhead standing at the gap start |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | a jump whose wait ends with the playhead past the gap end seeks a millisecond past the playhead |
| `dodge.DodgeGapControllerOverride.js` | _shouldSeekCrossedGap | defended playback: a hole playback crossed between two checks is sought across |
| `dodge.DodgeGapControllerOverride.js` | _shouldSeekCrossedGap | no defended stream, or no handler: dash.js leaves it |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | seeks a millisecond past the playhead when playback crossed a hole between two checks |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | seeks across a hole playback crossed while trailing |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | seeks across a hole whose far side arrived after playback had passed its start |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | a check skipped between the crossing and the next does not forget the hole |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | leaves a hole a seek crossed |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | seeks once across the hole it jumped, not again once the playhead is past it |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | leaves a range the playhead was already inside at the last check |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | no defended stream: jumps the gap at once, as dash.js does |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | dash.js leaves a hole playback crossed between two checks |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | a hole playback crossed between two checks is sought across, a millisecond past the playhead, when the hook answers yes |

### PLAY-2 - A hole before a defended video segment is closed before the segment is appended

PACE-11 keeps a gap seek's pause out of request timing, but the viewer still sees it: about 0.15 s of picture and sound standing still while the browser's pipeline restarts, once a hole. So a defended video segment that would start after the buffer's end, by no more than the gap controller's `smallGapLimit`, has its first frame moved back to that end before it is appended (`utils/HoleCloser.js`): its decode time earlier and its duration longer by the hole, every other frame at its time, so sound and picture stay in step and the frame simply shows early. The buffer is then continuous, the decoder plays across, and the gap controller has nothing to jump. Segments are read and written with codem-isoboxer, the parser dash.js's `BoxParser` reads segments with and its MSS module rewrites tfdt and trun with; no box is decoded by hand. Only the layout DASH segments use is rewritten (one moof, one traf with a tfdt. and one trun with a data offset, no base data offset, no saio, the first sample shown first, no box with a 64-bit size, which the library would write back in 32 bits); a run without per-sample durations gets them. Anything else, a segment the parser cannot read included, is appended as it came, and PLAY-1's seek remains. A sidx is left as it came: MSE takes a fragment's time from its tfdt. A segment starts where the browser shows its first frame: its decode time plus its composition offset, less the media time of the init's edit list, which Chrome and Firefox take out of every presentation time (GPAC writes one of two frames for B-frame video; without it every segment would look two frames late, and closing those false holes would cost frames at every boundary). An edit list browsers place differently, opening with an empty edit or of more than one entry, leaves the track to PLAY-1's seek. The buffer level does not change with it, since such a hole counts as buffered already (PACE-7), and the bytes on the wire are untouched. Audio is appended as it came.

| File | Suite | Test |
|---|---|---|
| `dodge.HoleCloser.js` | closeHoleBefore | moves the first frame back to the buffer's end, the rest unmoved |
| `dodge.HoleCloser.js` | closeHoleBefore | adds per-sample durations when the run takes the fragment's default, and keeps the data where the offset says |
| `dodge.HoleCloser.js` | closeHoleBefore | takes the default duration from the track's trex when the fragment carries none |
| `dodge.HoleCloser.js` | closeHoleBefore | closes the hole before a segment of frames reordered for B-frames when its first sample is shown first |
| `dodge.HoleCloser.js` | closeHoleBefore | leaves alone a segment whose first sample is not the first shown |
| `dodge.HoleCloser.js` | closeHoleBefore | reads a 32-bit decode time |
| `dodge.HoleCloser.js` | closeHoleBefore | counts the SourceBuffer's timestamp offset |
| `dodge.HoleCloser.js` | closeHoleBefore | leaves alone a segment that meets or overlaps the buffer |
| `dodge.HoleCloser.js` | closeHoleBefore | leaves alone a hole wider than the limit, a gap in the content |
| `dodge.HoleCloser.js` | closeHoleBefore | closes against the range that ends before the segment, whatever lies elsewhere |
| `dodge.HoleCloser.js` | closeHoleBefore | refuses what it cannot rewrite safely |
| `dodge.HoleCloser.js` | closeHoleBefore | appends as it came a segment whose boxes promise fields they do not hold |
| `dodge.HoleCloser.js` | closeHoleBefore | appends as it came a segment with a 64-bit box size, which would be written back in 32 bits |
| `dodge.HoleCloser.js` | closeHoleBefore | reads a segment passed as a view into a larger buffer |
| `dodge.HoleCloser.js` | closeHoleBefore | leaves alone a segment that meets the buffer once the edit list's offset is taken out |
| `dodge.HoleCloser.js` | closeHoleBefore | closes a hole by its size once the edit list's offset is taken out |
| `dodge.HoleCloser.js` | closeHoleBefore | accepts an ArrayBuffer and leaves the one it was given untouched |
| `dodge.HoleCloser.js` | readTrackTiming | reads the media timescale and trex's default sample duration |
| `dodge.HoleCloser.js` | readTrackTiming | reads the edit list's media time as the offset taken out of presentation times |
| `dodge.HoleCloser.js` | readTrackTiming | returns null for an edit list browsers place differently: an empty edit, or more than one entry |
| `dodge.HoleCloser.js` | readTrackTiming | returns null for what is not an init segment |
| `dodge.DodgeBufferControllerOverride.js` | closing holes | appends a segment that would start after the buffer's end with its first frame moved back |
| `dodge.DodgeBufferControllerOverride.js` | closing holes | appends as it came a segment that meets the buffer once the init's edit list is applied |
| `dodge.DodgeBufferControllerOverride.js` | closing holes | appends as it came a segment that meets the buffer |
| `dodge.DodgeBufferControllerOverride.js` | closing holes | appends as it came a segment of a stream that is not defended |
| `dodge.DodgeBufferControllerOverride.js` | closing holes | appends audio as it came |
| `dodge.DodgeBufferControllerOverride.js` | closing holes | appends as it came a segment whose init segment it has not seen |
| `dodge.DodgeBufferControllerOverride.js` | closing holes | closes the hole before a quality override's media with the alternate representation's timing |

### PLAY-3 - A defended stream's playhead stalls with its media, not ahead of it

A defended stream fetches in the plan's order, never by time. When the video runs out under low bandwidth, some browsers (e.g., Chrome) let the sound carry the playhead on, and dash.js leaves stalling to the browser unless `streaming.buffer.syntheticStallEvents` is on: the playhead then runs ahead of the video, what the plan fetches next lies behind it, dash.js prunes it, and the picture never comes back. So for a defended manifest, `tryProcessExtendedManifest` turns synthetic stall events on, with a warning, and dash.js holds the playhead while a stream's buffer is at the stall threshold. Whether a stream stalls is decided from what is buffered ahead of the real playhead (`BufferController`'s stall level), not from the level measured against the playhead clock (PACE-11): the clock runs ahead of the real playhead by the time the real one has stood still, stalls included, so a stall decided from its level would hold a playhead with seconds of video buffered, longer at every stall. For a stream that is not defended, the two levels are the same.

Nor is a stall held off by the mock buffer outside the trailing phase (`_getMockBufferForStalls`). There the mock buffer holds the duration variance alone (PACE-6), which no media backs; counted in the stall level, it would let the playhead run on past the end of the video by as much, and at 0.3 s or more, the stall threshold, no stall would come: the sound would carry the playhead on with the picture standing still, and the segment after a hole would come in behind it. In the trailing phase, the mock buffer stands for the padding past the end of the content, where the playhead waits at the end, and it counts there.

A stall decided from real media comes at a point of the plan that each member's own segment lengths set, so nothing the plan's timing or its decisions read may follow it: under one rate, members of a set would otherwise put the same switch into effect a burst apart. The buffer controller reports the playhead's stall apart from the buffer state ABR reads: `BUFFER_LEVEL_STATE_CHANGED` carries the playhead's state beside dash.js's (`playheadState`, and which of the two changed), the playback controller stalls the playhead on the former and the stream processor records the latter for ABR, and for a defended stream ABR's state, with `BUFFER_EMPTY` and `BUFFER_LOADED`, follows the level the scheduler reads, measured against the playhead clock (`_getLevelForBufferState`), so it changes at the same point of the plan in every member. The playhead clock runs on through the rate of 0 a synthetic stall sets (PACE-11). For a stream that is not defended, the two states are one, as in dash.js.

A stream dash.js has finished buffering is never empty, and the two states read that differently. dash.js sets its own flag at a member's own last segment, which a shorter member of a set reaches while a longer one still has content, and the Dodge buffer controller holds the completion back while cycles or trailing padding remain (END-4, END-6). ABR's state reads the completion the instance reports (`getIsBufferingCompleted()`, the override's), so a member in its trailing padding can run empty, and switch, where a longer member at the same level does; the playhead's state reads dash.js's flag, so playback ends where the media does.

A defended stream's playhead stalls with a second of real media left (`_getPlayheadStallThreshold`, dash.js's `stallThreshold` where that is higher). Chrome's decoder holds back the last frames of a segment with B-frames until the next segment comes, so the picture runs out before the buffer does (0.6 s before it on the corpus at 12 fps), and the level is read only every 250 to 500 ms: at dash.js's 0.3 s, the stall can come with as little as 0.05 s left, after the renderer has run dry, and at an open-GOP segment's end such an underflow can stop the decoder until the next seek. Stopping earlier costs nothing the plan reads (the clock and ABR's state do not follow the stall) and no wait, since a stall lasts until the next segment comes either way.

Turning synthetic stall events on exposes a fault in dash.js's own `VideoModel`, which Dodge fixes. A stall's end that waits for the element's ready state left its listener on the element, and a player destroyed in the meantime threw from the old element's event (`TypeError: Cannot read properties of null (reading 'paused')`), an uncaught error in the page. `setElement` removes that listener from the element it waits on.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | synthetic stalls for defended playback in tryProcessExtendedManifest | turns them on for a defended manifest, with a warning |
| `dodge.DodgeHandler.js` | synthetic stalls for defended playback in tryProcessExtendedManifest | says nothing when they are on already |
| `dodge.DodgeHandler.js` | synthetic stalls for defended playback in tryProcessExtendedManifest | leaves them as they are when the source is not an extended manifest |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | decides a stall from what is buffered ahead of the real playhead, not from the level against the clock |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | stalls when nothing to speak of is buffered ahead of the real playhead |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | counts the mock buffer toward a stall unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | decides a stall from the real buffer and the part of the mock buffer the hook counts |
| `dodge.DodgeBufferControllerOverride.js` | the mock buffer and stalls | outside the trailing phase, none of the mock buffer counts toward a stall |
| `dodge.DodgeBufferControllerOverride.js` | the mock buffer and stalls | in the trailing phase, all of it counts |
| `dodge.DodgeBufferControllerOverride.js` | the mock buffer and stalls | after the last trailing request, until its response, all of it still counts |
| `dodge.DodgeBufferControllerOverride.js` | merged into the real BufferController through FactoryMaker | a defended stream's playhead stalls when its video runs out, whatever its mock buffer holds outside the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | merged into the real BufferController through FactoryMaker | in the trailing phase the padding past the end of the content holds a stall off |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | takes ABR's buffer state from the stall level unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | gives ABR the level the hook answers and the playhead the stall level |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | a change of the playhead's state alone fires the state event, and neither BUFFER_EMPTY nor BUFFER_LOADED |
| `dodge.DodgeBufferControllerOverride.js` | the buffer state ABR reads | a defended stream's is the level the scheduler reads |
| `dodge.DodgeBufferControllerOverride.js` | the buffer state ABR reads | a stream that is not defended keeps dash.js's |
| `dodge.DodgeBufferControllerOverride.js` | merged into the real BufferController through FactoryMaker | a defended stream's ABR state follows the level the scheduler reads while its playhead stalls on real media |
| `streaming.controllers.PlaybackControllers.js` | Initialized > the playhead stall | stalls the playhead on the playhead state, not the buffer state |
| `streaming.controllers.PlaybackControllers.js` | Initialized > the playhead stall | leaves the stall alone when only the buffer state changed |
| `streaming.controllers.PlaybackControllers.js` | Initialized > the playhead stall | follows the buffer state where no playhead state is given |
| `dodge.DodgeHandler.js` | the playhead clock | runs on through a synthetic stall's rate of 0 |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | stalls the playhead against the stall threshold unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | stalls the playhead against the threshold the hook answers, ABR's state against dash.js's |
| `dodge.DodgeBufferControllerOverride.js` | the playhead's stall threshold | a defended stream's is a second, or dash.js's threshold when that is higher |
| `dodge.DodgeBufferControllerOverride.js` | the playhead's stall threshold | a stream that is not defended keeps dash.js's |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | decides ABR's buffer state with the completion the instance reports, the playhead's with dash.js's |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | a stream dash.js has finished buffering is not empty for ABR or the playhead unless overridden |
| `streaming.models.VideoModel.js` | setStallState() > syntheticStallEvents enabled | Dodge: a stall end still waiting for the ready state does nothing once the element is detached |

### PLAY-4 - A segment a rung change brings in overlapping the buffer near the playhead is moved to the buffer's end

Encodes at different rungs do not share frame boundaries. Where the next rung's segments start later than the current rung's end, a rung change leaves a hole, which PLAY-2 closes; where they start earlier, it brings a segment that begins before the buffer's end. MSE then takes out the frames the segment overlaps, and those that depend on them. Chrome's video stream reads ahead of the playhead, by its whole buffer while playback stalls, and once frames it has read are taken out it reads on from the first keyframe after the last frame it read; the new segment's own keyframe lies before that. The picture skips to the next keyframe, a segment on, or stops where none is buffered yet, while the sound plays on. With prefetching, a switch down comes with a refetch (SW-3) that stalls playback right at the overlap (PLAY-3), so on B-frame content packaged with GPAC (an edit list, rungs starting 0, 0.1 and 0.133 s after each 2 s mark), a prefetching defense would skip about a segment at most switches down, and could lose the picture for good with seconds of video buffered.

So `DodgeBufferControllerOverride`, before appending a defended video segment from another representation than the segment before it, once playback has begun, moves it later by the overlap when its earliest frame would be shown inside the buffered range, a tick to `OVERLAP_SHIFT_MAX_IN_SECONDS` (0.25 s) before its end, and the playhead is at most `OVERLAP_LEAD_IN_SECONDS` (2 s) short of it (`HoleCloser.shiftToBufferEnd`: the tfdt alone changes, so every frame moves by the same amount and no data moves; the earliest frame is read from the decode time and composition offsets, less the init's edit list, on the SourceBuffer's timeline). The segment then overlaps nothing and its keyframe follows the last frame read. Its picture shows up to the overlap late against the sound, and the next segment of its rung, which is not moved, takes as much out of it, well ahead of the playhead. A wider overlap is not a rung change's and stays as it came, as does one further ahead, which MSE resolves before the stream reads it. Seeking in place after the append would not do: the seek puts the playhead just before the small hole the overlap's removal leaves, where it can stand for good.

| File | Suite | Test |
|---|---|---|
| `dodge.HoleCloser.js` | shiftToBufferEnd | moves a segment that would begin inside the buffered range later, every frame by the overlap, to begin at its end |
| `dodge.HoleCloser.js` | shiftToBufferEnd | reads where a segment of frames reordered for B-frames begins from its earliest frame, the edit list's offset taken out |
| `dodge.HoleCloser.js` | shiftToBufferEnd | counts the SourceBuffer's timestamp offset |
| `dodge.HoleCloser.js` | shiftToBufferEnd | leaves alone a segment that begins at the end of a range or where none is buffered |
| `dodge.HoleCloser.js` | shiftToBufferEnd | leaves alone an overlap wider than the limit, which is not a rung change's |
| `dodge.HoleCloser.js` | shiftToBufferEnd | leaves alone a segment with a 64-bit box size, which would be written back in 32 bits |
| `dodge.HoleCloser.js` | shiftToBufferEnd | returns null for a segment the parser cannot read |
| `dodge.DodgeBufferControllerOverride.js` | an overlap a rung change leaves near the playhead | appends a segment from another representation that begins inside the buffer near the playhead moved later to the buffer's end |
| `dodge.DodgeBufferControllerOverride.js` | an overlap a rung change leaves near the playhead | appends as it came a segment from the representation of the one before it |
| `dodge.DodgeBufferControllerOverride.js` | an overlap a rung change leaves near the playhead | appends as it came an overlap more than two seconds ahead of the playhead, which the decoder has not read |
| `dodge.DodgeBufferControllerOverride.js` | an overlap a rung change leaves near the playhead | appends as it came a segment from another representation that begins at the buffer's end |
| `dodge.DodgeBufferControllerOverride.js` | an overlap a rung change leaves near the playhead | appends as it came an overlap before playback has begun |
| `dodge.DodgeBufferControllerOverride.js` | an overlap a rung change leaves near the playhead | appends as it came an overlap after a seek of the viewer's, until playback resumes |

---

## ABR, switches, and seeks

### SW-1 - Unsupported ABR rules are disabled at module load time, and kept off

`registerExtensions()` calls `mediaPlayer.updateSettings()` once, disabling every built-in rule that is not in the `SUPPORTED_QUALITY_SWITCH_RULES` set (`l2ARule`, `loLPRule`, `droppedFramesRule`) and every abandon fragment rule (`abandonRequestsRule`). Supported rules (`bolaRule`, `throughputRule`, `insufficientBufferRule`, `switchHistoryRule`) are left untouched. The abandon rule cancels a request in flight and fetches the segment again at a lower quality, a request no cycle describes; L2A and LoLP are dash.js's rules for low-latency live streams, which an extended manifest cannot describe (SRC-8); and the dropped-frames rule reads the decoder's dropped frames, which follow each title's resolution, frame rate, and codec.

An application can turn a rule back on at any time. While the module is loaded, a change of the active rules (`SETTING_UPDATED_ABR_ACTIVE_RULES`) that turns one Dodge does not support on is undone, with a warning; `resetSettings()` raises no event, so `tryProcessExtendedManifest` does the same for every source it accepts. Custom rules added through `addABRCustomRule` are not checked.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | ABR rule disabling in registerExtensions | calls updateSettings once |
| `dodge.DodgeHandler.js` | ABR rule disabling in registerExtensions | disables l2ARule, loLPRule, and abandonRequestsRule |
| `dodge.DodgeHandler.js` | ABR rule disabling in registerExtensions | does not disable supported rules |
| `dodge.DodgeHandler.js` | ABR rule disabling in registerExtensions | disables droppedFramesRule |
| `dodge.DodgeHandler.js` | ABR rules turned back on | a rule Dodge does not support is turned off again |
| `dodge.DodgeHandler.js` | ABR rules turned back on | a supported rule is left on |
| `dodge.DodgeHandler.js` | ABR rules turned back on | rules reset to dash.js's defaults are turned off again when an extended manifest is accepted |

### SW-2 - The ABR quality check is enabled only at buffer events; it is disabled during all other downloads

ABR may decide only at points of the plan that every member of a set reaches with the same request: buffer directives. Quality check rules for primary events: a data or padding response with an active buffer directive (`true` or a non-empty array) enables quality checks, whether or not it releases a segment; init responses and responses without a directive never do. Enabling them only where a segment is released would leave a shorter member's ABR unconsulted in its trailing phase, where its set-mates' is consulted (SET-5). The buffer directives of a resume's refetch, which release nothing in any member, turn it on too, so a switch can come during a refetch; the switch guard prices it from the floor that refetch resumes for (SW-8). The `enableQualityCheck` flag is computed once before firing events and propagated as `bufferFlag` on padding/partial events. `_onPaddingLoaded` uses `e.bufferFlag` for quality check control. Scheduling for buffered segment loads is left to the vanilla `_onBytesAppended` path (with random delay enforced by the ScheduleController override). Vanilla fragment loads bypass `_schedule` entirely.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | MEDIA_FRAGMENT_PARTIAL: startScheduleTimer called, quality check disabled |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | INIT_FRAGMENT_PARTIAL: startScheduleTimer called, quality check disabled |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | PADDING_LOADED with bufferFlag = true (data secondary flushed): quality check enabled |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | a trailing padding buffer directive with nothing pending turns the quality check on |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | PADDING_LOADED with bufferFlag = false: startScheduleTimer called, quality check disabled |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | INIT_FRAGMENT_LOADED: the response re-arms the schedule timer, quality check disabled |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | MEDIA_FRAGMENT_LOADED: the response re-arms the schedule timer, quality check enabled |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | full = true, buffer = false: fires MEDIA_FRAGMENT_PARTIAL |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | vanilla request: startScheduleTimer is never called |

### SW-3 - A home representation switch restarts the init sequence and resumes the data sequence

When ABR or the application changes the home representation, the counters cannot carry over: each stream entry owns its cycle array, so cycle N of the new one is an unrelated part of the defense. `updateDefendedStreamInfo()` restarts the init sequence, because the new representation needs its own init segment, and drops the cached `lastSegment`, which would otherwise generate the previous representation's URL.

The data sequence does not restart. Two floors decide where it picks up.

- **Where to resume** is read off buffer directives alone (`getReleasedFloor()`): the lowest segment
  whose buffer directive had not gone out at the cursor (a buffer directive at the cursor counts as
  not gone out, since its request may be in flight). Members of an anonymity set share request sizes,
  order and buffer directives and differ only in which requests are real, so at the same cursor every
  member gets the same value.
- **What this member still needs** is its own: the segment last requested, or the lowest index with
  a real cycle at or after the cursor if that is lower (`getIncompleteFloor()`), but never a segment
  already buffered. A switch can land between two cycles of a segment, which then has to be fetched
  again under the new representation; every lower segment is buffered or queued.

The resume position is `getResumeCycleIndex()` for the first floor. It finds the earliest real cycle
naming that segment or a later one (a plan that fetches ahead can put a later segment's piece before
the wanted one's), then walks back to the previous cycle carrying a buffer directive and resumes at
the cycle after it: the first cycle of the group holding that piece. Every cycle from there is
fetched. Real cycles of segments below the second floor (`resumeFloor`) go out as padding, with
`full` cleared: their bytes are discarded and their buffer directives release nothing, but the
request is made, since another member of the set may have a real piece in the same place. A seek
(`getSegmentRequestForTime()`) resumes the same way, both floors being the segment for the time
sought. A stream that declares `prefetchBursts` (MAN-8) resumes instead at the first cycle of
the burst that many bursts before the one whose buffer directive releases the segment. In a
progressive stream that has no cycle of the segment yet, the handler waits (returns null)
for the batch that brings it (`pendingResume`).

In the trailing padding every segment has been released, where a longer member of the set at the same cursor still
has one to release. Past the last real cycle, a buffer directive that releases no real segment is a trailing buffer
directive, and it releases a trailing index, counted on from one past the last real segment
(`getFirstTrailingIndex()`, `getTrailingReleaseIndex()`). `getReleasedFloor()`, `getResumeCycleIndex()` and
`getReleaseCycleIndex()` read a trailing index as they read a segment, and without `prefetchBursts` a trailing index
resumes at the start of the burst that releases it, since it has no piece. So a member in its trailing padding
resumes for the same burst as a longer member at the same cursor, through either of dash.js's switch paths
(`updateDefendedStreamInfo()`, or `getSegmentRequestForTime()` at the time a fast switch asks for). While the floor
of the last resume is a trailing index, every real cycle goes out as padding, the stream stays in its trailing phase
through the content cycles its refetch reaches back to (END-1), and the trailing buffer directives below the floor
credit nothing they credited before (END-7). Past the last buffer directive nothing is left to resume for, and a
switch resumes by burst count (`getBurstOrdinal()`, `getBurstStart()`, less the declared bursts).

When the new representation has no cycle for that index, the switch falls back to the beginning of
its cycle array, which restarts the video, and says so in a warning.

`getRemainingInitCycles(representation)` answers for the representation named rather than for the
one in use. `ScheduleController` picks the init path over the media path with this count, and it asks
before `StreamProcessor` has called `updateDefendedStreamInfo()` for the switch it is about to make,
so the state still describes the representation being left behind, which has no init cycles
remaining. Answering with that count sends the scheduler down the media path, and the new
representation's first media segment goes out before its init segment. Callers that mean
the stream in use pass no argument.

The functional test `dodge/player-quality-switch` covers the ordering end to end: it plays pinned to the lowest
representation, hands ABR back the wheel, and requires the first request for the representation ABR moves to be its
init segment. A scheduler that read the count for the representation in use would fail that assertion, its first
request arriving as a media segment. The resume point is pinned by the unit tests below rather than by that test,
because dash.js sets an explicit buffering time on the switch paths it exercises, which resolves the segment index
before the resume logic is consulted.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | preserves cycle counters across same-label re-queries |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | resumes the data sequence at the cycle for the last segment index requested |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | resumes at the start of the burst releasing that segment index, padding cycles included |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | resumes at the start of the window holding that segment index |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | resumes a carry-forward plan at the start of the group holding the earliest piece it needs, older segments as padding |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | fetches an older segment's cycles as padding, its buffer directive included |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a seek resumes a carry-forward plan at the start of the group holding the segment's earliest piece |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | waits for the next batch when a progressive stream has no cycle of the segment yet |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | two members of a set send the same requests after a switch in one member's trailing padding |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | two members of a set send the same requests after a switch in one member's trailing padding, the response at the cursor in |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a fast switch in trailing padding resumes where the switch did, as a longer member's |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | two members of a set with quality overrides send the same requests after a switch in one member's trailing padding |
| `dodge.DefenseRegistry.js` | trailing indices | a trailing buffer directive releases the next trailing index, from one past the last real segment |
| `dodge.DefenseRegistry.js` | trailing indices | reads a trailing index as a segment: the floor, the resume and the release match a longer member's at every cursor |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | two members of a set send the same requests after a seek |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | two members of a set send the same requests after a representation switch |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getResumeCycleIndex resumes at the start of the window holding the segment |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getResumeCycleIndex does not treat a selective release as a window start |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getResumeCycleIndex walks back from the first real cycle of the segment or a later one to the start of its group |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getResumeCycleIndex is -1 for a segment no real cycle names |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getBurstOrdinal counts the buffer directives before a position, and getBurstStart inverts it |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getResumeCycleIndex goes back the declared bursts when the stream declares prefetchBursts |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | two members that declare their prefetch send the same requests after a seek or a switch |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getResumeCycleIndex is the same for two set members whose real and padding cycles differ |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getReleasedFloor is the lowest segment whose buffer directive has not gone out before the position |
| `dodge.DefenseRegistry.js` | data cycle index normalization | getIncompleteFloor is the lowest segment with a real cycle at or after the position |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a second switch before any real request resumes where the first did |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a switch after a seek, before any real request, resumes where the seek did |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | two members send the same requests after two switches with no real request between them |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | two members of a set send the same requests after two switches in one member's trailing padding |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | starts over when the new representation has no cycle for that segment index |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | restarts the init sequence for the new representation |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | reports the incoming representation init cycles before the switch is applied |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | reports the remaining init cycles of the representation in use when it is unchanged |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | reports -1 for a representation the extended manifest does not cover |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | still reports 0 for a covered representation that needs no init cycles |

### SW-4 - ABR and a switch see the same thing in every member of a set

ABR decides at a point of the plan, from a buffer level, and what it decides changes where the plan resumes: all three have to be the same for every member of a set, whichever of its requests are real. A data cycle whose buffer directive releases a segment enables the quality check whether its own bytes are real or padding and whichever segment they belong to, so an early piece of a later segment that carries an earlier one's directive enables it; a cycle with no directive leaves it off (SW-2). The level ABR reads is the nominal one: `onBufferCycleLoaded` reports the level with the segment's duration variance taken out (PACE-6) at once, before anything reads the uncorrected value.

The switch that follows resumes from buffer directives alone (SW-3). Each request carries its cycle position, and the handler records, per representation, the position of the last data request whose response has arrived (`getLastCompletedCycle`), so a switch made with the cursor on a buffer directive already answered resumes at the next window rather than at the one that directive released. After a switch, a request for a segment already buffered resumes at the first window not buffered; after a seek, a segment already released is fetched again from the start of its window.

InsufficientBufferRule waits out the first segments after a start or a viewer's seek (`segmentIgnoreCount`) before it
votes. It counts them as their appends end, a moment each member's own segments set, so at the check after the last of
them it voted in one member and not in another. While a defense is active it counts the segments as they are
released (`MEDIA_FRAGMENT_LOADED`, which DodgeHandler fires at the buffer directive that releases each), at the same
point of the plan in every member.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | a buffer directive on an early piece of a later segment that releases a segment enables the quality check |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | a piece of a segment that carries no buffer directive leaves the quality check off |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | records the cycle position of the last completed data request per representation |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | reports the corrected level at once, after syncing the mock buffer |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | after a switch, a request for a segment already buffered resumes at the first window not buffered |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | after a seek, a request for a segment already released is fetched again from its window |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a switch with the cursor on an answered buffer directive resumes at the next window |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | requests carry their cycle position |
| `streaming.rules.abr.InsufficientBufferRule.js` | InsufficientBufferRule: the warm-up of a defended stream | counts released segments, not appends, while a defense is active |
| `streaming.rules.abr.InsufficientBufferRule.js` | InsufficientBufferRule: the warm-up of a defended stream | counts appends, not releases, while no defense is active |

### SW-5 - A home representation switch releases what the outgoing representation queued

A buffer window spanning several segment indices, or selective buffering deferring an index past a flush point, can still be open when ABR, a manual switch, or a track switch moves the home representation. Those queued segments are downloaded and assembled but belong to the representation being left, whose init segment is what the SourceBuffer needs in order to parse them. Dropping them leaves a hole no later cycle refetches, since `updateDefendedStreamInfo` resumes the incoming representation at the last segment index *requested*, not the lowest one still queued.

`DodgeDashHandlerOverride.updateDefendedStreamInfo()` announces the switch on `REPRESENTATION_SWITCHED`, scoped to its stream and media type and naming the representation being left. `DodgeHandler._onRepresentationSwitched()` releases the queued init and media chunks for that stream and media type, init first and media in segment index order (`_releaseOrder`), with ties keeping completion order.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | announces a change of home representation |
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | names the representation being left |
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | scopes the announcement to its stream and media type |
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | announces only once its own state is settled |
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | stays quiet while the home representation is unchanged |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | releases a segment the previous representation queued |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | releases several queued segments in segment index order |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | releases a queued init segment ahead of the media |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | marks a released request buffered so its duration variance is absorbed |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | leaves another media type alone |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | leaves another stream alone |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | is a no-op when the queue is empty |

### SW-6 - A re-requested init segment replays the defense's init cycles

A seek aborts the SourceBuffer, and `StreamProcessor` then calls `setInitSegmentRequired(true)` so the init segment is appended again. On a defended representation, the cycle sequence is how an init segment reaches the buffer, so `DodgeDashHandlerOverride.restartInitCycles()` rewinds `lastInitIndex` and reports the full init cycle count, and `getInitRequest()` serves the sequence again from the start.

`ScheduleController._getNextFragment` calls it only when the player asks for an init segment (`initSegmentRequired`, a representation that is not the last initialized one, or a track switch) *and* the representation reports 0 remaining cycles. A sequence that has not finished still reports `> 0` and is not rewound. Without the rewind the request is never made, the SourceBuffer is left without an init segment, and `initSegmentRequired` stays latched, since only `_initFragmentNeeded` clears it.

Only the init counter moves. `lastCycleIndex` and `lastSegment` describe where playback sits in the data cycles, which a re-init does not change. The vanilla `DashHandler` stub reports -1, so nothing here changes non-Dodge playback. A covered self-initialized stream reports 0 and stays on the media path, because it has no init cycles to replay.

At the end of the stream the replay is declined. dash.js's own end-of-stream handling seeks to the declared end, and when a member's video ends a hair before that end the seek lands outside its buffer and asks for the init again: two requests that would name such a member at the end of its session. So once the stream is past its native end or every cycle has been requested, and the playhead is within one segment of the stream's end, `restartInitCycles()` reports 0 and nothing is fetched. A seek back into content, or cycles still to request, replays the init cycles. `isDefendedPlanFinished()` says whether a defended stream has gone out in full (every cycle requested); `StreamProcessor` reads it to skip dash.js's seek fix, which would otherwise step the time back from a stream that is finished, not stuck in a gap, and loop with the gap controller. The vanilla `DashHandler` stub answers false. No unit test covers `StreamProcessor`'s use of it.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | reports the full init cycle count again |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | serves the first init cycle again |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | serves the whole sequence again, ending on the flushing cycle |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | leaves the data cycle position alone |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | reports -1 when no defense covers the stream |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | reports 0 for a covered self-initialized stream |
| `dodge.ScheduleControllerInitPath.js` | a defended representation that has used up its init cycles | replays its init cycles when the player asks for the init segment again |
| `dodge.ScheduleControllerInitPath.js` | a defended representation that has used up its init cycles | rewinds the cycle sequence exactly once for one such request |
| `dodge.ScheduleControllerInitPath.js` | a defended representation that has used up its init cycles | takes the media path while no init segment has been asked for |
| `dodge.ScheduleControllerInitPath.js` | a defended representation that has used up its init cycles | stays on the media path when rewinding yields no cycles |
| `dodge.ScheduleControllerInitPath.js` | a defended representation with init cycles still to send | takes the init path without being asked for an init segment |
| `dodge.ScheduleControllerInitPath.js` | a defended representation with init cycles still to send | does not rewind a sequence that has not finished |
| `dodge.ScheduleControllerInitPath.js` | vanilla playback, where the DashHandler stub reports -1 | takes the init path when an init segment is required |
| `dodge.ScheduleControllerInitPath.js` | vanilla playback, where the DashHandler stub reports -1 | takes the init path when the representation is not the initialized one |
| `dodge.ScheduleControllerInitPath.js` | vanilla playback, where the DashHandler stub reports -1 | takes the media path once the representation has been initialized |
| `dodge.ScheduleControllerInitPath.js` | vanilla playback, where the DashHandler stub reports -1 | never rewinds, since there are no cycles to rewind |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | does not replay after the plan is out and the playhead is at the end |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | does not replay once playback is past the end either |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | replays for a seek back into content after the plan is out |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | replays at the end while cycles remain |
| `dodge.ScheduleControllerInitPath.js` | a defended representation that has used up its init cycles | hands the current representation to the rewind |
| `dodge.DodgeDashHandlerOverride.js` | A finished plan at the end of the stream | is not finished while cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | A finished plan at the end of the stream | is finished once every cycle has been requested |
| `dodge.DodgeDashHandlerOverride.js` | A finished plan at the end of the stream | is never finished for a stream no defense covers |
| `dash.DashHandler.js` | Dodge override stubs | isDefendedPlanFinished() is present and false |
| `streaming.StreamProcessor.js` | Dodge: seeks and a defended stream whose plan has gone out | a plan that has not gone out: the time is moved past what dash.js takes for a gap |
| `streaming.StreamProcessor.js` | Dodge: seeks and a defended stream whose plan has gone out | a plan that has gone out: nothing is moved, the stream finishes |

### SW-7 - A segment fetched again after a resume replaces the buffered copy when it is a better one

A resume walks back to a burst boundary every member of the set shares with prefetchBursts (SW-3), so it fetches again the cycles of segments the player already has, as padding: their bytes are discarded and their buffer directives release nothing. After ABR's startup switch, that refetch is the top rung's copy of the first segment, which arrives before the start level lets playback begin, while the buffer holds the lowest rung's. So the copy downloaded anyway is used: `DodgeDashHandlerOverride` marks a demoted cycle (`request.demoted`, and `request.demotedFull` on the one that completes its segment), `DodgeHandler` keeps a demoted segment's pieces aside and, once they cover it from its first byte, hands the whole segment to the buffer controller (`appendUpgrade`), which appends it in place of the buffered copy when it is from a representation of higher bandwidth and the decoder cannot have read it yet. It goes straight into the SourceBuffer, behind the releases queued, so no append event fires and neither the scheduler nor the mock buffer hears of it: the responses stay padding in every event, and the plan's requests and timing do not change. A lower or equal copy, one from an alternate representation (`quality`), and one not whole are not appended.

Two guards keep a better copy from disturbing what plays. The decoder: before playback begins, or resumes after a seek of the viewer's, a copy goes in anywhere short of its segment's end; once playback is under way, only while the playhead is at least `UPGRADE_LEAD_IN_SECONDS` (0.5 s) short of the segment's start, since Chrome decodes ahead of the playhead and replacing frames it has read stands the picture until a keyframe it can use. The next segment: the copy must end where the next buffered segment begins. On encodes whose rungs do not share frame boundaries, a higher rung's segment ends after a lower rung's next one begins, and overwriting that segment's first frame takes it out of the buffer (the buffer's end falls back by a segment); a first frame the hole closer moved back (PLAY-2) is overrun the same way. While the next segment is buffered from another representation, or moved back, the copy is held, and it goes in right behind that segment's own better copy from the same representation, so the segments of a refetch land from the last one back. A held copy the playhead comes near is dropped, and a reset forgets them all.

No append event announces a better copy, so the mock buffer does not hear of it, but where the copy ends later than the copy it replaces (another rung's frames end elsewhere), the buffered time grows, and the level the scheduler reads would grow with it. Which copies go in depends on each member's holes (the second guard holds a copy while the next segment is moved back), so under a varying rate the members of a set would pace their requests by their holes. What a copy adds to the buffered time, the last step of the sink's trace, is therefore taken out of the mock buffer, and the level is what it would be without the copy.

While a copy goes in, the buffer read at the playhead ends inside the segment it replaces: as the copy's first frame goes in, MSE takes the buffered copy's frames out up to the next keyframe, and the copy's own frames come in one by one. A defended stream's level read then falls by up to a segment for as long as the append takes, which each member's own bytes set, and the scheduler, dash.js's dynamic ABR strategy (each level reported is a sample that can move it between BOLA and the throughput rule) and the playhead clock (PACE-11) all read it. So while the append is under way, the real buffered length `BufferController._updateBufferLevel` asks for (`_getRealBufferLengthInSeconds`) and the buffered end the clock is told bridge that hole, to the end of what is buffered from the segment's end on, or to where the buffer ended when the append began. A buffer that ends short of the segment is left as it is.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | marks the cycles of a segment the player already has as demoted, and the one that completes it (SW-7) |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted > a refetched segment | goes to the buffer controller whole once its last piece is in, and its responses stay padding |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted > a refetched segment | is not passed on as an upgrade when its first bytes were never fetched again |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted > a refetched segment | is not passed on as an upgrade when it came from an alternate representation |
| `dodge.DodgeHandler.js` | _concatPartialSegments via _onFragmentLoadingCompleted > a refetched segment | keeps a padding cycle out of it |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | appends a better copy straight into the SourceBuffer |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | keeps the buffered copy when the refetch is no better |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | keeps the buffered copy once the playhead has passed the segment |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | appends nothing for a segment it never appended |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | an upgraded copy is what a later refetch is measured against |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | before playback begins, appends a better copy of the segment the playhead stands at |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | until playback resumes after a viewer's seek, appends a better copy at its target |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | takes out of the mock buffer what a better copy adds to the buffered time, so the level stays where it was |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | leaves the mock buffer alone where a better copy adds nothing to the buffered time |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | once playback is under way, appends no better copy of a segment the playhead is within half a second of |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | holds a better copy while the next segment is buffered from another representation |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | appends a held copy once the next segment is upgraded to its representation, the later segment first |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | drops a held copy the playhead comes near before the next segment is upgraded |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | holds a better copy while the next segment has its first frame moved back to close a hole |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | forgets a held copy on reset |
| `dodge.DodgeBufferControllerOverride.js` | upgrades > while a better copy goes in | bridges the hole its append leaves in the segment it replaces, so the level does not fall |
| `dodge.DodgeBufferControllerOverride.js` | upgrades > while a better copy goes in | bridges it up to where the buffer ended when the append began when nothing follows the segment |
| `dodge.DodgeBufferControllerOverride.js` | upgrades > while a better copy goes in | bridges nothing short of the segment it replaces |
| `dodge.DodgeBufferControllerOverride.js` | upgrades > while a better copy goes in | tells the playhead clock the buffer ends where it ended before |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | takes the real buffered length from the buffered ranges unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | adds the real buffered length the hook gives to the level |

### SW-8 - A prefetching stream switches up only once its buffer covers the refetch

A stream that declares `prefetchBursts` resumes that many bursts back on a switch (SW-3), and nothing new reaches its buffer until the burst that releases the first segment not yet released has gone out: every cycle from the resume point to that buffer directive is fetched first, one request at a time, each after the runtime's wait. Under a varying rate (about 1 to 10 Mbit/s), that refetch can outlast the buffer at a switch up: playback stalls, and the next drop switches down with a refetch of its own, so an unguarded defense prefetching ten bursts would stand still for minutes of a title, where undefended playback and a defense without prefetching do not stall.

`utils/SwitchCost.js` (`getSwitchDryTimeInSeconds`) prices a switch from the plan: the cycles from the new representation's resume point (`getResumeCycleIndex`, for the segment `getReleasedFloor` gives at the cursor) to the buffer directive that releases that segment (`getReleaseCycleIndex`), each costing the mean of the runtime's wait (`scheduleWaitBase` and half of `scheduleWaitRandom`), ABR's latency and its bytes (`getCycleBytes`) at ABR's safe throughput. `DodgeHandler.shouldHoldSwitch` holds a switch up while ABR's buffer level does not cover that time and a segment more, once playback has begun. `AbrController.checkPlaybackQuality` then switches to the highest representation between those whose switch the buffer covers, or stays. A switch down does not wait, since staying drains the buffer faster; nor does one before playback has begun while a start level (`streaming.buffer.initialBufferLevel`) holds playback through the refetch, which then only lengthens the startup; nor one of a stream without `prefetchBursts`, which resumes at the burst of the segment it needs. Without a start level, playback begins with the first segment, so a switch just before it stalls it as one just after does. Without an end to a range, or without a throughput, nothing is held on that account.

A switch restarts the new representation's init sequence (SW-3), and its init cycles go out before any data cycle, so the price counts them too. A switch made while a resume's refetch is under way resumes for the floor that refetch is for, not for the floor at its own cursor (SW-3), and ABR is consulted at the refetch's buffer directives too (SW-2). The guard prices such a switch from that floor (`DashHandler.getSwitchFloor()` of the stream ABR asks about, a period loading while another plays included, the floor the last resume was made for, read off buffer directives, so the same in every member): from the cursor, the refetch of a stream with deep prefetch that resumes at the plan's start would be priced shorter than it is. `src/dash/DashHandler.js` carries a stub for it, as for every method the override answers: FactoryMaker merges an override method only where DashHandler has one of that name, and a test checks that each has, since a unit test that calls the override directly cannot see a missing stub.

Once the last buffer directive has gone out, nothing being left to release, a segment or a trailing index (SW-3), every switch waits, of any defended stream and either way. Nothing new can come of it, and the new representation's init, which the runtime does not fetch again once its plan is done (SW-6), would never come: the stream would not end. Every member of a set reaches that point at the same request.

**A member in its trailing padding switches where a longer member of its set does.** A shorter member releases its last segment while a longer one at the same cursor still has content, so a guard that held every switch from a member's own last segment would let the longer member switch (and, with `prefetchBursts`, refetch) where the shorter one waits, which shows where the shorter's content ends. A trailing buffer directive therefore releases a trailing index (SW-3): the guard prices a trailing member's switch as it prices a longer member's at the same cursor, from the same bursts, and holds every switch only past the last buffer directive; the switch resumes for the same burst; the trailing phase goes on through the refetch (END-1); and each trailing index is credited once (END-7).

Every input is the same for every member of an anonymity set: the buffer level ABR reads (measured against the playhead clock, PACE-11), its throughput, the plan's positions and sizes, and the cursor's buffer directives. Members' content lengths differ by the few bytes header accounting gives each to reach one wire size, which moves the price by microseconds, far below the noise of a throughput estimate.

A real cycle without a range, which fetches its segment whole, is not priced: `getCycleBytes` has no bytes for it, and the guard holds nothing on its account, where a ranged padding cycle of the same size in another member's plan is priced.

| File | Suite | Test |
|---|---|---|
| `dodge.SwitchCost.js` | Dodge switch cost | fetches every cycle from the resume point to the buffer directive that releases the first segment not yet released |
| `dodge.SwitchCost.js` | Dodge switch cost | reads the plan alone: members whose cycles differ in what is real and what is padding cost the same |
| `dodge.SwitchCost.js` | Dodge switch cost | costs nothing to wait for once every segment is released, as in trailing padding |
| `dodge.SwitchCost.js` | Dodge switch cost | does not guess the size of a range without an end |
| `dodge.SwitchCost.js` | Dodge switch cost | does not guess without a throughput |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | holds a switch up, once playback has begun, while the buffer does not cover the refetch and a segment |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | prices a switch made during a refetch from the floor that refetch resumes for, not from the cursor |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | prices a switch from the floor of the stream it is asked about, not the playing stream's |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | getSwitchFloor is the floor the last resume was made for, until a seek |
| `dodge.DodgeDashHandlerOverride.js` | DodgeDashHandlerOverride | every method it answers is one DashHandler has, so FactoryMaker merges each |
| `dodge.SwitchCost.js` | Dodge switch cost | counts the new representation's init cycles, which a switch fetches first |
| `dodge.SwitchCost.js` | Dodge switch cost | does not guess the size of an init cycle without a range |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | never holds a switch down: staying would drain the buffer faster |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | never holds before playback has begun while a start level holds playback through the refetch |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | holds a switch up before playback has begun without a start level, since playback begins with the first segment |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | never holds a stream without prefetchBursts, which resumes at the burst of the segment it needs |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | holds every switch, down too, once every segment has been released |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | holds a switch of a stream without prefetchBursts once every segment has been released |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | answers alike for a member in its trailing padding and one with a segment still to release |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | holds every switch in both once no buffer directive is left |
| `dodge.SwitchCost.js` | Dodge switch cost | prices a member in its trailing padding as a longer member at the same cursor, by the bursts they share |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() with Dodge's switch guard | switches as the rules say when the guard holds nothing |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() with Dodge's switch guard | switches to the highest representation in between whose switch the buffer covers |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() with Dodge's switch guard | stays when every switch up waits |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() with Dodge's switch guard | switches as the rules say without Dodge |
| `dodge.SwitchCost.js` | Dodge switch cost | a whole-segment cycle without a range is not priced, where a ranged padding cycle of the same size is |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() with Dodge's switch guard | hands the guard the buffer level the scheduler reads, and ABR's throughput and latency |

---

## The end of the plan

### END-1 - `getIsTrailing()` correctly reflects the trailing phase

The phase begins one cycle earlier than `request.trail` does: as soon as the last content cycle has been requested, because every cycle after it is padding. A progressive stream is excepted, see PROG-5.

A switch in the phase does not end it. Its refetch can reach back to content cycles (SW-3), but every segment has been released, and what the phase has credited stands: while the floor of the last resume is a trailing index, `getIsTrailing()` and every request's `trail` stay true until the last cycle has been requested. Following the cursor alone, a trailing member's refetch that reaches back into content would end the phase and throw away its credit (END-9).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsTrailing() returns false before any cycles are consumed |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsTrailing() returns true when lastCycleIndex == maxNoPad and trailing cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a switch in trailing padding whose refetch reaches back into content stays in the trailing phase |

### END-2 - Segment downloading is not marked complete during trailing

`isLastSegmentRequested()` returns `false` while padding cycles remain, preventing the player from declaring the stream finished prematurely. After a switch in the trailing padding, no real cycle is requested again, so the segment last requested is not known to the new representation; the stream reports its last segment requested at the end of the plan all the same, every segment having been requested before the switch.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | isLastSegmentRequested() returns false when cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | isLastSegmentRequested() returns true when lastCycleIndex reaches the last cycle |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a member that switches in its trailing padding reports its last segment requested at the end of the plan |

### END-3 - The schedule timer continues during trailing; the player appears to be buffering

`_shouldClearScheduleTimer()` returns `false` when the parent would clear the timer but `dashHandler.getIsTrailing()` is true, keeping the schedule loop alive so padding cycles continue to be requested. STALL-5 outranks this: a stream stalled by a download failure stops scheduling, padding included.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns true (clear timer), during trailing: returns false (keeps timer for padding downloads) |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns true (clear timer), not trailing: returns true (clears normally) |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns false (keep timer), not trailing: returns false |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns false (keep timer), during trailing: still returns false |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | dashHandler absent: falls back to parent result without crashing |

### END-4 - Buffering completion is deferred until the trailing cycles are done

`BufferController` concludes that the period is fully buffered as soon as the buffered range reaches the period end, which happens when the last content segment is appended. On a defense whose data cycles cover the whole presentation, that is *before* any trailing padding has gone out, and `ScheduleController.startScheduleTimer()` refuses to arm a timer on a completed buffer, so the phase would never start. `getIsBufferingCompleted()` therefore answers `false` for the length of the phase. `Stream` reads the same getter, so `mediaSource.endOfStream()` is held back with it.

The deferral outlives `getIsTrailing()`, which goes false when the *last* trailing cycle is requested rather than when its response arrives, and a seek out of the phase does not lift it. Only the release in END-5 does. `reset()` clears it. END-3 keeps the timer alive once it is armed; this requirement is what lets it be armed at all.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | reports the parent answer verbatim when the defense never trails |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | hides the parent completion while the trailing phase is running |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | keeps hiding it after the last trailing cycle is requested, while its response is in flight |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a seek out of the trailing phase does not lift the deferral |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | reset() clears the deferral a finished trailing phase left behind |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | defers again when a second trailing phase begins after the first one finished |

### END-5 - The final trailing padding response hands buffering completion back

`BufferController._checkIfBufferingCompleted` fires `BUFFERING_COMPLETED` only on the transition of its own private flag, and that transition already happened while END-4 was hiding it. Nothing fires it a second time, so `Stream` would never re-evaluate and the stream would never end. A trailing padding response arriving after the handler has left the trailing phase is the last one, and it releases the completion, writing the value the parent already holds back to it so that the event fires a second time. It releases once per phase, only when the parent had in fact completed, and never for a defense that did not trail. A phase entered after a seek is released the same way. A release that only fired once per session would leave the stream alive forever after a seek: the padding goes out, the cycles run out, and nothing ends the media source.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | reports the parent answer once the final trailing padding has landed |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | releases the parent completion on the final trailing padding so the stream can end |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | does not release on a trailing padding that is not the last one |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | does not release when the parent never completed buffering |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | releases only once even if further trailing padding arrives |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | does not release when the defense never trailed at all |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | releases again at the end of a second trailing phase so the stream can still end |

### END-6 - Buffering completion is held while cycles remain unrequested

dash.js may judge the period fully buffered before the plan has sent everything, for instance if the mock buffer runs ahead of the content it stands for (PACE-7 keeps it from banking the holes at rung changes), and the last content cycles would then never go out. `getIsBufferingCompleted()` therefore also answers `false` while the DashHandler has a cycle not yet requested (`hasUnrequestedCycles()`, which is false for a stream no defense covers and for a progressive one, PROG-4). The hold is released, by writing the parent's value back as END-5 does, on the first content or non-trailing padding response that arrives after the last request. It does not open the trailing phase, so gap handling stays dash.js's (END-10); when the plan ends in trailing padding, the hold leaves the completion to the trailing deferral (END-4), which releases it once at the final padding. `reset()` clears it.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | hides the parent completion while the handler has unrequested cycles |
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | does not release on a content cycle while cycles still remain |
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | releases the parent completion on the content cycle that arrives after the last request |
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | keeps hiding it after the last request until that response arrives |
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | releases only once |
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | does not release when nothing was hidden |
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | releases on a non-trailing padding cycle that arrives after the last request |
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | does not open the trailing phase, so gap handling stays vanilla |
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | leaves the completion to the trailing deferral, which releases it once at the final padding |
| `dodge.DodgeBufferControllerOverride.js` | completion held while cycles remain unrequested | reset() clears the hold |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | hasUnrequestedCycles() with no defended stream info, returns false |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | hasUnrequestedCycles() is false while progressive, with cycles left in the generated data |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | hasUnrequestedCycles() is true until the last cycle, trailing padding included, is requested |
| `dash.DashHandler.js` | Dodge override stubs | hasUnrequestedCycles() is present and false |

### END-7 - The mock buffer is incremented only when a trailing padding cycle itself contributes simulated time, and the level is reported at once

`onPaddingLoaded()` increments `currentMockBuffer` by `segmentDuration` when `e.buffer = true` and `e.trailingIndex` names a trailing index not yet credited in the phase. DodgeHandler sets `e.buffer = request.buffer === true && !hasDataSecondary`: if the trailing padding cycle with the buffer flag caused pending segments to be flushed (secondary events), `e.buffer` is set to `false` and the mock buffer is not incremented, since the real buffer received content. Only trailing cycles with no secondary events (pure padding) cause the mock buffer to grow. Non-trailing padding events (`e.trail = false`) do not affect mock buffer state.

The credit is reported when it is made (`updateBufferLevel()` after it), as an appended segment's level is (PACE-6). Otherwise, the level that includes it would go out only at the stream's next level update (a schedule tick of its own, a `timeupdate`, an append), and the audio scheduler, whose target reads the video level last reported, would read it without the credit in between (SET-4).

Each trailing buffer directive names the trailing index it releases (`request.trailingIndex` from the DashHandler override, carried on `PADDING_LOADED`; -1 for any other response; SW-3), and each index is credited once in the trailing phase. A switch in the trailing padding resumes bursts back and requests buffer directives again, as a longer anonymity set member's refetch requests segments it has buffered, and the content cycles such a refetch reaches release nothing new: neither adds to the mock buffer. Credited by index, it does not matter which of two requests for one buffer directive is answered first. A buffer directive that releases a real segment past the last real cycle is not a trailing buffer directive.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | e.trail = true, e.buffer = true, increments mockBuffer by segmentDuration and syncs to parent |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | e.trail = true, e.buffer = true, reports the credited level at once |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | credits each trailing index once: a buffer directive requested again after a switch adds nothing |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | padding buffer directive: PADDING_LOADED carries the trailing index it releases |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a trailing buffer directive names the trailing index it releases, requested again after a switch as before it |
| `dodge.DefenseRegistry.js` | trailing indices | a buffer directive that releases real segments after the last real cycle is not trailing |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | e.trail = true, e.buffer = false, does not increment mockBuffer |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | accumulates mockBuffer across calls |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | e.trail = false, does not call parent.setMockBuffer() |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | release: real segments released by a trailing-position padding flush are not trailing |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | padding buffer directive that releases pending media: PADDING_LOADED reports buffer false |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | padding buffer directive with nothing pending: PADDING_LOADED reports buffer true |

### END-8 - The mock buffer drains during trailing at playback rate, paced by the playhead standing still

`updateBufferLevel()` decrements `mockBuffer`, from the phase's start until the stream leaves it (END-9), by the time the playhead stood still since the phase began, to zero and no further. That is the playhead clock's standstill time (PACE-11): how long the clock stood where the buffer ends while it ran, which a longer member's playhead would have played on. It stands while the viewer pauses and follows the playback rate, as a longer member's playhead does, and neither a seek of the viewer's, a jump, nor the wait at its target for the release of its segment, which every member waits, counts as playing or standing; without a clock it is the wall clock less what the playhead advanced. While real content still plays, the real buffer drains through playback and the mock credit holds; once the playhead stands still at the end of real content, the credit drains as a longer member's level falls, so the scheduler's gate opens one fake segment per segment duration of playback and the padding cycles go out on the schedule the manifest describes. Where the credit runs out, a longer member's playhead would stand at the end of its own buffer too, so the standstill past it is not owed, and the next credit counts whole. A pause or a playback rate other than 1 in a shorter member's trailing padding then changes its traffic as it changes a longer member's. A seek of the viewer's within the buffer gives back what has drained: standing at the end of its content, the shorter member drained the credit as far as a longer member's playhead played on past that point, and the seek takes both playheads to its target, which gives the longer member that much more media ahead. Back, the shorter member then plays the media again, as a longer member does, and the credit drains once its playhead stands at the end of the real media again; forward, it drains from when the playhead gets there. The playhead clock counts the viewer's seeks and keeps its standstill at the last (`getSeekCount()`, `getStandstillTimeAtLastSeek()`).

The phase goes on after the last trailing cycle is requested, where `getIsTrailing()` goes false with nothing left to request, and the credit drains on to the plan's end. The audio scheduler's target is the video level last reported plus a second (SET-4), and audio's last trailing cycles can come after video's: with the mock buffer zeroed at video's last request, audio's last cycles waited until the audio's own credit had drained, about a buffer target after a longer member's went out.

The mock buffer carries the duration variance the content banked (PACE-6) through the phase, and the drain leaves it. A member whose media runs longer than the MPD says reaches the phase with a negative variance, and its real buffer reaches that much past the nominal end, so its level is a longer member's only with the variance in it; until the playhead reaches the end of the real media, the mock buffer can be negative. Floored at zero from the phase's start, the level read that much higher, and the member's trailing requests went out that much later than a longer member's.

The drain deliberately does not use `PlaybackController.getTimeSinceStreamEnd()`. That counts from the native end, which never comes when actual media falls a fraction short of the declared duration (the player waits instead), and it excludes stalled time, which the standstill at the end of real content is by definition.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | when not trailing, delegates to parent.updateBufferLevel() |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | when trailing, drains mockBuffer by the wall-clock time the playhead stood still |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | when trailing, clamps mockBuffer to 0 when the standstill exceeds the accumulated value |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | a standstill past the credit is not carried into the next credit |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | after the last trailing cycle is requested, the credit drains on |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | a negative variance carried into the trailing phase stays in the mock buffer |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | while the playhead advances, the mock buffer holds |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | only the time the playhead did not advance drains |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | a playhead that jumps backward does not credit the mock buffer |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | does not need the player to have reached the declared stream end |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | the trailing phase reads as open from its start until the stream leaves it |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | reset() closes the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a content cycle after the release closes the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a non-trailing padding after the release closes the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a seek out of the phase before the release keeps it open while the deferral stands |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing stays true while a buffer controller still holds the trailing phase open |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing is false once the buffer controller has closed the phase |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing is false once the active stream has finished buffering |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | the trailing drain stops while the viewer pauses, and goes on when playback does |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | the trailing drain runs at the playback rate |
| `dodge.PlayheadClock.js` | Dodge playhead clock | counts the time it stands where the buffer ends, at the playback rate, and not while paused |
| `dodge.PlayheadClock.js` | Dodge playhead clock | has stood still for no time before playback starts, nor while forgotten |
| `dodge.PlayheadClock.js` | Dodge playhead clock | counts neither a seek of the viewer's nor the wait at its target as standing still |
| `dodge.PlayheadClock.js` | Dodge playhead clock | counts a seek of the viewer's back within the buffer as no standstill, and stands again where the buffer ends |
| `dodge.PlayheadClock.js` | Dodge playhead clock | counts the seeks of the viewer's it takes, and keeps the standstill at the last |
| `dodge.PlayheadClock.js` | Dodge playhead clock | does not count a seek made before playback has started |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a seek of the viewer's back within the buffer in the trailing phase gives back what drained, and drains again once the playhead stands at the end |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | every seek of the viewer's back in the trailing phase gives back what drained since the one before |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a seek of the viewer's forward within the buffer in the trailing phase drains from when the playhead stands at the end |

### END-9 - The mock buffer resets when the stream leaves the trailing phase

Cycles that are not trailing padding, arriving after a seek out of the trailing phase, reset `mockBuffer` to zero and forget the phase's clock, clearing stale trailing state, and the trailing indices credited with it, so that a seek back into content credits them anew when the plan reaches its trailing padding again. A seek out of the phase leaves the handler not trailing with cycles still to request (`hasUnrequestedCycles()`). After the last trailing cycle is requested the handler is not trailing either, with nothing left, and the phase goes on (END-8). A seek to where nothing is buffered (`prepareForPlaybackSeek`, which StreamProcessor calls only then) resumes the plan in the content, so it resets the mock buffer at once, with the phase's clock and the credited trailing indices, and the phase is closed: with the playhead at the end of the content, the trailing credit is the whole level, within a segment of the target, where the scheduler does not request, and kept until a content cycle loaded it would keep that cycle from ever being requested. The phase begins when the last content cycle is requested (END-1), so that segment's append can end in it: the append adds the segment's variance to what the phase carries, and leaves nothing. The content cycles a switch in the trailing padding refetches are trailing (END-1), and reset nothing.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | e.trail = false after the trailing phase was entered, resets mockBuffer to 0 |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | the last content segment, appended after the trailing phase began, adds to the variance the phase carries |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | a trailing-phase padding response that releases no trailing index neither credits nor resets |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | leaving the trailing phase clears the credited indices, so the next phase credits them again |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a seek back into content ends the trailing phase, and the trailing buffer directives come again |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered > in the trailing phase | takes the trailing credit out of the level while padding is still to go out |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered > in the trailing phase | takes it out once the last trailing padding has gone out |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered > in the trailing phase | closes the phase once its last padding had gone out, so stalls are decided from real media |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered > in the trailing phase | credits the trailing indices again when the plan reaches its padding again |

### END-10 - No spurious seeks during trailing

Two complementary mechanisms prevent spurious seeks during the trailing phase:

1. **`DodgeGapControllerOverride._shouldJumpGap`** returns `false` while `DodgeHandler.isDodgeTrailing()` holds for
any jump but one to the next buffered range: the jump to stream end and the stall fix, preventing GapController from
seeking to stream end. This is the primary prevention mechanism. `isDodgeTrailing()` covers the whole phase, response
included: a stream processor counts as trailing while its handler's flag is set **or** its buffer controller still
holds the phase open (`isTrailingPhaseOpen()`, true until the final padding response arrives). A hole inside the
content still to play is jumped as at any other time: a shorter member of a set trails while up to a buffer target of
its real content remains, and a hole there left unjumped would freeze the picture to the end (PLAY-1). GapController
tells the hook which jump it is asking about (`{ isToNextRange }`). 2.
**`DodgeDashHandlerOverride.getSegmentRequestForTime`** intercepts any seek that does reach it (time within one
segment duration of stream end, with `getTimeSinceStreamEnd() > 0` **or every cycle already requested**) and routes
to `getNextSegmentRequest()` instead. This is a defense-in-depth fallback.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | during trailing: the jump to stream end and the stall fix are suppressed (no spurious seek) |
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | during trailing: a hole inside the buffered content is still jumped |
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | not trailing: returns true (gap jump proceeds normally) |
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | dodgeHandler absent: returns true (no crash, gap jumping unaffected) |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | dash.js jumps every gap |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | a hole ahead is asked about as a jump to the next range, and jumped when it answers yes |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | a stall short of the stream end is asked about as no jump to the next range, and nothing happens when it answers no |
| `dodge.DodgeDashHandlerOverride.js` | getSegmentRequestForTime during trailing phase | seek near stream end during trailing returns next padding cycle, not vanilla parent request |
| `dodge.DodgeDashHandlerOverride.js` | getSegmentRequestForTime during trailing phase | a seek to the stream end after every cycle was requested returns null, not a replay |
| `dodge.DodgeBufferControllerOverride.js` | merged into the real BufferController through FactoryMaker | every method the override returns is installed on the merged instance |
| `dodge.DodgeBufferControllerOverride.js` | merged into the real BufferController through FactoryMaker | the merged instance answers isTrailingPhaseOpen from the override |

### END-11 - Playback does not end during trailing

dash.js checks every 200 ms whether the playhead has reached the active stream's end and, if it has, signals the end of playback itself (`StreamController`'s playback ended timer, `PLAYBACK_ENDED`), for browsers whose element does not fire `ended`. A shorter member of an anonymity set reaches its own content end while its trailing padding still goes out, and a browser can let its playhead pass the period's end there: Firefox's, by a few milliseconds, where a member's media ends a little past it. Ended then, the player stopped with padding left (the last trailing requests rushed out, then none), and the traffic showed the member's own length, whether or not the page acted on the end. `StreamController._isPlaybackEndReached()` therefore answers no while `DodgeHandler.isDodgeTrailing()` holds, the whole phase, final response included (END-10); once the phase is over the stream ends as dash.js ends any other.

| File | Suite | Test |
|---|---|---|
| `streaming.controllers.StreamController.js` | Well initialized > Dodge: the end of playback while a defended stream trails | the end is reached once the playhead is at the period end |
| `streaming.controllers.StreamController.js` | Well initialized > Dodge: the end of playback while a defended stream trails | not while a defended stream is in its trailing phase |

---

## Plans generated during playback

### PROG-1 - Progressive flag validation and self-contained seed requirement

A stream entry may carry an optional `progressive` boolean (string `'true'`/`'false'` accepted and coerced; other values rejected). When `progressive` is true, the stream's data cycles are incomplete and will be extended at runtime (progressive defense generation). The initial data (seed) in a progressive stream may leave a non-padding segment index for a later batch to flush. The leftover indices are kept on the stream as `pendingIndices`, and `finalizeStream` refuses a stream that never flushes one. A complete manifest is still held to MAN-6: every index it introduces must be flushed.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | progressive flag validation | stream with progressive = true, true |
| `dodge.DefenseRegistry.js` | progressive flag validation | stream with progressive = false, true |
| `dodge.DefenseRegistry.js` | progressive flag validation | stream with progressive string "true", coerced to boolean, true |
| `dodge.DefenseRegistry.js` | progressive flag validation | stream with progressive string "false", coerced to boolean, true |
| `dodge.DefenseRegistry.js` | progressive flag validation | stream with non-boolean progressive (number), false |
| `dodge.DefenseRegistry.js` | progressive flag validation | stream with non-parseable string progressive, false |
| `dodge.DefenseRegistry.js` | progressive flag validation | progressive stream with self-contained data (all introduced indices flushed), true |
| `dodge.DefenseRegistry.js` | progressive flag validation | progressive stream with empty data (init-only seed), true |
| `dodge.DefenseRegistry.js` | progressive flag validation | progressive stream leaving an introduced index for a later batch, true |
| `dodge.DefenseRegistry.js` | progressive flag validation | a complete manifest is held to the same rule as a progressive batch |

### PROG-2 - Runtime append and finalize of progressive manifests

`appendDataCycles(label, period, cycles)` extends a progressive stream at runtime. The append is atomic and self-contained: the stream must exist and be progressive; every cycle is structurally validated on a clone (a failure changes nothing); `full` flags are computed over the batch alone, and a selective buffer array may only reference indices the batch names, so a segment's last cycle must ride in the batch that releases it (the generator's target defense cuts batches at buffer directives and refuses a plan that breaks this). An index the batch leaves unflushed is carried in `pendingIndices` for a later batch, which marks its last cycle `full` when it flushes it; earlier pieces were accumulated as partials like any other. On success, the cycles are appended with correct `full` flags, `maxNoPad` is recomputed, and the already-consumed prefix is never touched. A batch whose real data cycles name a representation whose init segment the stream's init cycles never fetch is refused (MAN-12). Because `getDefendedStreamInfo` returns the stored stream by reference, appended cycles are visible to the override immediately. `finalizeStream(label, period, paddingCycles)` requires the stream to exist, still be progressive and have no index still pending (a non-progressive or already-finalized stream is rejected, so a double finalize changes nothing); it appends optional trailing padding (which must be padding cycles), clears the `progressive` flag, and recomputes `maxNoPad`; after finalize, both `appendDataCycles` and a further `finalizeStream` fail.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles returns false when no stream matches the label |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles returns false when the stream is not progressive |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles returns false for an empty batch |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles rejects a batch with a real data cycle at a representation whose init the stream never fetches, changing nothing |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles accepts a real data cycle at a representation whose init the seed fetches |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles appends a self-contained batch and returns true |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles makes new cycles visible via the live stream reference |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles computes full flags over the batch alone |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles updates maxNoPad |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles carries an index left unflushed to the batch that flushes it |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | finalizeStream refuses a stream that left an index unflushed |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles rejects a buffer directive for a carried index whose last cycle came in an earlier batch |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles rejects a batch whose buffer array references an index outside the batch, changing nothing |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles rejects a structurally invalid batch, changing nothing |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles does not mutate the caller batch buffer array |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | finalizeStream returns false when no stream matches the label |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | finalizeStream clears the progressive flag and returns true |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | finalizeStream appends trailing padding and excludes it from maxNoPad |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | finalizeStream rejects a non-padding trailing cycle, changing nothing |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles returns false after finalizeStream |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | finalizeStream returns false on a second (double) finalize, changing nothing |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | finalizeStream returns false for a non-progressive (complete) stream |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles rejects a batch whose ranges leave a hole, changing nothing |
| `dodge.DefenseRegistry.js` | instance > progressive append and finalize | appendDataCycles accepts the same batch once its ranges tile the segment |

### PROG-3 - `DodgeHandler` exposes progressive append and finalize by delegation

`DodgeHandler.appendDataCycles(label, period, cycles)` and `DodgeHandler.finalizeStream(label, period, paddingCycles)` are thin pass-throughs to the corresponding `DefenseRegistry` methods, returning the registry's result unchanged. They are the in-module surface for progressive defense generation; `MediaPlayer.appendDodgeDataCycles` / `MediaPlayer.finalizeDodgeStream` expose them publicly (guarded by `playbackInitialized`, returning `false` when the Dodge module is not loaded). Because the registry stores the stream by reference, an accepted append is visible to the override on the next request with no further modifications.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | appendDataCycles appends a self-contained batch and returns true |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | appendDataCycles returns false for an unknown label |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | appendDataCycles returns false for a non-progressive stream |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | finalizeStream clears the progressive flag and returns true |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | finalizeStream appends trailing padding cycles |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | appendDataCycles returns false after finalizeStream |

### PROG-4 - The override stalls, and does not finish, while a manifest is progressive

When `defendedStreamInfo.progressive` is true, `getNextSegmentRequest` stalls (returns `null` without setting `mediaHasFinished`, not advancing `lastCycleIndex`) when playback runs off the end of the cycles generated so far - including the empty-data case - rather than declaring the stream finished. `isLastSegmentRequested` returns `false` while progressive. This reuses the existing missing-segment stall path, so the scheduler retries once the next batch is appended. After `finalizeStream` clears the flag, the override resumes normal finish behavior (serving any trailing padding, then ending).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | getNextSegmentRequest stalls (returns null, no parent call) when running off the end while progressive |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | isLastSegmentRequested returns false while progressive, even at the last generated cycle |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | getNextSegmentRequest with empty progressive data stalls instead of finishing |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | appended cycles become available to getNextSegmentRequest via the stream reference |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | after finalizeStream, getNextSegmentRequest finishes when running off the end |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | after finalizeStream with trailing padding, the padding cycles are downloaded then the stream finishes |

### PROG-5 - A progressive stream is never in the trailing phase

`request.trail` and `getIsTrailing()` both ask whether a cycle sits past all playable content, and both answer it from `maxNoPad` and the length of `data`. On a progressive stream, those describe the cycles generated so far, not the cycles the defense will end up with, so neither can answer the question until `finalizeStream` runs. Both therefore report false while `progressive` is set, the same guard `getNextSegmentRequest` and `isLastSegmentRequested` already apply (PROG-4).

What `finalizeStream` moves is the flag, not `maxNoPad`. It appends padding cycles only, and `computeMaxNoPad` advances on non-padding cycles alone. Padding sitting at the end of the generated data is therefore trailing or not according to when it is fetched: `trail` is false while the stream is progressive and true for that same cycle once it has been finalized. Both are right, because finalizing is what decides where the content ends.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests > a batch ending in padding is not the trailing phase | a padding cycle at the end of the generated data does not set trail |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests > a batch ending in padding is not the trailing phase | getIsTrailing() is false at the end of the generated data |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests > a batch ending in padding is not the trailing phase | an appended batch that ends in padding still does not set trail |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests > a batch ending in padding is not the trailing phase | finalizeStream turns the trailing phase back on |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests > a batch ending in padding is not the trailing phase | padding left over from a batch becomes trailing once the stream is finalized |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests > a batch ending in padding is not the trailing phase | padding already fetched before finalizeStream keeps trail false |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests > a batch ending in padding is not the trailing phase | a seek onto the last generated content cycle does not enter the trailing phase |
| `dodge.DefenseRegistry.js` | trailing indices | a progressive stream has no trailing index until it is finalized |

---

## What the members of a set share

### SET-1 - A plan played through the runtime goes out as written and buffers in order

The baseline for every comparison below. One member's plan goes out request-for-request, its init first, and its segments land in the SourceBuffer in segment order. Once the buffer has reached its target, a cycle group goes out each time the playhead has used one. If this fails, the comparisons that follow compare nothing.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | one member | sends its plan, init first, and buffers every segment in order |
| `dodge.AnonymitySet.js` | one member | fills its buffer to the target, then sends a cycle group as the playhead uses one |

### SET-2 - Members send the same requests: the same sizes, in the same order

At every position of the plan, both members send a request of the same wire size and receive a response of the same size, whichever of their requests are real, wherever their padding cycles are taken from (another representation's segment, REQ-11, as well as their own), whatever their URLs and ranges look like, and for audio as for video. That holds for plans that fetch each segment whole, that fetch it in overlapping pieces among padding cycles (REL-2), and that fetch the first piece of each segment in the burst before, where it carries the earlier segment's selective buffer directive (REL-4). The response sizes are the plan's (REQ, REL); the request sizes are the padding's (WIRE-2), which the members' URLs of different lengths do not reach.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members whose segments differ in size | send the same requests, of the same sizes, in the same order, at the same times |
| `dodge.AnonymitySet.js` | two members whose segments differ in size | every request of either member is one wire size, whatever its URL and range |
| `dodge.AnonymitySet.js` | two members with audio as well | send the same traffic of both media types |
| `dodge.AnonymitySet.js` | two members, one taking its padding cycles from another representation | send the same traffic |
| `dodge.AnonymitySet.js` | two members whose segments are fetched in pieces | send the same traffic when each segment is fetched in pieces among padding cycles |
| `dodge.AnonymitySet.js` | two members whose segments are fetched in pieces | send the same traffic when each burst carries an early piece of the next segment |

### SET-3 - Members send each request at the same moment, whatever their media's timing

With the same plan, the same network, and appends that take no time, every request of one member goes out at the same millisecond as the other's, through segments that run longer or shorter than the MPD says (PACE-6), a hole the hole closer closes (PLAY-2), holes it leaves, which playback waits out and seeks across (PLAY-1) at a cost to the real playhead the level never sees (PACE-11), a hole in the audio, which nothing closes, an element that reports its time at other moments (PACE-9), a cycle group one member fetches from another representation through the quality override's sandwich (REL-6), and a network too slow to keep up, where both stall with their real playheads at their own media's ends and the clock at the plan's (PACE-11, PLAY-3); and through these at once.

**The time a member's appends take does not move its requests.** Every append's completion would restart the schedule timer (`StreamProcessor._onBytesAppended`; `suppress` on a release is read by nothing, REL-5), and what a member appends after a buffer directive is its own: its segment's bytes, the hole closer's rewrite, the quality override's sandwich of three appends and two codec changes, or, in the trailing phase, nothing. A wait drawn afresh at each restart would send the request after a buffer directive the wait after those appends finished, a shift of the difference in append time at each buffer directive, accumulated over the session. An append that outlasts the wait would also send the next request at its own end, or a second request beside the first, and a tick before it ended would read a level without its segment, a poll from a set-mate whose append had ended. The tick after each response therefore comes at the response's time plus one draw and reads a level that counts the segment from its release (PACE-13); the comparisons below include a wait of 5 ms that one member's appends outlast and the other's do not.

**A first segment that takes longer to append.** The element starts playing once its first segment has gone in, a moment each member's own append sets; the playhead clock the level is measured against starts where playback is asked for, a moment the plan sets (PACE-11).

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members whose media differ in time | segments that run longer or shorter than the MPD says |
| `dodge.AnonymitySet.js` | two members whose media differ in time | a hole before a segment, which the hole closer closes |
| `dodge.AnonymitySet.js` | two members whose media differ in time | holes the hole closer leaves, which playback waits out and seeks across |
| `dodge.AnonymitySet.js` | two members whose media differ in time | an element that reports its time at other moments |
| `dodge.AnonymitySet.js` | two members, one fetching a cycle group from another representation | send the same traffic, the quality override and its sandwich of appends included |
| `dodge.AnonymitySet.js` | two members with audio as well | a hole in the audio, which nothing closes and playback waits out and seeks across |
| `dodge.AnonymitySet.js` | two members with audio as well | audio segments that run longer or shorter than the MPD says |
| `dodge.AnonymitySet.js` | two members on a network too slow to keep up | stall at the same point of the plan and send the same traffic |
| `dodge.AnonymitySet.js` | two members differing in everything at once | send the same traffic and show ABR the same thing until the shorter trails |
| `dodge.AnonymitySet.js` | the time a member's appends take | does not move its requests when its segments are larger |
| `dodge.AnonymitySet.js` | the time a member's appends take | does not move its requests when it overrides quality |
| `dodge.AnonymitySet.js` | the time a member's appends take | does not move its requests while it trails and the other appends |
| `dodge.AnonymitySet.js` | the time a member's appends take | does not move its requests when its append outlasts the wait and the other's does not |
| `dodge.AnonymitySet.js` | the time a member's appends take | shows ABR the same buffer level at the same moments when its append outlasts the wait |
| `dodge.AnonymitySet.js` | the time a member's appends take | does not move its requests when its first segment takes longer to append |

### SET-4 - A shorter member trails while a longer one plays, and their traffic is the same to its end

A member with fewer segments sends the rest of the plan as trailing padding (END) while a longer member still fetches content, and every request of either still goes out at the same moment: the trailing member's level falls by the time its playhead stands at the end of its content (END-8), the longer member's by the time its playhead plays, and the trailing credit stands in for the segment the longer member appends.

**With audio, the trailing member's audio requests go out with the longer member's.** A trailing padding response adds a segment of mock buffer (END-7), and the new level is reported at once, as an appended segment's is (PACE-6). The audio scheduler's buffer target is the video level last reported plus a second (`ScheduleController._getBufferTargetForAudio`). Were the credit reported only at the next level update, an audio tick between the trailing member's video buffer directive and that report would read the level before the credit, find audio full, and poll again; and that audio burst would go out 500 ms after the longer member's, at a point that shows where the member's content ends.

**A member's duration variance goes with it into the trailing phase.** A member whose last segments run longer or shorter than the MPD says has banked the difference in its mock buffer (PACE-6), which its level counts to the end of its content. The trailing phase carries it on (END-8), and the last content segment's append, which ends in the phase, does not end it (END-9). Zeroed there, the member's trailing requests went out the variance later or earlier than a longer member's. These tests poll every 20 ms, so a shift of any size shows; at dash.js's 500 ms, one shows only where it crosses a poll.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members of different length | the shorter trails while the longer plays, and their traffic is the same to its end |
| `dodge.AnonymitySet.js` | two members with audio as well | the shorter trails in both media types while the longer plays |
| `dodge.AnonymitySet.js` | two members with audio as well | the shorter trails in both media types through a wait of the longer's for video (pending) |
| `dodge.AnonymitySet.js` | two members of different length | the shorter trails while the longer plays, its last segments longer than the MPD says |
| `dodge.AnonymitySet.js` | two members of different length | the shorter trails while the longer plays, its last segments shorter than the MPD says |

### SET-5 - ABR is shown the same buffer level at the same moments in every member

ABR decides at buffer directives (SW-2), from a level measured against the playhead clock (PACE-11, SW-4), and its rules read the buffer state that follows that level (PLAY-3). While the plan has requests left, every member's ABR is consulted at the same moments, reads the same level, and sees its buffer state change at the same moments, through the differences SET-3 lists. After the last request a check can change nothing on the wire (SW-8 holds every switch once the last buffer directive has gone out), and a member whose playhead lost time to seeks finds its buffering complete a tick later than one whose did not, so checks after it are not compared.

**ABR is consulted at a trailing member's buffer directives.** Every data buffer directive turns the quality check on, whether or not it releases a segment (SW-2). In a shorter member's trailing phase, the directive that releases the longer member's next segment releases nothing, so a check only where a segment is released would consult ABR in one member and not the other.

**A member in its trailing padding switches where a longer one does.** A trailing buffer directive releases a trailing index, which the switch guard, the resume, and the trailing phase read as a segment (SW-3, SW-8, END-1, END-7). A guard that held every switch from a member's own last segment would let a longer member at the same cursor switch, and refetch, where the shorter could not, which shows where the shorter's content ends.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members whose segments differ in size | show ABR the same buffer level at the same moments |
| `dodge.AnonymitySet.js` | two members, one fetching a cycle group from another representation | show ABR the same buffer level at the same moments |
| `dodge.AnonymitySet.js` | two members of different length | ABR is consulted at the same buffer directives while the shorter trails |

---

## Summary

| Requirement | Tests |
|---|---|
| CFG-1 Dodge logs through the player's own `Debug` instance | 3 |
| CFG-2 Every Dodge module reads the player's own `Settings` instance | 5 |
| CFG-3 `dodge.strictMode` is validated and fails closed | 16 |
| CFG-4 An invalid `strictMode` enforces as `'max'` at both levels | 11 |
| CFG-5 The numeric `dodge` settings are validated and fail closed | 23 |
| CFG-6 The module runs wherever the player loads a source | 4 |
| CFG-7 The strict mode a defended source was accepted under holds until the source is dropped | 9 |
| MAN-1 Structural validation rejects malformed manifests | 70 |
| MAN-2 Init cycle validation enforces range, padding, and buffer flag rules | 34 |
| MAN-3 Init cycle quality validation and explicit buffer requirement | 17 |
| MAN-4 Data cycle validation enforces index validity, computes `maxNoPad`, and precomputes `cycle.full` | 31 |
| MAN-5 Assembled byte ranges must leave no gap | 16 |
| MAN-6 Every segment index is flushed by a buffer directive | 12 |
| MAN-7 Period field validation | 6 |
| MAN-8 A stream may declare how far ahead it fetches (`prefetchBursts`) | 4 |
| MAN-9 The registry stores and retrieves extended manifests by label | 5 |
| MAN-10 Period-scoped stream lookup for multi-period MPDs | 4 |
| MAN-11 Cycle index lookup | 4 |
| MAN-12 A real data cycle at another representation needs that representation's init segment among its stream's init cycles | 12 |
| SRC-1 `tryProcessExtendedManifest` parses JSON and returns MPD data or gracefully degrades | 4 |
| SRC-2 `strictMode` `'manifest'` or `'max'` refuses a source that is not an extended manifest | 12 |
| SRC-3 Below `'manifest'`, a source that is not an extended manifest raises no error | 1 |
| SRC-4 Turning strict mode off is reported | 1 |
| SRC-5 A refusal is reported to the application, not only to the log | 4 |
| SRC-6 A new source replaces the defense set | 18 |
| SRC-7 One post-parse gate is exposed to the dash.js core | 6 |
| SRC-8 A dynamic (live) MPD is rejected after parsing, in every strict mode | 19 |
| SRC-9 The extended manifest's references into the MPD are verified at load | 15 |
| SRC-10 Cycle segment indices must be ones the MPD can supply | 10 |
| SRC-11 MPD features that would make the plan's own traffic depend on the title are refused | 27 |
| SRC-12 A defended source the device cannot decode in full is refused | 5 |
| POL-1 Unshaped tracks and references are detected after parsing | 24 |
| POL-2 Representations needing byte-range discovery are reported, and refused under `'max'` | 16 |
| POL-3 Side channels are reported but never rejected | 5 |
| POL-4 A DRM key session during defended playback is reported | 3 |
| POL-5 `NEED_KEY` warns but does not block DRM in any mode | 2 |
| POL-6 CMCD during defended playback is reported | 3 |
| POL-7 `cacheInitSegments` changes nothing a defended stream sends | 7 |
| POL-8 A defended stream's long-form buffer target follows the length of its plan, not its declared duration | 16 |
| POL-9 Under `'max'`, the player's own settings that add requests are reported and left as the application set them | 7 |
| COV-1 A representation is defended when the registry holds its label | 6 |
| COV-2 The lookup is scoped to the representation's period | 3 |
| COV-3 With no defense in force, every request method delegates to dash.js | 6 |
| COV-4 `strictMode = representation` blocks undefended representations when an extended manifest is active | 8 |
| COV-5 `strictMode = manifest` blocks undefended representations identically | 6 |
| COV-6 `strictMode = max` blocks undefended representations identically | 5 |
| COV-7 Audio, fragmented text, and muxed streams are defended as video is | 16 |
| COV-8 `isDodgeActive` and `isDodgeTrailing` report defense status | 7 |
| REQ-1 Init cycles are downloaded in sequence with correct flags | 5 |
| REQ-2 Data cycles are downloaded in sequence with correct flags | 9 |
| REQ-3 Init-only (non-fragmented text) streams | 3 |
| REQ-4 Data-only (self-initialized) streams | 4 |
| REQ-5 `_generateInitRequest` constructs init requests correctly | 5 |
| REQ-6 `_getRequestForSegment` constructs data requests correctly | 6 |
| REQ-7 SegmentBase (byte range) content | 8 |
| REQ-8 SegmentTimeline content is addressed by index | 6 |
| REQ-9 Media URL tokens are expanded by the upstream template processor | 6 |
| REQ-10 Index lookups never request partial segments | 4 |
| REQ-11 Per-cycle quality override on data cycles | 12 |
| REQ-12 A quality override request is tagged with its home representation | 5 |
| REQ-13 `getLastSegment()` returns the override's segment during defended playback | 3 |
| REQ-14 `getNextSegmentRequestIdempotent` suppresses CMCD `nor`/`nrr` during defended playback | 4 |
| WIRE-1 Every request URL carries a cache-busting query value | 6 |
| WIRE-2 Request padding normalizes HTTP wire size to `[paddingLengthBase, paddingLengthBase + paddingLengthRandom]` | 31 |
| WIRE-3 Both loaders pad a request before dispatching it | 8 |
| WIRE-4 A relative request URL is resolved before it is measured and padded | 4 |
| WIRE-5 A retried request is measured after its duplicate query parameters are collapsed | 4 |
| WIRE-6 A `blob:` or `data:` source is never padded | 2 |
| WIRE-7 Only a defended source's requests are padded | 11 |
| WIRE-8 An unset `dodge.paddingLengthBase` is reported | 10 |
| REL-1 `_onFragmentLoadingCompleted` routes events based on cycle type | 8 |
| REL-2 `_concatPartialSegments` assembles byte ranges correctly | 12 |
| REL-3 `_createDataChunk` populates DataChunk correctly | 4 |
| REL-4 Selective buffer: an array buffer directive flushes only the matching pending segments | 10 |
| REL-5 Segments are released to the buffer in segment order, not download order | 7 |
| REL-6 A quality override segment is appended between init segment switches | 8 |
| REL-7 Dodge keeps every init segment it is handed, cleared only by `reset` | 8 |
| REL-8 The sandwich re-records the home representation as soon as the alternate init is appended | 6 |
| REL-9 Releases are appended one at a time | 9 |
| REL-10 `getStreamStats` returns correct counts | 3 |
| STALL-1 Request generation stalls without advancing when URL resolution fails | 3 |
| STALL-2 A cycle that names a segment the presentation does not contain stalls the stream | 3 |
| STALL-3 A failed download stalls the stream without corrupting state | 8 |
| STALL-4 A response longer or shorter than its declared range stalls the stream | 21 |
| STALL-5 A stalled stream is never scheduled again | 11 |
| PACE-1 Schedule delay is bounded to `[scheduleWaitBase, scheduleWaitBase + scheduleWaitRandom]` | 5 |
| PACE-2 The random walk delay is enforced on all scheduling paths during defended playback | 17 |
| PACE-3 Scheduling is scoped to the event's media type | 3 |
| PACE-4 Suppressed events skip scheduling | 2 |
| PACE-5 `_onPaddingLoaded` routes the event to the buffer controller | 2 |
| PACE-6 The mock buffer accumulates the duration variance of every buffered segment | 22 |
| PACE-7 A gap the gap controller will jump counts as buffered in the measured duration | 10 |
| PACE-8 The reported buffer level is never negative | 5 |
| PACE-9 The reported buffer level is refreshed on every schedule tick of a defended stream | 12 |
| PACE-10 A playhead standstill leaves the level alone | 4 |
| PACE-11 A defended stream's level is measured against the playhead a player without holes would have | 34 |
| PACE-12 `reset()` or leaving the trailing phase zeroes the mock buffer, and without a playback controller or DashHandler, the level is dash.js's own | 5 |
| PACE-13 The tick after a response, and the level it reads, do not depend on the appends that follow it | 24 |
| PLAY-1 A defended stream crosses a gap in the time the skipped media takes to play, then seeks across it | 21 |
| PLAY-2 A hole before a defended video segment is closed before the segment is appended | 28 |
| PLAY-3 A defended stream's playhead stalls with its media, not ahead of it | 29 |
| PLAY-4 A segment a rung change brings in overlapping the buffer near the playhead is moved to the buffer's end | 13 |
| SW-1 Unsupported ABR rules are disabled at module load time, and kept off | 7 |
| SW-2 The ABR quality check is enabled only at buffer events; it is disabled during all other downloads | 9 |
| SW-3 A home representation switch restarts the init sequence and resumes the data sequence | 36 |
| SW-4 ABR and a switch see the same thing in every member of a set | 10 |
| SW-5 A home representation switch releases what the outgoing representation queued | 12 |
| SW-6 A re-requested init segment replays the defense's init cycles | 27 |
| SW-7 A segment fetched again after a resume replaces the buffered copy when it is a better one | 26 |
| SW-8 A prefetching stream switches up only once its buffer covers the refetch | 27 |
| END-1 `getIsTrailing()` correctly reflects the trailing phase | 3 |
| END-2 Segment downloading is not marked complete during trailing | 3 |
| END-3 The schedule timer continues during trailing; the player appears to be buffering | 5 |
| END-4 Buffering completion is deferred until the trailing cycles are done | 6 |
| END-5 The final trailing padding response hands buffering completion back | 7 |
| END-6 Buffering completion is held while cycles remain unrequested | 14 |
| END-7 The mock buffer is incremented only when a trailing padding cycle itself contributes simulated time, and the level is reported at once | 12 |
| END-8 The mock buffer drains during trailing at playback rate, paced by the playhead standing still | 29 |
| END-9 The mock buffer resets when the stream leaves the trailing phase | 9 |
| END-10 No spurious seeks during trailing | 11 |
| END-11 Playback does not end during trailing | 2 |
| PROG-1 Progressive flag validation and self-contained seed requirement | 10 |
| PROG-2 Runtime append and finalize of progressive manifests | 24 |
| PROG-3 `DodgeHandler` exposes progressive append and finalize by delegation | 6 |
| PROG-4 The override stalls, and does not finish, while a manifest is progressive | 6 |
| PROG-5 A progressive stream is never in the trailing phase | 8 |
| SET-1 A plan played through the runtime goes out as written and buffers in order | 2 |
| SET-2 Members send the same requests: the same sizes, in the same order | 6 |
| SET-3 Members send each request at the same moment, whatever their media's timing | 15 |
| SET-4 A shorter member trails while a longer one plays, and their traffic is the same to its end | 5 |
| SET-5 ABR is shown the same buffer level at the same moments in every member | 3 |
| **Total** | **1401** |

The tables list 1,396 tests (one of them pending): 1,346 in the 14 files of
`test/unit/test/dodge/`, and 50 in dash.js's own test files that pin a hook the Dodge overrides
use or a change Dodge makes to dash.js's own code. The column above sums to 1,401 because five tests each pin two requirements and are listed
under both: `rejects an override group fetched after its index was flushed` under MAN-4 and MAN-6; `a complete manifest is held to the same rule as a progressive batch` under MAN-6 and PROG-1; `an index past the end of the timeline stalls without advancing` under REQ-8 and STALL-2; `release: real segments released by a trailing-position padding flush are not trailing` under REL-5 and END-7; `two segments released together are each measured by their own append` under REL-9 and PACE-6.