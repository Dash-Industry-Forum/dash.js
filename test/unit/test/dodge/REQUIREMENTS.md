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
- Traffic outside the plan, and settings to prevent it: POL-1 to POL-10
- Which streams the plan covers: COV-1 to COV-8
- Requests from cycles: REQ-1 to REQ-14
- Request URLs and wire size: WIRE-1 to WIRE-8
- From responses to buffered segments: REL-1 to REL-11
- When a cycle cannot be carried out: STALL-1 to STALL-5
- When requests go out: PACE-1 to PACE-15
- Keeping playback whole: PLAY-1 to PLAY-4
- ABR, switches, and seeks: SW-1 to SW-13
- The end of the plan: END-1 to END-14
- Plans generated during playback: PROG-1 to PROG-5
- What the members of a set share: SET-1 to SET-7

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
`utils/PlayerServices.js`, keyed by context so two players on a page keep their own log levels. The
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

`FactoryMaker.extend` keeps the first extension of a name, so an application that extends any of `DashHandler`, `BufferController`, `ScheduleController`, `GapController`, `StreamProcessor`, `InsufficientBufferRule`, `BolaRule`, `XHRLoader` or `FetchLoader` before the module registers silently leaves that part of the defense out. `registerExtensions()` reports each of the nine that is not the module's own; `tryProcessExtendedManifest` then refuses an extended manifest under every strict mode, and warns under `strictMode: false`.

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

The scan marks one cycle per **assembly group**. DodgeHandler's assembly (`concatPartialSegments`, `requests/SegmentAssembly.js`) matches accumulated pieces by segment index *and* by representation, so a cycle carrying a `quality` override forms its own group; `markAssemblyGroups()` keys on `_initQualityKey(cycle) + '|' + index`, the same way `checkInitCycles` (MAN-3) and `checkRangeContiguity` (MAN-5) do. Marking one cycle per index instead leaves the other group's responses accumulated in `partialSegments` and never assembled, where they stay for the life of the stream.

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

DodgeHandler's assembly (`concatPartialSegments`) sizes the assembled segment from the lowest range start to the highest range end and writes each piece at its own offset. A span no cycle covers is therefore appended to the SourceBuffer as zeros, with nothing reported. `checkRangeContiguity()` rejects a manifest whose cycle ranges leave such a hole, in both init and data cycles, and in a progressive batch appended through `appendDataCycles`.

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
| `dodge.DefenseRegistry.js` | range contiguity validation > rejected | a gap between pieces fetched last-first is rejected |
| `dodge.DefenseRegistry.js` | range contiguity validation > accepted | pieces fetched out of byte order that tile the segment are accepted |

### MAN-6 - Every segment index is flushed by a buffer directive

`cycle.full` assembles the pieces accumulated for an assembly group. What releases the assembled chunk to the SourceBuffer is the buffer directive, and there is no end-of-stream flush anywhere in `DodgeHandler`: the only things that drain `pendingInit` and `pendingMedia` are a later cycle whose buffer directive is active (REL-4), which releases them, and a home representation switch (SW-5), a replacement of the buffer (SW-9) or a seek that clears it (SW-13), which drop them. A segment index still pending when a stream's data cycles run out is therefore downloaded, assembled, and parked in `pendingMedia` for the life of the stream, holding its bytes and reaching no buffer.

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

`getDefendedStreamInfo(label, periodIndex)` matches streams by label and, when the stream has a `period` field, by period index too; it returns null when no stream matches the period. A stream without a `period` field matches any period, and is refused at load in a multi-period MPD (SRC-9). Without `periodIndex`, the first label match is returned.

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

`ManifestLoader` calls one function, `DodgeHandler.rejectParsedManifest()`, right after `parser.parse(data)`, and aborts the load when it returns true. The gates are composed inside `DodgeHandler`, so a new check on the parsed manifest needs no edit to the dash.js core. They run in this order: side channels (POL-3), which below `'max'` only warn and so are reported even when a later gate refuses; the dynamic MPD (SRC-8); MPD features that shape the plan's traffic (SRC-11); byte-range discovery and SegmentBase indexes (POL-2); unshaped tracks (POL-1); the extended manifest against the MPD (SRC-9, SRC-10); and media on the page's own origin (POL-10).

Gates run in order and stop at the first rejection. A manifest that is already refused will not be played, so the remaining gates have nothing to report on and do not add a second diagnostic for the same source.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | runs the dynamic gate |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | runs the gate for MPD features that shape the plan's traffic |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | runs the same-origin media gate |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | runs the range discovery gate |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | a static manifest addressed by a template passes every gate |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | stops at the first rejection |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate | a non-blocking warning still lets the manifest through |
| `streaming.ManifestLoader.js` | ManifestLoader | loads an MPD at the URL it came from |
| `streaming.ManifestLoader.js` | Dodge | an extended manifest is parsed as the MPD it embeds, resolved against its base URI |
| `streaming.ManifestLoader.js` | Dodge | a source the handler refuses is neither parsed nor loaded |
| `streaming.ManifestLoader.js` | Dodge | a manifest the gates after parsing refuse is not loaded |
| `streaming.ManifestLoader.js` | Dodge | a plain MPD the handler passes on loads as dash.js loads it |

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

1. Every `label` names a Representation, scoped by period as the runtime scopes it: an entry with a `period` is looked
   up only in that period, one without matches any. In a multi-period MPD an entry without a `period` is a mismatch,
   since it would serve its one plan to each period.
2. Every Representation that reaches `DashHandler` has a stream entry, checked through `getDefendedStreamInfo()`.
   Thumbnail adaptations bypass `DashHandler` and are excluded (POL-1). A sidecar (non-fragmented) text track is
   included: `StreamProcessor` asks `DashHandler.getInitRequest` for the whole file, so init cycles shape it (REQ-3),
   and without an entry it would be blocked at request time with no error (COV-4).
3. `stream.period` is within the MPD's period count.
4. Every init and data cycle `quality` resolves against the siblings of the representation
   its stream names - a string against their IDs, an integer against their count.

**Only references are checkable.** Cycle byte ranges are built from measured segment sizes, which the MPD does not carry, so nothing here can confirm them. They remain the defense designer's responsibility.

Unlike the side-channel gates, this is fatal in every mode that enforces anything, because a mismatch is a playback failure, not a leak. Under `strictMode: false` the check still runs and warns, since a defended representation still plays its plan there and a mismatch would stall it. All findings are reported in one message. SRC-10's indices are checked the same way.

The representation lists read here are the ones `DashParser` produced. `CapabilitiesFilter` later removes representations the device cannot decode, mutating the same manifest, but it runs from `StreamController` well after this gate. Checking before it is deliberate: the verdict is a property of the manifest rather than of the device it was opened on. What the device then removes is checked after the filter (SRC-12).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a manifest whose labels and coverage match is accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a label naming no representation is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a representation with no stream entry is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a period index beyond the manifest is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | an entry scoped to the wrong period is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a string quality naming no sibling is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a string quality naming a sibling is accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | an integer quality beyond the sibling count is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | an integer quality within the sibling count is accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | an init cycle quality is checked too |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD > an MPD of two periods | with an entry of no period is refused under representation |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD > an MPD of two periods | with an entry of no period is refused under manifest |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD > an MPD of two periods | with an entry of no period is refused under max |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD > an MPD of two periods | with an entry of no period is warned about under strictMode false |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD > an MPD of two periods | with an entry for each period is accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a thumbnail representation needs no stream entry |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD > a sidecar text representation | without a stream entry is refused under representation |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD > a sidecar text representation | without a stream entry is refused under manifest |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD > a sidecar text representation | without a stream entry is refused under max |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD > a sidecar text representation | with init cycles of its own is accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | manifest and max reject it as well |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | strictMode false checks and warns, refusing nothing |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | strictMode false is silent when the references resolve |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a template whose duration is not positive leaves the count open |

### SRC-10 - Cycle segment indices must be ones the MPD can supply

`rejectIfManifestMismatch` verifies the extended manifest's references into the MPD. A cycle's segment index is one of those references: an index past the end of a representation resolves to no segment, so no request is ever built for it and STALL-2 stalls the stream. Refusing at load turns that into a diagnosable failure before playback starts.

The count is the one dash.js computes for itself: `SegmentURL` entries for a SegmentList, the sum over `<S>` entries for a SegmentTimeline, and `ceil(periodDuration / segmentDuration)` for a SegmentTemplate with `@duration`, with period durations taken from `getRegularPeriods` so they match what the segment getters will use. Segment elements are resolved with the Representation over AdaptationSet over Period inheritance the spec defines.

Where the MPD does not settle a count, the check does not run: a SegmentBase representation whose indices come from a `sidx` the client has not fetched, a timeline with a negative `@r` running to the period end, or a template with neither a duration nor a timeline. Guessing there would refuse manifests that are correct, so the gate stays silent instead.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | cycles within the declared segment count are accepted |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | a cycle naming a segment index past the end of the presentation is rejected |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | the refusal names the index and the count |
| `dodge.DodgeHandler.js` | rejectIfManifestMismatch, extended manifest against the MPD | strictMode false warns about a cycle index past the representation's end |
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

Thumbnail tracks are left to POL-1, and sidecar text tracks to SRC-9. It runs right after SRC-8 in `rejectParsedManifest()` (SRC-7).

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

Thumbnail tracks, XLink references, and event streams with network side effects fetch bytes without passing through `DashHandler`, so no cycle describes them and their existence and timing are the title's: `ThumbnailTracks` uses its own loader, XLink resolution fetches external XML before playback starts, and the callback and reload event schemes fire a request at a time the manifest author chose. A DVB text track can also name a font, which the browser fetches (`FontFace`), unpadded, from an address the title chooses. `rejectIfUnshapedTracks()` reports all four from the parsed manifest, in one message naming the periods and representations involved: it rejects under `'manifest'` and `'max'`, warns under `'representation'`, and does nothing when strict mode is off. A sidecar subtitle is not among them: it goes through `DashHandler` as an init request, so its init cycles shape it (REQ-3), and SRC-9 refuses one with no stream entry.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > text tracks | a fragmented text track is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > text tracks | a sidecar text track is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > text tracks | a sidecar text track is not warned about |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > DVB font downloads | a text track whose font is downloaded is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > DVB font downloads | a text track whose font is downloaded is refused under manifest |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > DVB font downloads | a text track whose font is downloaded warns rather than rejects under representation |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > thumbnail tracks | a thumbnail track is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > thumbnail tracks | a plain video track is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > XLink | an xlink:href on a Period is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > XLink | the literal text "xlink:href" inside an element is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > event streams with network side effects | a callback EventStream is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > event streams with network side effects | a reload EventStream is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > event streams with network side effects | a callback InbandEventStream is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > event streams with network side effects | an InbandEventStream on a Representation is flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > event streams with network side effects | an SCTE-35 EventStream is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > event streams with network side effects | an ID3 metadata InbandEventStream is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > event streams with network side effects | the reload scheme with a value other than 1 is not flagged |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > event streams with network side effects | an event stream is refused under manifest |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > event streams with network side effects | an event stream warns rather than rejecting under representation |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > refused under manifest and max, warned under representation | thumbnails warn under representation |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > refused under manifest and max, warned under representation | thumbnails are refused under manifest |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > refused under manifest and max, warned under representation | XLink warns under representation |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > refused under manifest and max, warned under representation | XLink is refused under manifest |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > refused under manifest and max, warned under representation | several findings are reported in one message |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > strict mode gradation | max rejects and fires the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > strict mode gradation | manifest rejects and fires the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > strict mode gradation | strictMode false neither warns nor rejects |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest leaves MPD structure to the post-parse gate | a thumbnail manifest is accepted under max and judged after parsing |

### POL-2 - Representations needing byte-range discovery are refused, and SegmentBase representations under `'manifest'` and `'max'`

When an MPD does not pin `Initialization@range`, `SegmentBaseLoader` fetches bytes 0-1500, then 0-3000, then 0-4500, and so on until it finds `moov`. When it does not pin `SegmentBase@indexRange`, a comparable walk runs for `sidx`, with start offsets taken from the file's own box layout. Either way, the request sequence is a function of where those boxes sit in that particular file.

The requests themselves *are* padded: `SegmentBaseLoader` builds its loader through `FactoryMaker` (`URLLoader`), so it inherits the Dodge loader overrides. Their count leaks, though, and their byte ranges in the case of `sidx` walk. None of it is under cycle control; it comes from `SegmentsController` at representation setup, not from `DashHandler`, so the extended manifest cannot shape it.

`DodgeHandler.rejectIfRangeDiscovery()` refuses every representation in the parsed manifest that would trigger either probe, in every mode that enforces anything, since no plan can shape the probes; it does nothing when strict mode is off. It reads only the representations dash.js sets up through `SegmentsController` (video, audio, and fragmented text), so a thumbnail track, a sidecar text file, or an event message track is never probed and never refused here.

Publishing both ranges removes the walk but not the index: `SegmentsController` still fetches every SegmentBase representation's `sidx` at setup, one request per representation outside the plan, whose response, about 12 bytes a segment, gives away the title's length, which trailing padding exists to hide. `rejectIfRangeDiscovery()` refuses such a representation under `'manifest'` and `'max'` and warns under `'representation'`. One message names every representation of each kind.

Neither is a limit of the format, but neither is built: supporting SegmentBase would mean pinning the ranges in the embedded MPD, from the sizes measured to build the extended manifest, and fetching the index through init cycles, so that it is shaped as the init segment is.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > detection | SegmentBase with neither index range nor initialization range |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > detection | SegmentBase with an index range but no initialization range |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > detection | SegmentBase with an initialization range but no index range |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > detection | a BaseURL-only representation |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > detection | SegmentBase inherited from the AdaptationSet |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > detection | one unranged representation among several ranged ones |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > tracks dash.js never probes | a thumbnail track without an initialization is not refused under max |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > tracks dash.js never probes | a sidecar text file is not refused under max |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > tracks dash.js never probes | a thumbnail track without an initialization is not refused under manifest |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > tracks dash.js never probes | a sidecar text file is not refused under manifest |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > tracks dash.js never probes | a thumbnail track without an initialization is not refused under representation |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > tracks dash.js never probes | a sidecar text file is not refused under representation |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > tracks dash.js never probes | an adaptation set of no type dash.js plays is not refused |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > tracks dash.js never probes | a fragmented text track whose ranges are not pinned is refused |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > representations that need no discovery | SegmentTemplate with an initialization attribute |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > representations that need no discovery | SegmentList with an Initialization sourceURL |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > representations that need no discovery | no error is fired and nothing is warned |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > strict mode gradation | max blocks and fires the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > strict mode gradation | manifest blocks and fires the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > strict mode gradation | representation blocks and fires the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > strict mode gradation | strictMode false is silent |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > strict mode gradation | the diagnostic names the affected representation |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > strict mode gradation | the diagnostic names every affected representation |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > SegmentBase with both ranges pinned, whose index dash.js fetches at setup | max blocks and fires the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > SegmentBase with both ranges pinned, whose index dash.js fetches at setup | manifest blocks and fires the strict mode error |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > SegmentBase with both ranges pinned, whose index dash.js fetches at setup | representation warns and does not block |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > SegmentBase with both ranges pinned, whose index dash.js fetches at setup | strictMode false is silent |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > SegmentBase with both ranges pinned, whose index dash.js fetches at setup | SegmentBase inherited from the AdaptationSet is seen |
| `dodge.DodgeHandler.js` | rejectIfRangeDiscovery, SegmentBase detection > SegmentBase with both ranges pinned, whose index dash.js fetches at setup | beside an unranged representation, representation blocks for the unranged one |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate > with the tracks dash.js does not probe | a thumbnail track without an initialization plays under the default strict mode |
| `dodge.DodgeHandler.js` | rejectParsedManifest, the single post-parse gate > with the tracks dash.js does not probe | a sidecar text track with init cycles of its own passes every gate under max |

### POL-3 - DRM and DVB reporting are refused under `'max'` and reported below it

DRM license traffic (license and certificate requests) and DVB reporting (reports with per-request metrics) go to platform endpoints as raw requests the padding does not reach, and their count, timing, and payloads follow the title. `rejectIfSideChannels()` refuses a manifest that carries either under `'max'`, warns under `'representation'` and `'manifest'`, and does nothing when strict mode is off; both findings go in one message. It runs first in `rejectParsedManifest`, so its warnings are reported even when a later gate rejects the manifest. Content steering is refused separately, while it can act (SRC-11). Encryption the MPD does not declare (no `ContentProtection`) is found only during playback, where POL-4 and POL-5 report it.

Detection reads the parsed manifest: `ContentProtection` elements at period, adaptation, or representation level, and any `Metrics` entry carrying a `Reporting` child.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > side channels: refused under max, warned below it | ContentProtection is refused under max |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > side channels: refused under max, warned below it | ContentProtection warns about DRM under manifest |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > side channels: refused under max, warned below it | ContentProtection warns about DRM under representation |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > side channels: refused under max, warned below it | a urn:uuid: value outside ContentProtection does not warn about DRM |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > side channels: refused under max, warned below it | ContentSteering does not warn |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > side channels: refused under max, warned below it | nothing warns when strictMode is false |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > side channels: refused under max, warned below it | DVB Reporting is refused under max |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > side channels: refused under max, warned below it | DVB Reporting warns under manifest |
| `dodge.DodgeHandler.js` | rejectIfUnshapedTracks and rejectIfSideChannels, post-parse > side channels: refused under max, warned below it | both are named in one message |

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

### POL-6 - CMCD during defended playback is reported, and refused in header mode under `'max'`

When the player's settings turn CMCD on, a warning is logged, as client telemetry may leak content-identifying information. It follows what is in force, not `streaming.cmcd.enabled` alone: dash.js leaves CMCD off when the settings name no request type it supports or no key it implements (`CmcdModel.isCmcdEnabled()`), and `_isCmcdInForce()` applies the same rule to the settings Dodge reads (CmcdModel itself is not asked, since the Dodge bundle's own FactoryMaker would hand back a separate instance). CMCD the MPD turns on (`ClientDataReporting`) is refused while it can act (SRC-11).

In header mode (`streaming.cmcd.mode: 'header'`), the CMCD headers make the browser send a CORS preflight before each cross-origin request, which the padding does not reach, so under `'max'` a source loaded in header mode is refused. Query mode, whose parameters the padding measures with the URL, is only warned about.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD enabled with strict mode off: no CMCD warning |
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD enabled with strict mode representation: warns about CMCD |
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD disabled: no warning |
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD enabled but with no request type dash.js supports: no warning |
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD in header mode under max: rejects the manifest |
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD in header mode under manifest: warns and still accepts |
| `dodge.DodgeHandler.js` | CMCD warning in tryProcessExtendedManifest | CMCD in query mode under max: warns and still accepts |

### POL-7 - `cacheInitSegments` changes nothing a defended stream sends

With `streaming.cacheInitSegments` on, dash.js appends a cached init segment instead of requesting it when a representation needs it again (a switch back, a seek). A defended stream's init segments are its init cycles, which a switch or a seek replays (SW-3, SW-6), and which the schedule controller override replays once they have all gone out. The stream processor override never lets `StreamProcessor` use the cache (`_appendInitSegmentFromCache`) for a defended stream, so its init segment is requested whenever dash.js needs one. The setting therefore changes nothing a defended stream sends, and `tryProcessExtendedManifest` does not report it. Quality overrides do not depend on it either (REL-7).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeStreamProcessorOverride.js` | an init segment dash.js holds in its cache | a defended stream with init cycles left requests them, whatever dash.js has cached |
| `dodge.DodgeStreamProcessorOverride.js` | an init segment dash.js holds in its cache | a defended stream with none left requests its init segment, whatever dash.js has cached |
| `dodge.DodgeStreamProcessorOverride.js` | an init segment dash.js holds in its cache | a stream no defense covers appends the cached init segment and leaves the timer to its append |
| `dodge.DodgeStreamProcessorOverride.js` | an init segment dash.js holds in its cache | StreamProcessor alone appends the cached init segment, whatever the DashHandler reports about init cycles |
| `dodge.DodgeHandler.js` | cacheInitSegments in tryProcessExtendedManifest | cacheInitSegments enabled, multiple representations, strict: no warning |
| `dodge.DodgeHandler.js` | cacheInitSegments in tryProcessExtendedManifest | cacheInitSegments enabled, strict max: no warning |
| `dodge.DodgeHandler.js` | cacheInitSegments in tryProcessExtendedManifest | cacheInitSegments disabled, multiple representations: no warning |
| `dodge.DodgeHandler.js` | cacheInitSegments in tryProcessExtendedManifest | strictMode off: no warning even with cache enabled |

### POL-8 - A defended stream's long-form buffer target follows the length of its plan, not its declared duration

dash.js 5 raises the top-quality buffer target from `streaming.buffer.bufferTimeAtTopQuality` (30 s) to `bufferTimeAtTopQualityLongForm` (60 s) when the MPD declares at least `longFormContentDurationThreshold` seconds (600), by default. Burst timing would then depend on the declared duration, which the members of a set need not share. For a defended stream, the schedule controller override (`ScheduleController._isLongFormContent`) compares the plan's length with the threshold instead (`DodgeDashHandlerOverride.getDefendedPlanDurationInSeconds`): its segments and its trailing buffer directives, each counted at the representation's segment duration, which trailing padding makes the same in every member. The long-form target applies when that length is greater than the threshold. It never applies to a stream generated during playback, finalized or not, whose length is unknown when playback starts. A stream no defense covers keeps dash.js's rule, and `tryProcessExtendedManifest` has nothing to report.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | long-form buffer target in tryProcessExtendedManifest | threshold set to Infinity: no warning |
| `dodge.DodgeHandler.js` | long-form buffer target in tryProcessExtendedManifest | long-form target equal to the top-quality target: no warning |
| `dodge.DodgeHandler.js` | long-form buffer target in tryProcessExtendedManifest | strictMode off: no warning |
| `dodge.DodgeScheduleControllerOverride.js` | the long-form buffer target | buffers to bufferTimeAtTopQualityLongForm when its plan is longer than the threshold, whatever the declared duration |
| `dodge.DodgeScheduleControllerOverride.js` | the long-form buffer target | buffers to bufferTimeAtTopQuality when its plan is not longer than the threshold, whatever the declared duration |
| `dodge.DodgeScheduleControllerOverride.js` | the long-form buffer target | buffers to bufferTimeAtTopQuality when its plan's length is not known |
| `dodge.DodgeScheduleControllerOverride.js` | the long-form buffer target | reads the length of the plan of the representation playing |
| `dodge.DodgeScheduleControllerOverride.js` | the long-form buffer target | a stream no defense covers buffers to bufferTimeAtTopQualityLongForm for long-form content |
| `dodge.DodgeScheduleControllerOverride.js` | the long-form buffer target | ScheduleController alone follows the declared duration, whatever the DashHandler reports |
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

### POL-10 - Media on the page's own origin is refused under `'max'` and reported below it

The browser adds headers of its own after the padding has measured a request (WIRE-2). To a same-origin request, it adds the page's whole URL as `Referer` (under the default `strict-origin-when-cross-origin` policy) and the page's cookies; a cross-origin XHR carries the page's origin alone and no cookie. A page whose URL or cookies name the title therefore shows it in the length of every same-origin request.

`rejectIfSameOriginMedia()` reads where each representation's media requests go as dash.js resolves them (`getMediaOrigins()` in `src/dodge/manifest/MediaOrigins.js`): from the extended manifest's base URI, through the `BaseURL`s of the MPD, period, adaptation set and representation, to the segment template's or segment list's own URLs. Every `BaseURL` entry dash.js could fail over to is kept, and an absolute segment URL takes its requests elsewhere (`DashHandler._setRequestUrl()`). If any origin is the page's, it refuses the source under `'max'`, warns under `'representation'` and `'manifest'`, and does nothing when strict mode is off. It runs last in `rejectParsedManifest()`, so a source another gate refuses is refused for that gate's reason. Only a page served over HTTP or HTTPS is checked (`isOnPageOrigin()`): only those origins keep cookies and serve media. A page can avoid both headers itself (a `no-referrer` policy, no cookies on that origin), but the gate cannot see either, so it reports the origin.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | media on the page's origin is refused under max |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | media on the page's origin is warned about under manifest |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | media on the page's origin is warned about under representation |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | strictMode false is silent |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | media on another origin passes silently |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | a relative base URI resolves against the extended manifest's URL |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | an absolute BaseURL on another origin in every representation leaves the page's origin unused |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | an absolute BaseURL on the page's origin in one representation is refused under max |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | a BaseURL on the page's origin at the period applies to the representations below it |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | a protocol-relative BaseURL takes its requests to its own host |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | a relative BaseURL ahead of an absolute one at the same level is the one dash.js uses |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | an absolute segment template on the page's origin is refused whatever the BaseURL |
| `dodge.DodgeHandler.js` | rejectIfSameOriginMedia, media on the page's own origin | an absolute segment template on another origin leaves a base URI on the page's unused |
| `dodge.MediaOrigins.js` | getMediaOrigins | a source with no BaseURL goes to its base URI |
| `dodge.MediaOrigins.js` | getMediaOrigins | a relative BaseURL keeps the origin of the URL above it |
| `dodge.MediaOrigins.js` | getMediaOrigins | a protocol-relative BaseURL goes to its own host, with the scheme of the URL above it |
| `dodge.MediaOrigins.js` | getMediaOrigins | every absolute BaseURL at a level is a place dash.js may fetch from |
| `dodge.MediaOrigins.js` | getMediaOrigins | a level ends at its first relative BaseURL, as dash.js reads it |
| `dodge.MediaOrigins.js` | getMediaOrigins | an absolute segment template takes the requests it names away from the BaseURL |
| `dodge.MediaOrigins.js` | getMediaOrigins | a template that names its media only leaves the init segment at the BaseURL |
| `dodge.MediaOrigins.js` | getMediaOrigins | a segment list's absolute URLs are read too |
| `dodge.MediaOrigins.js` | getMediaOrigins | a representation addressed by byte range fetches from its BaseURL |
| `dodge.MediaOrigins.js` | isOnPageOrigin | an origin of the page's is found |
| `dodge.MediaOrigins.js` | isOnPageOrigin | another origin is not |
| `dodge.MediaOrigins.js` | isOnPageOrigin | a page loaded from a file is not checked |
| `dodge.MediaOrigins.js` | getMediaOrigins | a segment list's init segment on an origin of its own is one more place |
| `dodge.MediaOrigins.js` | getMediaOrigins | a segment list whose init segment names no URL fetches it from the BaseURL |

## Which streams the plan covers

### COV-1 - A representation is defended when the registry holds its label

`updateDefendedStreamInfo()` looks up the representation's ID in the defense registry. Returns `true` when found. The stream processor override calls it before every init and media request (`StreamProcessor._beforeSegmentRequest`, which does nothing in dash.js) and before an init segment would come from dash.js's cache. `reset()` clears override state and delegates to the parent.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | updateDefendedStreamInfo() returns true when stream is found |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | reset() clears state; with strictMode = false, subsequent getInitRequest() falls back to parent |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | updateDefendedStreamInfo() returns false for unknown label |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | updateDefendedStreamInfo() with same label across multiple calls preserves defense |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsDefended() returns true when defended stream info is set |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsDefended() returns false after reset with strictMode false |
| `dodge.DodgeStreamProcessorOverride.js` | BOLA's delay before a request | tells the DashHandler which representation a request is for before making it |
| `dodge.DodgeStreamProcessorOverride.js` | BOLA's delay before a request | StreamProcessor alone tells the DashHandler nothing before a request |

### COV-2 - The lookup is scoped to the representation's period

`updateDefendedStreamInfo(representation)` passes `representation.adaptation.period.index` to `getDefendedStreamInfo()`, enabling correct per-period defense data resolution in multi-period MPDs. When two periods share the same representation ID, each period's override instance receives its own defense data.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Multi-period support | updateDefendedStreamInfo resolves correct stream for each period |
| `dodge.DodgeDashHandlerOverride.js` | Multi-period support | updateDefendedStreamInfo returns false for unmatched period |
| `dodge.DodgeDashHandlerOverride.js` | Multi-period support | stream without period field matches any period |

### COV-3 - With no defense in force, every request method delegates to dash.js

With no extended manifest loaded and strict mode not applying, every request generation function returns the parent DashHandler's result, and `getIsTrailing()` returns `false`. The three reads StreamProcessor makes of the last requested segment, `getCurrentIndex()`, `getLastSegment()` and `repeatSegmentRequest()`, delegate too, since the override holds no segments for such a stream: buffering completion reads the index, and a request the abandon rule cancelled (a rule a plain stream keeps, SW-1) is repeated from the segment.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getInitRequest() with null representation, delegates to parent |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getInitRequest() with representation but no defended stream info, calls parent and returns its result |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getNextSegmentRequest() with no defended stream info, calls parent and returns its result |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getSegmentRequestForTime() with no defended stream info, calls parent and returns its result |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | isLastSegmentRequested() with no defended stream info, calls parent and returns its result |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest | getIsTrailing() with no defended stream info, returns false |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest > the segment an undefended stream requested last is dash.js's | getCurrentIndex() calls the parent and returns its index |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest > the segment an undefended stream requested last is dash.js's | getLastSegment() calls the parent and returns its segment |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest > the segment an undefended stream requested last is dash.js's | repeatSegmentRequest() calls the parent and returns its request |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest > through dash.js's DashHandler with the override merged in | getCurrentIndex() is the index of the segment dash.js requested last |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest > through dash.js's DashHandler with the override merged in | getLastSegment() is that segment |
| `dodge.DodgeDashHandlerOverride.js` | Fallback with no extended manifest > through dash.js's DashHandler with the override merged in | repeatSegmentRequest() requests that segment again |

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
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with extended manifest loaded but unknown label, repeatSegmentRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with extended manifest loaded but unknown label, getNextSegmentRequestIdempotent returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with extended manifest loaded and known label, defense still works normally |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = representation | with no extended manifest loaded, logs no error for a representation no defense covers |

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

`strictMode = max` behaves the same as `representation` and `manifest` at the per-representation level for defense-in-depth. Like `'manifest'`, it refuses unshaped tracks and SegmentBase representations (POL-1, POL-2), and it additionally refuses DRM and DVB reporting (POL-3).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with no extended manifest loaded, falls back to parent (hasContent() = false) |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded but unknown label, getInitRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded but unknown label, getNextSegmentRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded but unknown label, isLastSegmentRequested returns false without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded and known label, defense still works normally |

### COV-7 - Audio, fragmented text, and muxed streams are defended as video is

Video is the media type every other requirement is written and tested against, so it has no tests of its own here. Defended audio and fragmented text streams (init and data cycles both) behave as video does across all request generation functions, and fall back to dash.js when no extended manifest is loaded. A muxed representation would be defended by its single representation ID, which the tests below pin, though dash.js refuses a multiplexed adaptation set before any request (`Stream._isMediaSupported`, `MANIFEST_ERROR_ID_MULTIPLEXED_CODE`). A sidecar (non-fragmented) text track has init cycles alone (REQ-3), and a self-initialized stream has data cycles alone (REQ-4).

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

### REQ-5 - `generateInitRequest` constructs init requests correctly

The request builder's `generateInitRequest` (`requests/CycleRequestBuilder.js`, as dash.js's `DashHandler._generateInitRequest`) builds a `FragmentRequest` for init segments. `DashManifestModel` substitutes `$Bandwidth$` and `$RepresentationID$` into `representation.initialization` at parse time, so in practice this pass only resolves the `$$` escape, but it runs the same `processUriTemplate` call vanilla `DashHandler` makes rather than assuming that (see REQ-9). For SegmentBase representations (`representation.initialization = null`), there is no init URL to expand at all. Range overrides set `request.range` and `request.partial = true`; without a range override, `representation.range` is used with `partial = false`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | SegmentTemplate init: request has correct type, mediaType, and representation |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | init cycle with range override: sets request.range and partial = true |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | init cycle without range: uses representation.range and partial = false |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | SegmentBase init (initialization = null): still returns a valid request |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | init cycle with padding flag: sets request.padding = true |

### REQ-6 - `getRequestForSegment` constructs data requests correctly

The request builder's `getRequestForSegment` (as dash.js's `DashHandler._getRequestForSegment`) builds a `FragmentRequest` for media segments. Returns `null` for null segments. Token expansion is covered by REQ-9. For SegmentBase (`segment.media = null`), `segment.media` is null so expansion is a no-op. When `homeRepresentation` is provided, sets `homeRepresentationId` on the request.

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

The request builder's `getSegmentByIndex()` passes through to `segmentsController.getSegmentByIndex()` unchanged for every other addressing mode. For SegmentTimeline, it steps the getter's own cursor until the requested index is reached, returning `null` when the walk runs past the end of the timeline, and memoizes what the getter returns in a `WeakMap` keyed on the representation object (not its ID, which a multi-period MPD can reuse across periods with different timelines). Extended manifests reject dynamic MPDs, so a resolved timeline never changes underneath the cache.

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

When a data cycle carries an optional `quality` field, the DashHandler override's request builder (`resolveCycleRepresentation(currentRep, cycle)`, `requests/CycleRequestBuilder.js`) resolves an alternate sibling representation via `adapter.getVoRepresentations(currentRep.mediaInfo)` - by ID for strings, or by array index for numbers. Both `getNextSegmentRequest` and `getSegmentRequestForTime` then re-query `segmentsController.getSegmentByIndex(effectiveRep, ...)` so that URL template expansion (`$Bandwidth$`, `$RepresentationID$`) and the request's `representation` / `bandwidth` fields reflect the alternate quality. This lets a defense conceal a large segment's size by fetching it at a lower quality. The `lastSegment` cache reuse guard requires both the absence of `cycle.quality` and `lastSegment.representation.id === representation.id`, so a stale segment from a previous override cannot poison a subsequent non-override cycle at the same segment index.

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

`DodgeDashHandlerOverride` sets `request.homeRepresentationId` to the current (home) representation's ID when a data cycle's `quality` field resolves to a different representation. This tag propagates through DodgeHandler's assembly (`createDataChunk`) to the `DataChunk`, enabling `DodgeBufferControllerOverride` to detect quality override segments. Cycles without a quality override do not set this field.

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

The request builder's `_setRequestUrlWithCacheBuster()` resolves the request URL against the BaseURL the way vanilla `DashHandler._setRequestUrl()` does, then sets `queryParams[dodge.queryParam]` (default `padding`) to a short random string. `HTTPLoader` merges `queryParams` into the URL, and `applyRequestPadding()` later extends that same parameter to normalize wire size (WIRE-2).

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
| `dodge.DodgeDashHandlerOverride.js` | Request URL query parameter | no BaseURL resolved: an absolute media URL is requested as it stands, with the cache-busting parameter |

### WIRE-2 - Request padding normalizes HTTP wire size to `[paddingLengthBase, paddingLengthBase + paddingLengthRandom]`

`applyRequestPadding()` measures the URL + headers wire size and extends a query parameter (configurable via `dodge.queryParam`, default `'padding'`) so that the total equals `paddingLengthBase + Math.round(Math.random() * paddingLengthRandom)`. Disabled when `paddingLengthBase <= 0`. When the padding query parameter doesn't already exist in the URL, it is added and the overhead of `?key=` / `&key=` is accounted for. URLs are resolved before they are measured, and one that cannot be resolved at all is reported at error level (WIRE-4). Both length settings are read through `resolveNumericSetting()` (CFG-5), so an unusable value - negative, NaN, or a quoted number - resolves to 0 and is logged once per module load (misconfiguration is visible but not fatal). An unusable `paddingLengthBase` therefore disables padding through the same `<= 0` branch as an explicit 0,.

The tests compute the expected size from a written-out HTTP/1.1 request (request line, `Host`, the headers, the blank line), not from the measure the implementation uses.

The target is drawn from `[paddingLengthBase, paddingLengthBase + paddingLengthRandom]`, so only a request no longer than `paddingLengthBase`, padding parameter included, reaches every draw; a longer one goes out at its own length, which is the member's own URL and `Range` header. `applyRequestPadding()` reports whether the request reaches every draw (a URL it cannot resolve does not), and the loader overrides ask `DodgeHandler.refuseUnpaddedRequest()` about one that does not. In every mode that enforces anything, it is not sent: a media or init request stalls its stream (STALL-5), and a manifest request refuses the source. The first media or init request a stream refuses is reported as a `DODGE_STRICT_MODE_ERROR` on `Events.ERROR`, naming the setting, so that the player does not sit loading with nothing reported; the source is left as it is. Under `strictMode: false` the request goes out with a warning.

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
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest | under representation, a media request is refused and its stream stalled |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest | under manifest, a media request is refused and its stream stalled |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest | under strictMode false, the request goes out |
| `dodge.DodgeHandler.js` | refuseUnpaddedRequest | a refused media request is reported to the application once a stream, the source left as it is |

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

### WIRE-8 - An unset `dodge.paddingLengthBase` is refused

Wire size normalization is the only request-side defense Dodge performs, so `paddingLengthBase <= 0` leaves URL, `Range` header and CMCD lengths varying with the content. `tryProcessExtendedManifest()` refuses the source in every mode that enforces anything, and is silent when `strictMode` is `false`. The default is 1024, so this fires only on a deliberate override. The setting is read when a source loads; one lowered during playback takes effect at the next request.

The gate reads the setting through `resolveNumericSetting()` (CFG-5) rather than comparing the raw value. Every value that disables padding has to trip it, and a raw `<= 0` comparison catches only the literal 0 and negatives: `'abc' <= 0` and `NaN <= 0` are both false, so an unusable value would pass the one check that exists to catch "padding is off" and be accepted even under `'max'`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | paddingLengthBase 0 under representation: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | paddingLengthBase 0 under manifest: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | paddingLengthBase 0 under max: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | negative paddingLengthBase is treated as disabled: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | non-numeric paddingLengthBase under max: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | NaN paddingLengthBase under max: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | numeric string paddingLengthBase under max: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | non-numeric paddingLengthBase under representation: rejects the manifest |
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | paddingLengthBase set under max: accepted without warning |
| `dodge.DodgeHandler.js` | paddingLengthBase refusal in tryProcessExtendedManifest | strictMode off: no warning even with paddingLengthBase 0 |

---

## From responses to buffered segments

### REL-1 - `_onFragmentLoadingCompleted` routes events based on cycle type

The handler intercepts all `FRAGMENT_LOADING_COMPLETED` events. Vanilla requests, successful or errored, pass through unchanged (sender stays non-null). An errored Dodge request has its sender set to null, so that `StreamProcessor._handleFragmentLoadingError` generates no retry that would advance or reset `lastCycleIndex`/`lastInitIndex`; the plan requests the failed cycle again itself (STALL-3). For successful Dodge cycles: full segments with `buffer` fire `MEDIA_FRAGMENT_LOADED`; full segments without `buffer` fire `MEDIA_FRAGMENT_PARTIAL` and queue `MEDIA_FRAGMENT_LOADED`; partial segments fire `MEDIA_FRAGMENT_PARTIAL` and queue data locally; padding cycles fire `PADDING_LOADED`. A buffer cycle's pending full segments are flushed as secondary events before the primary event fires.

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

On padding events, two separate fields are set: `bufferFlag` reflects `isQualityCheckDue` (true whenever the buffer directive is active, SW-2), while `buffer` is `request.buffer === true && !hasDataRelease` (only true for boolean `true` with no segment released alongside - used for the mock buffer increment, END-7). With a selective buffer (a non-empty array), `bufferFlag` is `true` whether or not a segment is released alongside. Pending media event flush uses `homeRepresentationId` (falling back to `representationId`) for matching, so quality override cycles with different representation IDs are correctly flushed together.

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

Every event in the set carries the request that fetched its own segment: the mock buffer correction at the end of an append (`_onAppendEnded`, PACE-6) is gated on `e.request`, and `SourceBufferSink` records it as `lastRequestAppended`, which a `SOURCE_BUFFER_ERROR` reports and the append log names.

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

Each link waits for its append to end, the init segment's included (`BufferController._onInitFragmentLoaded` returns its append for the override to wait on). `SourceBufferSink.abort()`, which a seek and a quality switch call, drops the appends queued behind the one in progress without settling them; with every link waited on, the chain has one append in the sink at a time, and an abort settles it.

That append must also have begun: one handed to the sink while the SourceBuffer is busy (dash.js's pruning removes media every `bufferPruningInterval`) waits in the sink's queue, where an abort drops it. So the chain hands an append (a release, an init segment, each step of a quality override's sandwich, a better copy) to the sink only once the SourceBuffer is idle, at its `updateend`, checked in the task that hands it over: the append begins at once, and an abort waits for it to end.

A clear of the buffer (a seek to where nothing is buffered, a switch that replaces it, SW-9) cuts the chain: an append chained before it is not made after it, and a quality override's sandwich stops at the step it had reached. What was chained belongs to the media cleared: appended after the clear, it would land where the new media does not continue it, and would set the variance from the outgoing media (PACE-6). The chain starts afresh at the clear, so a later append does not wait for one the abort dropped.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | two overrides released together: each sandwich completes before the next begins |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | override plus ordinary segment: the ordinary segment does not land inside the sandwich |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | a failed sandwich does not stop the next release from being appended |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | two ordinary segments released together: the second is not appended until the first settles |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | an init released while a media append is in flight lands after it |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | an init released mid-sandwich does not land inside it |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | an init released on an idle chain still appends |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | a release after an init waits until the init's append has ended |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | a release chained before prepareForPlaybackSeek is not appended after it |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | a release after prepareForPlaybackSeek does not wait for an append chained before it |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | a release chained before prepareForReplacementTrackSwitch is not appended after it |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | a release after prepareForReplacementTrackSwitch does not wait for an append chained before it |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | a quality override cut by a clear of the buffer appends nothing more of it |
| `streaming.controllers.BufferController.js` | Event INIT_FRAGMENT_LOADED handler | Dodge: the handler, which the Dodge buffer override calls, returns the init append, settled once it has ended |
| `dodge.DodgeBufferControllerOverride.js` | init append serialization | an alternate init is cached without appending, and does not stall the chain |
| `dodge.DodgeBufferControllerOverride.js` | appends while dash.js removes media | a release handed over during a remove is appended after a quality switch's abort, and the releases after it follow |
| `dodge.DodgeBufferControllerOverride.js` | appends while dash.js removes media | an init handed over during a remove is appended after a quality switch's abort |
| `dodge.DodgeBufferControllerOverride.js` | appends while dash.js removes media | a quality override whose media is handed over during a remove completes after a quality switch's abort |
| `dodge.DodgeBufferControllerOverride.js` | appends while dash.js removes media | a better copy handed over during a remove is appended after a quality switch's abort |
| `dodge.DodgeBufferControllerOverride.js` | appends while dash.js removes media | a release waits out a remove the sink begins as the one before it ends |
| `dodge.DodgeBufferControllerOverride.js` | appends while dash.js removes media | a release waiting for a remove is not appended after a seek clears the buffer, and the next release is |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: each segment of a flush is measured on its own | two segments released together are each measured by their own append |

### REL-10 - `getStreamStats` returns correct counts

The public `getStreamStats(streamId)` method returns `{ partialSegments, pendingInit, pendingMedia }` counts for a given stream. For unknown stream IDs, a new empty state is created and zeros are returned. Each stream ID is tracked independently.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | getStreamStats | returns zeros for unknown streamId |
| `dodge.DodgeHandler.js` | getStreamStats | returns correct counts after partials and pending segments accumulate |
| `dodge.DodgeHandler.js` | getStreamStats | tracks streams independently by streamId |

---

### REL-11 - A segment the SourceBuffer has no room for is appended again, with the buffer targets kept

dash.js answers a `QuotaExceededError` by lowering the buffer targets for good (`bufferTimeAtTopQuality`, its long-form twin, and `bufferToKeep`, from 80% of what is buffered), stopping the scheduler, and resuming at the segment that did not fit (`QUOTA_EXCEEDED`). When the error comes depends on a member's own bytes, so the members of a set would schedule apart from then on.

For a `QuotaExceededError` of a chunk the append chain (REL-9) handed over, in a defended stream, the buffer controller override takes the error (`_handleAppendedError`, a handler BufferController's instance exposes): the targets stay as they are and nothing stops the scheduler. The chain appends the segment again:

- It clears the buffered media behind the playhead, keeping the last second of it and the segment the playhead plays, and appends the segment again at once. While there is still no room, it repeats both steps every second, as the playhead moves on and leaves more behind it to clear. One second is the smallest `bufferToKeep` dash.js itself sets after this error (`BufferController._handleQuotaExceededError`), and dash.js's own clear keeps the segment at the playhead too (`getClearRanges`).
- MSE's removal runs on to the next keyframe after the end of the range it is given, so a clear that ended inside the segment the playhead plays would take its frames out to its end, and the picture would skip a segment. A segment's first frame lies within half a segment of its nominal start, so the clear ends half a segment before the nominal start of the segment that holds the time half a segment before the playhead.
- The bytes SourceBufferSink drops from a chunk whose append failed are put back as soon as the failure is seen, so a chunk appended again later as the same object (an init segment's, whose hand-overs the chain counts) stays whole.
- Where nothing behind the playhead is left to clear, no clear is asked for (BufferController leaves a clear of an empty SourceBuffer unsettled) and the chain waits for the playhead to play into what is ahead.
- Where nothing is ahead either, the stream's own media will make no room: the chain logs it once and goes on trying every second. dash.js's answer would lower the buffer targets for good, below zero with nothing buffered, at this member's own moment, and dash.js raises no public error for a quota error either.
- A seek or a switch that clears the buffer ends the tries.

Meanwhile, the chain holds what comes after the segment, and the plan keeps its timing, since the scheduler reads a level that credits a released segment from its release (PACE-13): the member's traffic stays its set's, and only its real playhead can run out and wait. Every other append error, a quota error of a stream no defense covers, and one of an append dash.js makes itself (an init segment from its cache, with `streaming.cacheInitSegments` on) are left to dash.js; the last is outside what this requirement keeps the same across a set.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | is appended again once the media behind the playhead is cleared |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | leaves the buffer targets as they are, and dash.js's quota handling does not run |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | holds the releases behind it until it is in |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | while there is still no room, tries again a second later |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | a seek that clears the buffer ends the tries |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | its bytes are put back at once, so a seek that ends the tries leaves the chunk whole |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | with nothing behind the playhead to clear, it waits for the playhead and clears nothing |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | in a SourceBuffer with nothing to clear and nothing ahead of the playhead, it holds and tries again |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | a chunk handed over again before its earlier append settles stays the chain's until the last does |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | a QuotaExceededError of a chunk the chain did not hand over is dash.js's |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | an append error other than a QuotaExceededError is dash.js's |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | a QuotaExceededError of a stream no defense covers is dash.js's |
| `dodge.MockBufferLevel.js` | BufferController: an append's error | goes to the handler its instance exposes |
| `dodge.AnonymitySet.js` | two members, one whose SourceBuffer runs out of room | send the same traffic, and the one short of room appends every segment |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | a chunk whose append was under way at a reset is dash.js's again |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for | says once, naming the segment, that it holds a segment with no room and nothing around the playhead |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for > with a declared segment duration | keeps the segment at the playhead when the playhead is more than a second into it |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for > with a declared segment duration | keeps a long segment at the playhead whole |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for > with a declared segment duration | keeps a second behind the playhead where that reaches back further |
| `dodge.DodgeBufferControllerOverride.js` | an append the SourceBuffer has no room for > with a declared segment duration | keeps the segment before where the playhead is just past a nominal start |

## When a cycle cannot be carried out

### STALL-1 - Request generation stalls without advancing when URL resolution fails

The index/`lastSegment` invariants are advanced only *after* a request is successfully built. When the final request builder fails to produce a request - `generateInitRequest` / `getRequestForSegment` return `undefined` because `_setRequestUrlWithCacheBuster` could not resolve an absolute URL - the override returns `null` (stall) **without** advancing `lastInitIndex` / `lastCycleIndex` or mutating `lastSegment`. This ensures the scheduler retries the *same* cycle rather than skipping it, preserving the defense traffic pattern (mirroring the "no segment found" stall). Applies to all three request generation methods.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getNextSegmentRequest() stalls without advancing the cycle when URL resolution fails |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getInitRequest() stalls without advancing the init cycle when URL resolution fails |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getSegmentRequestForTime() stalls without advancing the cycle when URL resolution fails |

### STALL-2 - A cycle that names a segment the presentation does not contain stalls the stream

The request builder's `getSegmentByIndex` returns null for an index outside the period, because dash.js's segment getters refuse a segment whose presentation time falls outside it. `getNextSegmentRequest` returns null in that case, which retries the cycle rather than skipping it (STALL-1 relies on that for URL resolution failures). For an index the presentation does not contain, retrying is both useless and harmful, so the override records the stall through `DodgeHandler.recordStall()` on the first failure, and STALL-5 enforces it from there.

This is defense-in-depth. SRC-10 refuses such a manifest at load, before playback; this catches what that gate cannot see, such as a representation the device dropped after the check ran.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index that does not resolve stalls the stream at once |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index past the end of the timeline stalls without advancing |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index that does not resolve stalls the stream for good, through the player's DodgeHandler |

### STALL-3 - A failed download is requested again, from the plan at the same place

When `_onFragmentLoadingCompleted` receives an errored request built from a cycle (`e.error` truthy with `full` or `padding` defined, `isCycleRequest()`), `HTTPLoader` has exhausted its retries, and the cycle is requested again:

- The DashHandler override hears of the failure from the same event and, if the failed request is the last init or data request it built, builds the next one from the plan at that cycle's place. DodgeHandler schedules the stream again after dash.js's retry interval for the request's type (`streaming.retryIntervals`).
- Until then, the failed cycle counts as unrequested (`hasUnrequestedCycles()`, `getRemainingInitCycles()`, `isLastSegmentRequested()`), and a trailing phase that began when the last content cycle was requested stays open (END-1). A resume (a seek, a switch) or a reset forgets the failure.
- If later requests were built since the failed one, with no resume between, it cannot be requested again without them and the plan cannot go on without it, so the stream stalls (STALL-5).
- No Dodge events are fired and no partial segments are accumulated for the failed response. Vanilla errored requests (no Dodge-specific fields) pass through unchanged.

An outage longer than `HTTPLoader`'s retries then costs the time it lasts, not the session, as in dash.js (`StreamProcessor._handleFragmentLoadingError`), and every member of a set on the same network sends the same requests through it. dash.js must not handle the failure itself, since it would request whatever it wanted next: `e.sender` and `e.request.serviceLocation` are nulled, which stops `FragmentController` and `StreamProcessor._handleFragmentLoadingError`.

A request built from a cycle times out when nothing arrives for `fragmentRequestTimeout` (20 s), not when the whole transfer takes that long (`DodgeXHRLoaderOverride`): dash.js's timeout, meant for one segment at the representation ABR chose, would cut off a large cycle at a low rate on every attempt. XMLHttpRequest measures its timeout from the start of the request and accepts a new one while the request runs, so each progress event moves it to that long after the event. A connection that dies silently still times out, and the request is made again. dash.js's FetchLoader applies no timeout, and a defended stream does not use it (it serves low-latency streams, which SRC-11 refuses).

`e.error` is deliberately left intact. `FRAGMENT_LOADING_COMPLETED` is a public event and an application listening for download failures must still see them.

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
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | errored Dodge request records no stall: its stream is scheduled again after the retry interval |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | the retry waits the retry interval set for the request's type |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | a text download failure is scheduled again like any other media type |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | an errored vanilla request records no stall, and leaves its scheduling to dash.js |
| `dodge.DodgeDashHandlerOverride.js` | a cycle whose download failed | is requested again, its place in the plan unchanged |
| `dodge.DodgeDashHandlerOverride.js` | a cycle whose download failed | an init cycle is requested again, and counts as remaining until it is |
| `dodge.DodgeDashHandlerOverride.js` | a cycle whose download failed | the plan's last cycle keeps the stream unfinished and trailing until it is requested again |
| `dodge.DodgeDashHandlerOverride.js` | a cycle whose download failed | a failure of a request that is not the last one built stalls the stream |
| `dodge.DodgeDashHandlerOverride.js` | a cycle whose download failed | a failure of a request built before a resume asks for nothing again and stalls nothing |
| `dodge.DodgeDashHandlerOverride.js` | a cycle whose download failed | a seek after the failure resumes where it lands, and the failed cycle is not requested again |
| `dodge.DodgeDashHandlerOverride.js` | a cycle whose download failed | a response that did not fail asks for nothing again |
| `dodge.DodgeDashHandlerOverride.js` | a cycle whose download failed | reset() forgets a failed cycle |
| `dodge.RequestPadding.js` | DodgeXHRLoaderOverride: a cycle's request times out when nothing arrives | a cycle's request keeps the timeout until its first bytes come |
| `dodge.RequestPadding.js` | DodgeXHRLoaderOverride: a cycle's request times out when nothing arrives | each progress event moves the timeout on to that long after it |
| `dodge.RequestPadding.js` | DodgeXHRLoaderOverride: a cycle's request times out when nothing arrives | a request not built from a cycle keeps dash.js's timeout over the whole transfer |
| `dodge.AnonymitySet.js` | two members through an outage | send the same requests through it, and every cycle is answered once it is over |

### STALL-4 - A response longer or shorter than its declared range stalls the stream

An origin that ignores the `Range` header answers a ranged request with the whole resource and a 200. `HTTPLoader` accepts it: it tests for 2xx, never for 206, and reads no `Content-Range`. Two things then go wrong, and the second is the serious one.

`_concatPartialSegments` sizes its output buffer from the declared range, so writing a longer body into it throws a `RangeError` out of `_onFragmentLoadingCompleted`. `EventBus.trigger` has no try/catch around handler invocation, so the throw skips every remaining listener and wedges the player. More importantly, if ranges are not being served then every cycle is fetching the whole segment: the range-based defense is not running and the wire pattern is the undefended one, while playback looks healthy.

A shorter response is the same failure from the other side. A range that runs past the end of the resource is answered with a short 206 by a well-behaved origin, and so is a request to a file changed since its sizes were measured; either way, the response's size on the wire is not the one the plan sent for it, and every other member of the set sends the plan's. An empty 2xx response is the shortest case.

`_onFragmentLoadingCompleted` therefore compares the response length against the declared range as soon as the response arrives, before any state is touched, and stalls when they differ: it logs at error level and returns with `e.sender` already nulled, firing no events and accumulating no partial. This mirrors REQ-11, where an unresolvable quality override stalls rather than falling back.

Returning stops this response but not the next request, so the stall is also recorded against the stream and media type (STALL-5). An origin that ignores `Range` ignores it for every cycle, so a stream that carried on would fetch whole segments for the rest of playback.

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

A stream stalls where it cannot go on with its cycles: a cycle names a segment the presentation does not contain (STALL-2), a response is not the length its range asks for (STALL-4), or, in strict mode, a request cannot be padded to every draw (WIRE-2). Returning from the response handler does not keep it stalled: `StreamProcessor._onFragmentLoadingCompleted` restarts the schedule timer for `currentMediaInfo.isText` without reading the error or the sender, and a seek or `PLAYBACK_STARTED` restarts it for any media type.

The stall is therefore recorded against the stream and media type (`recordStall()`) and enforced in `DodgeScheduleControllerOverride._shouldClearScheduleTimer()`, which `_schedule()` consults before it generates anything. It outranks the parent's verdict, in the trailing phase too (END-3): a stream that gave up is finished, padding included. The override reaches the flag through the `DodgeHandler` on the context, so nothing outside `src/dodge` changes. Only a teardown, a `reset()`, or a new extended manifest clears it. A failed download records it only where later requests were built since; otherwise its cycle is requested again (STALL-3).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | the stall is scoped to the media type that failed |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | the stall is scoped to the stream that failed |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | a successful Dodge request records no stall |
| `dodge.DodgeHandler.js` | Error fragment stalling, _onFragmentLoadingCompleted | reset clears the recorded stalls |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | a stalled stream clears the timer even when the parent would keep it |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | a stalled stream clears the timer even during trailing |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | an unstalled stream follows the parent, trailing or not |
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

One restart inside `ScheduleController` calls its own `startScheduleTimer` rather than the instance's, so the override never sees it: the poll after a tick that found nothing to fetch, at `scheduling.defaultTimeout` (500 ms). With the default settings it does not change when a request goes out, since the poll is longer than any wait the override would enforce; a deployment that sets a wait above the poll timeout would get no wait on that path. The restart on `PLAYBACK_STARTED`, which dash.js makes only when `scheduling.scheduleWhilePaused` is off, goes through the instance (one line in `ScheduleController._onPlaybackStarted`, the same function for plain dash.js), so a defended stream waits its drawn delay after the last response there too. The tests with the override merged into the real `ScheduleController` pin the poll as it is, and the restart from outside and on `PLAYBACK_STARTED` with the drawn wait.

The restart at play comes whatever is under way, and dash.js's scheduler never asks whether a request is: with `scheduleWhilePaused` off, a viewer's play during a slow request had a defended stream send the next requests of its burst while that one was still loading, and the buffer directive then found a member's own piece in or not by where it lay in the burst, so one member released a segment where its set-mate did not. A defended stream sends one request at a time: a tick while one of its requests is in FragmentModel's loading list sends nothing (`_shouldClearScheduleTimer`), and the response re-arms the timer, as every response of a defended stream does. A completed request leaves that list before its response is handled, so no tick the response brings finds it there.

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
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | PLAYBACK_STARTED with scheduleWhilePaused off waits the drawn delay, as a restart from outside does |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | PLAYBACK_STARTED with scheduleWhilePaused on, the default, schedules nothing |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | a defended stream with a request under way sends nothing at a tick, whatever dash.js says |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | a stream no defense covers keeps dash.js's verdict with a request under way |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | PLAYBACK_STARTED with scheduleWhilePaused off, an undefended stream asks at once |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | a tick while a request is under way sends nothing, and the response's restart sends after the wait |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController | PLAYBACK_STARTED with scheduleWhilePaused off sends nothing while a request is under way |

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

`onBufferCycleLoaded()` adds `segmentDuration - actualDuration` to `mockBuffer`, accounting for the difference between the MPD's nominal segment duration and the actual content duration (significant for the last segment). The reported buffer level is `realBuffer + mockBuffer`, and `_shouldScheduleNextRequest` gates on it, so any content-dependent residue left in it becomes a content-dependent term in when the plan advances. For a defended stream the level is reported to the microsecond (`BufferController._getReportedLevelInSeconds`, which the override rounds): it is nominal, but each member reaches it through sums over its own media's positions, whose floating-point error differs, and dash.js compares it with round values. With a 3 s start level and 1 s segments, three segments read 2.9999999999999996 in a member whose segments begin a few hundredths late and 3 in a set-mate, and only the set-mate passed dash.js's start check (`initialBufferLevel <= level`).

The correction fires once per *buffered segment*, not once per cycle. A buffer directive can flush more than one segment - a selective array, or a directive that releases queued segments alongside its own - and each of them enters the playback buffer with its own duration, so each needs its own correction. REL-5 is what makes that possible: every released event carries a request, and the flags the gate reads describe the flush.

The override measures the duration at the end of each append (`BufferController._onAppendEnded`, called before the level is updated), for a media segment released with a buffer directive and not trailing: the first positive step of `SourceBufferSink`'s measurement trace (`getTotalBufferedTime()`, PACE-7) that is shorter than twice the nominal duration. The trace is stamped when a chunk is *enqueued*, not when it is appended, so segments enqueued before any of their appends complete would share one window and all be credited the first one's increment. REL-9 prevents that: releases are appended one at a time, so each segment gets a window of its own. The tests drive `_onAppended` through the real `BufferController` and `SourceBufferSink` over a simulated SourceBuffer, so the trace they read is the one the sink writes.

Until a released segment's append ends, the level counts it at its nominal duration instead (PACE-13), so the level does not move when the variance is added. The variance is signed. A segment longer than its nominal duration makes it negative, and it accumulates as it is; only what is reported is clamped (PACE-8). A segment that arrives after a seek out of the trailing phase sets the mock buffer to 0 before its variance is added (END-9); the last content segment, whose append can end in the phase, adds its variance to what the phase carries (END-8).

The variance adds up to where the buffered media ends against where the released segments end nominally, a gap the gap controller jumps counting as buffered (PACE-7). Two events reset that baseline:

- **A seek to where nothing is buffered.** dash.js clears the buffer around the target, and the media appended from there on starts wherever its first segment does, so the variance of the cleared media would otherwise stay in the level, by each member's own amount. `StreamProcessor` calls `prepareForPlaybackSeek()` only for such a seek, and the override then has the next release set the mock buffer to its segment's nominal end less the end of the buffered range it ends. A release whose append was under way at the clear and ended after it is media the clear took out: it adds nothing, and leaves the reset to the first release after the clear. Counted, it would use the reset up, and that release would add its own length's difference instead (a frame, for a member whose pictures begin a frame after each segment's decode time). A release that does not end its range went in behind media kept through the seek, which the banked variance still describes, and adds its variance as usual. Until that first release, the playhead clock is told where the buffer ends without the banked variance, and the seek drops the credit of a release still being appended (PACE-13), whose append dash.js aborts: a player without holes stands at the target (PACE-11).
- **A stream's first release**, which sets the variance the same way. dash.js creates a period's streams afresh where the period starts and at a seek of the viewer's into it (`StreamController._handleOuterPeriodSeek`), so what is buffered before their first segment is another period's media, if anything. The growth of the buffered time across that append is not used: it would take a member's own hole before the segment, or frames the append window dropped at the period's start, into the variance.

Either reset keeps the trailing credit the plan has brought (END-7). The trailing phase begins when the last content cycle is requested, so after a seek into the last segments, or into a period's last segment, the first trailing padding can be credited before the last segment's append has ended, at a moment each member's own append time sets.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | increments mockBuffer by (segmentDuration - actualDuration) and syncs to parent |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | can produce a negative mockBuffer when actualDuration exceeds segmentDuration |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | accumulates across multiple calls |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | zero variance when actualDuration equals segmentDuration |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | resets mockBuffer before accumulating when a seek has left the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | large negative variance is accepted |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | large positive variance accumulates correctly |
| `dodge.DodgeBufferControllerOverride.js` | the first release of a stream | sets the variance from its media's end against its nominal end |
| `dodge.DodgeBufferControllerOverride.js` | the first release of a stream | gives the same variance whether or not media before it reaches its start |
| `dodge.DodgeBufferControllerOverride.js` | the first release of a stream | later releases accumulate |
| `dodge.DodgeBufferControllerOverride.js` | the first release of a stream | keeps a trailing credit given before it has appended |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | is passed on to the parent |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | the first release after it sets the variance from its media's end against its nominal end |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | a release whose media starts late after it banks where its media ends |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | later releases accumulate again |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | a release that does not end its buffered range accumulates as before |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | without a seek, a release accumulates whatever its range |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | a trailing credit given before the first release after it has appended stays in the level |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | hands the buffer controller the growth of the buffered time the append produced |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | skips a step of two nominal durations or more and takes the first one under it |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | skips a step of nothing and takes the next |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for a segment that did not grow the buffer |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for an init segment |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for a trailing release |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for an append whose request carries no buffer directive |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | nothing for a chunk that does not end its fragment |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: each segment of a flush is measured on its own | two segments released together are each measured by their own append |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: BufferController alone | measures no segment at the end of an append |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | a release whose append ends after it leaves the first release after it to set the variance |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | reports a defended stream's level to the microsecond |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | reports a level unchanged for a stream that is not defended |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | reports the level unchanged unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | reports the level the hook gives |

### PACE-7 - A gap the gap controller will jump counts as buffered in the measured duration

The duration PACE-6 corrects for is the growth of `SourceBufferSink.getTotalBufferedTime()` across the append. Where encodes do not share frame boundaries, a rung change leaves a hole of a frame or so before the next segment, and a sum over the buffered ranges alone would read that segment as shorter by the hole. The mock buffer would bank the difference as content, seconds of it over a session that switches quality, and dash.js would declare the period buffered segments before the end of the plan (END-6 holds the completion as well). Gaps between ranges up to `smallGapLimit`, the ones the gap controller jumps (PLAY-1), therefore count as buffered; a wider gap, or any gap when gap jumping is off, does not.

The sink writes the trace at the end of each update of its SourceBuffer, in every stream, defended or not. Once its MediaSource is closed it adds nothing: a detach (a source switch, the player's reset) can remove a SourceBuffer in the middle of an update, the browser still ends that update with an `updateend`, and from the removal on a read of `buffered` throws, which `getAllBufferRanges` logs at error level. Nothing reads the trace of a stream being torn down.

A seek of the viewer's asks the same question of the buffer. `StreamProcessor.prepareInnerPeriodPlaybackSeeking` keeps the buffer where the seek points to in media and otherwise clears it and fetches from there, and dash.js's `hasBufferAtTime` counts the ranges alone, so a member with a hole at the target would fetch again where another, with no hole there, plays on. For a defended stream, the override counts a hole the gap controller jumps as buffered there too: `hasBufferAtTime` answers dash.js's answer, or whether `getRangeAt` finds a range within `smallGapLimit` of the time, and the playhead then crosses the hole as it crosses any other (PLAY-1).

| File | Suite | Test |
|---|---|---|
| `streaming.controllers.SourceBufferSink.js` | Method getTotalBufferedTime, read by the Dodge mock buffer | sums disjoint ranges |
| `streaming.controllers.SourceBufferSink.js` | Method getTotalBufferedTime, read by the Dodge mock buffer | counts a gap the gap controller will jump as buffered |
| `streaming.controllers.SourceBufferSink.js` | Method getTotalBufferedTime, read by the Dodge mock buffer | counts a gap at smallGapLimit as buffered and a wider one as missing |
| `streaming.controllers.SourceBufferSink.js` | Method getTotalBufferedTime, read by the Dodge mock buffer | counts every gap as missing when gap jumping is off |
| `streaming.controllers.SourceBufferSink.js` | The measurement trace at the end of an update | records the buffered time at the end of an update while the MediaSource is open |
| `streaming.controllers.SourceBufferSink.js` | The measurement trace at the end of an update | reads nothing of a SourceBuffer a detach removed during an update, and abort() settles |
| `streaming.controllers.SourceBufferSink.js` | The measurement trace at the end of an update | reads nothing of a SourceBuffer a detach removed when an append is queued |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: the real duration of an appended segment | a hole the gap controller jumps counts as buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | a defended stream counts a time in a hole the gap controller jumps as buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | a defended stream counts a time in no range and in no such hole as not buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | a stream that is not defended gets dash.js's answer |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | with gap jumping off, dash.js's answer |

### PACE-8 - The reported buffer level is never negative

The mock buffer is a *signed* correction: `onBufferCycleLoaded` adds `segmentDuration - actualDuration` per buffered cycle, which is negative whenever a segment runs longer than the MPD says (PACE-6 pins that). It stays signed so it accumulates correctly across cycles.

The level `BufferController._updateBufferLevel()` reports is a duration, and dash.js already clamps the real part of it. Adding a signed correction to a clamped real part is not enough: when a negative correction outweighs the real buffer ,the reported level goes negative, which is the state right after a seek prunes the buffer while a negative correction is still outstanding. The sum is therefore clamped as well, and `BUFFER_LEVEL_UPDATED` carries the clamped value.

Only what is reported is clamped. `DodgeBufferControllerOverride` keeps its own duration variance signed, so a segment that overran is still paid back by the next one that underran.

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
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | an audio tick refreshes the video level of its own stream |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | a video tick refreshes its own level alone |
| `dodge.DodgeScheduleControllerOverride.js` | refreshing the buffer level on every tick of a defended stream | an audio tick leaves a video buffer it cannot read alone |

### PACE-10 - A playhead standstill leaves the level alone

A playhead standstill leaves the mock buffer alone: it carries only the duration variance (PACE-6) and, in the trailing phase, the credit, which only grows there (END-8). A gap seek holds the real playhead for about 0.15 s while the decoder restarts (PLAY-1), and a title's holes are its own, so correcting the mock buffer for that time would carry each title's own remainder into request timing, enough to name members of sets that switch quality. PACE-11 keeps the standstills out of the level instead, by measuring it against a playhead clock that seeks do not move.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | a playhead standing still while playing leaves the mock buffer alone |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | a playhead jumping forward leaves the mock buffer alone |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | a cycle load hands the parent the duration variance alone |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | the trailing phase hands the parent its credit alone |

### PACE-11 - A defended stream's level is measured against the playhead a player without holes would have

The scheduler sends the next burst once the level, the buffered end less the playhead, falls below its target, and it looks every 500 ms (PACE-9). A gap seek holds the real playhead for about 0.15 s while some browsers' (e.g., Chrome's) video decoders restart (PLAY-1), and a title's holes are its own, so a level read off the real playhead would move each member's bursts by its own holes, and request timing alone would name members of sets that switch quality.

`DodgeHandler` keeps one playhead clock for the player (`playback/PlayheadClock.js`, `getPlayheadClock()`). `BufferController._updateBufferLevel` subtracts what `_getPlayheadLag()` returns, which the override answers with how far the clock runs ahead of the real playhead (0 before playback starts and for a stream that is not defended). The mock buffer is untouched (PACE-10).

**When the clock moves**

- It starts where playback is asked for (`PLAYBACK_STARTED`: dash.js's `play()`, the element's `play`), a moment the plan sets, since dash.js asks once the level reaches the start level. The element starts later, once each member's own appends are in, which the clock does not follow. `PLAYBACK_PLAYING` anchors it only where `play` did not, and otherwise resumes it.
- It starts at the time dash.js starts the presentation at (`INITIAL_STREAM_SWITCH`, from the MPD and the application's start time), or where a seek of the viewer's before playback moved it, not at the element's time. Where a member's first frame lies a little past that time, dash.js moves the element there before playback, and with a start level playback is asked for only after that move, so a clock started at the element's time would start at each member's own first frame. Where dash.js has not said, it starts at the element's time.
- Until the source first plays, a defended stream's level is measured from that same time (`DodgeHandler.getClockStartInSeconds`) where the element has a time (`preload()` has none, and the parent measures from the target then). Measured from each member's own first frame, the levels would read a frame apart, and at a start level one member could start playback a segment after another. Once the source has played, the start no longer applies, so a clock forgotten during playback (a manifest refreshed under `strictMode: false`) anchors at the element again.
- It then stands until a media type it waits for has said where its media ends. A defended stream first does at its first level update after its first request, a moment no plan sets (7 to 54 ms after `play` in the timing suite), so the clock must not run until then. That first end is where the stream's media starts, so the clock stands on until a release's credit moves it, reported at the response that carries it (PACE-13), a moment the plan sets.
- Until a media type has reported, the clock takes up the real playhead where that is past it. At startup that moves nothing; under `strictMode: false`, where an earlier period no plan covers plays first, it keeps the next period's level from reading that period's length too high.
- It runs on the wall clock at the playback rate, and stops only where a player without holes would: on a pause, and where the buffer ends, until the next append. It does not follow a rate of 0, which a synthetic stall sets when a member's own media runs out (PLAY-3), and an internal seek, which is how the gap controller jumps a hole, never reaches it.
- A seek before playback starts, a torn-down source, and a new extended manifest start it again.

**A seek of the viewer's** (`PLAYBACK_SEEKING`) moves the clock to the target at once, running or paused as it was, where it waits until every media type it waits for has reported media past the target.

- After a seek that clears the buffer, that is the response that releases the target's segment (PACE-13), a moment the plan sets; the element plays again only once each member's own appends are in.
- At a seek that keeps the buffer, the media is there already, and a defended stream reports its level at the seek (`DodgeStreamProcessorOverride.prepareInnerPeriodPlaybackSeeking`), so the clock runs on from the seek in every member. dash.js alone reports it there only where the stream's buffering has not completed and its pruning has nothing to remove (`BufferController.pruneBuffer`), and otherwise later, which would start a shorter member's clock after a longer member's. A sidecar text track's controller keeps no level and reports none.
- Until the element plays again, `isUnderWay()` answers false, as before playback starts, for the two guards that ask whether the decoder has read anything where the playhead stands (PLAY-4, SW-7).

**Where the buffer ends**

- `DodgeBufferControllerOverride.updateBufferLevel` tells the clock where each defended stream's buffer ends: the buffered end, holes the gap controller jumps counted as buffered, plus the duration variance (PACE-6) and the credit of a release whose append has not ended (PACE-13); in the trailing phase, the trailing credit as well, which the clock plays through as a longer member's playhead plays through its media (END-8).
- The clock waits at the lowest end any stream reports, of the media types the player plays: text only while text is enabled, since dash.js stops reporting the text level once text is switched off.
- A stream tells the clock its end from its first request on, and only while its period is the one that plays: before its buffer exists it could report only the real playhead, where the clock, never running back, would stand, and before its period plays the media at the playhead is the earlier period's.
- A defended period whose start the real playhead has not reached (one that loads while the period before it plays, or one that has begun to play with the element still short of it, END-13) counts its own media from its start, for its level and for the end it tells the clock. Measured from the playhead, it would count the earlier period's media, which ends short of the period's start in a member whose earlier period is shorter than its set's.

**From a stream's first report on**

- A defended stream's level is measured against the clock from its first report. Its handler learns that it is defended at its first request (`updateDefendedStreamInfo`), and a stream that starts during playback, the next period's, can report a level a few milliseconds before that; measured against the real playhead, that report would follow a member's own holes. So until then the override asks `DodgeHandler.isDefendedRepresentation`, the lookup the handler makes, about the representation the stream processor selected, for the level and for the buffer state ABR reads from it (PLAY-3).
- dash.js decides a stream's buffering completed where the time to the period's end less the level is none (`BufferController._checkIfBufferingCompleted`). The time to the end is measured from the same playhead as the level, less `_getPlayheadLag()`, so a member whose real playhead is behind the clock by its seeks across holes counts its period buffered at its last append, as its set-mates do; in a source of several periods the next period starts loading there (SET-7).

| File | Suite | Test |
|---|---|---|
| `dodge.PlayheadClock.js` | Dodge playhead clock | has no time before playback starts |
| `dodge.PlayheadClock.js` | Dodge playhead clock | starts where playback starts and runs on the wall clock |
| `dodge.PlayheadClock.js` | Dodge playhead clock | stands where playback starts until a media type it waits for says where its media ends |
| `dodge.PlayheadClock.js` | Dodge playhead clock | follows the real playhead it is given until a media type it waits for says where its media ends |
| `dodge.PlayheadClock.js` | Dodge playhead clock | stands so while only a media type the player does not play has said where its media ends |
| `dodge.PlayheadClock.js` | Dodge playhead clock | keeps its own time when playback resumes after a seek of the runtime's |
| `dodge.PlayheadClock.js` | Dodge playhead clock | stands still while paused and runs on from where it stopped |
| `dodge.PlayheadClock.js` | Dodge playhead clock | waits where the buffer ends, and runs on from there once it grows |
| `dodge.PlayheadClock.js` | Dodge playhead clock | waits at the lowest end any media type reports |
| `dodge.PlayheadClock.js` | Dodge playhead clock | waits only for the media types the player plays |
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
| `dodge.DodgeHandler.js` | the playhead clock | waits for text only while the player has text enabled |
| `dodge.DodgeHandler.js` | the playhead clock | stands still while playback is paused |
| `dodge.DodgeHandler.js` | the playhead clock | runs at the playback rate |
| `dodge.DodgeHandler.js` | the playhead clock | a seek of the viewer's moves it to the target at once, where it waits for media |
| `dodge.DodgeHandler.js` | the playhead clock | a seek before playback starts leaves it to start where playback is asked for |
| `dodge.DodgeHandler.js` | the playhead clock | a torn-down source forgets it |
| `dodge.DodgeHandler.js` | the playhead clock | a new extended manifest forgets it |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a standstill of the real playhead is lag, and the lag stays once it moves on |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | stands where playback started until a stream first says where its buffer ends |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | no lag before a stream first says where its buffer ends, the real playhead moving on |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | no lag before playback starts |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | no lag for a stream that is not defended |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | outside the trailing phase a player without holes stops at the buffered end plus the duration variance |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | after a seek to where nothing is buffered, it waits at the target for the first release |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | in the trailing phase it stops at the end of the real media plus the variance and the credit |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | measures against the real playhead unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | subtracts the lag of the playhead the level is measured against |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | never reports a negative level for a lag larger than the level |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a buffered end that grows lets the clock run on from when it grew, not from before |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a released segment whose append has not ended counts toward where it stops |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a stream that has made no request yet | is measured against the clock when the extended manifest defends its representation |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a stream that has made no request yet | is measured against the real playhead when it does not |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a stream that has made no request yet | tells the clock nothing about where its buffer ends |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | a representation of the loading period is defended before its stream has made a request |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | decides the period buffered against the playhead the level is measured against |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | does not decide it buffered while media is missing before the period's end |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | decides it as before where the level is measured against the real playhead |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a seek within what is buffered reports the stream's level at once, after dash.js prepares the seek |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a seek to where nothing is buffered leaves the level to the clear |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered, through StreamProcessor | a seek within what is buffered aborts nothing, leaves the init cycles where they are, plays from the target or the media after it, and reports the level |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a sidecar text track's controller, which keeps no level, is left to dash.js at a seek within what is buffered |
| `dodge.DodgeStreamProcessorOverride.js` | a seek that keeps the buffer, and the playhead clock | defended streams whose buffering has completed run the clock on from the seek |
| `dodge.DodgeStreamProcessorOverride.js` | a seek that keeps the buffer, and the playhead clock | a defended audio stream whose buffering has completed beside a video stream whose has not runs it on from the seek too |
| `dodge.DodgeStreamProcessorOverride.js` | a seek that keeps the buffer, and the playhead clock | defended streams whose buffering has not completed run it on from the seek, as dash.js already reports there |
| `dodge.DodgeStreamProcessorOverride.js` | a seek that keeps the buffer, and the playhead clock | StreamProcessor alone leaves the clock at the target until the element's seek ends, where a stream's buffering has completed |
| `dodge.DodgeHandler.js` | the playhead clock | starts where dash.js starts the presentation, not where the element stands when playback is asked for |
| `dodge.DodgeHandler.js` | the playhead clock | starts at the target of a seek of the viewer's made before playback |
| `dodge.DodgeHandler.js` | the playhead clock | starts where the element plays where dash.js has not said where the presentation starts |
| `dodge.PlayheadClock.js` | Dodge playhead clock | forgets the ends reported before a seek made before playback starts |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | before playback, measures from where the clock will start, not where dash.js put the element |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | before playback, measures from the element where the start is not known |
| `dodge.DodgeHandler.js` | the playhead clock | says where the clock will start: the presentation's start, or a viewer's seek made before playback |
| `dodge.DodgeHandler.js` | the playhead clock | says no start once playback has begun |
| `dodge.DodgeHandler.js` | the playhead clock | anchors at the element where the clock is forgotten during playback |
| `dodge.DodgeHandler.js` | the playhead clock | says the start again for the next source |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | before playback, no lag where there is no element yet |

### PACE-12 - `reset()` zeroes the mock buffer, leaving the trailing phase takes its credit out, and without a playback controller or DashHandler, the level is dash.js's own

`reset()` sets the mock buffer to zero, leaves the trailing phase, and delegates to the parent. `updateBufferLevel` manages the mock buffer only when it has both a playback controller and a DashHandler, and calls the parent's `updateBufferLevel` either way, so without them the level is dash.js's own. Leaving the trailing phase through a seek back into content takes the trailing credit out of the mock buffer and keeps the duration variance (END-9).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | reset | resets internal state and delegates to parent.reset() |
| `dodge.DodgeBufferControllerOverride.js` | reset | resets mockBuffer to zero after accumulation |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | skips mock buffer logic when dashHandler is undefined, still calls parent |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | skips mock buffer logic when playbackController is undefined, still calls parent |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | resets mockBuffer when a seek leaves the trailing phase |

### PACE-13 - The tick after a response, and the level it reads, do not depend on the appends that follow it

`DodgeHandler` records, for each stream and media type, when the last response of a cycle arrived (`getResponseTimeInMs`), and the schedule override clears it at the next schedule tick (`clearResponseTime`). While it is set, every `startScheduleTimer` on a defended stream aims at one moment, the response's time plus one draw of the wait (PACE-1), drawn at the first restart after the response: a restart as the response arrives waits the whole draw, one after an append waits the rest of it, one as long after the response as the draw goes at once, and a longer delay asked for still wins. With no response pending, a restart waits a whole draw of its own. A request dash.js makes on its own, not a cycle, records nothing.

The timer is re-armed at every cycle's response, one that releases its own segment included (`DodgeHandler._schedule`), and never when a defended stream's append ends (`StreamProcessor._onBytesAppended` asks `_isScheduledByResponses`, which the stream processor override answers), since an append ends when the member's own segment has gone in. So one tick follows each response, and no request goes out while the one before it is in flight, however long an append takes.

- **Init segments.** One released at a response is recorded as the one the SourceBuffer is initialized for (`setLastInitializedRepresentation`) before that tick can come, so the tick does not take its representation for one still needing its init segment and replay the init cycles (SW-6). One appended from dash.js's own cache, with no response behind it, is recorded and the timer armed where it is appended.
- **Periods.** Both go to the stream the response belongs to: a next period loading ahead has its responses re-arm its own scheduler and reach its own buffer controller, never the playing period's. A response of a stream the stream controller no longer knows (a period torn down since) reaches no stream.
- **A later period's first tick.** The next period starts loading once the one before it has finished buffering, where the last append of its last segment ends, a moment the segment's size sets. So the first tick of a defended stream of a period after the first runs from the latest response to a cycle of any stream before it started (`DodgeHandler.getLatestResponseTimeInMs`): one draw of the wait after it, as for any tick after a response, plus 500 ms, which covers an append that outlasts the wait. The schedule override looks up the representation the stream processor selected as the handler does (`isDefendedRepresentation`), since the handler learns that the stream is defended only at its first request. The first period's streams are not delayed.

The level that tick reads counts a released segment from its release, so whether a member's append has ended by the tick does not decide whether the tick fetches or what ABR reads. The buffer controller override credits each released segment its nominal duration until its append ends. The credit gives way by what the append adds to the buffered end as it goes in, since a browser may report the segment buffered before the append ends; with nothing buffered as the append begins (after a seek that cleared the buffer), that is counted from the nominal start the level counts the media from (END-13). Once the append ends, the duration variance takes the rest of the credit's place (PACE-6), and the level does not move. For a period ahead of the playhead, whose level counts only its own media from its start (END-13), the credit gives way as that media grows, not as the SourceBuffer's end does, which also moves with the earlier period's media and the hole after it. A release that never goes in gives its credit back.

So what a member appends after a response (its segment's bytes, the hole closer's rewrite, a quality override's sandwich of three appends and two codec changes, or in the trailing phase nothing) moves neither its next request nor the level its scheduler and ABR read, however long it takes. Nor does its first segment's: the element starts playing once that has gone in, but the playhead clock starts where playback is asked for (PACE-11).

Nothing else holds a defended stream's request back. BOLA asks the schedule controller to delay the next request (`setTimeToLoadDelay`) when it would overfill the buffer at a lower quality, by an amount that follows the member's own BOLA state. The stream processor override leaves a defended stream's request without that delay (`StreamProcessor._getDelayLoadingTime`); BOLA's choice of quality stands.

In a multi-period presentation, each period is a stream with controllers of its own, and the next loads while the one before it plays. Everything a response sets in motion goes to the controllers of the stream it belongs to, by the stream ID the response carries, not to the active stream's: the scheduler it re-arms, the buffer controller a padding response credits, the init segment it records, a segment fetched again (SW-7), the init a quality override records, and the video level an audio tick refreshes (PACE-9). An extended manifest for such a presentation scopes its entries by period (SRC-9).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | records when each media type's last response arrived, until it is cleared |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted | records nothing for a request dash.js handles on its own |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | a partial response re-arms the loading period's scheduler |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | a padding response re-arms the loading period's scheduler and goes to its buffer controller |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | an init response re-arms the loading period's scheduler and records its init there |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | a segment of the loading period fetched again goes to that period's buffer controller |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | a media type's buffer controller asked for with a stream is that stream's |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays | a stream the stream controller does not know has no buffer controller, not the active one's |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a restart as the response arrives waits the whole draw |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a restart after an append waits what is left of the draw |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a restart as long after the response as the draw goes at once |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a restart with no response pending waits the whole draw |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a longer delay asked for still wins |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a tick ends the wait after the response, for its own stream and type |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | restarts after one response aim at one moment: the wait is drawn once |
| `dodge.DodgeScheduleControllerOverride.js` | the first tick of a later period's stream | waits the draw and the margin after the latest response the period before had, before the handler knows the stream |
| `dodge.DodgeScheduleControllerOverride.js` | the first tick of a later period's stream | aims every restart before its first tick at that moment |
| `dodge.DodgeScheduleControllerOverride.js` | the first tick of a later period's stream | ticks at the same moment where the period before's last append outlasted the wait |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods | counts a release at its nominal duration while its append goes in, its first included |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > the first release after a seek that cleared the buffer, while its append goes in | tells the clock the nominal start plus the segment's nominal duration until the append has ended |
| `dodge.DodgeScheduleControllerOverride.js` | the first tick of a later period's stream | waits after its own responses from its first tick on |
| `dodge.DodgeScheduleControllerOverride.js` | the first tick of a later period's stream | leaves the first period's streams, and a stream no defense covers, as they were |
| `dodge.DodgeScheduleControllerOverride.js` | the wait after a response | a tick ends the draw: the next response draws its own |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: a released segment is in the level from its release | counts a released segment in the level as soon as it is released |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: a released segment is in the level from its release | the level does not move when the released segment's append ends |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: a released segment is in the level from its release | a release that never goes in gives its credit back |
| `dodge.MockBufferLevel.js` | Dodge mock buffer: a released segment is in the level from its release | a segment no buffer directive released, or of a stream no defense covers, waits for its append |
| `dodge.AnonymitySet.js` | the time a member's appends take | sends the request after a buffer directive the wait after its response, however long the append |
| `dodge.AnonymitySet.js` | the time a member's appends take | sends one request at a time when an append outlasts the wait |
| `dodge.DodgeStreamProcessorOverride.js` | the end of an append | a defended stream: the schedule timer is not restarted |
| `dodge.DodgeStreamProcessorOverride.js` | the end of an append | a defended stream: an init segment is still recorded as the one the SourceBuffer is initialized for |
| `dodge.DodgeStreamProcessorOverride.js` | the end of an append | a stream no defense covers: the schedule timer restarts at once |
| `dodge.DodgeStreamProcessorOverride.js` | the end of an append | StreamProcessor alone restarts the schedule timer at the end of an append, whatever the DashHandler reports |
| `dodge.DodgeStreamProcessorOverride.js` | BOLA's delay before a request | a defended stream's request is not held back |
| `dodge.DodgeStreamProcessorOverride.js` | BOLA's delay before a request | a stream no defense covers is held back as BOLA asks |
| `dodge.DodgeStreamProcessorOverride.js` | BOLA's delay before a request | StreamProcessor alone holds a request back as BOLA asks, whatever the DashHandler reports |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | credits nothing for a release whose representation declares no segment duration |

---

### PACE-14 - A pruning behind the playhead does not hold a defended stream's request

StreamProcessor makes no request while the buffer is being pruned (`_onMediaFragmentNeeded`): it re-arms the timer and asks again a poll later. dash.js prunes the media behind the playhead in the background, every `bufferPruningInterval`, keeping `bufferToKeep` behind it, at moments of each member's own (its playhead, which its holes and stalls move, and what the page keeps), so a tick during such a removal would send its request a poll later in that member alone. The gate exists to keep dash.js's own requests, built from the buffered ranges, from reading them mid-removal; a defended stream's requests follow its plan.

StreamProcessor asks a hook whether to wait (`_shouldWaitForPruning`, by default whether a pruning is in progress), and for a defended stream the stream processor override waits only for a removal that reaches the playhead or beyond: a seek's clear, or a switch's that replaces the buffer. `BufferController.getIsPruningBehindPlayhead()` tells the two apart: true while every range being removed, under way or queued, ends at or before the playhead. A stream no defense covers waits for any removal, as in dash.js. The set tests' simulation runs dash.js's wallclock, from which the background pruning comes, and StreamProcessor's gate through the hook.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeStreamProcessorOverride.js` | a prune of the buffer | a defended stream's request does not wait for a removal behind the playhead |
| `dodge.DodgeStreamProcessorOverride.js` | a prune of the buffer | a defended stream's request waits for a removal that reaches the playhead |
| `dodge.DodgeStreamProcessorOverride.js` | a prune of the buffer | a stream no defense covers waits for any removal |
| `dodge.DodgeStreamProcessorOverride.js` | a prune of the buffer | StreamProcessor alone waits for any removal, whatever the DashHandler reports |
| `dodge.MockBufferLevel.js` | BufferController: whether a pruning is behind the playhead | is while it removes media behind the playhead only, and not once it is done |
| `dodge.MockBufferLevel.js` | BufferController: whether a pruning is behind the playhead | is not while it removes media that reaches past the playhead |
| `dodge.MockBufferLevel.js` | BufferController: whether a pruning is behind the playhead | is not while a removal queued behind one behind the playhead reaches past it |
| `dodge.MockBufferLevel.js` | BufferController: whether a pruning is behind the playhead | is not while nothing is being removed |
| `dodge.AnonymitySet.js` | two members, one keeping less of its media behind the playhead | send the same traffic while the one prunes and the other does not |

### PACE-15 - A defended stream's requests do not wait for a ManagedMediaSource's streaming signal

dash.js creates a ManagedMediaSource wherever the browser has one (Safari since 17, WebKitGTK), and ScheduleController sends no request between the media source's `endstreaming` and its next `startstreaming` (`_shouldScheduleNextRequest`). WebKit fires `endstreaming` once the next 30 s from the playhead are buffered and `startstreaming` once the next 10 s are not (its settings' defaults), from the ranges every SourceBuffer has buffered (`ManagedMediaSource::monitorSourceBuffers`). A member with a hole in the next 30 s is therefore never asked to stop, while one without is, and at dash.js's 30 s top-quality target would wait until less than 10 s was buffered and then fetch 20 s of its plan at once.

ScheduleController asks a hook whether to wait (`_shouldWaitForStreaming`, by default whether the media source has asked for no more data and not yet for more), and for a defended stream the schedule override answers no: its requests follow the plan and its level against the playhead clock (PACE-11). It answers so before the stream's first request too, from the representation the stream processor selected (`isDefendedRepresentation`), since a later period's streams load while the buffer is fullest. A stream no defense covers waits as in dash.js. A ManagedMediaSource may also remove buffered media on its own under memory pressure (`bufferedchange`), which dash.js does not hear; a member whose media were removed would fetch them again where its set-mates do not. The set tests' simulation can play a ManagedMediaSource that signals as WebKit's does, with thresholds of its own.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController > while a ManagedMediaSource asks for no more data | a defended stream asks on |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController > while a ManagedMediaSource asks for no more data | a defended stream asks on before its first request |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController > while a ManagedMediaSource asks for no more data | an undefended stream waits, and asks once it asks for more |
| `dodge.AnonymitySet.js` | two members whose media differ in time | holes, under a ManagedMediaSource that asks for no more data once the next seconds are buffered |

## Keeping playback whole

### PLAY-1 - A defended stream crosses a gap in the time the skipped media takes to play, then seeks across it

dash.js jumps a static stream's gap at once, up to `gaps.threshold` before it, so the playhead gains the gap and what was left of the range. A defended stream waits the media time to the gap end instead (`_gapJumpWaitMs`: the time until the gap end, at the playback rate), so playback goes on through the hole, and then seeks across it.

The seek is needed even though the playhead is usually across by then. Some browsers (e.g., Chrome) play the sound on through a hole in the video alone, and its video decoder waits at the hole until something seeks: without the seek, the picture stands still for the rest of the session. A seek to where the playhead already stands does nothing, so the seek goes to the gap end or a millisecond past the playhead, whichever is later. A hole the playhead crossed between two of the gap controller's checks, with no jump scheduled, is sought across the same way at the next check (`_shouldSeekCrossedGap`), and only once: the controller remembers where the playhead stood at the last seek and looks for a range start it has passed since. A hole a seek crossed, and a range the playhead was already inside, need nothing.

dash.js looks for a gap while the element seeks only right before the end of a period (`GapController._shouldIgnoreSeekingState`), though an element sought to just before a gap may never leave the seeking state: Chrome waits for more media than lies before the hole (Firefox completes the seek). In a set, a seek lands at the same point in every member, and each member's own encoding puts a hole there or not. So in defended playback, the gap controller also looks at an element that seeks right before a hole (`DodgeHandler.isSeekingBeforeHole`: in a hole, or where the media at the element ends within `gaps.threshold` with more after it), through a hook of `GapController` whose default is dash.js's answer. It jumps the hole as it jumps one where playback has stalled: at the end of the first full window of ten wall-clock ticks in which the element has not moved (`THRESHOLD_TO_STALLS`), one to two seconds after the seek, and only while `streaming.gaps.enableSeekFix` is on (the default).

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
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | a jump whose wait ends with the playhead past the gap end seeks a millisecond past the playhead, where playback plays into holes |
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
| `dodge.DodgeGapControllerOverride.js` | _shouldIgnoreSeekingState | defended playback: an element seeking right before a hole is looked at |
| `dodge.DodgeGapControllerOverride.js` | _shouldIgnoreSeekingState | keeps dash.js's answer, right before a period's end |
| `dodge.DodgeGapControllerOverride.js` | _shouldIgnoreSeekingState | no defended stream, or no handler: dash.js's answer |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | seeks across a hole right after a seek's target while the element still seeks |
| `dodge.DodgeGapControllerOverride.js` | a defended jump, through GapController | leaves an element seeking elsewhere to the browser |
| `streaming.controllers.GapController.js` | Method _shouldIgnoreSeekingState, which the Dodge gap override replaces | dash.js looks at a seeking element only right before the end of its period |
| `streaming.controllers.GapController.js` | Method _shouldIgnoreSeekingState, which the Dodge gap override replaces | a seeking element right before a gap is left where it stands |
| `streaming.controllers.GapController.js` | Method _shouldIgnoreSeekingState, which the Dodge gap override replaces | a seeking element right before a gap has the gap jumped when the hook answers yes |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > isSeekingBeforeHole | is true where the media at the element ends within gaps.threshold and more follows |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > isSeekingBeforeHole | is true in a hole |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > isSeekingBeforeHole | is false where the media at the element runs on past gaps.threshold |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > isSeekingBeforeHole | is false where nothing follows the media at the element, or nothing is buffered from it on |

### PLAY-2 - A hole before a defended video segment is closed before the segment is appended

PACE-11 keeps a gap seek's pause out of request timing, but the viewer still sees it: about 0.15 s of picture and sound standing still while the browser's pipeline restarts, once a hole. So a defended video segment that would start after the buffer's end, by no more than the gap controller's `smallGapLimit`, has its first frame moved back to that end before it is appended (`buffer/HoleCloser.js`): its decode time earlier and its duration longer by the hole, every other frame at its time, so sound and picture stay in step and the frame simply shows early. The buffer is then continuous, the decoder plays across, and the gap controller has nothing to jump. Segments are read and written with codem-isoboxer, the parser dash.js's `BoxParser` reads segments with and its MSS module rewrites tfdt and trun with; no box is decoded by hand. Only the layout DASH segments use is rewritten (one moof, one traf with a tfdt. and one trun with a data offset, no base data offset, no saio, the first sample shown first, no box with a 64-bit size, which the library would write back in 32 bits); a run without per-sample durations gets them. Anything else, a segment the parser cannot read included, is appended as it came, and PLAY-1's seek remains. A sidx is left as it came: MSE takes a fragment's time from its tfdt. A segment starts where the browser shows its first frame: its decode time plus its composition offset, less the media time of the init's edit list, which Chrome and Firefox take out of every presentation time (GPAC writes one of two frames for B-frame video; without it every segment would look two frames late, and closing those false holes would cost frames at every boundary). An edit list browsers place differently, opening with an empty edit or of more than one entry, leaves the track to PLAY-1's seek. The buffer level does not change with it, since such a hole counts as buffered already (PACE-7), and the bytes on the wire are untouched. Audio is appended as it came.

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
| `dodge.HoleCloser.js` | closeHoleBefore | closes a hole as wide as the decode time, moving the first frame to decode time 0 |

### PLAY-3 - A defended stream's playhead stalls with its media, not ahead of it

A defended stream fetches in the plan's order, never by time. When the video runs out under low bandwidth, some browsers (e.g., Chrome) let the sound carry the playhead on, and dash.js leaves stalling to the browser unless `streaming.buffer.syntheticStallEvents` is on: the playhead then runs ahead of the video, what the plan fetches next lies behind it, dash.js prunes it, and the picture never comes back.

- For a defended manifest, `tryProcessExtendedManifest` turns synthetic stall events on, with a warning, for that source alone, and dash.js holds the playhead while a stream's buffer is at the stall threshold. At teardown or a module reset, they go off again where Dodge turned them on, so a plain source afterwards stalls as dash.js does. An application that turns them on itself meanwhile is not seen, and they go off with the source.
- Whether a stream stalls is decided from what is buffered ahead of the real playhead (`BufferController`'s stall level), not from the level measured against the playhead clock (PACE-11): the clock runs ahead of the real playhead by the time the real one has stood still, so a stall decided from its level would hold a playhead with seconds of video buffered, longer at every stall. For a stream that is not defended, the two levels are the same.

Nor does the mock buffer hold a stall off outside the trailing phase (`_getMockBufferForStalls`). There it holds the duration variance alone (PACE-6), which no media backs: counted in the stall level, it would let the playhead run past the end of the video by as much, and at 0.3 s or more, the stall threshold, no stall would come. In the trailing phase, the mock buffer stands for the padding past the end of the content, where the real playhead waits while the playhead clock plays through it (END-8), and what is left of it ahead of the clock counts.

A stall decided from real media comes at a point of the plan that each member's own segment lengths set, so nothing the plan's timing or its decisions read may follow it: under one rate, members of a set would otherwise put the same switch into effect a burst apart. The buffer controller reports the playhead's stall apart from the buffer state ABR reads: `BUFFER_LEVEL_STATE_CHANGED` carries the playhead's state beside dash.js's (`playheadState`, and which of the two changed), the playback controller stalls the playhead on the former and the stream processor records the latter for ABR, and for a defended stream ABR's state, with `BUFFER_EMPTY` and `BUFFER_LOADED`, follows the level the scheduler reads, measured against the playhead clock (`_getLevelForBufferState`), so it changes at the same point of the plan in every member. The playhead clock runs on through the rate of 0 a synthetic stall sets (PACE-11). For a stream that is not defended, the two states are one, as in dash.js.

A stream dash.js has finished buffering is never empty, and the two states read that differently. dash.js sets its own flag at a member's own last segment, which a shorter member of a set reaches while a longer one still has content, and the Dodge buffer controller holds the completion back while cycles or trailing padding remain (END-4, END-6). ABR's state reads the completion the instance reports (`getIsBufferingCompleted()`, the override's), so a member in its trailing padding can run empty, and switch, where a longer member at the same level does; the playhead's state reads dash.js's flag, so playback ends where the media does.

A defended stream's playhead stalls with a second of real media left (`_getPlayheadStallThreshold`, dash.js's `stallThreshold` where that is higher). Chrome's decoder holds back the last frames of a segment with B-frames until the next segment comes, so the picture runs out before the buffer does (0.6 s before it on the corpus at 12 fps), and the level is read only every 250 to 500 ms: at dash.js's 0.3 s, the stall can come with as little as 0.05 s left, after the renderer has run dry, and at an open-GOP segment's end such an underflow can stop the decoder until the next seek. Stopping earlier costs nothing the plan reads (the clock and ABR's state do not follow the stall) and no wait, since a stall lasts until the next segment comes either way. Not before a gap wider than `smallGapLimit` that more media follows (`_isBeforeWideGap`): dash.js's gap controller jumps such a gap only from within `gaps.threshold` of it (`jumpLargeGaps`), so a playhead held a second short of it stood for good; there the playhead stalls at dash.js's own threshold, and the jump's seek restarts the decoder anyway. That leans on dash.js's defaults, `stallThreshold` 0.3 below a strict `gaps.threshold` of 0.3: an application that sets the stall threshold at or above the gap threshold stands at such a gap for good, as plain dash.js does.

While a defense is active (`DodgeHandler.isDodgeActive()`), a synthetic stall keeps the application's playback rate. In dash.js's own `VideoModel`, a stall that began while the end of the one before still waited for the ready state saved the element's rate of 0 and set back 1 at its end, and a rate the application set during a stall (`MediaPlayer.setPlaybackRate`) was replaced at its end by the one saved when it began. Members of a set stall at moments of their own, and the playhead clock plays at the element's rate, so their clocks would run at different rates. A stall that begins while another's end waits therefore continues that one, and a stall's end keeps a rate set during it. Without a defense, dash.js's behavior is kept.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > synthetic stall events | an extended manifest accepted turns them on |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > synthetic stall events | the defended source torn down turns them off where Dodge turned them on |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > synthetic stall events | they stay on where the application had them on |
| `dodge.DodgeHandler.js` | synthetic stalls for defended playback in tryProcessExtendedManifest | turns them on for a defended manifest, with a warning |
| `dodge.DodgeHandler.js` | synthetic stalls for defended playback in tryProcessExtendedManifest | says nothing when they are on already |
| `dodge.DodgeHandler.js` | synthetic stalls for defended playback in tryProcessExtendedManifest | leaves them as they are when the source is not an extended manifest |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | decides a stall from what is buffered ahead of the real playhead, not from the level against the clock |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | stalls when nothing to speak of is buffered ahead of the real playhead |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | counts the mock buffer toward a stall unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | decides a stall from the real buffer and the part of the mock buffer the hook counts |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | decides a stall from the real buffered length, not the level's |
| `dodge.DodgeBufferControllerOverride.js` | the mock buffer and stalls | outside the trailing phase, none of the mock buffer counts toward a stall |
| `dodge.DodgeBufferControllerOverride.js` | the mock buffer and stalls | in the trailing phase, all of it counts while the playhead clock has not played into it |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | in the trailing phase, the credit counts toward a stall as far as the clock has not played into it |
| `dodge.DodgeBufferControllerOverride.js` | the mock buffer and stalls | after the last trailing request, until its response, all of it still counts |
| `dodge.DodgeBufferControllerOverride.js` | merged into the real BufferController through FactoryMaker | a defended stream's playhead stalls when its video runs out, whatever its mock buffer holds outside the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | merged into the real BufferController through FactoryMaker | in the trailing phase the padding past the end of the content holds a stall off |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | takes ABR's buffer state from the stall level unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | gives ABR the level the hook answers and the playhead the stall level |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | a change of the playhead's state alone fires the state event, and neither BUFFER_EMPTY nor BUFFER_LOADED |
| `dodge.DodgeBufferControllerOverride.js` | the buffer state ABR reads | a defended stream's is the level the scheduler reads |
| `dodge.DodgeBufferControllerOverride.js` | the buffer state ABR reads | a stream that is not defended keeps dash.js's |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a stream that has made no request yet | gives ABR the buffer state of the level measured against the clock |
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
| `streaming.models.VideoModel.js` | setStallState() > syntheticStallEvents enabled | Dodge: a playback rate still waiting for the ready state does nothing once the element is detached |
| `streaming.models.VideoModel.js` | setStallState() > syntheticStallEvents enabled > Dodge: the playback rate across stalls while a defense is active | a stall that begins while the one before waits to end keeps the rate the application set |
| `streaming.models.VideoModel.js` | setStallState() > syntheticStallEvents enabled > Dodge: the playback rate across stalls while a defense is active | the end of a stall still waiting for the ready state does not end a stall that began since |
| `streaming.models.VideoModel.js` | setStallState() > syntheticStallEvents enabled > Dodge: the playback rate across stalls while a defense is active | a stall after one whose end waited for the ready state saves the rate the application set since |
| `streaming.models.VideoModel.js` | setStallState() > syntheticStallEvents enabled > Dodge: the playback rate across stalls while a defense is active | the end of a stall keeps a rate the application set during it |
| `streaming.models.VideoModel.js` | setStallState() > syntheticStallEvents enabled > Dodge: the playback rate across stalls while a defense is active | the end of a stall still waiting does not end a stall that began before the element could play |
| `streaming.models.VideoModel.js` | setStallState() > syntheticStallEvents enabled | without a defense, the end of a stall sets back the rate saved when it began, as dash.js does |
| `dodge.DodgeBufferControllerOverride.js` | the playhead's stall threshold | a defended stream's is dash.js's where the media ahead ends at a gap wider than smallGapLimit that more media follows |
| `streaming.models.VideoModel.js` | setPlaybackRate() | Dodge: a rate set once the element can play replaces one still waiting for it |

### PLAY-4 - A segment a rung change brings in overlapping the buffer near the playhead is moved to the buffer's end

Encodes at different rungs do not share frame boundaries. Where the next rung's segments start later than the current rung's end, a rung change leaves a hole, which PLAY-2 closes; where they start earlier, it brings a segment that begins before the buffer's end. MSE then takes out the frames the segment overlaps, and those that depend on them. Chrome's video stream reads ahead of the playhead, by its whole buffer while playback stalls, and once frames it has read are taken out it reads on from the first keyframe after the last frame it read; the new segment's own keyframe lies before that. The picture skips to the next keyframe, a segment on, or stops where none is buffered yet, while the sound plays on. With prefetching, a switch down comes with a refetch (SW-3) that stalls playback right at the overlap (PLAY-3), so on B-frame content packaged with GPAC (an edit list, rungs starting 0, 0.1 and 0.133 s after each 2 s mark), a prefetching defense would skip about a segment at most switches down, and could lose the picture for good with seconds of video buffered.

So `DodgeBufferControllerOverride`, before appending a defended video segment from another representation than the segment before it, once playback has begun, moves it later by the overlap when its earliest frame would be shown inside the buffered range, a tick to `OVERLAP_SHIFT_MAX_IN_SECONDS` (0.25 s) before its end, and the playhead is at most `OVERLAP_LEAD_IN_SECONDS` (2 s) short of it, or the stall threshold where a page sets that higher (while playback stalls Chrome's stream reads the whole buffer, which then holds up to the threshold) (`HoleCloser.shiftToBufferEnd`: the tfdt alone changes, so every frame moves by the same amount and no data moves; the earliest frame is read from the decode time and composition offsets, less the init's edit list, on the SourceBuffer's timeline). The segment then overlaps nothing and its keyframe follows the last frame read. Its picture shows up to the overlap late against the sound, and the next segment of its rung, which is not moved, takes as much out of it, well ahead of the playhead. A wider overlap is not a rung change's and stays as it came, as does one further ahead, which MSE resolves before the stream reads it. Seeking in place after the append would not do: the seek puts the playhead just before the small hole the overlap's removal leaves, where it can stand for good.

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
| `dodge.HoleCloser.js` | shiftToBufferEnd | moves a segment with a 32-bit decode time, unless the move would take it past 32 bits |
| `dodge.DodgeBufferControllerOverride.js` | an overlap a rung change leaves near the playhead | moves an overlap within a page's stall threshold of the playhead, above two seconds |

---

## ABR, switches, and seeks

### SW-1 - Unsupported ABR rules are off while an extended manifest is in force, and only then

When an extended manifest is accepted, `tryProcessExtendedManifest` turns off every built-in rule outside `SUPPORTED_QUALITY_SWITCH_RULES` (`l2ARule`, `loLPRule`, `droppedFramesRule`) and every abandon fragment rule (`abandonRequestsRule`), keeping the application's own values of those rules. Supported rules (`bolaRule`, `throughputRule`, `insufficientBufferRule`, `switchHistoryRule`) are left as they are. The abandon rule cancels a request in flight and fetches the segment again at a lower quality, a request no cycle describes; L2A and LoLP are for low-latency live streams, which an extended manifest cannot describe (SRC-8); and the dropped-frames rule reads the decoder's dropped frames, which follow each title's resolution, frame rate, and codec.

While that source is in force:

- A change of the active rules (`SETTING_UPDATED_ABR_ACTIVE_RULES`) that turns on one Dodge does not support is undone, with a warning, and the application's choice is kept. `resetSettings()` raises no event, so `tryProcessExtendedManifest` does the same for every source it accepts.
- An application's turning such a rule off is not seen, since the rule reads off already and the event names no rule, so at teardown the rule goes back to what it was when the source was accepted.
- Custom rules added through `addABRCustomRule` are not checked. Every change of the active rules has dash.js's `ABRRulesCollection` build its rules again, which adds the custom rules once more each time; accepting an extended manifest and tearing it down each make one change, of the rules that were on alone.

When the source is torn down, or the module reset, each rule Dodge turned off goes back on where the application had it on, so a page that loads the module and plays an MPD of its own plays it with dash.js's rules, the abandon rule included.

`streaming.fragmentRequestProgressTimeout`, off by default, is held the same way: dash.js abandons a download that makes no progress for that long and resumes the stream at the abandoned request's own segment (`StreamProcessor._onFragmentLoadingAbandoned`), which a padding cycle names differently in each member. While an extended manifest is in force it is off, with a warning where the application had it on, and a stuck download fails after `fragmentRequestTimeout` and is requested again from the plan (STALL-3); at teardown, or the module's reset, the application's value goes back, unless the application has set one since. A change of the setting while the source is in force is not watched: an application that sets it then has abandonment back on, its own choice.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support | loading the module leaves dash.js's rules as they are |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support | an MPD with no extended manifest leaves them as they are |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support | an extended manifest accepted turns off every rule Dodge does not support, and no other |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support | while in force, a rule Dodge does not support turned on is turned off again, with a warning |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support | while it is in force, a supported rule is left as the application sets it |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support | with none in force, a rule Dodge does not support turned on stays on |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support | rules reset to dash.js's defaults are turned off again when an extended manifest is accepted |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > when the defended source is torn down | the rules it turned off go back to the application's values |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > when the defended source is torn down | a rule the application had off stays off |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > when the defended source is torn down | a rule the application turned on while it played is on |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > when the defended source is torn down | a second extended manifest before it keeps the application's values, not Dodge's |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > when the defended source is torn down | a plain MPD after it plays with them |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > when the defended source is torn down | the next extended manifest turns them off again |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support | a reset of the module puts them back too |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > the progress timeout | an extended manifest accepted turns it off, and the source torn down puts the application's back |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > the progress timeout | a reset of the module puts it back too |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > the progress timeout | a plain MPD keeps the application's |
| `dodge.DodgeHandler.js` | ABR rules Dodge does not support > the progress timeout | keeps a value the application set while the source was in force once the source is torn down |

### SW-2 - The ABR quality check is enabled only at buffer events; it is disabled during all other downloads

ABR may decide only at points of the plan that every member of a set reaches with the same request: buffer directives. Quality check rules for primary events: a data or padding response with an active buffer directive (`true` or a non-empty array) enables quality checks, whether or not it releases a segment; init responses and responses without a directive never do. Enabling them only where a segment is released would leave a shorter member's ABR unconsulted in its trailing phase, where its set-mates' is consulted (SET-5). The buffer directives of a resume's refetch, which release nothing in any member, turn it on too, so a switch can come during a refetch; the switch guard prices it from the floor that refetch resumes for (SW-8). The `enableQualityCheck` flag is computed once before firing events and propagated as `bufferFlag` on padding/partial events. `_onPaddingLoaded` uses `e.bufferFlag` for quality check control. Scheduling for buffered segment loads is left to the vanilla `_onBytesAppended` path (with random delay enforced by the ScheduleController override). Vanilla fragment loads bypass `_schedule` entirely. Where `limitBitrateByPortal` is on, dash.js also checks every stream's quality at each resize of the element, a moment that is no buffer directive, on the level each member last reported at moments of its own; while a defense is active it does not, and the portal's limit applies at the next check the scheduler runs (`AbrController._isDecidedAtScheduledChecks`, which also has ABR choose between BOLA and the throughput rule at those checks, SET-5).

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
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() choosing between BOLA and the throughput rule | runs no quality check at a resize of the element while a defense is active |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() choosing between BOLA and the throughput rule | checks every stream's quality at a resize of the element without Dodge |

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

A switch that a seek of the viewer's clearing the buffer overtakes resumes where the seek does. ABR can decide a switch
in the moment between the element's seek and dash.js's handling of it, and the new representation's first request then
comes after the seek, with a cursor from before it. So a seek that clears the buffer sets the last resume's floors
aside (`restartInitCycles`, which the stream processor override calls before dash.js prepares the seek), and a switch
first seen while the seek's resume is pending reads those and sets its own aside: the seek's resume at its target holds
none of them. Past the plan while cycles remain, where the seek has no resume of its own, the plan goes on from where it
was (SW-11), the switch's resume included, and the floors set aside hold again, so a second switch within the refetch
walks no further `prefetchBursts` bursts back. Whether ABR's switch came just before the seek or just after it, which
can differ between members, then makes no difference. A seek that keeps the buffer leaves the plan and the floors where
they were.

Which of the two paths a switch takes is dash.js's choice, and the defense leaves it there. With fast switching
(`streaming.buffer.fastSwitchEnabled`), `StreamProcessor` asks for the request that covers the playhead plus one and a
half segment durations and replaces what is buffered from there; both the real playhead and that request are each
member's own. Either way, the resume is decided by the floors above, from buffer directives, which are the same in every
member, so the path a member takes changes what it appends and not what it sends.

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
| `dodge.DodgeDashHandlerOverride.js` | A switch whose first request comes after a seek that clears the buffer | resumes at the seek's target where the switch is first seen after the seek |
| `dodge.DodgeDashHandlerOverride.js` | A switch whose first request comes after a seek that clears the buffer | resumes at the seek's target where the switch was seen before the seek |
| `dodge.DodgeDashHandlerOverride.js` | A switch whose first request comes after a seek that clears the buffer | goes on from the switch's resume where the seek lies past the plan |
| `dodge.DodgeDashHandlerOverride.js` | A switch whose first request comes after a seek that clears the buffer | resumes where the cursor stood where no seek comes |
| `dodge.DodgeDashHandlerOverride.js` | A switch whose first request comes after a seek that clears the buffer | resumes at the seek's target where the switch is first seen after the seek (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch whose first request comes after a seek that clears the buffer | resumes at the seek's target where the switch was seen before the seek (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch whose first request comes after a seek that clears the buffer | goes on from the switch's resume where the seek lies past the plan (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a second switch within the refetch resumes no further back where no seek comes |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a second switch within the refetch resumes no further back where the switch is first seen after the seek |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a second switch within the refetch resumes no further back where the switch was seen before the seek |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a switch first seen after the seek resumes no further back than a resume before the seek |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | resumes at the target where the seek lies within the plan |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a second switch within the refetch resumes no further back where the switch is first seen after the seek (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a second switch within the refetch resumes no further back where the switch was seen before the seek (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a switch first seen after the seek resumes no further back than a resume before the seek (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | resumes at the target where the seek lies within the plan (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a switch first seen just after a seek that keeps the buffer resumes no further back than one seen before it |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a switch seen just before a seek that keeps the buffer resumes no further back |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a switch between a seek that keeps the buffer and a seek past the plan resumes no further back |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a switch after a seek that keeps the buffer and a seek past the plan resumes no further back |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a switch between a seek that keeps the buffer and a seek past the plan resumes no further back (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | a switch after a seek that keeps the buffer and a seek past the plan resumes no further back (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | resumes at the stream's first cycle once the next batch brings it within reach |

### SW-4 - ABR and a switch see the same thing in every member of a set

ABR decides at a point of the plan, from a buffer level, and what it decides changes where the plan resumes: all three have to be the same for every member of a set, whichever of its requests are real. A data cycle whose buffer directive releases a segment enables the quality check whether its own bytes are real or padding and whichever segment they belong to, so an early piece of a later segment that carries an earlier one's directive enables it; a cycle with no directive leaves it off (SW-2). The level ABR reads is the nominal one: `onBufferCycleLoaded` reports the level with the segment's duration variance taken out (PACE-6) at once, before anything reads the uncorrected value.

The switch that follows resumes from buffer directives alone (SW-3). Each request carries its cycle position, and the handler records, per representation, the position of the last data request whose response has arrived (`getLastCompletedCycle`), so a switch made with the cursor on a buffer directive already answered resumes at the next window rather than at the one that directive released. After a switch, a request for a segment already buffered resumes at the first window not buffered; after a seek, a segment already released is fetched again from the start of its window.

InsufficientBufferRule waits out the first segments after a start or a viewer's seek (`segmentIgnoreCount`) before it
votes, counting them as their appends end, a moment each member's own segments set. For a stream DodgeHandler reports
buffer directives for, the rule's override counts those instead, as BOLA hears them (SW-10): one at each data buffer
directive, a shorter member's trailing ones included, at the same point of the plan in every member. Counting the
segments released there would leave a shorter member's warm-up standing through its trailing padding, which releases
nothing where a longer member releases segments, so after a seek of the viewer's that keeps the buffer only the longer
member's rule would vote. A stream no directive is reported for counts its releases (`MEDIA_FRAGMENT_LOADED`, which
DodgeHandler fires at the buffer directive that releases each) while a defense is active, and its appends otherwise; the
rule itself only hands both events to its instance (`_onBytesAppended`, `_onMediaFragmentLoaded`). A segment queued
before a seek that clears the buffer is dropped, not released after it (SW-13), so only the plan's releases after the
seek count.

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
| `dodge.DodgeInsufficientBufferRuleOverride.js` | DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream | counts released segments, not appends, while a defense is active |
| `dodge.DodgeInsufficientBufferRuleOverride.js` | DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream | counts appends, not releases, while no defense is active |
| `dodge.DodgeInsufficientBufferRuleOverride.js` | DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream | InsufficientBufferRule alone counts appends, not releases, while a defense is active |
| `dodge.DodgeInsufficientBufferRuleOverride.js` | DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream | stops counting releases at its reset |
| `dodge.DodgeInsufficientBufferRuleOverride.js` | DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream | counts the buffer directives reported, so a shorter member's trailing ones end its warm-up after a seek |
| `dodge.DodgeInsufficientBufferRuleOverride.js` | DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream | counts a buffer directive once, not again for the segments it releases |
| `dodge.DodgeInsufficientBufferRuleOverride.js` | DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream | counts the releases of a stream no buffer directive is reported for |
| `dodge.DodgeInsufficientBufferRuleOverride.js` | DodgeInsufficientBufferRuleOverride: the warm-up of a defended stream | stops hearing buffer directives at its reset |

### SW-5 - A home representation switch drops what the outgoing representation queued, and the new plan fetches it for real

A buffer window spanning several segment indices, or selective buffering deferring an index past a flush point, can still be open when ABR, a manual switch, or a track switch moves the home representation. What the outgoing representation has downloaded whole and not yet released is queued, and which segments are queued is a member's own: a plan that brings a member's whole segment ahead of its buffer directive has it queued where a set-mate's pieces of it are still to come. Released at the switch, as before 11 December, a queued segment raised that member's level by a segment at once, and its later requests, and its audio, whose target follows the video level, went out on a schedule of its own until the new plan released that segment in the others.

`DodgeDashHandlerOverride.updateDefendedStreamInfo()` announces the switch on `REPRESENTATION_SWITCHED`, scoped to its stream and media type and naming the representation being left; `DodgeHandler._onRepresentationSwitched()` drops the queued init and media chunks of that stream and media type. Before the announcement, the switch's resume counts what is queued as needed (`DodgeHandler.getLowestQueuedIndex()`): the new representation's plan fetches every segment from the released floor, or from the lowest segment queued where that is lower than where it would otherwise need them from, for real. Every member then releases those segments at the new plan's buffer directives.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | announces a change of home representation |
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | names the representation being left |
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | scopes the announcement to its stream and media type |
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | announces only once its own state is settled |
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | stays quiet while the home representation is unchanged |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | drops what the previous representation queued, init and media, at any switch |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | getLowestQueuedIndex is the lowest segment a media type has queued, Infinity with none |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | fetches a segment the outgoing representation queued for real, below a later segment requested |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | leaves another media type alone |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | leaves another stream alone |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | is a no-op when the queue is empty |

### SW-6 - A re-requested init segment replays the defense's init cycles

A seek aborts the SourceBuffer, and `StreamProcessor` then calls `setInitSegmentRequired(true)` so the init segment is appended again. On a defended representation, the cycle sequence is how an init segment reaches the buffer, so `DodgeDashHandlerOverride.restartInitCycles()` rewinds `lastInitIndex` and reports the full init cycle count, and `getInitRequest()` serves the sequence again from the start.

The schedule controller override calls it (`ScheduleController._getInitRequestsLeft`) only when the player asks for an init segment (`initSegmentRequired`, a representation that is not the last initialized one, or a track switch) *and* the representation reports 0 remaining cycles. A sequence that has not finished still reports `> 0` and is not rewound. Without the rewind, the request is never made, the SourceBuffer is left without an init segment, and `initSegmentRequired` stays latched, since only `_initFragmentNeeded` clears it.

A seek to where nothing is buffered is the exception. It aborts the requests under way, and since a switch begins its init sequence just before data, a seek soon after a switch can abort a piece of an init in the middle of the sequence, which the rest of the sequence alone could never complete. So the stream processor override (`prepareInnerPeriodPlaybackSeeking`) calls `restartInitCycles()` before dash.js prepares such a seek, whether the sequence was used up or under way, and every member sends the whole sequence after it. A seek within what is buffered aborts nothing and leaves the sequence where it is.

Only the init counter moves: `lastCycleIndex` and `lastSegment` describe where playback sits in the data cycles, which a re-init does not change. A covered self-initialized stream reports 0 and stays on the media path, because it has no init cycles to replay. Without the module, the vanilla `DashHandler` stub reports -1, which leaves the stream to dash.js.

At the end of the stream, the replay is declined. dash.js's own end-of-stream handling seeks to the declared end, and when a member's video ends a hair before that end, the seek lands outside its buffer and asks for the init again: two requests that would name such a member at the end of its session. So once the stream is past its native end or every cycle has been requested, and the playhead is within one segment of the stream's end, `restartInitCycles()` reports 0 and nothing is fetched. A seek back into content, or cycles still to request, replays the init cycles. The stream processor override also reads `isDefendedPlanFinished()` (every cycle requested; false from the vanilla `DashHandler` stub) to skip dash.js's seek fix (`StreamProcessor._isSeekFixAllowed`), which would otherwise step the time back from a stream that is finished, not stuck in a gap, and loop with the gap controller.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | reports the full init cycle count again |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | serves the first init cycle again |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | serves the whole sequence again, ending on the flushing cycle |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay | restarted in the middle of the sequence, serves all of it again from the first cycle |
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
| `dodge.ScheduleControllerInitPath.js` | ScheduleController alone | takes the media path once the representation has been initialized, whatever the DashHandler reports |
| `dodge.ScheduleControllerInitPath.js` | ScheduleController alone | takes the init path when an init segment is required, whatever the DashHandler reports |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | does not replay after the plan is out and the playhead is at the end |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | does not replay once playback is past the end either |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | replays for a seek back into content after the plan is out |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | replays at the end while cycles remain |
| `dodge.ScheduleControllerInitPath.js` | a defended representation that has used up its init cycles | hands the current representation to the rewind |
| `dodge.DodgeDashHandlerOverride.js` | A finished plan at the end of the stream | is not finished while cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | A finished plan at the end of the stream | is finished once every cycle has been requested |
| `dodge.DodgeDashHandlerOverride.js` | A finished plan at the end of the stream | is never finished for a stream no defense covers |
| `dash.DashHandler.js` | Dodge override stubs | isDefendedPlanFinished() is present and false |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a defended stream starts its init cycles again, for its representation and the target, before dash.js prepares the seek |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a seek within what is buffered leaves the init cycles where they are |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a stream no defense covers is left to dash.js |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered, through StreamProcessor | a defended stream starts its init cycles again, for its representation and the target, before the requests under way are aborted |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered, through StreamProcessor | a seek within what is buffered aborts nothing, leaves the init cycles where they are, plays from the target or the media after it, and reports the level |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered, through StreamProcessor | StreamProcessor alone aborts the requests under way and does not start the init cycles again |
| `dodge.DodgeStreamProcessorOverride.js` | seeks and a defended stream whose plan has gone out | a plan that has not gone out: the time is moved past what dash.js takes for a gap |
| `dodge.DodgeStreamProcessorOverride.js` | seeks and a defended stream whose plan has gone out | a plan that has gone out: nothing is moved, the stream finishes |
| `dodge.DodgeStreamProcessorOverride.js` | seeks and a defended stream whose plan has gone out | StreamProcessor alone moves the time past what dash.js takes for a gap, whatever the DashHandler reports |

### SW-7 - A segment fetched again after a resume replaces the buffered copy when it is a better one

A resume walks back to a burst boundary every member of the set shares with prefetchBursts (SW-3), so it fetches again the cycles of segments the player already has, as padding: their bytes are discarded and their buffer directives release nothing. After ABR's startup switch, that refetch is the top rung's copy of the first segment, which arrives before the start level lets playback begin, while the buffer holds the lowest rung's. So the copy downloaded anyway is used: `DodgeDashHandlerOverride` marks a demoted cycle (`request.demoted`, and `request.demotedFull` on the one that completes its segment), `DodgeHandler` keeps a demoted segment's pieces aside and, once they cover it from its first byte, hands the whole segment to the buffer controller (`appendUpgrade`), which appends it in place of the buffered copy when it is from a representation of higher bandwidth and the decoder cannot have read it yet. It goes straight into the SourceBuffer, behind the releases queued, so no append event fires and neither the scheduler nor the mock buffer hears of it: the responses stay padding in every event, and the plan's requests and timing do not change. A lower or equal copy, one from an alternate representation (`quality`), and one not whole are not appended.

Two guards keep a better copy from disturbing what plays. The decoder: before playback begins, or resumes after a seek of the viewer's, a copy goes in anywhere short of its segment's end; once playback is under way, only while the playhead is at least `UPGRADE_LEAD_IN_SECONDS` (0.5 s) short of the segment's start, since Chrome decodes ahead of the playhead and replacing frames it has read stands the picture until a keyframe it can use. The next segment: the copy must end where the next buffered segment begins. On encodes whose rungs do not share frame boundaries, a higher rung's segment ends after a lower rung's next one begins, and overwriting that segment's first frame takes it out of the buffer (the buffer's end falls back by a segment); a first frame the hole closer moved back (PLAY-2) is overrun the same way. While the next segment is buffered from another representation, or moved back, the copy is held, and it goes in right behind that segment's own better copy from the same representation, so the segments of a refetch land from the last one back. A held copy the playhead comes near is dropped, and a reset forgets them all.

No append event announces a better copy, so the mock buffer does not hear of it, but where the copy ends later than the copy it replaces (another rung's frames end elsewhere), the buffered time grows, and the level the scheduler reads would grow with it. Which copies go in depends on each member's holes (the second guard holds a copy while the next segment is moved back), so under a varying rate the members of a set would pace their requests by their holes. How far a copy moves the end of the buffer the level reads, at the playhead, is therefore taken out of the mock buffer, and the level is what it would be without the copy. Not what it adds to the buffered time: a copy that starts earlier than the one it replaces, in a member whose first frame lies a little past the presentation's start, fills time before the playhead, which no level reads, and taken out it moved where that member's plan ends by as much.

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
| `dodge.DodgeBufferControllerOverride.js` | upgrades | takes out of the mock buffer what a better copy adds to where the buffer the level reads ends, so the level stays where it was |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | leaves the mock buffer alone where a better copy adds time before the playhead |
| `dodge.DodgeBufferControllerOverride.js` | upgrades | leaves the mock buffer alone where a better copy moves nothing of where that buffer ends |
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
| `dodge.DodgeBufferControllerOverride.js` | upgrades | drops a held copy the playhead passed for good, so a seek back to it does not bring it in |

### SW-8 - A prefetching stream switches up only once its buffer covers the refetch

A stream that declares `prefetchBursts` resumes that many bursts back on a switch (SW-3), and nothing new reaches its buffer until the burst that releases the first segment not yet released has gone out: every cycle from the resume point to that buffer directive is fetched first, one request at a time, each after the runtime's wait. Under a varying rate (about 1 to 10 Mbit/s), that refetch can outlast the buffer at a switch up: playback stalls, and the next drop switches down with a refetch of its own, so an unguarded defense prefetching ten bursts would stand still for minutes of a title, where undefended playback and a defense without prefetching do not stall.

`getSwitchDryTimeInSeconds` (`plan/CyclePlan.js`) prices a switch from the plan: the cycles from the new representation's resume point (`getResumeCycleIndex`, for the segment `getReleasedFloor` gives at the cursor) to the buffer directive that releases that segment (`getReleaseCycleIndex`), each costing the mean of the runtime's wait (`scheduleWaitBase` and half of `scheduleWaitRandom`), ABR's latency, and its bytes at ABR's safe throughput. `DodgeHandler.shouldHoldSwitch` holds a switch up while ABR's buffer level does not cover that time and a segment more, once playback has begun. `DodgeHandler.applySwitchGuard`, which `AbrController.checkPlaybackQuality` asks where the module is loaded, then switches to the highest representation whose switch the buffer covers, or stays. Nothing is held for:

- a switch down, since staying drains the buffer faster;
- a switch before playback has begun while a start level (`streaming.buffer.initialBufferLevel`) holds playback through the refetch, which then only lengthens the startup (without a start level, playback begins with the first segment, so a switch just before it stalls it as one just after does);
- a stream without `prefetchBursts`, which resumes at the burst of the segment it needs;
- a range without an end, or a missing throughput.

A switch restarts the new representation's init sequence (SW-3), and its init cycles go out before any data cycle, so the price counts them too. A switch made while a resume's refetch is under way resumes for the floor that refetch is for, not for the floor at its own cursor (SW-3), and ABR is consulted at the refetch's buffer directives too (SW-2). The guard prices such a switch from that floor (`DashHandler.getSwitchFloor()` of the stream ABR asks about, a period loading while another plays included, the floor the last resume was made for, read off buffer directives, so the same in every member): from the cursor, the refetch of a stream with deep prefetch that resumes at the plan's start would be priced shorter than it is. `src/dash/DashHandler.js` carries a stub for it, as for every method the override answers: FactoryMaker merges an override method only where DashHandler has one of that name, and a test checks that each has, since a unit test that calls the override directly cannot see a missing stub.

Once the last buffer directive has gone out, nothing being left to release, a segment or a trailing index (SW-3), every switch waits, of any defended stream and either way. Nothing new can come of it, and the new representation's init, which the runtime does not fetch again once its plan is done (SW-6), would never come: the stream would not end. Every member of a set reaches that point at the same request.

**A member in its trailing padding switches where a longer member of its set does.** A shorter member releases its last segment while a longer one at the same cursor still has content, so a guard that held every switch from a member's own last segment would let the longer member switch (and, with `prefetchBursts`, refetch) where the shorter one waits, which shows where the shorter's content ends. A trailing buffer directive therefore releases a trailing index (SW-3): the guard prices a trailing member's switch as it prices a longer member's at the same cursor, from the same bursts, and holds every switch only past the last buffer directive; the switch resumes for the same burst; the trailing phase goes on through the refetch (END-1); and each trailing index is credited once (END-7).

Every input is the same for every member of an anonymity set: the buffer level ABR reads (measured against the playhead clock, PACE-11), its throughput, the plan's positions and sizes, and the cursor's buffer directives. Members' content lengths differ by the few bytes header accounting gives each to reach one wire size, which moves the price by microseconds, far below the noise of a throughput estimate.

A real cycle without a range, which fetches its segment whole, is not priced: its size is not known, and the guard holds nothing on its account, where a ranged padding cycle of the same size in another member's plan is priced.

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
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | getSwitchFloor is the floor the last resume was made for, until a seek that clears the buffer |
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
| `dodge.DodgeHandler.js` | applySwitchGuard, the switch ABR's check makes | switches as the rules say when the guard holds nothing |
| `dodge.DodgeHandler.js` | applySwitchGuard, the switch ABR's check makes | switches to the highest representation in between whose switch the buffer covers |
| `dodge.DodgeHandler.js` | applySwitchGuard, the switch ABR's check makes | stays when every switch up waits |
| `dodge.DodgeHandler.js` | applySwitchGuard, the switch ABR's check makes | hands the guard the buffer level the scheduler reads, and ABR's throughput and latency |
| `dodge.SwitchCost.js` | Dodge switch cost | prices a member in its trailing padding as a longer member at the same cursor, by the bursts they share |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() with Dodge's switch guard | switches as the rules say without Dodge |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() with Dodge's switch guard | switches to the representation the module answers |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() with Dodge's switch guard | stays when the module answers the representation playing |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() with Dodge's switch guard | hands the module the stream, both representations, itself and what ABR reads |
| `dodge.SwitchCost.js` | Dodge switch cost | a whole-segment cycle without a range is not priced, where a ranged padding cycle of the same size is |
| `dash.DashHandler.js` | Dodge override stubs | getSwitchFloor() is present and -Infinity |
| `dodge.DodgeHandler.js` | shouldHoldSwitch, a switch up whose refetch the buffer cannot absorb | does not take a plan whose first cycle releases a segment for one whose buffer directives have all gone out |

---

### SW-9 - A switch that replaces the buffer resumes at the playhead

Two of dash.js's switches replace what is buffered: a switch of the audio track (another language; `streaming.trackSwitchMode.audio` is `alwaysReplace` by default) and a quality switch the application forces to replace the buffer. Each fires `BUFFER_REPLACEMENT_STARTED`, aborts the requests under way, clears the buffer, and asks for media at the playhead, as after a seek (`StreamProcessor._bufferClearedForReplacement`). Resumed where the outgoing representation's buffer directives had reached, as a switch that keeps the buffer resumes (SW-3), the new plan would leave the stretch from the playhead to there unfetched.

So at `BUFFER_REPLACEMENT_STARTED` for its stream and media type, the DashHandler override forgets the last resume's floors and any failed request (STALL-3), and the representation switch that follows does not resume from the outgoing plan: the request for the playhead (`getSegmentRequestForTime`) resumes the new plan there, after its init cycles.

- **The time it resumes for** is the playhead clock's (PACE-11), at the duration the MPD declares, not the real playhead's that dash.js asks for: each member's real playhead stands where its own holes and stalls left it, and members on either side of a segment boundary would send different cycles.
- **In trailing padding.** A shorter member's clock may stand past its own content: it resumes for that trailing index, as a longer member resumes for that segment, and credits no trailing index below it again (the replacement took the trailing credit out of the level), as a longer member releases no segment below the one it needs.
- **A seek of the viewer's before that resume** replaces it: the plan resumes for the seek's target (SW-11), not at the clock, because the buffer controller counts the level from where a seek resumes. A target past the plan while cycles remain gives the seek no resume of its own. For that case, the switch keeps aside the resume a switch that keeps the buffer would have had, from the outgoing representation's cursor (SW-3), and the plan goes on from there. Otherwise, it would go out again from its first cycle, where the switch had set the cursor.
- **A second switch before the resume** (ABR's during the first switch's init cycles, say), with no seek in between, resumes at the clock as the first switch would have. Like the first, it keeps a resume aside in case a seek follows, worked out for its own plan from the segment the first switch's kept resume named, since that one's cycle indices belong to the first representation switched to.
- **Once the resume at the clock has been tried**, whether or not it found a cycle (it finds none where the clock lies outside the plan), no seek takes it over, and the kept resume goes, so that no later switch reads its floors.

dash.js keeps the buffer at a switch of the track, whatever `trackSwitchMode` asks, once the playhead is within the stall threshold of its stream's end (`StreamProcessor.prepareTrackSwitch`). A shorter member stands at the end of its own content while a longer member at the same point of the plan still plays, so one would replace the buffer while the other kept it, and their traffic would show where the shorter member's content ends. The StreamProcessor override therefore has a defended stream replace the buffer as the mode asks. DodgeHandler drops what the media type had queued or in pieces (another track's, or covering media the replacement cleared), as a switch that keeps the buffer does (SW-5). The buffer override treats the replacement as a seek to where nothing is buffered (PACE-6, END-9): the banked variance describes media the replacement cleared, a release still being appended adds nothing, and a trailing phase is left.

After the replacement, the media the plan sends begins at the nominal start of the segment that holds the clock, which a member's own holes and stalls can have put more than a segment ahead of its real playhead.

- dash.js moves the element to new media only where it begins within a segment of the seek target dash.js gives, the real playhead (`BufferController._adjustSeekTarget`), so such a member's element would stand where nothing is buffered for good. The buffer override gives the playhead clock as the target where the clock is ahead (`setSeekTarget`).
- From the switch, a moment every member shares, until the element is in media appended since, the end the clock is told and the level count from the media the plan resumed for, or from its nominal start while the switch's clear is under way and until some of that media is in. So the clock stands from the switch until the resumed media is in, as a player without holes stalls at the buffer the switch cleared; counted from the media at the element, it would follow each member's own removal and seek.
- Fragmented text turned back on resumes at the clock as such a switch does, and drops what text had queued (SW-5).
- dash.js turns gap jumping off at the switch's `BUFFER_REPLACEMENT_STARTED` until a `TRACK_CHANGE_RENDERED`, which a quality switch within one adaptation set never brings, so a stream would stand at its next hole for good. While a defense is active, the gap controller turns it back on at `QUALITY_CHANGE_RENDERED` as well. The fault is dash.js's own, and without a defense dash.js's behavior is kept.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | a switch that replaces the buffer | resumes at the playhead, not where the outgoing representation's buffer directives had reached |
| `dodge.DodgeDashHandlerOverride.js` | a switch that replaces the buffer | the new representation's init cycles go out first |
| `dodge.DodgeDashHandlerOverride.js` | a switch that replaces the buffer | a replacement of another media type leaves this one's switch as it was |
| `dodge.DodgeDashHandlerOverride.js` | a switch that replaces the buffer | resumes at the playhead clock's position, not at the real playhead's |
| `dodge.DodgeDashHandlerOverride.js` | a switch that replaces the buffer in the trailing padding | resumes for the trailing index the clock is at |
| `dodge.DodgeStreamProcessorOverride.js` | a switch of the track | a defended stream replaces the buffer as the track switch mode asks, wherever its own stream ends |
| `dodge.DodgeStreamProcessorOverride.js` | a switch of the track | a defended stream whose mode keeps the buffer keeps it |
| `dodge.DodgeStreamProcessorOverride.js` | a switch of the track | a stream no defense covers is left to dash.js |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | drops what the previous representation queued when the switch replaces the buffer |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer | delegates to the parent |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer | takes the trailing credit out of the level |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer | sets the variance afresh from the next release |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer | delegates to the parent |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer | takes the trailing credit out of the level |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer | sets the variance afresh from the next release |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer | counts the media at the clock in the level and none in the stall level |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer | counts the media at the clock in the level and none in the stall level |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it | resumes as a seek does where the seek comes after a switch that replaced the buffer |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | goes on from where the plan was where a seek past the plan follows a switch that replaced the buffer |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | goes on from where the plan was where the switch that replaced the buffer is first seen after a seek past the plan |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | goes on from where the plan was where a seek past the plan follows a switch that replaced the buffer (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | goes on from where the plan was where the switch that replaced the buffer is first seen after a seek past the plan (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch and a seek past the plan, with prefetching | resumes at the playhead clock where no seek follows a switch that replaced the buffer |
| `dodge.DodgeDashHandlerOverride.js` | A switch that replaced the buffer, a second switch before its resume, and a seek past the plan | goes on from where the plan was, in the plan of the last representation |
| `dodge.DodgeDashHandlerOverride.js` | A switch that replaced the buffer, a second switch before its resume, and a seek past the plan | goes on from where the plan was, in the plan of the last representation (the override hearing the seek first) |
| `dodge.DodgeDashHandlerOverride.js` | A switch that replaced the buffer, a second switch before its resume, and a seek past the plan | resumes at the playhead clock where no seek follows |
| `dodge.DodgeDashHandlerOverride.js` | A switch that replaced the buffer, a second switch before its resume, and a seek past the plan | keeps nothing of the replaced switch's resume once the resume at the playhead clock has been tried |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer > the seek target dash.js gives | is the playhead clock where the clock is ahead of the real playhead |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer > the seek target dash.js gives | is the real playhead where the clock is not ahead of it |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer > the seek target dash.js gives | is a later target as dash.js gives it |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer > the seek target dash.js gives | is a seek of the viewer's target as dash.js gives it, the seek taking the resume over |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer > the seek target dash.js gives | is the real playhead in a stream with no defense |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer > the seek target dash.js gives | is the playhead clock where the clock is ahead of the real playhead |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer > the seek target dash.js gives | is the real playhead where the clock is not ahead of it |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer > the seek target dash.js gives | is a later target as dash.js gives it |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer > the seek target dash.js gives | is a seek of the viewer's target as dash.js gives it, the seek taking the resume over |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer > the seek target dash.js gives | is the real playhead in a stream with no defense |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a switch that replaced the buffer, the real playhead behind the media the plan resumed for | tells the clock where the resumed media ends, as a member whose real playhead is in it does |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a switch that replaced the buffer, the real playhead behind the media the plan resumed for | counts the level from the resumed media, as a member whose real playhead is in it does |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a switch that replaced the buffer, the real playhead behind the media the plan resumed for | counts from the media at the real playhead once the element is in it |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | jumps gaps again once the quality a replacing switch brought is rendered, while a defense is active |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | without a defense, jumps no gap after a replacing quality switch, as dash.js does |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | jumps no gap while a replacing switch's media is not rendered yet |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a switch that replaced the buffer, the real playhead behind the media the plan resumed for | tells the clock the resumed segment's nominal start while the clear is under way |
| `dodge.DodgeDashHandlerOverride.js` | DodgeDashHandlerOverride | stops listening to the event bus at its reset |
| `dodge.DodgeDashHandlerOverride.js` | a switch that replaces the buffer | a text track turned back on resumes at the playhead clock's position, not at the real playhead's |
| `dodge.DodgeDashHandlerOverride.js` | a switch that replaces the buffer | a text track turned back on drops what text had queued |
| `dodge.DodgeDashHandlerOverride.js` | a switch that replaces the buffer | a text track turned back on changes nothing for another media type, or in another stream |

### SW-10 - BOLA sees a defended stream from its buffer directives

BOLA keeps a state per stream from the segments it sees loaded (`BolaRule._onMediaFragmentLoaded`): the representation it is on, and a placeholder buffer it decays at each segment and grows at each one fetched again. `DodgeHandler` fires dash.js's `MEDIA_FRAGMENT_LOADED` where a buffer directive releases a segment, with the representation the segment's bytes came from. Heard from that event, a member that fetches a cycle group from another representation would set BOLA on that representation, and a shorter member in its trailing padding, whose directives release nothing, would stop decaying its placeholder. Both would make the members' switches differ under a varying rate.

BolaRule hands the event to a handler its instance exposes, as InsufficientBufferRule does (SW-4), and `DodgeBolaRuleOverride` registers with `DodgeHandler` (`addBufferDirectiveListener`). `DodgeHandler` tells it of every data buffer directive, where ABR's quality check is turned on (SW-2), before what the directive releases is fired:

- **Position:** the last segment index the directive releases, times the representation's segment duration. A trailing directive reports the trailing index it credits, which counts on from one past the member's last segment. A directive that releases nothing (a resume's refetch) reports the last position told, as dash.js tells BOLA of a segment fetched again. So does a trailing directive whose index the buffer controller has already credited in this trailing phase (`isTrailingIndexCredited`, a stub in `BufferController`): a switch in a shorter member's trailing padding requests it again where a longer member's refetch requests segments it has released, whose directives release nothing.
- **Representation:** the one the stream plays, whichever one the bytes came from (the DashHandler override carries it on the request, `homeRepresentation`).
- **No position told yet:** before the stream's first release, and from a seek of the viewer's (`PLAYBACK_SEEKING`, at which BOLA resets its state, and which dash.js does not fire for its own gap jumps) to the first release after it, a directive that releases nothing is not reported, as dash.js appends nothing there for BOLA to hear.

Each is the same in every member of a set. Once BOLA has heard a stream from its buffer directives, dash.js's own `MEDIA_FRAGMENT_LOADED` for it does not reach BOLA; a stream with none (undefended under `strictMode: false`) is heard as in dash.js. The rule's `reset()` stops listening.

At a segment's arrival, a response or a buffer directive, BOLA caps its placeholder buffer with the level dash.js last recorded (`BolaRule._checkNewSegment`), which a stream records at moments of its own (its appends and the element's `timeupdate`), so members whose levels are equal at every moment would cap it differently. For a media type BOLA hears from buffer directives, the override has the level recorded again first (`_getLevelAtNewSegment`, `DodgeHandler.refreshBufferLevel`), as a schedule tick records it (PACE-9), where the stream's SourceBuffer can still be read.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBolaRuleOverride.js` | DodgeBolaRuleOverride: what BOLA hears of a defended stream | listens for buffer directives from the time it is created |
| `dodge.DodgeBolaRuleOverride.js` | DodgeBolaRuleOverride: what BOLA hears of a defended stream | a buffer directive reaches BOLA as a segment of the home representation at the directive's position |
| `dodge.DodgeBolaRuleOverride.js` | DodgeBolaRuleOverride: what BOLA hears of a defended stream | dash.js's own release of a segment of a stream it hears from buffer directives does not reach BOLA |
| `dodge.DodgeBolaRuleOverride.js` | DodgeBolaRuleOverride: what BOLA hears of a defended stream | a stream no buffer directive has reached passes dash.js's releases to BOLA |
| `dodge.DodgeBolaRuleOverride.js` | DodgeBolaRuleOverride: what BOLA hears of a defended stream | reset stops listening and resets the rule |
| `dodge.DodgeBolaRuleOverride.js` | DodgeBolaRuleOverride: what BOLA hears of a defended stream | after a reset, a stream it heard from buffer directives passes dash.js's releases to BOLA again |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | a buffer directive that releases a segment is reported once, at that segment's position |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | is reported before the segment is released |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | a segment fetched from another representation is reported with the home representation |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | a directive that releases several segments is reported once, at the last of them |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | a trailing buffer directive is reported at its trailing index |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | a buffer directive that releases nothing is reported at the last position reported |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | a buffer directive that releases nothing before any segment is released is not reported |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | after a seek of the viewer's, a buffer directive that releases nothing is not reported at the old position |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | a response with no buffer directive, or an init response, is not reported |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears | a listener removed hears nothing more |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getNextSegmentRequest carries the home representation itself when quality override resolves to a different one |
| `streaming.rules.abr.BolaRule.js` | BolaRule, the segments it hears | hands MEDIA_FRAGMENT_LOADED to the handler its instance exposes |
| `dodge.AnonymitySet.js` | two members, one fetching a cycle group from another representation | let BOLA hear the same buffer directives, each with the representation the stream plays |
| `dodge.AnonymitySet.js` | two members of different length | BOLA hears the same buffer directives, at the same positions, while the shorter trails |
| `dodge.DodgeBolaRuleOverride.js` | DodgeBolaRuleOverride: what BOLA hears of a defended stream | records the level of a media type it hears from buffer directives again before BOLA reads it at a segment |
| `dodge.DodgeBolaRuleOverride.js` | DodgeBolaRuleOverride: what BOLA hears of a defended stream | leaves a media type no buffer directive has reached to dash.js's reading |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays > refreshBufferLevel | records the level of the media type's stream again |
| `dodge.DodgeHandler.js` | a period loading while an earlier one plays > refreshBufferLevel | records nothing where the stream's SourceBuffer is no longer attached to its MediaSource |
| `streaming.rules.abr.BolaRule.js` | BolaRule, the level it reads at a segment | reads the level dash.js last recorded through its instance |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears > a trailing buffer directive the buffer controller has credited | is told at the last position told, as a refetch is |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears > a trailing buffer directive the buffer controller has credited | after a seek of the viewer's, is not told, as a refetch is not |
| `dodge.DodgeHandler.js` | buffer directive listeners, what BOLA hears > a trailing buffer directive the buffer controller has credited | one not yet credited is told at its trailing index |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | says which trailing indices it has credited in the trailing phase |

### SW-11 - A viewer's seek is within the buffer up to where the plan's segments end

StreamProcessor asks the buffer controller whether media is buffered where a seek of the viewer's lands (`hasBufferAtTime`): it keeps the buffer if so, and otherwise clears it and fetches from there, the init sequence first (SW-6). dash.js answers from the buffered ranges, but a member's media starts and ends where its own encoding puts it, tens of milliseconds either side of the plan's nominal times, so a target between two members' buffered ends would be kept by one and cleared by the other. A defended stream answers from nominal times, the same in every member:

**The end of the media.** A target from the start of the last buffered range on (holes the gap controller jumps bridged, PACE-7) is buffered when it lies before that range's nominal end: its real end, plus what has been released and not yet appended (PACE-13), plus the mock buffer's duration variance (PACE-6) and, in the trailing phase, its credit. That is the end the playhead clock is told (PLAY-1). A member whose media runs short keeps its buffer and waits at the target for the segment the plan sends next; one whose media runs long clears it and fetches again from there, as the others do. A target behind the last range gets dash.js's answer, holes bridged, unless it lies further back than dash.js keeps (SW-12).

**The start of the media.** After a seek that cleared the buffer (SW-12), every member holds media from the segment it resumed at, starting where the member's own encoding puts it: later than the segment's nominal start where it has a hole there, or where MSE drops the frames an open-GOP segment opens with after the seek's init. dash.js's `getRangeAt` takes a target up to `smallGapLimit` before media for buffered, but its gap controller does not jump to the only buffered range ahead of the playhead (`GapController._getNextRangeIndex`). So for a defended stream:

- a target before all of the buffered media is buffered only within the nominal span of that media's segment (the first range's start, rounded to the representation's segment duration);
- a target in that media is buffered only from the nominal start on, as for a member whose media starts a little before it (its first audio frame, where the frames fall);
- a target in a hole is buffered up to `smallGapLimit` before the nominal start of the next media's segment where the gap controller jumps large gaps (`jumpLargeGaps`, on by default), since the gap to a member's media can then be a little over `smallGapLimit`; otherwise dash.js's answer stands.

**A kept target with no media at it** (in a hole, or before the media of the segment a seek resumed at, where a set-mate has media). The browser does not complete such a seek by itself, and dash.js's gap controller looks at a seeking element only right before a period's end (`GapController._shouldCheckForGaps`; in defended playback also at one in a hole, after a second or two, PLAY-1). So the stream processor override has the buffer controller put the element at the start of the next media by an internal seek (`playFromKeptTarget()`), as dash.js does after a seek that cleared the buffer (`BufferController._adjustSeekTarget`); the playhead clock, which an internal seek does not move, stays at the target, as in the set-mate. For audio and video only, as dash.js's own move.

- Where the next media is not in yet (past the end of the media, within what the releases to come cover, or past a finished plan), dash.js moves the element once it is (`setSeekTarget`).
- A seek of the viewer's that keeps the buffer first drops any earlier seek target, dash.js's own from a seek that cleared the buffer included. dash.js keeps a target until playback plays and moves the element to it at a later append where the media there is apart from the media at the element, which a member with a hole between two targets would do and a set-mate without one would not.

**The end of the plan.**

- Past the end of a plan that has gone out in full, nothing is left to fetch: a target at the plan's end or past it (`isPastFinishedPlan`, the DashHandler's), such as the end of the seek bar a quarter of a second past the media (END-14), is buffered in every member, which keeps its media to end with. Taken for unbuffered, every member would clear its buffer and fetch nothing, and Firefox ends no element one of whose SourceBuffers holds nothing (END-12).
- A seek within a period that clears the buffer resumes for the segment before the target's where the target lies at that segment's nominal start or within half a second after it. Otherwise a shorter member's seek to the nominal end of its own content (which a page can take from its MPD), or up to the quarter second past it that its duration is held past its media, would resume in its trailing padding, which appends nothing. Resumed a segment back, every member fetches that segment, the shorter member's own last one, and holds media to end with. A seek deeper into a shorter member's padding (a period declared at the set's length) still resumes in the padding.
- Such a seek after a switch that replaced the buffer, before the switch's resume, takes the resume over (`restartInitCycles`), so that the DashHandler resumes where the buffer controller counts the level from, not at the segment holding the playhead clock (SW-9).
- Further past the plan's end while cycles remain, the plan goes on from where it was. A member whose media runs a quarter of a second or more past its nominal end has such a target at the end of its seek bar once that media is in (END-14; with dash.js's append window off, media whose timestamps run ahead of its segments' declared durations, say). dash.js aborts the request under way at the seek, and the cursor has passed its cycle, so the request a stream built last and has not had answered is requested again first, as a failed one is (STALL-3).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target at the end of the media, decided by where the plan's segments end | one short of the plan's end, past a member's media that runs short, is buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target at the end of the media, decided by where the plan's segments end | one past the plan's end, inside a member's media that runs long, is not buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target at the end of the media, decided by where the plan's segments end | a segment released and not yet appended counts at its nominal duration |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target at the end of the media, decided by where the plan's segments end | one behind the last range is dash.js's, holes bridged |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target at the end of the media, decided by where the plan's segments end | with nothing buffered, nothing is |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target in no buffered range, decided from nominal starts | takes a target before all of the buffered media for unbuffered, however close |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target in no buffered range, decided from nominal starts | takes a target within the nominal span of the first media's segment for buffered, where its media starts later |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target in no buffered range, decided from nominal starts | finds the segment on the representation's own durations |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target in no buffered range, decided from nominal starts | in a hole, takes a target up to smallGapLimit before the next media's segment's nominal start for buffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target in no buffered range, decided from nominal starts | in a hole, takes none further back where the next media starts earlier |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target in no buffered range, decided from nominal starts | in a hole, is dash.js's where large gaps are not jumped |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target in no buffered range, decided from nominal starts | is dash.js's for a stream that is not defended |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target in no buffered range, decided from nominal starts | takes a target in the first buffered media before that media's segment's nominal start for unbuffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target in no buffered range, decided from nominal starts | takes a target in the first buffered media for buffered from that media's segment's nominal start on, on the representation's own durations |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | a defended stream takes a target past the end of a plan that has gone out for buffered, whatever is buffered there |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands | a stream that is not defended is dash.js's past the end of a plan |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | takes no target for past the finished plan while cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it | resumes for the segment before where the target lies within half a second after its nominal start |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it | resumes for the segment before where the target lies at a segment's nominal start |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it | resumes for the target's segment further into it |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it | resumes for the first segment at its start |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it | resumes for the first segment within half a second after its start |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it | resumes as a seek does where the seek comes after a switch that replaced the buffer |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it | resumes for the plan's last segment where the target lies within half a second past the plan's end |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it > further past the plan's end while cycles remain | requests again the cycle whose response the seek cut off, then goes on with the plan |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it > further past the plan's end while cycles remain | goes on from the cursor where the last cycle requested was answered |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it > further past the plan's end while cycles remain | leaves a seek that resumes the plan within it to the resume |
| `dodge.DodgeDashHandlerOverride.js` | A seek that clears the buffer at a segment's nominal start or just past it | leaves a request for a time that no such seek asked for at that time's segment |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | puts the element at the start of the media after a target in a hole |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | puts the element at the start of the media after a target before all of it |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | moves nothing where there is media at the target, and hands dash.js no target |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | moves nothing where the element is at that media already |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | past the end of the media, leaves the element to dash.js once the next media is in |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | drops a seek target it handed dash.js at the next seek that keeps the buffer |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | drops a seek target dash.js set at a seek that cleared the buffer, too |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | moves nothing in a stream of text |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | moves nothing in a stream that is not defended |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a seek within what is buffered has the buffer controller play from the target or the media after it |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a seek to where nothing is buffered leaves the element to dash.js, which moves it once the media is in |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered, through StreamProcessor | a seek within what is buffered aborts nothing, leaves the init cycles where they are, plays from the target or the media after it, and reports the level |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered, through StreamProcessor | StreamProcessor alone keeps the buffer at a seek within it and moves nothing |
| `dash.DashHandler.js` | Dodge override stubs | isPastFinishedPlan() is present and false |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > playFromKeptTarget, at a seek of the viewer's that keeps the buffer | hands dash.js the viewer's target as it is, while a switch that replaced the buffer waits for its own |

### SW-12 - A viewer's seek back further than dash.js keeps is taken for unbuffered in every member

dash.js prunes the media behind the playhead to `bufferToKeep` (20 s by default), every `bufferPruningInterval`, but only while a stream's buffering has not completed (`BufferController.pruneBuffer`). A shorter member of a set completes its buffering tens of seconds before a longer member does, and from then on keeps all it has while the longer member goes on pruning. A seek back further than `bufferToKeep` in that stretch would find media in the shorter member and none in the longer, which alone would clear its buffer and fetch from the target, the init sequence first (SW-6).

DodgeHandler notes where the playhead clock stood when a seek of the viewer's moved it (`getViewerSeekFrom()`), before the clock goes to the target, and each defended stream keeps the highest it has stood at such a seek since the stream's buffer was last cleared whole.

- **The horizon.** No member has pruned media within `bufferToKeep` of that point and a segment more (a removal of video goes on to the next random access point, which a segment starts with), since each member's real playhead is behind the clock (PACE-11), or ahead of it by the few tens of milliseconds an element can play of media a seek's clear takes out (below). Further back any member may have. For a defended stream, `hasBufferAtTime` answers no for a target further back than that, whatever is buffered there; within it, SW-11 applies.
- **The highest, not where this seek found the clock:** pressing "back 15 s" twice, the second seek starts where the first put the clock, and lands where a longer member pruned before the first.
- **What is cleared.** Answered no, dash.js clears all but the media from the target on and `bufferToKeep` behind it, and fetches from where the media from the target on ends (`getAllRangesWithSafetyFactor`), which depends on what a member still holds. A defended stream clears all of its buffer at every seek it takes for unbuffered, so every member fetches from where the seek resumes and holds the same media after it.
- **Outside this:** media a browser evicts on its own within that horizon (WebKit under memory pressure, a QuotaExceededError's clearing, REL-11). Before any seek of the viewer's, and where playback had not started when it came, nothing changes.

From such a seek to the first release after it that is appended (a release whose append the seek aborts adds nothing,
PACE-11), or in a shorter member's trailing padding the first trailing credit, the stream tells the playhead clock no end
past where the clock stands. Until the clear has gone through, the SourceBuffer still holds the media it takes out, and
the element can play what is at the target (some tens of milliseconds in Firefox); how long is the browser's, and
whether there is media there at all is the member's own pruning's. Told where that media ends, the clock would leave
the target with it. The element then stands ahead of the clock by what it played, until its seeks across holes and its
stalls put it behind again. This applies only at a seek of the viewer's: a switch that replaces the buffer clears it
too, but resumes at the playhead clock, which stands from the switch until the media the plan resumed for is in (SW-9).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | is not buffered, whatever is buffered there |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | within bufferToKeep and a segment of it is decided as before |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | follows bufferToKeep |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | follows the segment's duration |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | counts from the highest the clock stood at a seek, not from where this seek found it |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | counts again from where everything was cleared |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | gives one answer however often a seek asks it |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | is decided as before where no seek of the viewer's has been seen, or playback had not started |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | is dash.js's for a stream that is not defended |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | has everything cleared, the media around the target included |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | has everything cleared for any target a defended stream takes for unbuffered |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target further behind where the playhead clock stood than dash.js keeps | has dash.js's ranges cleared for a stream that is not defended |
| `dodge.DodgeHandler.js` | the playhead clock | keeps where it stood when a seek of the viewer's moved it |
| `dodge.DodgeHandler.js` | the playhead clock | leaves where it stood unknown at a seek before playback starts, and forgets it at a reset |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > media the seek clears, still there at the target | does not move it |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > media the seek clears, still there at the target | it runs from the target once the first release after the seek has come |
| `dodge.DodgeBufferControllerOverride.js` | prepareForReplacementTrackSwitch, a switch that replaces the buffer | stands the playhead clock from the switch until the media the plan resumed for is in |
| `dodge.DodgeBufferControllerOverride.js` | prepareForForceReplacementQualitySwitch, a switch that replaces the buffer | stands the playhead clock from the switch until the media the plan resumed for is in |

### SW-13 - A seek that clears the buffer releases nothing queued before it

A segment that has come in whole waits in DodgeHandler's queue for the buffer directive that releases it, and pieces of a segment wait there for the rest. At a seek of the viewer's that clears a defended stream's buffer, what the media type had queued covers media the clear takes out, and the plan fetches again what it needs from where the seek resumes (SW-6, SW-11, SW-12). Kept, a waiting segment would be released into the cleared buffer at the first buffer directive after the seek, only in a member that had one waiting at the moment of the seek, and InsufficientBufferRule's warm-up after the seek would count it (SW-4).

So the queue is dropped (`DodgeHandler.dropQueued`):

- by the DashHandler override, when the stream processor override starts its init cycles again for such a seek (`restartInitCycles`, told the target), as DodgeHandler does at a switch that replaces the buffer (SW-9). Not where the seek's resume lies past the plan while cycles remain: the plan then goes on from where it was (SW-11), and the segments under way need what they had;
- by the stream processor override, at a seek into another period, which clears every buffer of the period being left;
- by DodgeHandler, for every media type of a period's stream that is deactivated (one loading ahead when a seek moves elsewhere, the period playback has left, the active one at a track switch that resets the SourceBuffers or at a decode error's recovery), whose stream processors are reset and which starts afresh if it comes back.

A representation switch first seen while such a seek's resume is pending (one ABR decided between the element's seek and dash.js's handling of it, SW-3) is announced as coming after the clear, and DodgeHandler drops what the outgoing representation had queued, as at any switch (SW-5): it covers media behind the seek's target, which the clear took out. Only past the plan while cycles remain does such a seek leave a queue for the switch to find.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > a seek of the viewer's that clears the buffer, or a period's stream deactivated | drops what the media type had queued or in pieces, which the next buffer directive then does not release |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > a seek of the viewer's that clears the buffer, or a period's stream deactivated | drops a queued init segment too |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > a seek of the viewer's that clears the buffer, or a period's stream deactivated | keeps what the other media type queued |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > a seek of the viewer's that clears the buffer, or a period's stream deactivated | drops what every media type of a stream queued when the stream is deactivated |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > a seek of the viewer's that clears the buffer, or a period's stream deactivated | leaves another stream's queue at a deactivation |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > a seek of the viewer's that clears the buffer, or a period's stream deactivated | a stream nothing was queued for is left as it is |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > what the media type had queued, at a seek that clears the buffer | is dropped, for the stream and media type, where the seek resumes the plan at its target |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > what the media type had queued, at a seek that clears the buffer | is dropped where the seek resumes for the plan's last segment |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > what the media type had queued, at a seek that clears the buffer | is kept where the seek's resume lies past the plan while cycles remain, the plan going on from where it was |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > what the media type had queued, at a seek that clears the buffer | is kept at dash.js's own ask for the init |
| `dodge.DodgeHandler.js` | Partial segment combination, _onFragmentLoadingCompleted > home representation switch | drops what the previous representation queued where a seek that cleared the buffer came first |
| `dodge.DodgeDashHandlerOverride.js` | Representation switch announcement | says whether a seek that cleared the buffer came before the switch was seen |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a defended stream starts its init cycles again, for its representation and the target, before dash.js prepares the seek |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a seek into another period drops what a defended stream had queued, for its stream and media type, before dash.js prepares the seek |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a seek into another period leaves a stream no defense covers to dash.js |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered | a stream no defense covers is left to dash.js |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered, through StreamProcessor | a defended stream starts its init cycles again, for its representation and the target, before the requests under way are aborted |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered, through StreamProcessor | a seek into another period drops what a defended stream had queued, before the requests under way are aborted |
| `dodge.DodgeStreamProcessorOverride.js` | a seek to where nothing is buffered, through StreamProcessor | StreamProcessor alone aborts the requests under way at a seek into another period and drops nothing |

### SW-14 - `QUALITY_CHANGE_RENDERED` names the representation played, not a padding cycle's

dash.js fires `QUALITY_CHANGE_RENDERED` when the playhead reaches media of another representation, taking the first request it has made that covers the playhead (`ScheduleController._completeQualityChange`). A defended stream also fetches padding, which names a segment of the plan, often of another representation, and is discarded: taken for the media played, it named a quality nothing on screen had, for a page that shows the quality played. The check passes over requests marked `padding`, which no request dash.js makes carries. The event's moment follows the real playhead, each member's own, as it does in any player; a page must not send traffic on it.

| File | Suite | Test |
|---|---|---|
| `streaming.controllers.ScheduleController.js` | QUALITY_CHANGE_RENDERED | names the representation of the request the playhead plays, not a padding request's |
| `streaming.controllers.ScheduleController.js` | QUALITY_CHANGE_RENDERED | names nothing where the first request is missing, as dash.js does |
| `streaming.controllers.ScheduleController.js` | QUALITY_CHANGE_RENDERED | names the first request covering the playhead without Dodge |

## The end of the plan

### END-1 - `getIsTrailing()` correctly reflects the trailing phase

The phase begins one cycle earlier than `request.trail` does: as soon as the last content cycle has been requested, because every cycle after it is padding. A progressive stream is excepted, see PROG-5.

A switch in the phase does not end it. Its refetch can reach back to content cycles (SW-3), but every segment has been released, and what the phase has credited stands: while the floor of the last resume is a trailing index, `getIsTrailing()` and every request's `trail` stay true until the last cycle has been requested. Following the cursor alone, a trailing member's refetch that reaches back into content would end the phase and throw away its credit (END-9).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsTrailing() returns false before any cycles are consumed |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsTrailing() returns true when lastCycleIndex == maxNoPad and trailing cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a switch in trailing padding whose refetch reaches back into content stays in the trailing phase |
| `streaming.controllers.PlaybackControllers.js` | Initialized > the time since the stream ended | is 0 before the stream has ended, and counts from the element's ended |
| `streaming.controllers.PlaybackControllers.js` | Initialized > the time since the stream ended | leaves out a stall that begins and ends after the end |

### END-2 - Segment downloading is not marked complete during trailing

`isLastSegmentRequested()` returns `false` while padding cycles remain, preventing the player from declaring the stream finished prematurely. After a switch in the trailing padding, no real cycle is requested again, so the segment last requested is not known to the new representation; the stream reports its last segment requested at the end of the plan all the same, every segment having been requested before the switch.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | isLastSegmentRequested() returns false when cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | isLastSegmentRequested() returns true when lastCycleIndex reaches the last cycle |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a member that switches in its trailing padding reports its last segment requested at the end of the plan |

### END-3 - In the trailing phase the schedule timer stops where dash.js stops it, as a longer member's does

`_shouldClearScheduleTimer()` returns the parent's verdict in the trailing phase as at any other point. dash.js stops a stream's schedule where the element is paused under `streaming.scheduling.scheduleWhilePaused: false` or its text track is turned off, and a longer member of the set, still in its content, stops there too; under the default settings it never stops a video or audio stream's schedule, so the trailing padding goes on as content would. Keeping a trailing stream's schedule alive there had a shorter member request through a pause where a longer one waited. STALL-5 outranks the verdict: a stream stalled by a download failure stops scheduling, padding included.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns true (clear timer), during trailing: returns true, as for a longer member |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns true (clear timer), not trailing: returns true (clears normally) |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns false (keep timer), not trailing: returns false |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns false (keep timer), during trailing: still returns false |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | dashHandler absent: falls back to parent result without crashing |

### END-4 - Buffering completion is deferred until the trailing cycles are done

`BufferController` concludes that the period is fully buffered as soon as the buffered range reaches the period end, which happens when the last content segment is appended. On a defense whose data cycles cover the whole presentation, that is *before* any trailing padding has gone out, and `ScheduleController.startScheduleTimer()` refuses to arm a timer on a completed buffer, so the phase would never start. `getIsBufferingCompleted()` therefore answers `false` for the length of the phase. `Stream` reads the same getter, so `mediaSource.endOfStream()` is held back with it.

The deferral outlives `getIsTrailing()`, which goes false when the *last* trailing cycle is requested rather than when its response arrives, and a seek out of the phase does not lift it. Only the release in END-5 does. `reset()` clears it. This requirement is what lets the schedule timer be armed at all in the trailing phase.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | reports the parent answer verbatim when the defense never trails |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | hides the parent completion while the trailing phase is running |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | keeps hiding it after the last trailing cycle is requested, while its response is in flight |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a seek out of the trailing phase does not lift the deferral |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | reset() clears the deferral a finished trailing phase left behind |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | defers again when a second trailing phase begins after the first one finished |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a switch outside the trailing phase lifts the deferral the representation left had set |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a switch in the trailing phase keeps the deferral |

### END-5 - The final trailing padding response hands buffering completion back

`BufferController._checkIfBufferingCompleted` fires `BUFFERING_COMPLETED` only on the transition of its own private flag, which already happened while END-4 was hiding it, so `Stream` would never re-evaluate and the stream would never end. A trailing padding response arriving after the handler has left the trailing phase is the last one, and it releases the completion, writing the value the parent already holds back to it so that the event fires a second time.

- It releases once per phase, only when the parent had in fact completed, and never for a defense that did not trail. A phase entered after a seek is released the same way: released only once per session, a stream would stay alive forever after a seek.
- Where the parent had not found the period buffered yet, the release has it look, once the appends under way have ended (`BufferController.segmentRequestingCompleted`, as the scheduler does when it finds no request to send). The parent otherwise looks only at an append, which a member that trails no longer makes, and at the scheduler's next look, which comes later than a longer member's last append. In a source of several periods, the next period starts loading there (END-13).
- The stream's end then waits for the end of the plan (END-12).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | reports the parent answer once the final trailing padding has landed |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | releases the parent completion on the final trailing padding so the stream can end |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | does not release on a trailing padding that is not the last one |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | does not release when the parent never completed buffering |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | releases only once even if further trailing padding arrives |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | has the parent look whether the period is buffered at the last trailing response, once the appends under way have ended |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded releasing the deferred completion | does not have the parent look once the stream has been reset meanwhile |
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

`onPaddingLoaded()` credits `segmentDuration` to the mock buffer when `e.buffer = true` and `e.trailingIndex` names a trailing index not yet credited in the phase. DodgeHandler sets `e.buffer = request.buffer === true && !hasDataRelease`: if the trailing padding cycle with the buffer flag caused pending segments to be released, `e.buffer` is set to `false` and the mock buffer is not incremented, since the real buffer received content. Only trailing cycles that release no segment (pure padding) cause the mock buffer to grow. Non-trailing padding events (`e.trail = false`) do not affect mock buffer state.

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

### END-8 - The playhead clock plays through the trailing credit at playback rate, as a longer member's playhead plays its media

In the trailing phase, the mock buffer's credit (END-7) stands for the media a longer member of the set plays past this member's content. `updateBufferLevel()` reports it to the playhead clock with the buffered end and the duration variance, as outside the phase (PACE-11), so the clock plays through the credit as a longer member's playhead plays through its media: it stands while the viewer pauses, follows the playback rate, waits at the target of a seek of the viewer's for media past it, and waits where the credit or another media type's media runs out. The level (the buffered end plus the mock buffer less the clock) therefore falls as a longer member's does, so the scheduler's gate opens one fake segment per segment duration of playback and the padding cycles go out on the schedule the manifest describes. The real playhead waits at the end of the real media meanwhile. The mock buffer itself only grows in the phase, and goes to zero only where the stream leaves it (END-9).

This matters at a wait for media still to come. When the rate falls while a shorter member's audio is in its trailing phase and its last video segment is still on the network, every member's playhead waits for video inside its content, and a longer member's audio level stands there. So does the shorter member's: the clock waits at the end of the video and takes nothing from the audio's credit or variance.

A seek of the viewer's back within the buffer takes the clock to its target, where it plays the real media again and then the credit, which the seek leaves where it was. Forward within the buffer, it plays the credit from the target.

The real playhead can pass the end of one media type's media in the phase: some browsers (e.g., Chrome) play on with the sound after the video runs out, and the credit holds a stall off (PLAY-3), so a shorter member whose audio runs past its video plays on to the end of the audio. That type still reports the end of the last buffered range before the playhead (`_getMediaEndBefore`), plus the credit; reported at the playhead, its end would run on with the sound, and the clock past where a longer member's waits.

The phase goes on after the last trailing cycle is requested, where `getIsTrailing()` goes false with nothing left to request, and the credit stays to the plan's end: the audio scheduler's target is the video level last reported plus a second (SET-4), and audio's last trailing cycles can come after video's.

The mock buffer carries the duration variance the content banked (PACE-6) through the phase, and is not floored at zero: a member whose media runs longer than the MPD says reaches the phase with a negative variance, and its real buffer reaches that much past the nominal end, so its level is a longer member's only with the variance in it.

Nothing here uses `PlaybackController.getTimeSinceStreamEnd()`: it counts from the native end, which never comes when actual media falls a fraction short of the declared duration, and it excludes stalled time, which the wait at the end of real content is by definition.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | when not trailing, delegates to parent.updateBufferLevel() |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | when trailing, the mock buffer keeps its credit while the playhead stands still |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | while the playhead advances, the mock buffer holds |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | after the last trailing cycle is requested, the credit stays |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | a negative variance carried into the trailing phase stays in the mock buffer |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | the trailing phase reads as open from its start until the stream leaves it |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | reset() closes the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a content cycle after the release closes the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a non-trailing padding after the release closes the trailing phase |
| `dodge.DodgeBufferControllerOverride.js` | getIsBufferingCompleted | a seek out of the phase before the release keeps it open while the deferral stands |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing stays true while a buffer controller still holds the trailing phase open |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing is false once the buffer controller has closed the phase |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing is false once the active stream has finished buffering |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | in the trailing phase the clock plays the real media and then the credit, wherever the real playhead stands |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | in the trailing phase, a clock that waited where the credit ran out runs on from the next credit |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | in the trailing phase, a media type the real playhead has run past reports the end of its media plus the credit |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | in the trailing phase the clock plays through the credit, stands while the viewer pauses, and goes on when playback does |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | in the trailing phase the clock plays through the credit at the playback rate |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | in the trailing phase, a wait for another media type's media leaves the level alone |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a seek of the viewer's back within the buffer in the trailing phase keeps the credit, which the clock plays again from the target |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | a seek of the viewer's forward within the buffer in the trailing phase plays the credit from the target |

### END-9 - The trailing credit goes when the stream leaves the trailing phase

A cycle that is not trailing padding, arriving after a seek out of the trailing phase, takes the trailing credit out of `mockBuffer` and leaves the phase, clearing stale trailing state and the trailing indices credited with it, so that the plan credits them anew when it reaches its trailing padding again. The duration variance the content's segments banked (PACE-6) stays: a switch made after the last content request resumes in the content and leaves the phase with the buffer kept, and a set-mate that never trailed there counts the variance in its level too.

- A seek out of the phase leaves the handler not trailing with cycles still to request (`hasUnrequestedCycles()`). After the last trailing cycle is requested the handler is not trailing either, but with nothing left, and the phase goes on (END-8).
- A seek to where nothing is buffered (`prepareForPlaybackSeek`, which StreamProcessor calls only then) resumes the plan in the content, so it resets the mock buffer and the credited trailing indices at once and closes the phase. With the playhead at the end of the content, the trailing credit is the whole level; kept until a content cycle loaded, it would hold the level within a segment of the target, where the scheduler does not request, and that cycle would never be requested.
- The phase begins when the last content cycle is requested (END-1), so that segment's append can end in it: the append adds the segment's variance to what the phase carries, and leaves nothing.
- The content cycles a switch in the trailing padding refetches are trailing (END-1), and reset nothing.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | e.trail = false after a seek back out of the trailing phase, resets mockBuffer to 0 |
| `dodge.DodgeBufferControllerOverride.js` | onBufferCycleLoaded | the last content segment, appended after the trailing phase began, adds to the variance the phase carries |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | a trailing-phase padding response that releases no trailing index neither credits nor resets |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | leaving the trailing phase clears the credited indices, so the next phase credits them again |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a seek back into content ends the trailing phase, and the trailing buffer directives come again |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered > in the trailing phase | takes the trailing credit out of the level while padding is still to go out |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered > in the trailing phase | takes it out once the last trailing padding has gone out |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered > in the trailing phase | closes the phase once its last padding had gone out, so stalls are decided from real media |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered > in the trailing phase | credits the trailing indices again when the plan reaches its padding again |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | a padding response with no trail while the handler still trails leaves the trailing credit as it was |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | leaving the trailing phase after a seek that cleared the buffer counts nothing of the cleared media's variance |
| `dodge.DodgeBufferControllerOverride.js` | onPaddingLoaded | leaving the trailing phase takes out the trailing credit and keeps the variance |

### END-10 - No spurious seeks during trailing

Two complementary mechanisms prevent spurious seeks during the trailing phase:

1. **`DodgeGapControllerOverride._shouldJumpGap`** returns `false` in defended playback
(`DodgeHandler.isDodgeActive()`), and while `DodgeHandler.holdsPlaybackEnd()` holds, for any jump but one to the next
buffered range (GapController tells the hook which jump it is asking about, `{ isToNextRange }`). That rules out the
jump to stream end and the stall fix: a defended stream's end is the plan's (END-12), and `PlaybackController` announces
the jump as a seek of the viewer's, which moves the playhead clock and has the stream clear its buffer and fetch from
the target, in that member alone. This is the primary prevention mechanism. `holdsPlaybackEnd()` covers the whole
phase, response included: a stream processor counts as trailing while its handler's flag is set **or** its buffer
controller still holds the phase open (`isTrailingPhaseOpen()`, true until the final padding response arrives), as
`isDodgeTrailing()` reads them. Since dash.js leaves the stream's finished buffering standing through a seek back,
`isDodgeTrailing()` takes it for the end of the phase only where each audio and video stream processor's own buffering
has completed as well. `holdsPlaybackEnd()` also covers the wait for the end of the plan (END-12), for a member with no
trailing padding too. A hole inside the content still to play is jumped as at any other time: a shorter member trails
while up to a buffer target of its real content remains, and a hole left unjumped there would freeze the picture to the
end (PLAY-1).

2. **`DodgeDashHandlerOverride.getSegmentRequestForTime`** intercepts any seek that does reach it (time within one
segment duration of stream end, with a data cycle requested and `getTimeSinceStreamEnd() > 0` **or every cycle already
requested**) and routes to `getNextSegmentRequest()` instead; after a seek of the viewer's that cleared the buffer, only
a target at the plan's end or past it does (SW-11), and every member fetches from any other target (END-13). This is a
defense-in-depth fallback.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | during trailing: the jump to stream end and the stall fix are suppressed (no spurious seek) |
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | during trailing: a hole inside the buffered content is still jumped |
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | in defended playback: the jump to stream end and the stall fix are suppressed, whatever holds |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | isDodgeTrailing stays true after a seek back once the stream had finished buffering, while a stream trails again |
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | while a stream's end waits for the end of the plan: the jump to stream end and the stall fix are suppressed |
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

dash.js checks every 200 ms whether the playhead has reached the active stream's end and, if it has, signals the end of playback itself (`StreamController`'s playback ended timer, `PLAYBACK_ENDED`), for browsers whose element does not fire `ended`. A shorter member reaches its own content end while its trailing padding still goes out, and a browser can let its playhead pass the period's end there (Firefox's, by a few milliseconds, where a member's media ends a little past it). Ended then, the player would stop with padding left, and the traffic would show the member's own length. `StreamController._isPlaybackEndReached()` therefore answers no while `DodgeHandler.holdsPlaybackEnd()` holds: the whole phase, final response included (END-10), and the wait for the end of the plan that follows it (END-12), in which a longer member's playhead, at the end of its own media, can pass the period's end too. Once the stream has ended there, it ends as dash.js ends any other.

| File | Suite | Test |
|---|---|---|
| `streaming.controllers.StreamController.js` | Well initialized > Dodge: the end of playback while a defended stream trails | the end is reached once the playhead is at the period end |
| `streaming.controllers.StreamController.js` | Well initialized > Dodge: the end of playback while a defended stream trails | not while a defended stream is in its trailing phase, or its end waits for the end of the plan |
| `streaming.controllers.StreamController.js` | Well initialized > start time > static streams | fires PLAYBACK_ENDED from its end check only once the end is reached |

### END-12 - A defended stream ends where the plan does

Stream ends the media source once every stream reports its buffering completed, and the element's `ended`, with dash.js's `PLAYBACK_ENDED`, follows once the playhead gets to the end of what is buffered. A shorter member has its last trailing padding in a buffer target before a longer member's playhead gets to the end of its media (END-5), and a longer member's media can end short of the plan's last segment. Ended there, a page that acts on the end of playback (to play the next video, say) would act at a time that shows where the member's content ends, by up to a buffer target.

The end therefore waits until the playhead clock gets to the end of the plan: where the stream's media and its mock buffer end, the duration variance and the trailing credit included (PACE-6, END-8), or where the clock stops for want of another media type's media, whichever comes first (PACE-11). Once buffering has completed and playback has started, every member's clock is there at the same moment.

- `DodgeBufferControllerOverride.holdsStreamEnd()` answers whether a stream's end waits, and `DodgeStreamProcessorOverride.isBufferingCompleted()`, which Stream asks, reports the stream's buffering completed only once it does not.
- Stream decides only at a `BUFFERING_COMPLETED`, so while the end waits the buffer controller looks at the clock again, at least every 250 ms and when it is due there, and fires the completion again once it is there.
- A pause of the viewer's stops the clock, and the end waits through it. A seek to where nothing is buffered takes the completion away, and the end waits again once buffering has completed again.
- The buffer controller's own completion, which ABR's buffer state and the playhead's stall read (PLAY-3), is not held, so neither reads the stream as empty in the stretch before its end.
- Only the last period's end waits; a period before it ends where the clock gets to the period's end (END-13). Nothing holds a stream no defense covers.
- The end also waits while the end of the plan is not known yet, before playback starts and while an earlier period plays (a stream tells the clock where its media ends only once its period plays), looked at again every 250 ms. Ended then, the media source would end before the element is put at the end of the plan.
- Where the clock gets to the end of the plan between two looks (a change of the playback rate brings it there sooner), the end stays held until the next look hands it over. Answered no in between, StreamController's own end of playback, looking every 200 ms, could come first at an element whose real playhead had got to the period's end, and the element would end a second time where it is put at the end of the plan.

The real playhead plays to the end of the media meanwhile, behind the clock by what the start of its playback, its seeks across holes (PLAY-1) and its stalls (PLAY-3) cost it, each member's by its own amount (PACE-11). Left to the element, playback would end after the end of the plan by that amount. So where Stream has found every stream's end in, at `STREAM_BUFFERING_COMPLETED`, DodgeHandler has the active stream's buffer controllers put the element at the end of its media (`playToTheEnd()`) by an internal seek, as the gap controller jumps a hole. dash.js does not take that for a seek of the viewer's: the clock stays where it is and no buffer is cleared. The element fires its own `ended` at once, and dash.js's `PLAYBACK_ENDED` follows from it, once, at the same moment in every member. What the real playhead had left of the media is not shown.

- **Where the element goes:** a millisecond past the largest end of what the SourceBuffers hold, which `endOfStream()` makes the media source's duration, so past every media type's media. Firefox, put at the very end of an audio that ends after the video, plays it out through its audio output before it ends, about a fifth of a second later; Chrome and WebKitGTK end at once either way. The duration is held past the media until then (END-14), so the seek is within it. Where the media source has ended already, as a seek of the viewer's back within what is buffered leaves it, the element goes to the duration.
- **Before the media source ends,** in the same task: WebKitGTK's media backend (GStreamer, which Safari does not use) takes a seek after the end for a new start, and fires no `ended` or plays the media again, in plain MSE too. Chrome and Firefox end the element either way.
- **Wherever the element is,** by however little, so that no member plays its last milliseconds out. Where a seek of the viewer's has taken it further past the end, into the duration held past the media, it is moved back, since the end of the media source would otherwise bring the duration back under it with a seek of its own.
- **Only where the media source is about to end.** DodgeHandler and the gap controller ask the buffer controllers too, and that asking alone moves nothing.
- **Only with the clock at the end.** The buffer controller asks the clock first, so a seek of the viewer's that has moved it off the end leaves the element where the viewer put it. DodgeHandler hears a seek of the viewer's before dash.js's own handlers do, whenever it registered: within them a seek into the buffer can complete a stream's buffering again, and Stream then fires `STREAM_BUFFERING_COMPLETED`, by when the clock has to have left the end of the plan.

The buffer controller then tells DodgeHandler (`markPlaybackAtPlanEnd()`):

- From then until the element's `ended`, for a second at most, `holdsPlaybackEnd()` stays true. Otherwise StreamController's own end of playback would find an element at or past the period's end and have PlaybackController seek it there as a seek of the viewer's.
- Until a seek of the viewer's, or until the source is torn down, the gap controller jumps no gap (`isPlaybackAtPlanEnd()`): a jump that waited from before is asked about again when its wait ends, and made, it would seek the element again and have it end a second time. The mark goes with the source, since a page that plays the next video at `ended` attaches it to the same player, which tears the streams down without a reset.

StreamController does not end a media source while one of its SourceBuffers holds nothing (`MediaSourceController.signalEndOfStream`). A SourceBuffer of a defended stream holds nothing at the end of the plan where a seek of the viewer's past the end of the member's own content (to the end of the seek bar, say, which END-14 lets the element reach) cleared the buffer and resumed the plan in the member's trailing padding, which appends nothing; left so, the element's seek past its media would never complete.

- There `playToTheEnd()` ends the media source itself, at the end of the plan, once it has put the element a millisecond past the end of what the other SourceBuffers hold, or, where none holds anything, at the duration as it stands (a millisecond short of it where the element stands there already, since dash.js seeks nowhere for the element's own position).
- The element is put there first: ended first, the media source would bring the duration back to the end of the media, below the element's position, which moves the element with no internal seek under way, and dash.js takes that for a seek of the viewer's (`PlaybackController._onPlaybackSeeking`).
- Firefox ends no element one of whose SourceBuffers holds nothing, whatever comes first (it seeks for good). So a seek of the viewer's is resumed, or the buffer kept, such that every SourceBuffer holds media at the end of the plan where the member has any to hold (SW-11).
- Not covered: a seek into the last period from an earlier one starts that period's streams afresh, which resume at the target, so a shorter member sought there to the end of its seek bar holds nothing at the end of the plan, and Firefox does not end its element.

While the end waits, `DodgeHandler.holdsPlaybackEnd()` is true, for a member with no trailing padding too, so dash.js does not end playback itself (END-11) and the gap controller does not jump to the stream's end (END-10). It asks the buffer controllers, not the active stream's finished buffering, which dash.js leaves set through a seek back once playback has ended. `isDodgeTrailing()` keeps its meaning (COV-8).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | a shorter member's end waits until the clock has played through the trailing credit, and the completion fires again there |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | puts the element at the end of its media by an internal seek at the end of the plan, before the media source ends |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | puts the element a millisecond past the largest end of what the SourceBuffers hold, past every media type's media |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | moves nothing while a SourceBuffer updates |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | where a SourceBuffer holds nothing, puts the element a millisecond past the end of the media and then ends the media source |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | where every SourceBuffer holds nothing, puts the element at the media source's duration and then ends it |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | where every SourceBuffer holds nothing and the element stands at the duration, puts it a millisecond short of it and then ends the media source |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | ends no media source where a SourceBuffer holds nothing and the clock is not at the end of the plan |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | where the media source has ended already, puts the element at its duration |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | puts the element past the end where its real playhead waits a microsecond short of it |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | puts the element past the end where its real playhead is at the end of its media already |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | puts the element at the end where the clock is at the end of the plan when Stream asks |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | holdsStreamEnd moves nothing by itself, the media source ended or not |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | does not hold the end of a period other than the last |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | moves nothing where the clock is not at the end of the plan |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | holds the end where the clock gets to the end of the plan between two looks, until the next hands it over |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | puts back just past the end of its media an element a seek of the viewer's has left further past it |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the element put at the end of the plan | holdsPlaybackEnd stays true until the element ends |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the element put at the end of the plan | holdsPlaybackEnd stays true for a second at most |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the element put at the end of the plan | a seek of the viewer's takes it back |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the element put at the end of the plan | reset() takes it back |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the element put at the end of the plan | a source torn down takes it back |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the element put at the end of the plan | a seek of the viewer's takes it back before dash.js's own handlers hear the seek |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the element put at the end of the plan > before StreamController ends the media source | has the active stream's buffer controllers put the element at the end of the plan first |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the element put at the end of the plan > before StreamController ends the media source | asks nothing where a period other than the last has finished buffering |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the element put at the end of the plan > before StreamController ends the media source | asks nothing once reset |
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | once the element has been put at the end of the plan: no gap is jumped, a hole ahead included |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | a jump whose wait ends after the hook has come to answer no is not made |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | a member that does not trail waits until the clock gets to the end of its media and the duration variance |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | fires the completion once, however often the end is asked about |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | waits through a pause of the viewer's, and fires once the clock gets there after playback resumes |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | ends where the clock stops for want of another media type's media, short of this stream's own end |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | is not held while buffering has not completed, the trailing padding still going out |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | is not held for a stream no defense covers |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | is held while playback has not started, and ends once the clock gets to the end of the plan |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods | holds the end of the last period's stream while the one before it plays |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | fires nothing once the completion has gone |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | reset() stops the watch |
| `dodge.PlayheadClock.js` | the wall time until it stops | does not count before playback starts |
| `dodge.PlayheadClock.js` | the wall time until it stops | does not count before a media type it waits for says where its media ends |
| `dodge.PlayheadClock.js` | the wall time until it stops | is the time to the target at the playback rate |
| `dodge.PlayheadClock.js` | the wall time until it stops | is the time to the lowest buffered end where that comes before the target |
| `dodge.PlayheadClock.js` | the wall time until it stops | is 0 once the clock is at the target |
| `dodge.PlayheadClock.js` | the wall time until it stops | does not count while paused short of the target, and is 0 while paused at it |
| `dodge.PlayheadClock.js` | the wall time until it stops | does not count while the clock waits at the target of a seek of the viewer's for media |
| `dodge.PlayheadClock.js` | the wall time until it stops | is 0 where a seek of the viewer's takes the clock to the target or past it |
| `dodge.DodgeStreamProcessorOverride.js` | the end of the stream | a stream whose buffer controller holds its end reports its buffering not yet completed |
| `dodge.DodgeStreamProcessorOverride.js` | the end of the stream | reports it completed once the buffer controller holds the end no longer |
| `dodge.DodgeStreamProcessorOverride.js` | the end of the stream | a stream whose buffering has not completed reports so, without asking about the end |
| `dodge.DodgeStreamProcessorOverride.js` | the end of the stream, through StreamProcessor | a defended stream whose end is held reports its buffering not yet completed |
| `dodge.DodgeStreamProcessorOverride.js` | the end of the stream, through StreamProcessor | StreamProcessor alone reports what its buffer controller does |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | holdsPlaybackEnd is true while a buffer controller holds its stream's end for the end of the plan, where isDodgeTrailing is not |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | holdsPlaybackEnd is true while a stream trails, and false once nothing holds the end |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing | holdsPlaybackEnd follows the buffer controllers once the active stream has finished buffering |

### END-13 - A defended period ends where the playhead clock gets to its end

In a source of more than one period, dash.js goes on to the next period where its 200 ms check finds the real playhead at or past the active period's end (`StreamController._isPlaybackEndReached`): it fires `PLAYBACK_ENDED` with `isLast` set to false, and `StreamController._onPlaybackEnded` switches streams (`PERIOD_SWITCH_STARTED`, then `PERIOD_SWITCH_COMPLETED`). Where the next period's buffers are kept, it has been loading since the active one finished buffering, and the switch hands the playhead to it; where they are not (`streaming.buffer.reuseExistingSourceBuffers` or `useChangeType` off, or content protection that differs between the periods), the switch attaches a new media source, and the next period's first requests wait for it. A member's real playhead runs behind the playhead clock by what its seeks across holes (PLAY-1) and its stalls (PLAY-3) cost it, so left to that check each member's period would end at a moment its own media sets, up to a check interval apart.

A defended period other than the last therefore ends where the playhead clock gets to its end: the period's start plus its duration, or the end of the period's media where the clock stops short at it. Once the active period has finished buffering, a moment the plan sets, every member's clock is at the same point at the same moment, and it goes past the end of the period's media only where the next period's media is in already.

- **Finished buffering** means the stream's and each of its audio and video stream processors'. dash.js leaves the stream's standing through a seek of the viewer's within the period, which has every buffer controller buffer again (`BufferController.prepareForPlaybackSeek`); until they have, the clock stands at the end of what is buffered wherever the rate falls short, which is not the end of the period's media.
- **From then, `DodgeHandler.holdsPlaybackEnd()` is true,** so StreamController's own check does not end the period and the gap controller does not jump to its end (END-10). Asked, it has the clock looked at again, at least every 250 ms and when the clock is due at the end. Once the clock is there DodgeHandler fires `PLAYBACK_ENDED` with `isLast` set to false, which StreamController takes as the period's end; once a period, until a seek of the viewer's, and not while StreamController is switching streams.
- **Pauses and seeks.** A pause of the viewer's stops the clock, and the end waits through it; after a seek of the viewer's the clock waits at the target for media past it.
- **After the switch.** Where the buffers are kept, the element plays what its real playhead had left of the period, the gap controller jumping its holes; where they are not, the new media source starts at the next period's start, and what was left is not shown, as at the end of the plan (END-12).
- **Left alone:** the last period, which ends where the plan does (END-12), and a period no defense covers, one that has not finished buffering, or one whose playback has not started, which are dash.js's.

Members of a set share every period's length but the last's on the presentation timeline: where a period ends is where the next one's media sits, and a member's next period would otherwise start, and every request in it go out, early by the difference. A member whose earlier period's media is shorter than its set's is therefore declared at the set's length (in the MPD the extended manifest carries) and sends trailing padding to the end of it, as a shorter member does in the last period (END-1 to END-9); its element stands at the end of its media while the clock plays through the padding. So that nothing else follows the member's own length:

- **Which media a period counts.** Only the period that plays tells the clock where its media ends (the buffer controller learns which period plays from PlaybackController's stream controller). A period whose start the real playhead has not reached counts its own media from its start (PACE-11), and none before its first release: what is buffered at its start then is the earlier period's media, whose last audio frame can end a few milliseconds past the start, and which a member whose earlier period is shorter has none of. The trailing padding's last response has the parent look whether the period is buffered (END-5).
- **At the switch** (`PERIOD_SWITCH_COMPLETED`), DodgeHandler has each stream of the new period report its level, so the clock learns at once where the new period's media ends, and then has the period's buffer controller put an element still short of the period at its start (`DodgeBufferControllerOverride.playFromPeriodStart()`).
  - It goes by an internal seek, at once where it stands at the end of its media with a hole before the start, or once the media it has left before the hole has played; to the period's start, or to its first media where that begins within `smallGapLimit` after it. dash.js's gap controller would wait the whole hole out.
  - The media looked at is the element's buffered ranges, where every media type has media (`DodgeHandler.getElementBufferedRanges()`), not the stream's own: the element stands where the first of its media types runs out, whichever stream is asked.
  - An element that has not moved between two looks is moved all the same, whatever media its ranges show left: Firefox's ranges can join a member's last audio frames to the end of its video, some tens of milliseconds on, where its playhead stands with the audio run out.
  - A stream counts as defended here where its handler says so or where the representation its stream processor selected is defended (`DodgeHandler.isDefendedRepresentation`), since a period not loaded ahead begins to play before its streams' first requests, when their handlers learn it. Only a defended stream's buffer controller moves the element; a representation no defense covers, which `strictMode: false` lets play beside defended ones, would leave it standing.
- **Gap jumps.** The gap controller tells its hook where a jump goes and where the playhead is (`_shouldJumpGap({ isToNextRange, toInSeconds, fromInSeconds })`), and `DodgeHandler.holdsGapJump()` holds two jumps: one to the end of a defended period or past it while that end waits for the clock, which would show the next period's media before the period ends; and one from before the active period (a defended one after the first) into it, which the buffer controller makes.
- **The end a stream tells at the period's end.** Where a stream of a period other than the last would tell the clock an end at the period's end or past it, it tells the end of the media from the period's end on: the next period's where that is in (loaded ahead into the same SourceBuffers), and the period's end where it is not. Told its own end, a member whose media runs without a hole into the next period's would take the clock past the period's end, while a set-mate with a shorter period and a hole after its media has the clock stand there until the switch.
- **A seek within a period that has sent its plan in full** (other than the last) is taken for unbuffered (`hasBufferAtTime`, the DashHandler's `isDefendedPlanFinished`). The next period loads ahead once this one has finished buffering; a seek within the period cancels that loading (`StreamController._cancelPreloading`), and dash.js loads it again at once only where the media from the target on runs without a hole to the period's end (`StreamProcessor._shouldSetBufferingComplete`), which a member's own holes and a shorter earlier period decide. Taken for unbuffered, the seek clears every member's buffer whole (SW-12), the next period's media with it; every member fetches from where the seek resumes (the target, or the segment before it, SW-11), init first, wherever the target lies, and loads the next period where its plan has it done. The stream processor override tells the DashHandler so (`restartInitCycles(representation, true)`).
  - **A target near the period's end** is dash.js's own seek to the end of the stream, which once the plan is out fetches nothing, only past the plan's nominal end, trailing buffer directives included, further than a seek resumes for the plan's last segment (SW-11); so too in a plan generated during playback, once it is finalized. From the plan's end on, once every cycle has gone out, every member normally keeps its buffer and sends nothing (SW-11); but where the next period loads ahead and the declared duration runs past the last nominal segment, every seek clears the buffer, and every member sends its init cycles again and fetches the plan's last segment again up to half a second past the plan's end, and nothing further on.
  - **A target in trailing padding.** In a member's period shorter than its set's, such a target holds no segment of the member's own where its timeline is its own (SegmentTimeline). It resumes for the trailing index there, as a resume at the playhead clock does (SW-9), and so does a period's stream started afresh at a seek from another period. No trailing index below it is credited again, as a longer member releases no segment below the one it needs.
  - **What the clock and the level count after it.** Until the first release, the end the clock is told, and the level the scheduler and ABR read, leave out only the variance banked at the clear, not the credit trailing padding brings since. With no media before the playhead, the media the plan sends counts from the nominal start of the segment or trailing index the plan resumed for, where a set-mate's resumed segment starts, not from the target. After a seek of the viewer's that is the segment before the target's where the target lies at a segment's nominal start or just past it (SW-11); the DashHandler and the buffer controller read it from one rule (`getSeekResumeIndex`).
  - **The real length in the level.** The level is the real buffered length from the real playhead plus the mock buffer less the clock's lead (`BufferController._updateBufferLevel`), and the real length would be 0 wherever the element stands with no media to play, as a shorter member's does at the target. So the level counts the real length to the end the clock is told (`_getRealLengthForLevelInSeconds`, a hook of `BufferController` whose default is the real length): with no media at the element, from the end of the media before it, or with none before it from that nominal start, below zero where the element stands past it. Media that ends before the element counts as media before it even where dash.js's `getRangeAt` takes it for the range at the element (its start within `smallGapLimit`: a short last segment's media, the element a quarter of a second past its end). The stall level still counts what is buffered at the real playhead (PLAY-3).
  - **A second seek.** A shorter member resumed so holds no media in the period, so a second seek within what the credit covers, which a longer member keeps, is taken for buffered there too. A target before the nominal start is not, even within `smallGapLimit` of it, as a longer member takes a target before the segment it resumed at for unbuffered (SW-11): dash.js's gap controller does not jump to the only buffered range ahead of the playhead.
- **A seek into another period** starts that period's streams afresh. dash.js marks playback ended where the element waits within `smallGapLimit` of the active stream's end, and at such a seek the element waits at its target while the period before is still the active one, a mark that stays until it plays. A stream that has requested no data cycle yet has no plan to continue, so the mark does not make its request for the target dash.js's own seek to the end of the stream.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | holdsPlaybackEnd is true until the clock gets to the period's end, so dash.js's own check does not end it |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | ends the period with PLAYBACK_ENDED at the moment the clock gets to its end |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | ends it once, however often holdsPlaybackEnd is asked |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | ends it again where the clock gets to its end after a seek of the viewer's back into it |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | a stream torn down forgets the period it ended |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | waits through a pause of the viewer's, and ends the period once the clock gets there after playback resumes |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | ends a period whose media ends short of its declared end where the clock stops at the media's end |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | waits after a seek of the viewer's until media past its target is reported |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | waits for the period to finish buffering again after a seek of the viewer's within it |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | is not held, nor ended, before the period has finished buffering |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | is not held, nor ended, before playback has started |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | leaves a period no defense covers to dash.js |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | leaves the last period to the end of the plan (END-12) |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | does not end it while dash.js switches streams |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | reset() stops the watch |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > holdsGapJump | holds a jump to the period's end or past it while the end waits for the clock |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > holdsGapJump | does not hold one before the period has finished buffering |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > holdsGapJump | holds a jump from before the active period, one after the first, into it |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > holdsGapJump | holds none in a period no defense covers, or for a jump that goes nowhere in particular |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | getElementBufferedRanges gives the element's buffered ranges, where every media type has media |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | at a period switch, has every stream of the new period report its level, then one play from its start |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > a period that begins to play before its streams' first requests | has its defended streams report their levels and one play from its start, from the representations their stream processors selected |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > a period that begins to play before its streams' first requests | has a defended stream play from its start, not one no defense covers |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last > a period that begins to play before its streams' first requests | does nothing where no stream of the period is defended |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods | tells the playhead clock nothing while its period is not the one that plays |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods | tells the clock where its own media ends, from its start, while the element is short of it |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > the end it tells the clock at the end of a period other than the last | is the next period's media where its own runs on into it |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > the end it tells the clock at the end of a period other than the last | is the next period's media where its own ends short of the period's end and its trailing padding carries it there |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > the end it tells the clock at the end of a period other than the last | is the period's end where the next period has no media there yet |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > the end it tells the clock at the end of a period other than the last | is its own where its media and credit end short of the period's end |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods | measures the real media ahead from its start while the element is short of it |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target within a period other than the last | is not buffered once the period has sent its plan in full |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target within a period other than the last | is decided as before while the period's plan has cycles left to send |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target within a period other than the last | is decided as before in the last period |
| `dodge.DodgeBufferControllerOverride.js` | hasBufferAtTime, where a seek of the viewer's lands > a target within a period other than the last | is dash.js's for a stream that is not defended |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods | before its first release counts none of what is buffered at its start, the earlier period's |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods | measures it as dash.js does once the element is in the period, and in the first period |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | puts an element standing at the end of its media short of the period at the period's start |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | puts it at the period's first media where that begins shortly after the start |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | puts it at the period's start where the period's media begins later than smallGapLimit after it |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | waits for the media the element has left before the hole to play |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | puts it at the period's start where it stands short of the end of its ranges and does not play on |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | leaves an element whose media runs on into the period alone |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | puts it at the period's start where another media type's media ends short of it, this one's not |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | does not wait for media of this stream's own that the element cannot play |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | leaves an element in the period alone |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | leaves the first period, a period that does not play, and a stream no defense covers to dash.js |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | reset() stops the wait |
| `dodge.DodgeGapControllerOverride.js` | _shouldJumpGap | leaves a jump DodgeHandler holds to Dodge, whatever else holds |
| `streaming.controllers.GapController.js` | Method _shouldJumpGap, which the Dodge gap override replaces | a hole playback crossed between two checks is asked about with where the seek goes |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > a seek that clears the buffer, once the plan is out | replays the init cycles for a target within the last segment |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > a seek that clears the buffer, once the plan is out | takes a target at the plan's end or past it for past the finished plan, and dash.js's asks there get nothing |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > a seek that clears the buffer, once the plan is out | resumes at a target within the last segment |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > a seek that clears the buffer, once the plan is out | takes a target past where a seek resumes for the plan's last segment for the end of the stream |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > a seek that clears the buffer, once the plan is out | dash.js's own seek to the end afterwards gets nothing again |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > a seek that clears the buffer, once the plan is out | replays them again where dash.js asks for the init once more before the target's media |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream > a seek that clears the buffer, once the plan is out | a switch that replaces the buffer after it takes over its resume |
| `dodge.DodgeDashHandlerOverride.js` | Init cycle replay at the end of the stream | replays at a seek that clears the buffer past the plan's end while cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | A progressive plan at a seek that clears the buffer | after finalizeStream, takes a target at the plan's end for the end of the stream |
| `dodge.DodgeDashHandlerOverride.js` | A progressive plan at a seek that clears the buffer | after finalizeStream and every cycle requested, takes a target at the plan's end for past the finished plan |
| `dodge.DodgeDashHandlerOverride.js` | A progressive plan at a seek that clears the buffer | while progressive, retries for the target once the plan is generated that far |
| `dodge.DodgeDashHandlerOverride.js` | a seek that clears the buffer, into the trailing padding | resumes for the trailing index of the target and credits none below it |
| `dodge.DodgeDashHandlerOverride.js` | a seek that clears the buffer, into the trailing padding | credits none below the target where the timeline has a segment there |
| `dodge.DodgeDashHandlerOverride.js` | a seek that clears the buffer, into the trailing padding | a stream that starts at a target in its trailing padding resumes for its trailing index |
| `dodge.DodgeDashHandlerOverride.js` | getSegmentRequestForTime in a stream that has requested nothing yet | resumes at its target, where dash.js has marked playback ended |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead | after a seek to where nothing is buffered that resumes in the trailing padding, it runs on the credit the padding brings |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek into the trailing padding off a segment's start | runs the clock to the end of the trailing index, not a segment past the target |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek into the trailing padding off a segment's start | measures the level's real length from the trailing index's nominal start |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek into the trailing padding off a segment's start | measures it from the media once there is media at the element |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek into the trailing padding off a segment's start | leaves the real buffered length the stall level counts at the media's |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek into the trailing padding off a segment's start | leaves a stream that is no longer defended dash.js's length |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek past the end of the media of the segment it resumes for | measures the level's real length from the end of that media |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek past the end of the media of the segment it resumes for | leaves the real buffered length the stall level counts at the media's, none at the element |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek past the end of a short segment's media, that media starting within smallGapLimit of the target | measures the level's real length from the end of that media |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek past the end of a short segment's media, that media starting within smallGapLimit of the target | tells the clock where that media ends |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek that resumed for the segment before the target's | tells the clock the nominal start of the segment it resumed for |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek that resumed for the segment before the target's | stands at the target until the release of the target's segment |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek that resumed for the segment before the target's | takes a target within the segment it resumed for for buffered once its release has come |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek that resumed for the segment before the target's | counts from the segment before where the target lies at a segment's nominal start |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek that resumed for the segment before the target's | counts from the target's segment where the target lies further into it |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek that resumed for the segment before the target's | reads the grid of the representation's own segment duration |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek that resumed for the segment before the target's | counts from where a seek resumes, the seek after a switch that replaced the buffer |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek that resumed for the segment before the target's | counts from the clock's segment after a switch that replaced the buffer |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | takes the level's real length from the real buffered length unless overridden |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | adds the real length the hook gives the level, below zero too |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | hands the hook the time and tolerance it measures at and the real buffered length, at least zero |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | never counts a real buffered length below zero |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek into the trailing padding off a segment's start | takes a target within what the credit covers for buffered |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek into the trailing padding off a segment's start | takes a target before the trailing index for unbuffered, as a member whose media starts there does |
| `dodge.DodgeBufferControllerOverride.js` | the simulated playhead > a seek into the trailing padding off a segment's start | takes none before the trailing index for buffered where gaps are not jumped |
| `dodge.DodgeBufferControllerOverride.js` | prepareForPlaybackSeek, a seek to where nothing is buffered | the level leaves out the variance banked for the media it cleared until the first release |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > the end it tells the clock at the end of a period other than the last | is the period's end where its media ends a millisecond short of it |
| `dodge.DodgeBufferControllerOverride.js` | a source of several periods > playFromPeriodStart | leaves an element whose media reaches the period's start alone |
| `dodge.DodgeHandler.js` | isDodgeActive and isDodgeTrailing > the end of a period other than the last | stops listening for period switches at its reset |

---


### END-14 - The element does not end before the end of the plan where its media reaches the media source's duration

WebKit's element ends where its playhead gets to the media source's duration, the media source open or not: its ended playback asks only that the position be at the duration (`HTMLMediaElement`), Safari's media backend pauses there (`MediaPlayerPrivateMediaSourceAVFObjC`), and WebKitGTK's reports the time it gets there (`MediaPlayerPrivateGStreamerMSE`). Chrome's and Firefox's wait for the end of the stream. dash.js sets the duration the MPD gives (`StreamController._setMediaDuration`), where a member's own media ends, and a shorter member stands at the end of its content while its trailing padding goes out (END-5). Left at that duration, a WebKit element would end there, and dash.js's `PLAYBACK_ENDED` with it, at a time that shows where the member's content ends.

So the override holds the duration of a defended source's open media source 0.25 s past the declared duration (the stream's `manifestInfo.duration`).

- **Why a quarter of a second.** WebKit takes media whose buffered range ends exactly at the duration to play on to it (`MediaSourcePrivate::hasFutureTime`), so any distance would do; a quarter of a second keeps clear of frame times' rounding. Its backend then stalls at the end of the media, as Chrome's and Firefox's wait there.
- **When it is set.** The duration is looked at on every level update (`updateBufferLevel`), so it is put past the declared duration at the stream's first one, while every member of a set starts up, and not at an append that brings a member's own media to its end (a `durationchange` a page could act on). MediaSource refuses a duration set while a SourceBuffer updates; an operation that ends with no append after it (a background pruning's removal) is still followed by a level update, at the element's next `timeupdate` if no sooner.
- **Media past the declared duration** moves it, to 0.25 s past the largest end of what the SourceBuffers hold, only where that end would leave less than a millisecond of it. A member's last audio frame often ends a few milliseconds past the declared duration, and following it would fire `durationchange` where an append brings that member's own media to its end.
- **At the end of the plan** the element is put at the end of its media and `endOfStream()` brings the duration back to it (END-12), so the element ends there, and dash.js's `PLAYBACK_ENDED` follows, at the same moment in every member. An append that opens an ended media source again (a seek of the viewer's back) has the duration put past the media again.

Nothing changes for a stream no defense covers, nor on the wire.

A seek of the viewer's can therefore land up to 0.25 s past the end of the media (dash.js and a page's controls limit a seek to the element's duration). It is a seek past the end of the plan's media: a member whose trailing credit covers the target keeps its buffer, and one whose does not, the set's longest, has it cleared and fetches from there, finding nothing (SW-11). At the end of the plan the element is put back just past the end of its media before the media source ends (END-12).

The set tests' simulation can play an element that ends where its playhead gets to the media source's duration (`endsAtDuration`), as WebKit's does, and its MediaSource refuses a duration as MSE does. There a shorter member's element, whose declared duration is its own length, ends with its set-mate's at the end of the plan, with audio as without.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is put past the end of the media at a level update |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is put past the largest end of the media, of whichever media type |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is put past the declared duration at the first level update, before any media is in |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is not moved where the media ends a little past the declared duration |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is put past media that ends further past the declared duration than it is held |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is left where it lies far enough past the media already |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is left for a stream no defense covers |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is left once the media source has ended |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | waits while a SourceBuffer updates, and is moved at the next level update |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is put past the media again once an append opens an ended media source |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream | puts back just past the end of its media an element a seek of the viewer's has left further past it |
| `dodge.AnonymitySet.js` | two members of different length | both end playback where the plan ends, in an element that ends where its playhead gets to the duration |
| `dodge.AnonymitySet.js` | two members of different length | both end playback where the plan ends, in an element that ends where its playhead gets to the duration, with audio as well |
| `dodge.DodgeBufferControllerOverride.js` | the end of the stream > the media source's duration | is not set again while it stands where it would be put |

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

The stall holds only while the stream's content is not all buffered. Once it is, `BufferController` takes the period for buffered at the member's own declared end and reports its buffering completed, the scheduler arms no timer on a completed buffer, and `finalizeStream` re-arms nothing: padding appended after that never goes out, and the member ends at its own content. A page therefore finalizes a stream no later than with the batch that brings its content's last cycles, as the generator's online driver does (`MediaPlayer.finalizeDodgeStream` says so).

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

A member with fewer segments sends the rest of the plan as trailing padding (END) while a longer member still fetches content, and every request of either still goes out at the same moment: the trailing member's level falls as its playhead clock plays through its credit (END-8), the longer member's as its playhead plays, and the trailing credit stands in for the segment the longer member appends.

**With audio, the trailing member's audio requests go out with the longer member's.** A trailing padding response adds a segment of mock buffer (END-7), and the new level is reported at once, as an appended segment's is (PACE-6). The audio scheduler's buffer target is the video level last reported plus a second (`ScheduleController._getBufferTargetForAudio`). Were the credit reported only at the next level update, an audio tick between the trailing member's video buffer directive and that report would read the level before the credit, find audio full, and poll again; and that audio burst would go out 500 ms after the longer member's, at a point that shows where the member's content ends.

**A member's duration variance goes with it into the trailing phase.** A member whose last segments run longer or shorter than the MPD says has banked the difference in its mock buffer (PACE-6), which its level counts to the end of its content. The trailing phase carries it on (END-8), the last content segment's append, which ends in the phase, does not end it, and leaving the phase takes out only its credit (END-9). Zeroed there, the member's trailing requests went out the variance later or earlier than a longer member's. These tests poll every 20 ms, so a shift of any size shows; at dash.js's 500 ms, one shows only where it crosses a poll.

**Through a wait for media, the trailing member's requests still go out with the longer member's.** When the rate falls below the video's, a longer member's playhead runs out of video and waits, its levels standing; a shorter member's clock waits where the longer member's does, whether the shorter member stands at the end of its content or one of its media types already trails while its video is still on the network (END-8). These tests declare a fragment duration on every representation, as dash.js's RepresentationController does, so the audio scheduler's target is at least one audio segment, as in a player: during a wait for video the audio level stands close to that target, and a few hundredths of a second taken from it would move the next audio request by the whole wait.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members of different length | the shorter trails while the longer plays, and their traffic is the same to its end |
| `dodge.AnonymitySet.js` | two members with audio as well | the shorter trails in both media types while the longer plays |
| `dodge.AnonymitySet.js` | two members with audio as well | the shorter trails in both media types through a wait of the longer's for video |
| `dodge.AnonymitySet.js` | two members with audio as well | the shorter trails in both media types through a wait that begins before its first video padding is in |
| `dodge.AnonymitySet.js` | two members with audio as well | the shorter's audio trails through a wait of both for video inside their content, from 4 s |
| `dodge.AnonymitySet.js` | two members with audio as well | the shorter's audio trails through a wait of both for video inside their content, from 8 s |
| `dodge.AnonymitySet.js` | two members with audio as well | the shorter trails through a wait for video, its audio content ending half a second before its video |
| `dodge.AnonymitySet.js` | two members with audio as well | the shorter trails through a wait for video, its audio content a segment longer than its video |
| `dodge.AnonymitySet.js` | two members of different length | the shorter trails while the longer plays, its last segments longer than the MPD says |
| `dodge.AnonymitySet.js` | two members of different length | the shorter trails while the longer plays, its last segments shorter than the MPD says |

### SET-5 - ABR is shown the same buffer level at the same moments in every member

ABR decides at buffer directives (SW-2), from a level measured against the playhead clock (PACE-11, SW-4), and its rules read the buffer state that follows that level (PLAY-3). While the plan has requests left, every member's ABR is consulted at the same moments, reads the same level, and sees its buffer state change at the same moments, through the differences SET-3 lists. After the last request a check can change nothing on the wire (SW-8 holds every switch once the last buffer directive has gone out), and a member whose playhead lost time to seeks finds its buffering complete a tick later than one whose did not, so checks after it are not compared.

**ABR is consulted at a trailing member's buffer directives.** Every data buffer directive turns the quality check on, whether or not it releases a segment (SW-2). In a shorter member's trailing phase, the directive that releases the longer member's next segment releases nothing, so a check only where a segment is released would consult ABR in one member and not the other.

**ABR chooses between BOLA and the throughput rule at its quality checks.** With both rules active, dash.js chooses between them at every buffer level it records (`AbrController._onMetricAdded`), with hysteresis: BOLA from the buffer time default up, the throughput rule from half of it down. A stream records its level at moments of its own, its appends and the element's `timeupdate`, so one member could record a level just under the lower threshold where its set-mate records none until an append has raised the level, and only the first would leave BOLA. While a defense is active (`DodgeHandler.isDodgeActive()`), the choice is made where the quality check runs, from the level the tick has just reported (PACE-9), and the levels recorded in between do not change it. Without one, the choice follows every level recorded, as in dash.js.

**A member in its trailing padding switches where a longer one does.** A trailing buffer directive releases a trailing index, which the switch guard, the resume, and the trailing phase read as a segment (SW-3, SW-8, END-1, END-7). A guard that held every switch from a member's own last segment would let a longer member at the same cursor switch, and refetch, where the shorter could not, which shows where the shorter's content ends.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members whose segments differ in size | show ABR the same buffer level at the same moments |
| `dodge.AnonymitySet.js` | two members, one fetching a cycle group from another representation | show ABR the same buffer level at the same moments |
| `dodge.AnonymitySet.js` | two members of different length | ABR is consulted at the same buffer directives while the shorter trails |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() choosing between BOLA and the throughput rule | follows every level reported without Dodge |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() choosing between BOLA and the throughput rule | follows the level at the quality check while a defense is active |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() choosing between BOLA and the throughput rule | follows every level reported where the module is loaded with no defense active |

### SET-6 - Members end playback at the same moment

A page acts on the end of playback, to play the next video, say. The shorter member's last trailing padding is in a buffer target before the longer member's playhead gets to the end of its media, and the longer member's last segment runs short of the MPD's segment duration. Each stream's end waits until the playhead clock gets to the end of the plan (END-12), and the element's `ended` comes at the same millisecond in both members, with audio as without. An internal seek puts a member's element at the end of its media at that millisecond too, the rest of the media unshown, before the media source ends:

- where its real playhead runs behind the clock by its seeks across holes in its video or its audio;
- where the whole plan is buffered before playback starts;
- where a second period is buffered whole while the first plays.

The simulation fires `STREAM_BUFFERING_COMPLETED` as Stream does (at every completion once every media type's stream processor reports its buffering completed), ends the media source then as StreamController does (where it is open and its SourceBuffers idle and holding media), and ends the element where its playhead gets to the end of what is buffered, or at once where an internal seek puts it at the end.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members of different length | both end playback where the plan ends |
| `dodge.AnonymitySet.js` | two members of different length | both end playback where the plan ends, with audio as well |
| `dodge.AnonymitySet.js` | two members of different length | both end playback where the plan ends, the longer's playhead behind the clock by its seeks across holes |
| `dodge.AnonymitySet.js` | two members of different length | both end playback where the plan ends, in an element that ends where its playhead gets to the duration |
| `dodge.AnonymitySet.js` | two members of different length | both end playback where the plan ends, in an element that ends where its playhead gets to the duration, with audio as well |
| `dodge.AnonymitySet.js` | two members with audio as well | both end playback where the plan ends, one's playhead behind the clock by a seek across a hole in its audio |
| `dodge.AnonymitySet.js` | two members with audio as well | both end playback where the plan ends with the whole plan buffered before playback starts |
| `dodge.AnonymitySet.js` | two members of a source of two periods | end playback where the plan ends with a second period buffered whole while the first plays |

### SET-7 - Members go on to the next period at the same moment, and send the same traffic in it

In a source of several periods, dash.js loads the next period once the active one has finished buffering, into the same SourceBuffers, and goes on to it where the period ends. Where the period ends follows the playhead clock (END-13), and where the active period has finished buffering follows the level against the clock (PACE-11). Two members of a source of two periods, each period's segment sizes out of step between them, send the same traffic through both periods, go on to the second at the same millisecond and end playback at the same millisecond. Also:

- Where one member's real playhead is behind the clock by a seek across a hole in its audio, it goes on to the second period at the reference's millisecond, with its real playhead short of the period's end by what the seek cost, and its traffic in the second period is the reference's.
- Where the first period's last segments differ in size and appends take time in proportion, the second period's first requests go out at the same millisecond.
- Where one member's first period has two segments fewer, declared at the set's length, it sends trailing padding to the end of it, goes on to the second period at the reference's millisecond with its element standing at the end of its media, which is then put at the second period's start, and sends the reference's traffic to the end.

The simulation loads a period after the first as StreamController does, once the one before has finished buffering, and goes on to it where its check every 200 ms finds the real playhead past the period's end unless DodgeHandler holds the end, or at DodgeHandler's `PLAYBACK_ENDED`. Its DashMetrics keeps one level per media type, the one a stream reported last, as StreamController records every period's.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members of a source of two periods | send the same traffic through both periods |
| `dodge.AnonymitySet.js` | two members of a source of two periods | go on to the second period at the same moment, one's playhead behind the clock by a seek across a hole in its audio |
| `dodge.AnonymitySet.js` | two members of a source of two periods | load the second period at the same moment where the first period's last appends take different times |
| `dodge.AnonymitySet.js` | two members of a source of two periods | load the second period at the same moment where one's last append of the first outlasts the wait |
| `dodge.AnonymitySet.js` | two members of a source of two periods | go on to the second period at the same moment where one's first period is shorter, declared at the set's length |

### SET-8 - Members played side by side in dash.js's own player send the same requests at the same moments and end together

The tests of SET-1 to SET-7 play a set through the runtime's own classes, with the controllers they do not test mocked. `dodge.PlayerSet.js` plays every member in a MediaPlayer of its own, every controller dash.js's, the module loaded as a page loads it: ABR's rules and its choice between BOLA and the throughput rule, the gap, playback, stream and schedule controllers, and synthetic stall events. Only the browser is simulated (`test/unit/helpers/DodgePlayerSet.js`): a media element that plays what its SourceBuffers hold at its playback rate, stands at a hole until a seek takes it across and then while its decoder restarts, and fires `timeupdate` every 250 ms; a MediaSource; and an XMLHttpRequest whose response takes its latency plus its bytes at the rate in force, one rate every member shares. All of it runs on one fake clock.

Each seed draws a set: two or three members of 10 to 40 segments, of one length or, where every segment goes in one request, of lengths a few segments apart; two video representations whose segments start at offsets of their own, some opening with frames from before their keyframe, and audio whose segments run a little longer or shorter than the MPD says; a plan with one request a segment, with segments in pieces, with pieces fetched a burst early, or with whole segments carried a burst ahead (the last two with `prefetchBursts`); a rate that stays fast or changes every 3 to 15 s between 0.8 and 100 Mbit/s; up to five actions of the viewer's at moments the set shares (seeks within the content every member has, pauses, playback rates); the video's start at the lower or the higher representation, as dash.js starts with or without a last bitrate; and in some seeds a quality switch that replaces the buffer, as a page's quality menu makes it. Every member must report no error and end, send every request at the same moment with the same size and the same response size, and end within 10 ms of the others (the simulated element's tick is 5 ms). A seek past a shorter member's own content is not drawn: it is a seek to that member's end, a point its own length sets (a known limitation).

Some seeds also draw settings a page may choose: whether to schedule while paused, the buffer time default and at the top quality, fast switching, and a start level (`initialBufferLevel`). dash.js starts playback once the buffer holds the start level, which a seek made before playback, into less than that from the end of the content, never gives, in plain dash.js as with the module: where no member has played ten seconds after the last action, the viewer presses play in every member at once. Every member must also release nothing it had queued at a switch (SW-5). The end tolerance lets through a difference in when playback ends of up to two of the element's looks; a difference in requests or their timing is caught exactly. A run plays 20 seeds; karma's client configuration names others (`playerSetFirstSeed` and `playerSetSeeds`, or `playerSetSeedList`), may give the members settings of its own (`playerSetSettings`), and may play segments of another duration than 2 s (`playerSetSegmentDuration`; audio segments run longer or shorter by the same fraction). Each test has a sinon sandbox of its own: the default one keeps every clock it fakes, and with each clock's pending timers a set's players and media in every test after it.

| File | Suite | Test |
|---|---|---|
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 1: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 2: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 3: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 4: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 5: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 6: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 7: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 8: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 9: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 10: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 11: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 12: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 13: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 14: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 15: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 16: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 17: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 18: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 19: every member sends the same requests at the same moments, and ends with the others |
| `dodge.PlayerSet.js` | Dodge anonymity set in the player | seed 20: every member sends the same requests at the same moments, and ends with the others |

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
| MAN-5 Assembled byte ranges must leave no gap | 18 |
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
| SRC-7 One post-parse gate is exposed to the dash.js core | 12 |
| SRC-8 A dynamic (live) MPD is rejected after parsing, in every strict mode | 19 |
| SRC-9 The extended manifest's references into the MPD are verified at load | 24 |
| SRC-10 Cycle segment indices must be ones the MPD can supply | 11 |
| SRC-11 MPD features that would make the plan's own traffic depend on the title are refused | 27 |
| SRC-12 A defended source the device cannot decode in full is refused | 5 |
| POL-1 Unshaped tracks and references are detected after parsing | 28 |
| POL-2 Representations needing byte-range discovery are refused, and SegmentBase representations under `'manifest'` and `'max'` | 31 |
| POL-3 DRM and DVB reporting are refused under `'max'` and reported below it | 9 |
| POL-4 A DRM key session during defended playback is reported | 3 |
| POL-5 `NEED_KEY` warns but does not block DRM in any mode | 2 |
| POL-6 CMCD during defended playback is reported, and refused in header mode under `'max'` | 7 |
| POL-7 `cacheInitSegments` changes nothing a defended stream sends | 8 |
| POL-8 A defended stream's long-form buffer target follows the length of its plan, not its declared duration | 17 |
| POL-9 Under `'max'`, the player's own settings that add requests are reported and left as the application set them | 7 |
| POL-10 Media on the page's own origin is refused under `'max'` and reported below it | 27 |
| COV-1 A representation is defended when the registry holds its label | 8 |
| COV-2 The lookup is scoped to the representation's period | 3 |
| COV-3 With no defense in force, every request method delegates to dash.js | 12 |
| COV-4 `strictMode = representation` blocks undefended representations when an extended manifest is active | 10 |
| COV-5 `strictMode = manifest` blocks undefended representations identically | 6 |
| COV-6 `strictMode = max` blocks undefended representations identically | 5 |
| COV-7 Audio, fragmented text, and muxed streams are defended as video is | 16 |
| COV-8 `isDodgeActive` and `isDodgeTrailing` report defense status | 7 |
| REQ-1 Init cycles are downloaded in sequence with correct flags | 5 |
| REQ-2 Data cycles are downloaded in sequence with correct flags | 9 |
| REQ-3 Init-only (non-fragmented text) streams | 3 |
| REQ-4 Data-only (self-initialized) streams | 4 |
| REQ-5 `generateInitRequest` constructs init requests correctly | 5 |
| REQ-6 `getRequestForSegment` constructs data requests correctly | 6 |
| REQ-7 SegmentBase (byte range) content | 8 |
| REQ-8 SegmentTimeline content is addressed by index | 6 |
| REQ-9 Media URL tokens are expanded by the upstream template processor | 6 |
| REQ-10 Index lookups never request partial segments | 4 |
| REQ-11 Per-cycle quality override on data cycles | 12 |
| REQ-12 A quality override request is tagged with its home representation | 5 |
| REQ-13 `getLastSegment()` returns the override's segment during defended playback | 3 |
| REQ-14 `getNextSegmentRequestIdempotent` suppresses CMCD `nor`/`nrr` during defended playback | 4 |
| WIRE-1 Every request URL carries a cache-busting query value | 7 |
| WIRE-2 Request padding normalizes HTTP wire size to `[paddingLengthBase, paddingLengthBase + paddingLengthRandom]` | 33 |
| WIRE-3 Both loaders pad a request before dispatching it | 8 |
| WIRE-4 A relative request URL is resolved before it is measured and padded | 4 |
| WIRE-5 A retried request is measured after its duplicate query parameters are collapsed | 4 |
| WIRE-6 A `blob:` or `data:` source is never padded | 2 |
| WIRE-7 Only a defended source's requests are padded | 11 |
| WIRE-8 An unset `dodge.paddingLengthBase` is refused | 10 |
| REL-1 `_onFragmentLoadingCompleted` routes events based on cycle type | 8 |
| REL-2 `_concatPartialSegments` assembles byte ranges correctly | 12 |
| REL-3 `_createDataChunk` populates DataChunk correctly | 4 |
| REL-4 Selective buffer: an array buffer directive flushes only the matching pending segments | 10 |
| REL-5 Segments are released to the buffer in segment order, not download order | 7 |
| REL-6 A quality override segment is appended between init segment switches | 8 |
| REL-7 Dodge keeps every init segment it is handed, cleared only by `reset` | 8 |
| REL-8 The sandwich re-records the home representation as soon as the alternate init is appended | 6 |
| REL-9 Releases are appended one at a time | 22 |
| REL-10 `getStreamStats` returns correct counts | 3 |
| REL-11 A segment the SourceBuffer has no room for is appended again, with the buffer targets kept | 20 |
| STALL-1 Request generation stalls without advancing when URL resolution fails | 3 |
| STALL-2 A cycle that names a segment the presentation does not contain stalls the stream | 3 |
| STALL-3 A failed download is requested again, from the plan at the same place | 24 |
| STALL-4 A response longer or shorter than its declared range stalls the stream | 21 |
| STALL-5 A stalled stream is never scheduled again | 8 |
| PACE-1 Schedule delay is bounded to `[scheduleWaitBase, scheduleWaitBase + scheduleWaitRandom]` | 5 |
| PACE-2 The random walk delay is enforced on all scheduling paths during defended playback | 22 |
| PACE-3 Scheduling is scoped to the event's media type | 3 |
| PACE-4 Suppressed events skip scheduling | 2 |
| PACE-5 `_onPaddingLoaded` routes the event to the buffer controller | 2 |
| PACE-6 The mock buffer accumulates the duration variance of every buffered segment | 33 |
| PACE-7 A gap the gap controller will jump counts as buffered in the measured duration | 12 |
| PACE-8 The reported buffer level is never negative | 5 |
| PACE-9 The reported buffer level is refreshed on every schedule tick of a defended stream | 13 |
| PACE-10 A playhead standstill leaves the level alone | 4 |
| PACE-11 A defended stream's level is measured against the playhead a player without holes would have | 66 |
| PACE-12 `reset()` zeroes the mock buffer, leaving the trailing phase takes its credit out, and without a playback controller or DashHandler, the level is dash.js's own | 5 |
| PACE-13 The tick after a response, and the level it reads, do not depend on the appends that follow it | 37 |
| PACE-14 A pruning behind the playhead does not hold a defended stream's request | 9 |
| PACE-15 A defended stream's requests do not wait for a ManagedMediaSource's streaming signal | 4 |
| PLAY-1 A defended stream crosses a gap in the time the skipped media takes to play, then seeks across it | 33 |
| PLAY-2 A hole before a defended video segment is closed before the segment is appended | 29 |
| PLAY-3 A defended stream's playhead stalls with its media, not ahead of it | 44 |
| PLAY-4 A segment a rung change brings in overlapping the buffer near the playhead is moved to the buffer's end | 15 |
| SW-1 Unsupported ABR rules are off while an extended manifest is in force, and only then | 18 |
| SW-2 The ABR quality check is enabled only at buffer events; it is disabled during all other downloads | 11 |
| SW-3 A home representation switch restarts the init sequence and resumes the data sequence | 59 |
| SW-4 ABR and a switch see the same thing in every member of a set | 16 |
| SW-5 A home representation switch drops what the outgoing representation queued, and the new plan fetches it for real | 11 |
| SW-6 A re-requested init segment replays the defense's init cycles | 37 |
| SW-7 A segment fetched again after a resume replaces the buffered copy when it is a better one | 28 |
| SW-8 A prefetching stream switches up only once its buffer covers the refetch | 32 |
| SW-9 A switch that replaces the buffer resumes at the playhead | 48 |
| SW-10 BOLA hears a defended stream from its buffer directives | 29 |
| SW-11 A viewer's seek is within the buffer up to where the plan's segments end | 43 |
| SW-12 A viewer's seek back further than dash.js keeps is taken for unbuffered in every member | 18 |
| SW-13 A seek that clears the buffer releases nothing queued before it | 19 |
| SW-14 `QUALITY_CHANGE_RENDERED` names the representation played, not a padding cycle's | 3 |
| END-1 `getIsTrailing()` correctly reflects the trailing phase | 5 |
| END-2 Segment downloading is not marked complete during trailing | 3 |
| END-3 In the trailing phase the schedule timer stops where dash.js stops it, as a longer member's does | 5 |
| END-4 Buffering completion is deferred until the trailing cycles are done | 8 |
| END-5 The final trailing padding response hands buffering completion back | 9 |
| END-6 Buffering completion is held while cycles remain unrequested | 14 |
| END-7 The mock buffer is incremented only when a trailing padding cycle itself contributes simulated time, and the level is reported at once | 12 |
| END-8 The playhead clock plays through the trailing credit at playback rate, as a longer member's playhead plays its media | 21 |
| END-9 The trailing credit goes when the stream leaves the trailing phase | 12 |
| END-10 No spurious seeks during trailing | 14 |
| END-11 Playback does not end during trailing | 3 |
| END-12 A defended stream ends where the plan does | 54 |
| END-13 A defended period ends where the playhead clock gets to its end | 94 |
| END-14 The element does not end before the end of the plan where its media reaches the media source's duration | 14 |
| PROG-1 Progressive flag validation and self-contained seed requirement | 10 |
| PROG-2 Runtime append and finalize of progressive manifests | 24 |
| PROG-3 `DodgeHandler` exposes progressive append and finalize by delegation | 6 |
| PROG-4 The override stalls, and does not finish, while a manifest is progressive | 6 |
| PROG-5 A progressive stream is never in the trailing phase | 8 |
| SET-1 A plan played through the runtime goes out as written and buffers in order | 2 |
| SET-2 Members send the same requests: the same sizes, in the same order | 6 |
| SET-3 Members send each request at the same moment, whatever their media's timing | 15 |
| SET-4 A shorter member trails while a longer one plays, and their traffic is the same to its end | 10 |
| SET-5 ABR is shown the same buffer level at the same moments in every member | 6 |
| SET-6 Members end playback at the same moment | 8 |
| SET-7 Members go on to the next period at the same moment, and send the same traffic in it | 5 |
| SET-8 Members played side by side in dash.js's own player send the same requests at the same moments and end together | 20 |
| **Total** | **2067** |

The tables list 2,053 tests: 1,981 in the 19 files of
`test/unit/test/dodge/`, and 72 in dash.js's own test files that pin a hook the Dodge overrides
use or a change Dodge makes to dash.js's own code. The column above sums to 2,067 because thirteen tests each pin more than one requirement and are listed
under each: `rejects an override group fetched after its index was flushed` under MAN-4 and MAN-6; `a complete manifest is held to the same rule as a progressive batch` under MAN-6 and PROG-1; `an index past the end of the timeline stalls without advancing` under REQ-8 and STALL-2; `release: real segments released by a trailing-position padding flush are not trailing` under REL-5 and END-7; `two segments released together are each measured by their own append` under REL-9 and PACE-6; `puts back just past the end of its media an element a seek of the viewer's has left further past it` under END-12 and END-14; the two set tests of an element that ends where its playhead gets to the duration under END-14 and SET-6; `a seek within what is buffered aborts nothing, leaves the init cycles where they are, plays from the target or the media after it, and reports the level` under SW-6, SW-11 and PACE-11; `resumes as a seek does where the seek comes after a switch that replaced the buffer` under SW-9 and SW-11; and the stream processor override's two tests that a defended stream starts its init cycles again for its representation and the target, and its test that a stream no defense covers is left to dash.js at a seek, under SW-6 and SW-13.