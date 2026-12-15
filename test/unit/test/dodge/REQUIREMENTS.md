# Dodge Unit Test Requirements

This document states the requirements of the Dodge module, and of the changes Dodge makes to dash.js's own code, and
maps each to the unit tests that verify it.

The module carries out an extended manifest: for each representation, a plan of cycles built so that every member of an
anonymity set puts the same (or identically distributed) requests on the wire, in the same order, at the same times.
Every requirement serves one of three ends: the module carries out the plan and nothing else; nothing about the content
reaches the traffic, its order or its timing, except through the plan; and where it cannot do both, it refuses the
source or stalls the stream rather than fetch undefended. The last section tests the second end whole, with members of
a set played side by side.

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
- ABR, switches, and seeks: SW-1 to SW-14
- The end of the plan: END-1 to END-14
- Plans generated during playback: PROG-1 to PROG-5
- What the members of a set share: SET-1 to SET-8

Requirements are numbered within their section.

In the tables, File is the test file in `test/unit/test/dodge/` (`dash.*` files are in `test/unit/test/dash/`
and `streaming.*` files in `test/unit/test/streaming/`); Suite is the chain of `describe` blocks below the file's
top-level one, joined with `>` (the top-level block itself where the test sits directly in it); and Test is the
title karma reports, marked pending where the test states a requirement the runtime does not meet yet.

---

## Settings and logging

### CFG-1 - Dodge logs through the player's own `Debug` instance

Dodge logs through the player's own `Debug`, which `DodgeHandler` records per context from `mediaPlayer.getDebug()` (`utils/PlayerServices.js`); the bundle's private copy of `Debug` would log nothing. Code built before `DodgeHandler` runs, and the unit tests, fall back to the bundle's instance.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | logger wiring | logs through the player's Debug instance, not the copy in the Dodge bundle |
| `dodge.DodgeHandler.js` | logger wiring | the defense registry logs through that same instance |
| `dodge.DodgeHandler.js` | logger wiring | falls back to the context Debug when the player exposes none |

### CFG-2 - Every Dodge module reads the player's own `Settings` instance

Every Dodge module reads the player's own `Settings`, never the bundle's private copy, which holds only defaults. Overrides use the settings dash.js passes them; the loader overrides, and the `DashHandler` that `ThumbnailTracks` builds without settings, read the instance `DodgeHandler` records (`getDodgeSettings`). While an extended manifest is in force, strict mode refuses that thumbnail request like any stream without a plan; dash.js then builds the image URL itself, so thumbnails go outside the plan either way (POL-1).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | reads the Settings it is given, not one it resolves itself | honors strictMode from the given Settings |
| `dodge.DodgeDashHandlerOverride.js` | reads the Settings it is given, not one it resolves itself | honors queryParam from the given Settings |
| `dodge.DodgeDashHandlerOverride.js` | a DashHandler dash.js creates without settings, for thumbnails | a source with no extended manifest gets dash.js's thumbnail request |
| `dodge.DodgeDashHandlerOverride.js` | a DashHandler dash.js creates without settings, for thumbnails | while an extended manifest is in force, strict mode off in the player's Settings lets the request through |
| `dodge.DodgeDashHandlerOverride.js` | a DashHandler dash.js creates without settings, for thumbnails | while an extended manifest is in force, representation in the player's Settings refuses the request |
| `dodge.RequestPadding.js` | Loader overrides read the injected Settings | DodgeXHRLoaderOverride pads to the injected paddingLengthBase, not the one it would resolve |
| `dodge.RequestPadding.js` | Loader overrides read the injected Settings | DodgeFetchLoaderOverride pads to the injected paddingLengthBase, not the one it would resolve |
| `dodge.DodgeHandler.js` | logger wiring | records the player's Settings for the loader overrides |

### CFG-3 - `dodge.strictMode` is validated and fails closed

`createStrictModeReader()` (`utils/StrictMode.js`) accepts exactly `false`, `'representation'`, `'manifest'` or `'max'`. Any other value, including wrong case, trailing whitespace, `true` and a missing `dodge` block, becomes `'max'`, with one warning per reader quoting the value.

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

An unrecognized value enforces as `'max'` at both levels: the manifest level refuses sources that are not valid extended manifests and applies `'max'`'s side-channel refusals, and the representation level blocks representations without an entry.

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

`resolveNumericSetting()` accepts a non-negative finite number for `scheduleWaitBase`, `scheduleWaitRandom`, `paddingLengthBase`, and `paddingLengthRandom`, and resolves anything else to 0, with a message naming the setting for its caller to log. 0 turns each setting off, so a bad value is not masked by a default, and strict mode refuses a source with padding off (WIRE-8). Each caller keeps its own warn-once flags, so one consumer's warning cannot hide another's.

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

`MediaPlayer` registers the module's overrides before any stream processor exists, in `preload()` as in `attachView()`, so a preloaded source is defended or refused like any other. `FactoryMaker.extend` keeps the first extension of a name, so `registerExtensions()` reports any of the nine overridden classes (`DashHandler`, `BufferController`, `ScheduleController`, `GapController`, `StreamProcessor`, `InsufficientBufferRule`, `BolaRule`, `XHRLoader`, `FetchLoader`) that an application extended first; `tryProcessExtendedManifest` then refuses the source in every enforcing mode and warns under `false`.

| File | Suite | Test |
|---|---|---|
| `streaming.MediaPlayer.js` | MediaPlayer: the Dodge module | preload() detects the module before it loads the source |
| `dodge.DodgeHandler.js` | overrides an application registered first | a source is accepted when every override is the module's |
| `dodge.DodgeHandler.js` | overrides an application registered first | an extended manifest is refused when an application extended the XHR loader first |
| `dodge.DodgeHandler.js` | overrides an application registered first | strictMode false warns and plays on |

### CFG-7 - The strict mode a defended source was accepted under holds until the source is dropped

Three checks read `dodge.strictMode` at each request (COV-1, WIRE-2, WIRE-7), so a source keeps the mode it was accepted under: `tryProcessExtendedManifest` records it in the registry, and both strict-mode readers (the handler's and the DashHandler override's) return the stricter of it and the current setting until the registry is reset by a teardown or the next source. Raising the setting applies at once; lowering it, from the next source.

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

`isValidExtendedManifest()` requires:

- `start.mpd` a string, and `start.base_uri` an absolute `http(s)` URL whose path ends in `/`.
- `streams` a non-empty array of entries, each with a `label` and a non-empty `init` or `data`.
- On each data cycle: `index` a non-negative integer or a string of one; `range` as in MAN-2; `padding` a boolean, `"true"`/`"false"`, or absent; `buffer` the same, or an array of non-negative integers naming pending indices (a selective buffer); `quality`, optional, a non-empty string (a representation ID) or a non-negative JSON integer (an index among the adaptation set's representations). A numeric string stays an ID, with a warning.

The MPD's `@type` is checked after parsing (SRC-8).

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

Init cycles follow the same field rules, except that `buffer` cannot be an array; a buffer flag may sit on any init cycle. On every cycle, a `range` is `"start-end"` in plain decimal digits with start ≤ end; the start is required (an omitted start is a suffix range), and an empty end runs to the end of the resource.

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

Init cycles take `quality` as data cycles do. If no init cycle has a `quality` or `buffer: true`, the last one gets `buffer: true`; otherwise, buffer flags are the designer's. `full` marks the last cycle of each quality group, padding cycles included, unless the group has no real cycle. A trailing padding cycle can thus hold the init segment's release until the padding has gone out, while only the real pieces are assembled.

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

`checkDataCycles()` normalizes `index`, `padding`, and `buffer` in place (`checkDataCycleFields`, shared with `appendDataCycles` and `finalizeStream`), sets `stream.maxNoPad` to the position of the last real cycle, and at each buffer directive marks `full` the last real cycle of every assembly group it flushes (`markAssemblyGroups()`). A group is one segment index at one representation, as the assembler (`concatPartialSegments`) collects pieces, so a quality override's pieces are assembled too. Padding cycles are never `full`, and an empty buffer array flushes nothing.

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

`checkRangeContiguity()` refuses ranges that leave a hole within an assembly group (init, data, or a progressive batch), which the assembler would fill with zeros. Neither a padding cycle's range nor another group's closes a hole; overlap is accepted, as redundant coverage is a defense lever. Only interior holes are detectable, since whole-segment coverage depends on measured sizes the MPD does not carry.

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

Every real segment index must be flushed by a later buffer directive, or `computeDataCycleFull` refuses the manifest, naming each such index. Only a buffer directive releases an assembled segment (REL-4): there is no end-of-stream flush, and a switch, a buffer replacement or a clearing seek only drops pending segments (SW-5, SW-9, SW-13). An unflushed index would be fetched and held for good, ending playback early with nothing logged. A fetch meant only for the wire, such as a released segment at another quality, belongs in a padding cycle, whose response is never accumulated (REL-2).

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

A stream entry's optional `period` must be a non-negative integer or a string of one, which is coerced in place; null or absent is accepted.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | period validation > rejected | stream with negative period is rejected |
| `dodge.DefenseRegistry.js` | period validation > rejected | stream with non-integer period is rejected |
| `dodge.DefenseRegistry.js` | period validation > rejected | stream with non-numeric string period is rejected |
| `dodge.DefenseRegistry.js` | period validation > accepted | stream with valid period (non-negative integer) is accepted |
| `dodge.DefenseRegistry.js` | period validation > accepted | stream with period = null (absent) is accepted |
| `dodge.DefenseRegistry.js` | period validation > accepted | stream with numeric string period is accepted and coerced to integer |

### MAN-8 - A stream may declare how far ahead it fetches (`prefetchBursts`)

`prefetchBursts`, an optional non-negative integer shared by a set, is how many bursts (runs of cycles ending at a buffer directive) before a segment's releasing burst the stream may fetch a piece of it. A resume then goes back that many bursts, so members that fetch ahead by different amounts resume at the same place; without it, a resume walks back to the start of the cycle group holding the segment's earliest piece (SW-3). `checkPrefetchBursts`, and `appendDataCycles` for each progressive batch, refuse a real cycle further ahead than declared.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | prefetchBursts | is optional, and a stream without it is not limited |
| `dodge.DefenseRegistry.js` | prefetchBursts | must be a non-negative integer |
| `dodge.DefenseRegistry.js` | prefetchBursts | rejects a stream that fetches a segment earlier than it declares |
| `dodge.DefenseRegistry.js` | prefetchBursts | rejects a progressive batch whose buffer directive releases a segment fetched earlier than declared |

### MAN-9 - The registry stores and retrieves extended manifests by label

`addExtendedManifest()` validates and stores a manifest, `getDefendedStreamInfo()` finds a stream entry by label, `hasContent()` says whether anything is stored, and `reset()` clears it all.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | instance | addExtendedManifest with a valid manifest, returns true |
| `dodge.DefenseRegistry.js` | instance | addExtendedManifest with null, returns false |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo finds a registered stream by label |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo returns null for an unknown label |
| `dodge.DefenseRegistry.js` | instance | reset clears all manifests, getDefendedStreamInfo returns null after reset |

### MAN-10 - Period-scoped stream lookup for multi-period MPDs

Given a `periodIndex`, `getDefendedStreamInfo()` also matches the entry's `period` when it has one, and returns null when nothing matches. An entry without `period` matches any period (refused in a multi-period MPD, SRC-9). Without a `periodIndex`, the first label match is returned.

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo with periodIndex, matches stream with matching period field |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo with periodIndex, returns null when no period matches |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo with periodIndex, stream without period field matches any period |
| `dodge.DefenseRegistry.js` | instance | getDefendedStreamInfo without periodIndex, matches stream with period field |

### MAN-11 - Cycle index lookup

`getCycleIndexBySegmentIndex()` returns the position of the first real cycle for a segment index, or `-1`. Callers map a time to a segment index first (`segmentsController.getSegmentByTime()`).

| File | Suite | Test |
|---|---|---|
| `dodge.DefenseRegistry.js` | getCycleIndexBySegmentIndex | returns the first cycle index for segment 0 |
| `dodge.DefenseRegistry.js` | getCycleIndexBySegmentIndex | returns the first cycle index for segment 1 (skipping earlier cycles for segment 0) |
| `dodge.DefenseRegistry.js` | getCycleIndexBySegmentIndex | returns -1 when segment index is not in the stream |
| `dodge.DefenseRegistry.js` | getCycleIndexBySegmentIndex | skips padding cycles when searching by index |

### MAN-12 - A real data cycle at another representation needs that representation's init segment among its stream's init cycles

A real data cycle at another representation is appended between that representation's init segment and the home one (REL-6), so the stream's own real init cycles must fetch both (REL-7), or the stream stalls at that segment. `isValidExtendedManifest`, and `appendDataCycles` without changing anything (PROG-2), refuse a stream where either is missing. Qualities match as written (ID to ID, index to index), since validation has no MPD. Padding cycles need no init segment.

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

Below `'manifest'`, `tryProcessExtendedManifest` returns `null` for input that is not a valid extended manifest, and `{ mpd, baseUri }` for one that is. Calls are independent.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | input that is not valid JSON returns null |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | valid JSON with invalid extended manifest returns null |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | valid extended manifest JSON returns { mpd, baseUri } matching embedded values |
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | two successive valid manifests: each returns its own mpd and baseUri independently |

### SRC-2 - `strictMode` `'manifest'` or `'max'` refuses a source that is not an extended manifest

Under `'manifest'` and `'max'`, input that is not a valid extended manifest is refused, never played as plain DASH: `tryProcessExtendedManifest` returns `false` and fires `INTERNAL_MANIFEST_LOADED` with `DODGE_STRICT_MODE_ERROR_CODE` and the URL. A manifest object passed instead of a URL skips every Dodge gate, so `MediaPlayer` asks `rejectManifestObject()`, which refuses it under those modes with the same error.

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

Under `'representation'` or `false`, input that is not JSON raises no error, and dash.js plays it as a plain MPD.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest without strictMode = manifest | non-JSON input: returns null (no error) |

### SRC-4 - Turning strict mode off is reported

Under `strictMode: false`, `tryProcessExtendedManifest` warns that representations without an entry play undefended.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | tryProcessExtendedManifest | strictMode false: warns that strict mode is disabled |

### SRC-5 - A refusal is reported to the application, not only to the log

Every strict-mode refusal (`_triggerStrictModeError`) fires `INTERNAL_MANIFEST_LOADED` with the error, which stops the load, and then `Events.ERROR` with the same `DashJSError`, since dash.js tells the application only of its own parsing failures. An accepted source raises neither.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | strict mode error reporting | a refusal fires the public ERROR event, not only the internal one |
| `dodge.DodgeHandler.js` | strict mode error reporting | the public error carries the same message as the internal one |
| `dodge.DodgeHandler.js` | strict mode error reporting | a manifest that is refused after parsing also reports |
| `dodge.DodgeHandler.js` | strict mode error reporting | a source that is accepted reports nothing |

### SRC-6 - A new source replaces the defense set

A new source never inherits the previous plan. `tryProcessExtendedManifest` drops the registry and the per-stream state as soon as a payload parses as JSON, valid or not, and `_onStreamTeardownComplete` drops them when dash.js tears a source down (`STREAM_TEARDOWN_COMPLETE`, never fired on a refresh), so a plain MPD loaded next is not blocked, or shaped under `false`, by another title's plan. A payload that is not JSON leaves them.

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

dash.js hands a manifest loaded by `retrieveManifest()` or `refreshManifest()` to the playing source, where an extended manifest would replace the defense. While a defended source is in force, both first ask `refuseManifestReload()`: every enforcing mode refuses before any request, passing `DODGE_STRICT_MODE_ERROR_CODE` to the callback without an `ERROR` event, and `false` warns. `retrieveManifest()`'s own loader never runs the module, so nothing it fetches reaches the registry.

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

`ManifestLoader` calls one Dodge function after parsing an accepted source, `rejectParsedManifest()`, and aborts when it returns true. It runs these gates in order and stops at the first refusal: side channels (POL-3; first, so its warnings below `'max'` always appear), dynamic MPD (SRC-8), MPD features that shape traffic (SRC-11), byte-range discovery (POL-2), unshaped tracks (POL-1), the extended manifest against the MPD (SRC-9, SRC-10), and same-origin media (POL-10).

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

A dynamic (live) MPD is refused in every strict mode, `false` included, since live content adds segments the plan has no cycles for. `rejectIfDynamic()` reads the parsed `manifest.type` (an absent `@type` is static), clears the registry so no defense outlives the refusal, and reports `DODGE_DYNAMIC_MANIFEST_ERROR_CODE` (301) with the URL on `INTERNAL_MANIFEST_LOADED` and `Events.ERROR`.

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

`rejectIfManifestMismatch()` checks that the extended manifest's references resolve in the parsed MPD:

1. Each `label` names a Representation in its entry's `period`, or in any period if none is given; in a multi-period MPD every entry needs a `period`.
2. Each Representation that reaches `DashHandler` has an entry. Thumbnails never do (POL-1); sidecar text does, as init requests (REQ-3), so without an entry it would be blocked silently (COV-4).
3. `period` is within the MPD's period count.
4. Each `quality` resolves among its representation's siblings: a string by ID, an integer by count.

A mismatch stalls playback, so it is fatal in every enforcing mode and warned about under `false`, all findings in one message. Byte ranges cannot be checked and are the designer's responsibility. The gate runs before `CapabilitiesFilter`, so the verdict is the manifest's; SRC-12 checks the device.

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

The same gate refuses any cycle, trailing padding included, whose segment index is at or past its representation's segment count, which would stall the stream (STALL-2). The count is dash.js's own: `SegmentURL` entries, timeline `<S>` entries with their repeats, or `ceil(periodDuration / segmentDuration)` for a template. Where the MPD settles no count (SegmentBase without a fetched `sidx`, a timeline with a negative `@r`, a template with neither duration nor timeline), the check is skipped rather than guessed.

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

`rejectIfTitleShapesTraffic()` refuses, in every enforcing mode and in one message, MPD features that make when or how requests go out depend on the title:

- Low-latency mode, which a static MPD keeps on with segments declared incomplete (`availabilityTimeComplete="false"`) or in parts (`@k` above 1), dropping the scheduling wait and fetching media through the Fetch API. A DVB low-latency property is accepted: dash.js recomputes the mode from those attributes before any request (on a text track, initialized last, it lasts until the first quality switch, alike in every member).
- `MPD@minimumUpdatePeriod`, which refreshes at the title's interval and would replace the defense (SRC-6). `Location` and `PatchLocation`, read only on a refresh, are accepted.
- A ServiceDescription `ClientDataReporting` (CMCD on the MPD's terms) while `applyServiceDescription` and either `cmcd.applyParametersFromMpd` or `cmcd.enabled` are on, and its `ContentSteering` while `applyServiceDescription` and `applyContentSteering` are; all but `cmcd.enabled` default to on. `OperatingBandwidth`, which a set's members can declare alike, and the live-only `Latency` and `PlaybackRate` are accepted.
- The MPD's own `ContentSteering` while `applyContentSteering` is on.
- A SegmentTimeline with more than one segment duration (a shorter last segment is allowed), since the scheduler, the mock buffer (PACE-6) and the switch guard (SW-8) assume a nominal one (REQ-8).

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

A title's codecs and resolutions are its own, so a device may drop a representation from one member of a set and not from its set-mates. Once `CapabilitiesFilter` has run, `rejectIfFilteredRepresentations()` requires every representation an entry names, and every string `quality`, to remain, and every index `quality` to still name the same representation; otherwise it logs every finding, reports `DODGE_STRICT_MODE_ERROR_CODE` with `Events.ERROR`, and `StreamController` composes no streams. It runs in every enforcing mode, not under `false`.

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

`rejectIfUnshapedTracks()` reports MPD content that fetches outside every plan, at times and counts the title sets: thumbnail tracks (CFG-2), XLink references, callback or reload event streams (`@value` 1), and DVB text tracks naming a font, which the browser fetches unpadded. It refuses under `'manifest'` and `'max'`, warns under `'representation'`, and does nothing under `false`, with every finding in one message. Sidecar subtitles go through their init cycles instead (REQ-3, SRC-9).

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

`rejectIfRangeDiscovery()` refuses, in every enforcing mode, a representation whose byte ranges dash.js must discover by probing the file (no `Initialization@range`, or SegmentBase without `@indexRange`): the probes are padded, but `SegmentsController` sends them at setup, outside any plan, and their count and ranges follow the file's layout. A SegmentBase representation with both ranges pinned still has its `sidx` fetched at setup, a response of about 12 bytes a segment that gives away the title's length; it is refused under `'manifest'` and `'max'` and warned about under `'representation'`. Nothing is checked under `false`, and only the representations dash.js sets up (video, audio, fragmented text) are read.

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

`rejectIfSideChannels()` reports DRM (`ContentProtection` at any level) and DVB reporting (`Metrics` with a `Reporting` child), whose license, certificate and report requests go to platform endpoints unpadded, with counts, timing and payloads that follow the title. It refuses under `'max'`, warns under `'representation'` and `'manifest'`, and does nothing under `false`. Encryption the MPD does not declare shows only during playback (POL-4, POL-5).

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

A DRM key session created during defended playback draws a warning in every enforcing mode. Nothing is blocked, since license traffic is unlikely to help passive analysis, and key session errors are ignored.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | DRM key session detection | does not fire ERROR when key session created during defended playback (warn only) |
| `dodge.DodgeHandler.js` | DRM key session detection | no extended manifest loaded: ignores key session event |
| `dodge.DodgeHandler.js` | DRM key session detection | key session error events are ignored |

### POL-5 - `NEED_KEY` warns but does not block DRM in any mode

`NEED_KEY` during defended playback draws a warning in every enforcing mode, `'max'` included, and never blocks DRM: no error is fired, and `ignoreEmeEncryptedEvent` is never set.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | DRM NEED_KEY interception | does not fire ERROR on NEED_KEY during defended playback |
| `dodge.DodgeHandler.js` | DRM NEED_KEY interception | no extended manifest loaded: ignores NEED_KEY |

### POL-6 - CMCD during defended playback is reported, and refused in header mode under `'max'`

When CMCD is in force by dash.js's own rule (`CmcdModel.isCmcdEnabled()`, which `_isCmcdInForce()` applies to the settings), `tryProcessExtendedManifest` warns in every enforcing mode. In header mode under `'max'` it refuses the source, since the headers make the browser send an unpadded CORS preflight before each cross-origin request; query mode, whose parameters the padding measures, is only warned about. CMCD the MPD turns on is refused by SRC-11.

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

`streaming.cacheInitSegments` changes nothing a defended stream sends: the stream processor override never appends a cached init segment for it (`_appendInitSegmentFromCache`), so every init segment dash.js needs is requested rather than taken from the cache, and its init cycles shape it (SW-3, SW-6). The setting is not reported, and quality overrides do not depend on it (REL-7).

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

dash.js's long-form buffer target (`bufferTimeAtTopQualityLongForm`, 60 s instead of 30 s at the top quality), used when the declared duration reaches `longFormContentDurationThreshold` (600 s), would tie burst timing to a duration a set's members need not share. For a defended stream, `_isLongFormContent` compares the plan's length instead (`getDefendedPlanDurationInSeconds`: segments plus trailing buffer directives at the segment duration, equal across the set), using the long-form target only above the threshold and never for a plan generated during playback. Undefended streams keep dash.js's rule, and nothing is reported.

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

### POL-9 - Under `'max'`, the player's own settings that add requests are reported and left as the application set them

Under `'max'`, `tryProcessExtendedManifest` warns about each of three dash.js settings, all on by default, that is on and adds requests no plan describes: segment retries (`streaming.retryAttempts`; an attacker who drops a response sees a second request), clock synchronization after a download error (`streaming.utcSynchronization.enableBackgroundSyncAfterSegmentDownloadError`), and `streaming.applyContentSteering`. It leaves them as set, since the application owns them. Other modes report nothing.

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

Same-origin requests carry the page's full URL as `Referer` and its cookies, which may name the title and which the padding does not measure (WIRE-2). `rejectIfSameOriginMedia()` resolves every origin a representation's media can come from, as dash.js would (`getMediaOrigins()`: the extended manifest's base URI, every `BaseURL` used or available for failover, absolute template and list URLs). If any is the page's, it refuses under `'max'`, warns under `'representation'` and `'manifest'`, and does nothing under `false`. Only HTTP(S) pages are checked (`isOnPageOrigin()`); the gate cannot see a page's referrer policy or cookies, so it reports the origin regardless.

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

---

## Which streams the plan covers

### COV-1 - A representation is defended when the registry holds its label

`updateDefendedStreamInfo(representation)` returns whether the registry holds the representation's ID, keeping the plan's state across calls for one label. The stream processor override calls it before every init and media request (`StreamProcessor._beforeSegmentRequest`) and before a cached init would be used; `reset()` clears the override's state.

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

The lookup is scoped by `representation.adaptation.period.index`, so periods that reuse a representation ID get their own entries. An entry without a `period` matches any period (SRC-9 refuses one in a multi-period MPD).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Multi-period support | updateDefendedStreamInfo resolves correct stream for each period |
| `dodge.DodgeDashHandlerOverride.js` | Multi-period support | updateDefendedStreamInfo returns false for unmatched period |
| `dodge.DodgeDashHandlerOverride.js` | Multi-period support | stream without period field matches any period |

### COV-3 - With no defense in force, every request method delegates to dash.js

With no extended manifest and no strict-mode block (COV-4), every request method returns dash.js's result and `getIsTrailing()` is `false`. For a stream the plan does not cover, `getCurrentIndex()`, `getLastSegment()` and `repeatSegmentRequest()` delegate too, as buffering completion and the abandon rule (SW-1) read them.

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

With an extended manifest loaded (`defenseRegistry.hasContent()`) and `strictMode` `'representation'` (the default), a representation without an entry is never requested: request methods return `null` and `isLastSegmentRequested()` returns `false`, without asking dash.js, and each blocked label is logged once. With none loaded, everything falls back to dash.js.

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

`'manifest'` blocks undefended representations as COV-4 does, behind its manifest-level check (SRC-2).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, getInitRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, getNextSegmentRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, getSegmentRequestForTime returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, isLastSegmentRequested returns false without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded but unknown label, getNextSegmentRequestIdempotent returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = manifest | with extended manifest loaded and known label, defense still works normally |

### COV-6 - `strictMode = max` blocks undefended representations identically

`'max'` blocks them the same way, and also refuses unshaped tracks and SegmentBase representations (POL-1, POL-2) and DRM and DVB reporting (POL-3).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with no extended manifest loaded, falls back to parent (hasContent() = false) |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded but unknown label, getInitRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded but unknown label, getNextSegmentRequest returns null |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded but unknown label, isLastSegmentRequested returns false without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | strictMode = max | with extended manifest loaded and known label, defense still works normally |

### COV-7 - Audio, fragmented text, and muxed streams are defended as video is

Audio and fragmented text streams are served from their plans as video is, falling back to dash.js with no extended manifest. A muxed representation is defended by its one ID (dash.js refuses multiplexed adaptation sets anyway). Sidecar text has only init cycles (REQ-3), a self-initialized stream only data cycles (REQ-4).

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

`isDodgeActive()` is `true` when any active stream processor's DashHandler is defended. `isDodgeTrailing()` is `true` when any reports `getIsTrailing()` or its buffer controller holds the trailing phase open for the last padding response (END-8, END-10), until the active stream has finished buffering its audio and video. Both are `false` with no active stream processor.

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

Each `getInitRequest()` serves the next init cycle and advances `lastInitIndex`, copying the cycle's `full` and `buffer` as booleans (for an init segment fetched in pieces, both are true only on the last piece). A data-only stream gets `null`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getInitRequest() does not call parent, returns a request object |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getInitRequest() sets full = false and buffer = false when more init cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getInitRequest() sets full = true and buffer = true on the last init cycle |
| `dodge.DodgeDashHandlerOverride.js` | Init-only streams (non-fragmented text) | getInitRequest() advances through init cycles normally |
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | getInitRequest() returns null without calling parent |

### REQ-2 - Data cycles are downloaded in sequence with correct flags

Each `getNextSegmentRequest()` serves the next data cycle and advances `lastCycleIndex`, carrying the cycle's `padding` and `buffer` (a boolean, or a selective directive's array), and `trail`, set past the last real cycle (`maxNoPad`). `getSegmentRequestForTime()` serves the cycles of the segment at that time (resumes: SW-3, SW-9, SW-11), or `null` with no segment.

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

With no data cycles (sidecar text), `getNextSegmentRequest()` returns `null` without asking dash.js and marks the media finished, so `isLastSegmentRequested()` then returns `true`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Init-only streams (non-fragmented text) | getNextSegmentRequest() returns null without calling parent |
| `dodge.DodgeDashHandlerOverride.js` | Init-only streams (non-fragmented text) | isLastSegmentRequested() returns false before getNextSegmentRequest() is called |
| `dodge.DodgeDashHandlerOverride.js` | Init-only streams (non-fragmented text) | isLastSegmentRequested() returns true after getNextSegmentRequest() sets mediaHasFinished |

### REQ-4 - Data-only (self-initialized) streams

With no init cycles, `getRemainingInitCycles()` returns 0, so the scheduler skips the init path; data requests work as usual.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | getRemainingInitCycles() returns 0 |
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | getNextSegmentRequest() returns a request object normally |
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | isLastSegmentRequested() returns false while cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | Data-only streams (self-initialized) | isLastSegmentRequested() returns true after all cycles consumed |

### REQ-5 - `generateInitRequest` constructs init requests correctly

`generateInitRequest` (`requests/CycleRequestBuilder.js`) builds init requests as `DashHandler._generateInitRequest` does, with the same `processUriTemplate` pass (REQ-9). A cycle's `range` sets `range` and `partial = true`, otherwise the request takes `representation.range` with `partial = false`; a padding cycle sets `padding`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | SegmentTemplate init: request has correct type, mediaType, and representation |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | init cycle with range override: sets request.range and partial = true |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | init cycle without range: uses representation.range and partial = false |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | SegmentBase init (initialization = null): still returns a valid request |
| `dodge.DodgeDashHandlerOverride.js` | _generateInitRequest construction | init cycle with padding flag: sets request.padding = true |

### REQ-6 - `getRequestForSegment` constructs data requests correctly

`getRequestForSegment` builds media requests as `DashHandler._getRequestForSegment` does, returns `null` for no segment, applies a cycle's `range` as REQ-5 does, and sets `homeRepresentationId` for a quality override (REQ-12).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | data request has correct type and mediaType |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | null segment returns null |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | SegmentBase data request (segment.media = null): still returns valid request |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | homeRepresentation provided: sets homeRepresentationId on request |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | no homeRepresentation: homeRepresentationId not set |
| `dodge.DodgeDashHandlerOverride.js` | _getRequestForSegment construction | data request with range override: sets range and partial = true |

### REQ-7 - SegmentBase (byte range) content

SegmentBase representations keep every segment in one file (`segment.media` and `representation.initialization` are null). Their requests resolve to the BaseURL without template expansion, still carrying the cache-busting parameter (WIRE-1); a cycle's `range` overrides `segment.mediaRange`, and init requests use `representation.range`.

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

dash.js's SegmentTimeline getter ignores the index it is given (it returns the segment after `lastSegment`), and `<S>` durations vary, so the request builder's `getSegmentByIndex()` steps that cursor to the index (`null` past the end, STALL-2). It memoizes per representation object in a `WeakMap` (IDs repeat across periods, and timelines are static) and on every lookup sets `representation.segmentDuration` to the resolved segment's, which the mock buffer reads. Other addressing modes pass straight through.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | a cycle that jumps forward resolves to that segment index |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | a cycle that jumps backward resolves to the earlier segment index |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | a padding cycle repeating an earlier index resolves to that segment |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | representation.segmentDuration tracks the resolved segment, including on repeat lookups |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | representation.segmentDuration tracks the resolved segment when a cycle repeats the last index |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index past the end of the timeline stalls without advancing |

### REQ-9 - Media URL tokens are expanded by the upstream template processor

Init and media URLs go through dash.js's own `processUriTemplate`, as `DashHandler` does. The media pass is needed: a SegmentList segment's `media` arrives with its tokens unexpanded.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | SegmentList media carrying $RepresentationID$ is expanded |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | $Bandwidth$ is expanded from the representation |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | $SubNumber$ is expanded from segment.replacementSubNumber |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | $$ is a literal dollar, not the start of a token |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | a format tag zero-pads the substituted value |
| `dodge.DodgeDashHandlerOverride.js` | Media URL token expansion | a token with no corresponding value is left intact |

### REQ-10 - Index lookups never request partial segments

Index lookups pass `NaN` as the partial-segment number, as `DashHandler` does, so a `SegmentTemplate@k` representation resolves the whole segment; `-1` would select partial segment −1, before the period start, even in a static MPD.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | SegmentTemplate with @k (partial segments) | @k present: $SubNumber$ resolves to the first partial segment |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTemplate with @k (partial segments) | @k present: the request starts at the segment start, not before it |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTemplate with @k (partial segments) | @k = 1: still resolves to partial segment 0 |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTemplate with @k (partial segments) | @k absent: the full-segment path is used and start time is unchanged |

### REQ-11 - Per-cycle quality override on data cycles

A data cycle's `quality` fetches it from a sibling representation (so a large segment can go out at a lower quality), found by `resolveCycleRepresentation()` by ID (a string) or index (a number); the segment lookup, URL, `representation` and `bandwidth` are then the alternate's. A cached `lastSegment` is reused only without an override and from the same representation.

An override that cannot be honored (no siblings, an unknown ID, an index out of range, no segment there) logs an error and returns `null` without advancing, in every strict mode, and never falls back to the home representation, whose size would differ; a missing segment also records the stall (STALL-2).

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

A request whose `quality` resolves to another representation carries the home representation's ID as `homeRepresentationId`, through to the `DataChunk` (REL-3), by which the buffer controller override recognizes an override (REL-6).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getNextSegmentRequest sets homeRepresentationId when quality override resolves to a different representation |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getNextSegmentRequest does not set homeRepresentationId when no quality override |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getNextSegmentRequest does not set homeRepresentationId when quality matches home rep |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getSegmentRequestForTime sets homeRepresentationId when quality override is active |
| `dodge.DodgeDashHandlerOverride.js` | Per-cycle quality override | getSegmentRequestForTime does not set homeRepresentationId when no quality override |

### REQ-13 - `getLastSegment()` returns the override's segment during defended playback

During defended playback, `getLastSegment()` returns the last real segment the plan requested (not padding), which `AbrController` and `StreamProcessor` read; dash.js's own is not updated then.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | getLastSegment during defended playback | before any cycles consumed, returns null |
| `dodge.DodgeDashHandlerOverride.js` | getLastSegment during defended playback | after non-padding cycle, returns that cycle's segment |
| `dodge.DodgeDashHandlerOverride.js` | getLastSegment during defended playback | after padding cycle, returns the last non-padding segment |

### REQ-14 - `getNextSegmentRequestIdempotent` suppresses CMCD `nor`/`nrr` during defended playback

During defended playback, `getNextSegmentRequestIdempotent()` returns `null`, so CMCD's `nor` and `nrr` never advertise the next cycle's URL or range.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | getNextSegmentRequestIdempotent during defended playback | with no defended stream, delegates to parent |
| `dodge.DodgeDashHandlerOverride.js` | getNextSegmentRequestIdempotent during defended playback | with defended stream, returns null to suppress CMCD nor/nrr leak |
| `dodge.DodgeDashHandlerOverride.js` | getNextSegmentRequestIdempotent during defended playback | with defended stream, returns null consistently across multiple calls |
| `dodge.DodgeDashHandlerOverride.js` | getNextSegmentRequestIdempotent during defended playback | transitions from defended to undefended after reset restore parent delegation |

---

## Request URLs and wire size

### WIRE-1 - Every request URL carries a cache-busting query value

`_setRequestUrlWithCacheBuster()` resolves the URL against the BaseURL as `DashHandler._setRequestUrl()` does and sets `queryParams[dodge.queryParam]` (default `padding`) to a short random value, whatever the URL's shape, so no repeated request is answered from the browser cache; padding later extends it (WIRE-2). Each request gets its own copy of the BaseURL's `queryParams`, which retries append to the URL. A URL left relative builds no request (STALL-1).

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

`applyRequestPadding()` appends zeros to the `dodge.queryParam` parameter so that the request's size (the resolved URL plus `key.length + value.length + 4` per header) equals a per-request draw of `paddingLengthBase + Math.round(Math.random() * paddingLengthRandom)`. An unusable setting resolves to 0, with one warning per page (CFG-5); `paddingLengthBase <= 0` disables padding (WIRE-8).

A request longer than `paddingLengthBase`, padding parameter included, misses some draws and would put its own length on the wire. For such a request, or one whose URL cannot be resolved, the loaders ask `DodgeHandler.refuseUnpaddedRequest()`: in every strict mode except `false` it is not sent, a media or init request stalling its stream (STALL-5, the first per stream raising `DODGE_STRICT_MODE_ERROR`) and a manifest request refusing the source.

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

The XHR and fetch loader overrides pad what WIRE-7 selects, then call dash.js's `load()` with the same arguments and headers. They run after `HTTPLoader` adds query parameters, CMCD, `Range` and the application's interceptors, so they measure what goes out.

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

Each URL is resolved against `window.location.href` before it is measured, and sent resolved, so a relative manifest URL pads like its absolute form. An unresolvable URL is logged as an error and counts as unpadded (WIRE-2).

| File | Suite | Test |
|---|---|---|
| `dodge.RequestPadding.js` | applyRequestPadding | relative URL: padded to the target size |
| `dodge.RequestPadding.js` | applyRequestPadding | a relative URL and its absolute equivalent reach the same wire size |
| `dodge.RequestPadding.js` | applyRequestPadding | a URL that cannot be parsed at all is reported as an error naming it |
| `dodge.RequestPadding.js` | applyRequestPadding | a path with no scheme is resolved and padded, not treated as invalid |

### WIRE-5 - A retried request is measured after its duplicate query parameters are collapsed

`HTTPLoader` appends `queryParams` to the URL again on each retry, so a retried request carries one copy of the parameter per attempt. `applyRequestPadding()` collapses them before measuring, so a retry pads to its first attempt's size, its cache-busting prefix kept.

| File | Suite | Test |
|---|---|---|
| `dodge.RequestPadding.js` | applyRequestPadding | duplicate copies of the query parameter left by a retry are collapsed to one |
| `dodge.RequestPadding.js` | applyRequestPadding | a retried request is padded to the same wire size as its first attempt |
| `dodge.RequestPadding.js` | applyRequestPadding | duplicates do not push a request under paddingLengthBase past the oversize branch |
| `dodge.RequestPadding.js` | applyRequestPadding | the cache-busting value survives the collapse as the prefix |

### WIRE-6 - A `blob:` or `data:` source is never padded

A `blob:` or `data:` URL, such as an extended manifest built in the page, is neither padded nor warned about: it never reaches the network, and browsers refuse a `blob:` URL with a query string.

| File | Suite | Test |
|---|---|---|
| `dodge.RequestPadding.js` | applyRequestPadding | a blob: URL is not padded: it never reaches the wire and cannot carry a query string |
| `dodge.RequestPadding.js` | applyRequestPadding | a data: URL is not padded |

### WIRE-7 - Only a defended source's requests are padded

`DodgeHandler.shouldPadRequest()` selects every request while an extended manifest is in force (from its acceptance to `STREAM_TEARDOWN_COMPLETE` or a reset), and the manifest request under `'manifest'` or `'max'`, which play nothing else. Under `'representation'` and `false` the manifest request goes out unpadded, since nothing marks it as defended before it is parsed. A plain source is not padded, so URL-keyed caches such as a CDN's keep working.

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

Without padding, each request's URL, `Range` and CMCD lengths reach the wire. `tryProcessExtendedManifest()` therefore refuses the source when `paddingLengthBase` resolves to 0 or less through `resolveNumericSetting()` (CFG-5, so non-numeric values count), in every strict mode except `false`, where it is silent. The default is 1024. It is checked at load; a value lowered later applies from the next request.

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

`DodgeHandler._onFragmentLoadingCompleted` takes every response to a cycle request (`isCycleRequest()`) and nulls its `sender`, so dash.js neither handles nor retries it (STALL-3). By cycle: a full segment with a buffer directive fires `MEDIA_FRAGMENT_LOADED`; a piece, or a full segment without one (queued), fires `MEDIA_FRAGMENT_PARTIAL`; padding fires `PADDING_LOADED`. Released pending segments fire first (REL-4, REL-5).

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

`_concatPartialSegments` joins the pieces matching a segment's `index` (`NaN` for init), `mediaType` and `representation.id` by range offset (`range` over `originalRange`; a piece without one starts at 0), in any arrival order, and returns an `ArrayBuffer`, as dash.js's loader does. Padding bytes are never kept; a padding cycle marked `full` completes the segment from the real pieces.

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

`_createDataChunk` copies the request's fields into the `DataChunk`, with `end = start + duration` and `homeRepresentationId` defaulting to `null`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | _createDataChunk via _onFragmentLoadingCompleted | populates chunk fields from request properties |
| `dodge.DodgeHandler.js` | _createDataChunk via _onFragmentLoadingCompleted | homeRepresentationId defaults to null when not set on request |
| `dodge.DodgeHandler.js` | _createDataChunk via _onFragmentLoadingCompleted | homeRepresentationId is set when present on request |
| `dodge.DodgeHandler.js` | _createDataChunk via _onFragmentLoadingCompleted | endFragment is true for full buffered segments |

### REL-4 - Selective buffer: an array buffer directive flushes only the matching pending segments

A buffer directive that is an array of indices releases only the pending media segments it lists, and the response's own only if listed; it never releases pending init segments. `[]` acts as `false`, and `true` releases everything. Pending segments match by home representation, so quality override segments release with their stream. `PADDING_LOADED` carries `bufferFlag` (`true` for `true` or a non-empty array: the ABR check, SW-2) and `buffer` (`true` only for `buffer: true` releasing no media: the mock buffer increment, END-7).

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

Release order is segment order, whatever the download order: what a directive releases is sorted before any event fires, init first, then media by index, ties in completion order. Each event carries its segment's own request (PACE-6 reads it), with the directive's `buffer` and `trail` copied on, though media is never marked trailing (END-7). Every event but the last is suppressed, and all are where the response's own segment is not released.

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

A chunk with `homeRepresentationId` (REQ-12) is appended between init segments: the alternate's init, the media, then the home init, each init preceded by `changeType()` where `capabilities.supportsChangeType()` and `streaming.buffer.useChangeType` allow. If either init is missing (REL-7, MAN-12), the segment is not appended. Other chunks go straight to `appendToBuffer`.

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

The buffer controller override keeps every init segment it is handed, by representation ID, until `reset`, whatever `cacheInitSegments` says: an alternate's is kept and not appended, the home one kept and appended. REL-6 and the hole closer (PLAY-2) read it, falling back to dash.js's `InitCache`.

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

Appending the alternate init makes `StreamProcessor` take that representation as initialized and start the schedule timer, so a tick before the home init is back would replay the home representation's used-up init cycles on the wire (SW-6). The override records the home representation (`setLastInitializedRepresentation`) in the microtask right after that append, ahead of any timer.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | records the home representation as last initialized before appending the override media |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | does not record a representation for a plain append that is not a quality override |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | does not record a representation when the sandwich stalls on a missing init |
| `dodge.DodgeBufferControllerOverride.js` | _onMediaFragmentLoaded | completes the sandwich when no Dodge handler is registered on the context |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | setLastInitializedRepresentation routes to the ScheduleController of the named media type |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | setLastInitializedRepresentation is a no-op for a media type with no stream processor |

### REL-9 - Releases are appended one at a time

Every append of a defended stream (releases, init segments, each step of a sandwich, SW-7's better copies) is chained on one promise per buffer controller, so each ends before the next begins, in event order, and a sandwich cannot interleave with segments released beside it. A failed link is logged and does not break the chain. Each append goes to the sink only once the SourceBuffer is idle (`updateend`), so `SourceBufferSink.abort()` at a seek or switch never drops a queued one and leaves the chain waiting.

A clear of the buffer (a seek to unbuffered time, a switch that replaces it, SW-9) cuts the chain: nothing chained before it is appended after it, and later appends do not wait for earlier ones.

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

`getStreamStats(streamId)` returns `{ partialSegments, pendingInit, pendingMedia }` counts per stream, zeros for an unknown stream.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | getStreamStats | returns zeros for unknown streamId |
| `dodge.DodgeHandler.js` | getStreamStats | returns correct counts after partials and pending segments accumulate |
| `dodge.DodgeHandler.js` | getStreamStats | tracks streams independently by streamId |

### REL-11 - A segment the SourceBuffer has no room for is appended again, with the buffer targets kept

dash.js answers a `QuotaExceededError` by lowering its buffer targets for good and stopping the scheduler, at a moment the member's own bytes decide, so members would schedule apart. For a chunk the chain (REL-9) handed over in a defended stream, `_handleAppendedError` takes the error instead, keeping targets and scheduler, and the chain:

- clears the media behind the playhead, keeping the last second and the segment the playhead plays (the clear ends half a segment before the nominal start of the segment holding the time half a segment back, since MSE removes up to the next keyframe), then appends again, every second while there is no room;
- with nothing to clear, waits for the playhead, and with nothing ahead either, logs once and keeps trying;
- stops at a seek or switch that clears the buffer.

Later releases wait in the chain, but the plan's timing does not (PACE-13). Other errors, undefended streams and appends outside the chain stay dash.js's.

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

---

## When a cycle cannot be carried out

### STALL-1 - Request generation stalls without advancing when URL resolution fails

State advances only once a request is built. When none can be built because the URL stays relative (WIRE-1), the request methods return `null` without moving `lastInitIndex`, `lastCycleIndex` or `lastSegment`, so the same cycle is tried again and none is skipped.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getNextSegmentRequest() stalls without advancing the cycle when URL resolution fails |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getInitRequest() stalls without advancing the init cycle when URL resolution fails |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getSegmentRequestForTime() stalls without advancing the cycle when URL resolution fails |

### STALL-2 - A cycle that names a segment the presentation does not contain stalls the stream

A cycle whose index resolves to no segment (outside the period) makes `getNextSegmentRequest` return `null` and record the stall at once (`recordStall()`, STALL-5), since retrying cannot help. SRC-10 refuses such manifests at load; this catches the rest, such as a representation the device drops later.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index that does not resolve stalls the stream at once |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index past the end of the timeline stalls without advancing |
| `dodge.DodgeDashHandlerOverride.js` | SegmentTimeline content | an index that does not resolve stalls the stream for good, through the player's DodgeHandler |

### STALL-3 - A failed download is requested again, from the plan at the same place

A cycle request that fails after `HTTPLoader`'s retries is requested again from the plan, so an outage costs only its length, alike in every member:

- The DashHandler override serves the failed cycle next if it was the last init or data request built, and DodgeHandler restarts the schedule timer after `streaming.retryIntervals` for its type. Until then the cycle counts as unrequested, keeping a trailing phase open (END-1); a resume or reset forgets the failure.
- If later requests were built since, with no resume between, the stream stalls (STALL-5).

dash.js must not handle the failure: `e.sender` and `e.request.serviceLocation` are nulled, stopping `FragmentController` and `StreamProcessor._handleFragmentLoadingError`, while `e.error` stays for the application. `DodgeXHRLoaderOverride` times a cycle request out only after `fragmentRequestTimeout` (20 s) with no data, so a large cycle at a low rate can finish.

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

A cycle response whose length differs from its declared range (`range` over `originalRange`) stalls the stream before any state changes: it logs the URL and both sizes, fires nothing, keeps no piece and records the stall (STALL-5). Longer means the origin ignored `Range`, so every cycle would fetch whole segments, the undefended pattern; shorter (a range past the resource's end, a changed file, an empty body) is a size no other member sends. Requests without a closed range are not checked.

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

A stream that cannot go on with its plan (STALL-2, STALL-3, STALL-4, WIRE-2) is recorded as stalled per stream and media type (`recordStall()`), and `DodgeScheduleControllerOverride._shouldClearScheduleTimer()` stops each tick before `_schedule()` generates anything, since dash.js restarts the timer at seeks, at `PLAYBACK_STARTED` and after text responses. This outranks dash.js, trailing padding included (END-3). Only a teardown, `reset()` or a new extended manifest clears it.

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

`_getScheduleWait()` draws `scheduleWaitBase + Math.round(Math.random() * scheduleWaitRandom)`, exactly `scheduleWaitBase` when `scheduleWaitRandom` is 0. Both settings go through `resolveNumericSetting()` (CFG-5): an unusable value (negative, NaN, a quoted number) resolves to 0 and is logged once per `DodgeScheduleControllerOverride` instance.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | delay passed to startScheduleTimer is within [scheduleWaitBase, scheduleWaitBase + scheduleWaitRandom] |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | a partial segment event consumes exactly one random draw |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | the delay is the draw itself, not the larger of two draws |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with value between base and max: keeps the value when the draw is smaller |
| `dodge.DodgeScheduleControllerOverride.js` | startScheduleTimer | defended with value between base and max: takes the draw when it is larger |

### PACE-2 - The random walk delay is enforced on all scheduling paths during defended playback

While a stream is defended (`dashHandler.getIsDefended()`), `DodgeScheduleControllerOverride.startScheduleTimer(value)` waits at least one draw of `_getScheduleWait()` (a longer `value` wins), so restarts from outside Dodge, StreamProcessor's included, are randomized; an undefended stream's value passes through. While a response is pending, restarts aim at its time plus one draw (PACE-13). The `PLAYBACK_STARTED` restart (with `scheduling.scheduleWhilePaused` off) goes through the instance and waits too. Only the poll after a tick that found nothing to fetch (`scheduling.defaultTimeout`, 500 ms) bypasses the override; it exceeds any wait at the default settings, but a wait set above it goes unenforced there.

A defended stream has one request in flight: a tick while one of its requests is in FragmentModel's loading list sends nothing (`_shouldClearScheduleTimer`), and the response re-arms the timer. Otherwise a restart at play could send a burst's next requests early, and a buffer directive would find a member's piece in or not by its place in the burst.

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

`_schedule()` re-arms only the stream processor of the event's `mediaType` (in the event's stream, PACE-13), calling `startScheduleTimer` and `setShouldCheckPlaybackQuality` there; a video event leaves audio's schedule and quality check alone.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | _schedule only targets the stream processor matching the event mediaType |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | audio event targets audio SP, does not affect video SP |
| `dodge.DodgeHandler.js` | Scheduling a Dodge event through the schedule override | padding event for video does not route to audio buffer controller |

### PACE-4 - Suppressed events skip scheduling

Suppressed partial-segment and padding events do not call `startScheduleTimer`.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | MEDIA_FRAGMENT_PARTIAL (suppressed): startScheduleTimer not called |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | PADDING_LOADED (suppressed): startScheduleTimer not called |

### PACE-5 - `_onPaddingLoaded` routes the event to the buffer controller

After scheduling, `_onPaddingLoaded` passes the event to the stream processor's buffer controller (`onPaddingLoaded()`), which updates the mock buffer.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | PADDING_LOADED: routes event to buffer controller onPaddingLoaded |
| `dodge.DodgeHandler.js` | Scheduling logic, _onPartialSegment and _onPaddingLoaded | PADDING_LOADED: routes event with all expected fields to buffer controller |

### PACE-6 - The mock buffer accumulates the duration variance of every buffered segment

`onBufferCycleLoaded()` adds `segmentDuration - actualDuration` to the mock buffer for every buffered segment, so the reported level (`realBuffer + mockBuffer`, read by `_shouldScheduleNextRequest`) follows the plan's nominal durations, not the member's media.

- Each segment a buffer directive releases is corrected on its own (REL-5).
- The duration is measured at the end of each append (`BufferController._onAppendEnded`, before the level update), for a released, non-trailing media segment: the first positive step under twice the nominal duration in `SourceBufferSink`'s measurement trace (`getTotalBufferedTime()`, PACE-7). The trace is stamped at enqueue, so releases are appended one at a time (REL-9).
- The variance is signed; only the reported level is clamped (PACE-8).
- Until its append ends, a released segment counts at its nominal duration (PACE-13), so adding the variance does not move the level.
- A defended stream's level is reported to the microsecond (`BufferController._getReportedLevelInSeconds`): members reach the same nominal level with different floating-point error, and dash.js compares it with round values such as the start level.

The variance is set afresh, to the released segment's nominal end less the end of the buffered range it ends, at:

- The first release after a seek to where nothing is buffered (`prepareForPlaybackSeek()`), since the level would otherwise keep the cleared media's variance, by each member's own amount. A release whose append outlived the clear adds nothing; one that does not end its range (behind media kept through the seek) accumulates as usual. Until then the clock is told the buffer's end without the banked variance or an aborted append's credit, and stands at the target (PACE-11, PACE-13).
- A stream's first release, since anything buffered before it is another period's media.

Both resets keep trailing credit already given (END-7): after a seek near the end, padding can be credited before the last segment's append ends, in an order each member's append time sets. A segment arriving after a seek out of the trailing phase first takes the trailing credit out (END-9); the last content segment's variance adds to what the phase carries (END-8).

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

`SourceBufferSink.getTotalBufferedTime()` counts gaps up to `smallGapLimit` (the ones the gap controller jumps, PLAY-1) as buffered, so the hole a rung change leaves is not banked as content (PACE-6) and dash.js does not declare the period buffered early (END-6); a wider gap, or any gap with gap jumping off, is missing. The sink records the trace at every SourceBuffer update, and nothing once its MediaSource is closed, since a detached SourceBuffer's `buffered` throws.

For a defended stream, `hasBufferAtTime`, which decides whether a viewer's seek keeps the buffer, counts a time in such a hole as buffered too, so a member with a hole at the target keeps its buffer as its set-mates do (SW-11 gives its other rules).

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

`BufferController._updateBufferLevel()` clamps the real level plus the signed mock buffer at 0, and `BUFFER_LEVEL_UPDATED` carries the clamped value. The override's variance stays signed, so an overrun is paid back by a later underrun.

| File | Suite | Test |
|---|---|---|
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | never reports a negative level for a negative correction |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | never reports a negative level for a large negative correction |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | still adds a positive correction to the reported level |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | reports zero when no correction is set |
| `dodge.MockBufferLevel.js` | Dodge mock buffer reporting | announces the same non-negative level on BUFFER_LEVEL_UPDATED |

### PACE-9 - The reported buffer level is refreshed on every schedule tick of a defended stream

At the top of every tick of a defended stream, `_shouldClearScheduleTimer` refreshes its level before dash.js decides. dash.js updates the level only on appends and `timeupdate`, so a tick would read a stale level, and in the trailing phase padding would go out back to back. An audio tick first refreshes its own stream's video level (`DodgeHandler.refreshBufferLevel`), since the audio target is the video level plus a second (`ScheduleController._getBufferTargetForAudio`) and must not be the level the video stream last reported at moments of its own. The buffer is read only while the sink's `SourceBuffer` is in its MediaSource's `sourceBuffers` and the MediaSource is not closed (an ended one keeps them). Streams stalled for good and undefended streams are not refreshed.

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

A playhead standstill, such as a gap seek's (PLAY-1), leaves the mock buffer alone: it holds only the duration variance (PACE-6) and, in the trailing phase, the credit (END-8). Correcting it would carry each title's own holes into request timing; PACE-11 keeps standstills out of the level instead.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | a playhead standing still while playing leaves the mock buffer alone |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | a playhead jumping forward leaves the mock buffer alone |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | a cycle load hands the parent the duration variance alone |
| `dodge.DodgeBufferControllerOverride.js` | playhead standstills | the trailing phase hands the parent its credit alone |

### PACE-11 - A defended stream's level is measured against the playhead a player without holes would have

A defended stream's level is measured against a playhead clock, the playhead a player without holes would have, so standstills of the real playhead at gap seeks (about 0.15 s each, PLAY-1), which follow each title's holes, never reach request timing. `DodgeHandler` keeps one clock per player (`playback/PlayheadClock.js`, `getPlayheadClock()`); `BufferController._updateBufferLevel` subtracts `_getPlayheadLag()`, the clock's lead over the real playhead (0 before playback and for an undefended stream).

**Start.**

- When playback is asked for (`PLAYBACK_STARTED`), a moment the plan sets, not when each element starts; `PLAYBACK_PLAYING` anchors it only where `play` did not, and otherwise resumes it.
- At dash.js's presentation start (`INITIAL_STREAM_SWITCH`) or the target of a viewer's seek before playback, not at the element's time (each member's own first frame), which is used only where dash.js has not said, or for a clock forgotten after the first play. Until the first play, a defended stream's level is measured from this start (`DodgeHandler.getClockStartInSeconds`) where the element has a time.
- It stands until a media type it waits for reports where its media ends, and on until a release's credit (PACE-13) moves that end; before any report it takes up a real playhead that is ahead of it.

**Running.** On the wall clock at the playback rate, stopping only on a pause and where the buffer ends. Rates of 0 (synthetic stalls, PLAY-3) and internal seeks do not affect it. A seek before playback, a torn-down source or a new extended manifest starts it again.

**A viewer's seek** (`PLAYBACK_SEEKING`) moves it to the target at once, running or paused as before, to wait for every media type it waits for to report media past the target: after a seek that clears the buffer, the response releasing the target's segment; after one that keeps the buffer, at once, since every defended stream reports its level at the seek (`DodgeStreamProcessorOverride.prepareInnerPeriodPlaybackSeeking`), where dash.js alone would report later in a member whose buffering has completed. Until the element plays again, `isUnderWay()` is false (PLAY-4, SW-7).

**Where the buffer ends.**

- `DodgeBufferControllerOverride.updateBufferLevel` reports each defended stream's end: the buffered end with jumpable holes bridged, plus the variance (PACE-6), pending release credit (PACE-13) and, in the trailing phase, the trailing credit, which the clock plays through (END-8).
- The clock waits at the lowest end of the media types the player plays (text only while enabled); a lower reported end never moves it back.
- A stream reports from its first request, and only while its period plays; a defended period the real playhead has not reached (END-13) counts its own media from its start.

A stream's handler learns it is defended only at its first request, so before then the override asks `DodgeHandler.isDefendedRepresentation` about the selected representation, so a next period's early level and ABR's buffer state (PLAY-3) use the clock too. Buffering completion (`BufferController._checkIfBufferingCompleted`) measures the time to the period's end from the clock, so every member counts its period buffered at its last append (SET-7).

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

`reset()` zeroes the mock buffer, leaves the trailing phase and delegates to the parent. Without both a playback controller and a DashHandler, `updateBufferLevel` skips the mock buffer and still calls the parent, so the level is dash.js's own. Leaving the trailing phase by a seek back into content removes the trailing credit and keeps the duration variance (END-9).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeBufferControllerOverride.js` | reset | resets internal state and delegates to parent.reset() |
| `dodge.DodgeBufferControllerOverride.js` | reset | resets mockBuffer to zero after accumulation |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | skips mock buffer logic when dashHandler is undefined, still calls parent |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | skips mock buffer logic when playbackController is undefined, still calls parent |
| `dodge.DodgeBufferControllerOverride.js` | updateBufferLevel | resets mockBuffer when a seek leaves the trailing phase |

### PACE-13 - The tick after a response, and the level it reads, do not depend on the appends that follow it

A defended stream's next request goes out one draw of the wait after the response before it, whatever its appends do. `DodgeHandler` records each stream and media type's last cycle response (`getResponseTimeInMs`), cleared at the next tick (`clearResponseTime`); until then every `startScheduleTimer` aims at that time plus one draw (PACE-1), drawn at the first restart, a longer requested delay winning. With no response pending a restart waits a whole draw; requests dash.js makes on its own record nothing. The timer is re-armed at every cycle response (`DodgeHandler._schedule`), never at the end of a defended stream's append (`StreamProcessor._onBytesAppended` asks `_isScheduledByResponses`).

- An init released at a response is recorded as the one the SourceBuffer is initialized for (`setLastInitializedRepresentation`) before the tick, so the tick does not replay the init cycles (SW-6).
- A response acts only on its own stream's controllers, by stream ID: scheduler, padding credit, init records, refetched segments (SW-7) and the video level its audio tick refreshes (PACE-9); a stream the controller no longer knows gets nothing. Extended manifests scope entries by period (SRC-9).
- A later period's first tick comes at the latest response of any stream (`getLatestResponseTimeInMs`) plus one draw plus `PERIOD_FIRST_TICK_MARGIN_IN_MS` (500 ms), since that period starts loading at the previous period's last append, whose end its size sets; the stream is recognized by its selected representation (`isDefendedRepresentation`). First-period streams are not delayed.

The level counts a release from its response: the buffer controller override credits each released segment its nominal duration until its append ends. The credit gives way by what the append adds to the buffered end (from the nominal start after a clearing seek; by its own media for a period ahead of the playhead, END-13), and the variance takes the rest of its place when the append ends (PACE-6), so the level does not move. A release that never goes in returns its credit; one without a declared segment duration gets none. So how long a member's appends take (its segment's bytes, the hole closer's rewrite, a quality override's three appends) moves neither its requests nor what ABR reads, and its first segment's append does not move the clock (PACE-11).

BOLA's request delay (`setTimeToLoadDelay`), which follows each member's BOLA state, is not applied to a defended stream (`StreamProcessor._getDelayLoadingTime`); BOLA's choice of quality stands.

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

### PACE-14 - A pruning behind the playhead does not hold a defended stream's request

StreamProcessor makes no request while the buffer is being pruned (`_onMediaFragmentNeeded`), and dash.js's background pruning behind the playhead (`bufferPruningInterval`, keeping `bufferToKeep`) runs at moments each member's own playhead sets, so waiting for it would delay one member's request by a poll. Through `_shouldWaitForPruning`, a defended stream waits only for a removal that reaches the playhead (a seek's or a buffer-replacing switch's clear): `BufferController.getIsPruningBehindPlayhead()` is true while every range being removed, under way or queued, ends at or before the playhead. An undefended stream waits for any removal.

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

ScheduleController sends nothing between a ManagedMediaSource's `endstreaming` and `startstreaming` (Safari 17 and later, WebKitGTK), which WebKit signals from each member's real ranges (stop at 30 s buffered ahead, resume below 10 s), so a member's holes would decide when it pauses. Through `_shouldWaitForStreaming`, a defended stream never waits for that signal, also before its first request (`isDefendedRepresentation`); an undefended stream waits as in dash.js. Not covered: media a ManagedMediaSource removes under memory pressure (`bufferedchange`), which dash.js does not see; an affected member would refetch where its set-mates do not.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController > while a ManagedMediaSource asks for no more data | a defended stream asks on |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController > while a ManagedMediaSource asks for no more data | a defended stream asks on before its first request |
| `dodge.DodgeScheduleControllerOverride.js` | merged into the real ScheduleController > while a ManagedMediaSource asks for no more data | an undefended stream waits, and asks once it asks for more |
| `dodge.AnonymitySet.js` | two members whose media differ in time | holes, under a ManagedMediaSource that asks for no more data once the next seconds are buffered |

---

## Keeping playback whole

### PLAY-1 - A defended stream crosses a gap in the time the skipped media takes to play, then seeks across it

A defended stream, static or dynamic, waits the media time to a gap's end (`_gapJumpWaitMs`, at the playback rate), playing through the hole, then seeks to the gap end or a millisecond past the playhead, whichever is later. The seek is needed because Chrome plays the sound through a hole in the video while its video decoder waits there for a seek; without one the picture stands still for the rest of the session.

- A hole crossed between two gap checks with no jump scheduled is sought across once at the next check (`_shouldSeekCrossedGap`), as a range start passed since the last seek; a hole a seek crossed needs nothing.
- An element seeking right before a hole (`DodgeHandler.isSeekingBeforeHole`: in a hole, or its media ends within `gaps.threshold` with more after) is checked too (`_shouldIgnoreSeekingState`; dash.js checks only before a period's end), since Chrome may never finish such a seek, and a seek lands before a hole in some members only. The hole is jumped as at a stall, after ten wall-clock ticks without movement (`THRESHOLD_TO_STALLS`), while `streaming.gaps.enableSeekFix` is on (the default).

PACE-11 keeps each seek's standstill (about 0.15 s) out of request timing; PLAY-2 avoids most such seeks. Undefended playback is unchanged.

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

A defended video segment that would start after the buffer's end by at most `smallGapLimit` has its first frame moved back to that end before it is appended (`buffer/HoleCloser.js`): decode time earlier, duration longer by the hole, other frames unchanged, so no gap seek (PLAY-1) is needed. Wire bytes and the level (PACE-7) do not change; audio is not rewritten.

- codem-isoboxer reads and writes the boxes, and only the usual DASH layout is rewritten: one moof, one traf with a tfdt, one trun with a data offset, no base data offset or saio, the first sample shown first, no 64-bit box size. Missing per-sample durations are added; a sidx is untouched. Anything else is left to PLAY-1.
- A segment starts at its decode time plus composition offset, less the init's edit-list media time, which Chrome and Firefox subtract (GPAC writes two frames' worth for B-frame video); it is placed on the SourceBuffer's timeline by its own representation's init (an alternate's for a quality override). An unseen init, or an edit list with an empty edit or several entries, leaves the segment to PLAY-1.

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

A defended stream fetches in plan order, so a playhead the sound carries past its video (as Chrome allows) would leave the next media behind it, to be pruned, and the picture would not return. The playhead therefore stalls with the stream's real media.

- `tryProcessExtendedManifest` turns `streaming.buffer.syntheticStallEvents` on, with a warning, for the defended source only, and off again at teardown or module reset where Dodge turned them on.
- Stalls are decided from what is buffered ahead of the real playhead, not from the level against the clock (PACE-11). The mock buffer counts only in the trailing phase (`_getMockBufferForStalls`), as far as its credit is still ahead of the clock (END-8); outside it, it holds only the variance, which no media backs.
- ABR does not follow the stall, which comes where each member's segment lengths put it. `BUFFER_LEVEL_STATE_CHANGED` carries the playhead's state (`playheadState`) beside dash.js's: the playback controller stalls on the first, and a defended stream's ABR state, with `BUFFER_EMPTY` and `BUFFER_LOADED`, follows the level against the clock (`_getLevelForBufferState`); the clock runs on through a stall's rate of 0. ABR's state reads the override's completion (`getIsBufferingCompleted()`, END-4, END-6), so a trailing member can run empty and switch as a longer one does; the playhead's reads dash.js's flag, so playback ends with the media. For an undefended stream the two states are one.

A defended playhead stalls with 1 s of real media left (`_getPlayheadStallThreshold`, or dash.js's `stallThreshold` if higher), since Chrome's decoder holds back a B-frame segment's last frames until the next segment arrives, the level is read only every 250 to 500 ms, and an underflow at an open-GOP segment's end can stop it until a seek. Before a gap wider than `smallGapLimit` with media after it (`_isBeforeWideGap`) the threshold is dash.js's, because dash.js jumps such a gap only from within `gaps.threshold` (`jumpLargeGaps`). dash.js stalls the playhead once the level is at most `stallThreshold` and jumps the gap only once the playhead is strictly within `gaps.threshold` of it, both 0.3 s by default; an application that sets `stallThreshold` above `gaps.threshold` stands at such a gap for good, as plain dash.js does.

While a defense is active (`DodgeHandler.isDodgeActive()`), `VideoModel` keeps the application's playback rate across synthetic stalls, since the clock plays at the element's rate: a stall starting while the previous one's end waits for the ready state continues it, and a stall's end keeps a rate set during it. With or without a defense, a stall end or rate still waiting for the ready state is dropped when the element is detached, and a newer rate replaces one still waiting.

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

A rung change can bring a segment that begins before the buffer's end; MSE removes the overlapped frames, and Chrome's video stream, reading ahead, resumes at the next keyframe, so the picture skips about a segment or stops. With prefetching that would hit most switches down, whose refetch (SW-3) stalls playback at the overlap (PLAY-3). So `DodgeBufferControllerOverride` moves a defended video segment later, to begin at the buffer's end, when:

- it comes from another representation than the segment before it, and playback is under way (the clock's `isUnderWay()`, PACE-11);
- its earliest shown frame (decode time plus composition offset, less the init's edit list) lies inside the buffered range, from a tick to `OVERLAP_SHIFT_MAX_IN_SECONDS` (0.25 s) before its end;
- the playhead is at most `OVERLAP_LEAD_IN_SECONDS` (2 s), or a higher stall threshold, short of it (during a stall Chrome's stream reads the whole buffer, which then holds up to the threshold).

`HoleCloser.shiftToBufferEnd` changes only the tfdt, so every frame moves alike (not for a 64-bit box size, or a 32-bit decode time the move would overflow). The picture then shows up to the overlap late until the next, unmoved segment trims it, well ahead of the playhead. Wider or farther overlaps are left as they came. Seeking in place instead could strand the playhead before the small hole the removal leaves.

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

While an extended manifest is in force, every built-in ABR rule outside `SUPPORTED_QUALITY_SWITCH_RULES` (`bolaRule`, `throughputRule`, `insufficientBufferRule`, `switchHistoryRule`) is off: `l2ARule` and `loLPRule` (live streams only, refused by SRC-8), `droppedFramesRule` (it follows each title's encoding) and `abandonRequestsRule` (it makes requests no cycle describes). `tryProcessExtendedManifest` turns them off at every source it accepts (`resetSettings()` raises no event); one turned on meanwhile (`SETTING_UPDATED_ABR_ACTIVE_RULES`) is turned off again, with a warning. At teardown or module reset each returns to the application's value, its latest choice included, so a plain MPD plays with dash.js's rules. Custom rules (`addABRCustomRule`) are not checked.

`streaming.fragmentRequestProgressTimeout` is held off the same way, with a warning where it was on: dash.js would resume an abandoned download at that request's own segment, which a padding cycle names differently in each member. A stuck download instead fails after `fragmentRequestTimeout` and is requested again from the plan (STALL-3). The application's value returns at teardown unless it has set another meanwhile.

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

ABR decides only at buffer directives, which every member of a set reaches with the same request. A data or padding response with an active directive (`true` or a non-empty array) enables the quality check whether or not it releases a segment, so a trailing member's directives (SET-5) and a refetch's (SW-8) do too; init responses and responses without one never do. The flag is handed to the schedule controller as its timer is re-armed (`bufferFlag` on partial and padding events); dash.js's own requests never reach `_schedule`. While a defense is active, `AbrController` makes no check at an element resize (`limitBitrateByPortal`) and chooses between BOLA and the throughput rule only at scheduled checks (`_isDecidedAtScheduledChecks`, SET-5), since levels reported at other moments are each member's own.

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

A change of home representation restarts the init sequence and resumes the data sequence where every member of a set resumes alike. `updateDefendedStreamInfo()` restarts the init cycles and drops `lastSegment`; each representation has its own cycle array, so counters do not carry over.

Two floors decide where data resumes:

- **Where the plan resumes** (`getReleasedFloor()`): the lowest segment whose buffer directive has not gone out at the cursor (a directive at the cursor may be in flight and counts as not gone out). It is read off buffer directives alone, so it is the same in every member at the same cursor.
- **What this member still needs** (`resumeFloor`): the lower of the segment last requested, which a switch may have split and which is then fetched again in full, and the lowest segment with a real cycle at or after the cursor (`getIncompleteFloor()`); lowered to any segment the outgoing representation had queued (SW-5), never below the first floor.

`getResumeCycleIndex()` resumes at the start of the group holding the earliest real cycle of the first floor's segment or a later one, or, with `prefetchBursts` (MAN-8), that many bursts before the burst that releases it. Every cycle from there is fetched; real cycles of segments below the second floor go out as padding (`full` cleared, nothing released), since a set-mate may have a real piece in their place. No switch resumes earlier than the last resume (`switchFloors`). A seek (`getSegmentRequestForTime()`) resumes the same way, both floors at the target's segment (SW-11). A progressive stream waits for the batch holding the segment (`pendingResume`); a representation with no cycle for it restarts from its first cycle, with a warning.

**Trailing padding.** Each trailing buffer directive releases a trailing index, counted from one past the last real segment (`getFirstTrailingIndex()`, `getTrailingReleaseIndex()`), which the floors, `getResumeCycleIndex()` and `getReleaseCycleIndex()` treat as a segment, so a trailing member resumes for the same burst as a longer member at the same cursor. While the floor is a trailing index, every real cycle goes out as padding, the stream stays trailing through the refetch (END-1), and directives below the floor credit nothing again (END-7). Past the last directive a switch resumes by burst count (`getBurstOrdinal()`, `getBurstStart()`, less the declared bursts).

**Around a clearing seek.** ABR can switch between the element's seek and dash.js's handling of it, in an order that can differ between members. A seek that clears the buffer sets the last resume's floors aside (`restartInitCycles`), as does a switch first seen while its resume is pending, so the seek resumes at its target in either order. Past the plan while cycles remain, the plan goes on from where it was with those floors restored (SW-11). A seek that keeps the buffer changes nothing.

Both of dash.js's switch paths (`updateDefendedStreamInfo()`, and `getSegmentRequestForTime()` under `streaming.buffer.fastSwitchEnabled`) resume from the floors, so the path changes what a member appends, not what it sends. `getRemainingInitCycles(representation)` answers for the representation named, since `ScheduleController` asks before the switch is applied and the outgoing count (0) would send the new media before its init.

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

ABR's decision points, the level it reads, and the resume after its switch are the same in every member of a set, whichever requests are real:

- A data cycle whose directive releases a segment enables the quality check whether its bytes are real or padding, and whichever segment they belong to (SW-2).
- ABR reads the nominal level: `onBufferCycleLoaded` reports it with the duration variance removed (PACE-6) before anything reads the raw value.
- Each request carries its cycle position, and the last answered data request is recorded per representation (`getLastCompletedCycle`), so a switch with the cursor on an answered directive resumes at the next window. After a switch, a request for a buffered segment resumes at the first window not buffered; after a seek, a released segment is fetched again from its window's start.
- InsufficientBufferRule's warm-up (`segmentIgnoreCount`) counts each reported data buffer directive once, as BOLA sees them (SW-10), trailing ones included, so trailing and longer members vote alike. A stream with none reported counts its releases while a defense is active and its appends otherwise (`_onMediaFragmentLoaded`, `_onBytesAppended`). Segments queued before a clearing seek are dropped (SW-13).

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

At a change of home representation, segments the outgoing representation holds whole but has not released are dropped and fetched for real by the new plan, since which segments are queued is a member's own. `updateDefendedStreamInfo()` lowers the second floor (SW-3) to the lowest queued segment (`DodgeHandler.getLowestQueuedIndex()`) and announces `REPRESENTATION_SWITCHED` for its stream and media type, naming the representation left; `DodgeHandler._onRepresentationSwitched()` drops the queued init and media chunks and any upgrade pieces (SW-7).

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

When the player asks for an init segment again and a defended representation has no init cycles left, `_getInitRequestsLeft` calls `restartInitCycles()`, which rewinds the init counter alone and reports the full count, so the sequence is served again from its first cycle; an unfinished sequence is not rewound. A covered self-initialized stream reports 0, and the vanilla `DashHandler` stub -1.

- **A seek to where nothing is buffered** can abort an init mid-sequence, so `prepareInnerPeriodPlaybackSeeking` restarts the init cycles first and every member sends the whole sequence. A seek within the buffer leaves it alone.
- **At the end of the stream the replay is declined**, since dash.js's end-of-stream seek asks for the init again only in a member whose video ends short of the declared end. Once the stream is past its native end or every cycle has been requested, and the playhead is within a segment of the end, `restartInitCycles()` reports 0.
- Once `isDefendedPlanFinished()`, dash.js's seek fix (`StreamProcessor._isSeekFixAllowed`) is skipped: the stream is finished, not in a gap, and the fix would loop with the gap controller.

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

A segment fetched again as padding after a resume with `prefetchBursts` (SW-3) replaces the buffered copy when it is better (the top representation's first segment after ABR's startup switch, say), without changing any request or its timing. Such cycles are marked (`request.demoted`, `request.demotedFull`); once their pieces cover the segment from its first byte, `DodgeHandler` hands it to `appendUpgrade`. Only a copy from a representation of higher bandwidth goes in, never one from an alternate representation (`quality`), straight into the SourceBuffer behind the queued releases: no append event fires and the responses stay padding.

- **The decoder.** During playback a copy goes in only while the playhead is at least `UPGRADE_LEAD_IN_SECONDS` (0.5 s) short of its segment, since Chrome decodes ahead and replacing frames it has read stands the picture; before playback starts or resumes after a viewer's seek, anywhere short of its end.
- **The next segment.** A copy that would overrun the next segment's first frame (a next segment from another representation, or one the hole closer moved back, PLAY-2) is held until that segment's own better copy is in, so a refetch lands last segment first. A held copy the playhead nears is dropped; a reset forgets them all.
- **The level.** Which copies go in follows each member's holes, so what a copy adds to the buffer's end at the playhead is taken out of the mock buffer. While it is appended, MSE removes the old frames before the new ones are in; the real buffered length (`_getRealBufferLengthInSeconds`) and the end told to the playhead clock bridge that hole, to the end of what is buffered from the segment's end on or to where the buffer ended when the append began. A buffer that ends short of the segment is left as it is.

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

A stream that declares `prefetchBursts` switches up only once its buffer covers the switch's refetch, during which nothing new reaches the buffer; unguarded, such refetches stall playback under a varying rate.

`getSwitchDryTimeInSeconds` (`plan/CyclePlan.js`) prices the switch from the plan: the new representation's init cycles and its data cycles from the resume point (`getResumeCycleIndex` for `getReleasedFloor`'s segment) to the directive releasing that segment (`getReleaseCycleIndex`), each costing the mean wait (`scheduleWaitBase` plus half of `scheduleWaitRandom`) and ABR's latency, plus their bytes at ABR's safe throughput. `DodgeHandler.shouldHoldSwitch` holds a switch up while ABR's buffer level is below that plus one segment; `DodgeHandler.applySwitchGuard`, called from `AbrController.checkPlaybackQuality`, then takes the highest representation up to ABR's choice whose switch the buffer covers, or stays. Never held: a switch down; a switch before playback while a start level (`streaming.buffer.initialBufferLevel`) holds playback through the refetch; a stream without `prefetchBursts`; an unknown price (no throughput, a range without an end, or a real cycle without a range, although a ranged padding cycle of that size in a set-mate's plan is priced).

Past the last buffer directive every switch of a defended stream is held, up or down, since the new init, not fetched again once the plan is done (SW-6), would never come and the stream would not end.

A switch during a refetch is priced from the floor that refetch resumes for (`DashHandler.getSwitchFloor()` of the stream ABR asks about), not from the cursor. `src/dash/DashHandler.js` carries a stub for this and every other method the override answers, since FactoryMaker merges only methods DashHandler has; a test checks each.

A trailing member is priced, held and resumed as a longer member at the same cursor (SW-3, END-1, END-7). Every input is the same in every member: the level ABR reads (PACE-11), the throughput, the plan and the cursor's directives (header accounting moves the price by microseconds).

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

### SW-9 - A switch that replaces the buffer resumes at the playhead

A switch that replaces the buffer (an audio track switch under `trackSwitchMode` `alwaysReplace`, the default, or a quality switch forced to replace) resumes the new plan at the playhead clock; resumed where the outgoing plan had reached, it would leave the stretch from the playhead unfetched. At `BUFFER_REPLACEMENT_STARTED` for its stream and media type, the DashHandler override forgets the last resume's floors and any failed request (STALL-3); the next request for the playhead (`getSegmentRequestForTime`) resumes there, init cycles first.

- **The time** is the playhead clock's (PACE-11), at the MPD's declared segment duration, not the real playhead's, which each member's holes and stalls set. A trailing member resumes for the trailing index its clock is at and credits none below it again.
- **A viewer's seek before that resume** takes it over (SW-11); for a target past the plan while cycles remain, the plan goes on from the resume a buffer-keeping switch would have had (SW-3), kept aside for this. A second switch before the resume also resumes at the clock, keeping aside a resume for its own plan. Once the clock's resume has been tried, no seek takes it over and the kept resume is dropped.
- dash.js keeps the buffer at a track switch near the stream's end (`StreamProcessor.prepareTrackSwitch`), where a shorter member stands while a longer one plays; the StreamProcessor override has a defended stream replace as the mode asks.
- Queues are dropped (SW-5), and the buffer override treats the replacement as a seek to where nothing is buffered (PACE-6, END-9): the banked variance goes, a release still being appended adds nothing, and the trailing phase ends.
- The resumed media can start more than a segment ahead of a member's real playhead, beyond where `_adjustSeekTarget` moves the element, so the override gives the clock as the seek target where it is ahead (`setSeekTarget`). Until the element is in media appended since the switch, the end told to the clock and the level are counted from the resumed media (from its nominal start until any is in), so the clock stands until then in every member.
- Fragmented text turned back on resumes at the clock likewise and drops what text had queued.
- dash.js turns gap jumping off at `BUFFER_REPLACEMENT_STARTED` until a `TRACK_CHANGE_RENDERED`, which a quality switch never brings; while a defense is active, `QUALITY_CHANGE_RENDERED` turns it back on too.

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

BOLA's per-stream state (its representation, and a placeholder buffer decayed per segment and grown per refetched one) is fed from buffer directives, the same in every member, not from `MEDIA_FRAGMENT_LOADED`, which names the representation the bytes came from and stops at a trailing member's last segment. `DodgeBolaRuleOverride` registers with `DodgeHandler` (`addBufferDirectiveListener`), which tells it of every data buffer directive (SW-2) before firing what the directive releases:

- **Position:** the last segment index released, or a trailing directive's trailing index, times the segment duration. A directive that releases nothing (a refetch), or a trailing one whose index the buffer controller has already credited in this trailing phase (`isTrailingIndexCredited`), repeats the last position told.
- **Representation:** the one the stream plays (`homeRepresentation`).
- Nothing is told for a directive that releases nothing before the first release, or after a viewer's seek (`PLAYBACK_SEEKING`, where BOLA resets) until the next release.

dash.js's own `MEDIA_FRAGMENT_LOADED` then no longer reaches BOLA for that stream; other streams are seen as in dash.js. Before BOLA caps its placeholder at a segment's arrival (`_checkNewSegment`), the override records the level again (`_getLevelAtNewSegment`, `DodgeHandler.refreshBufferLevel`), since each member otherwise records it at moments of its own.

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

`hasBufferAtTime` decides from the plan's nominal times, the same in every member, whether a viewer's seek keeps a defended stream's buffer; otherwise the buffer is cleared and the stream fetches from the target, init first (SW-6). Buffered ranges differ between members by tens of milliseconds, so a target between two members' ends would be kept by one and cleared by the other. A period other than the last that has sent its plan clears at every seek (END-13).

**The end of the media.** A target from the start of the last buffered range on (gap-jumped holes bridged, PACE-7) is buffered before that range's nominal end: its real end plus released, unappended media (PACE-13), the mock buffer's duration variance (PACE-6) and any trailing credit, which is the end the playhead clock is told (PLAY-1). Behind the last range dash.js decides, holes bridged, unless the target lies beyond what dash.js keeps (SW-12).

**The start of the media.** After a clearing seek each member's media starts where its encoding puts it (later at a hole, or where MSE drops an open-GOP segment's leading frames), and dash.js does not jump to the only range ahead of the playhead. So a target before all buffered media is buffered only within that media's segment's nominal span; one in that media only from the segment's nominal start on; and one in a hole from `smallGapLimit` before the next media's segment's nominal start where `jumpLargeGaps` is on (otherwise dash.js decides).

**A kept target with no media.** The browser does not complete such a seek, so `playFromKeptTarget()` puts the element at the next media by an internal seek (audio and video), leaving the playhead clock at the target; media not yet in is reached by dash.js once it is (`setSeekTarget`). A buffer-keeping seek first drops any earlier seek target, which dash.js would apply only in a member with a hole between the targets.

**The end of the plan.**

- A target at or past the end of a plan sent in full (`isPastFinishedPlan`), such as the seek bar's end (END-14), is buffered in every member, which keeps media to end with; Firefox ends no element with an empty SourceBuffer (END-12).
- A clearing seek resumes for the segment before the target's where the target lies at that segment's nominal start or up to 0.5 s after it (`getSeekResumeIndex`), so a shorter member's seek to the end of its content fetches its last segment rather than padding that appends nothing. Deeper into its padding (a period declared at the set's length) it resumes in the padding.
- Such a seek after a buffer-replacing switch, before that switch's resume, takes the resume over (SW-9).
- Further past the plan's end while cycles remain (media running past its nominal end, END-14), the plan goes on from where it was, and the request the seek aborted is requested again first (STALL-3).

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

A viewer's seek to more than `bufferToKeep` plus a segment behind the furthest point a viewer's seek has moved the playhead clock from is taken for unbuffered in every member. dash.js prunes behind the playhead to `bufferToKeep` (20 s by default) only until buffering completes, so a shorter member keeps media a longer one has pruned.

DodgeHandler records where the clock stood at each viewer's seek (`getViewerSeekFrom()`), and each defended stream keeps the highest such point since its buffer was last cleared whole (a second "back 15 s" starts where the first put the clock). Within `bufferToKeep` and a segment of it no member has pruned (a removal of video runs on to the next random access point), since every real playhead trails the clock (PACE-11) or leads it by tens of milliseconds at most. Further back `hasBufferAtTime` answers no; within it, SW-11 applies. A defended stream clears its whole buffer at every seek it takes for unbuffered (dash.js would keep media around the target), so every member fetches from the seek's resume and holds the same media. Media a browser evicts on its own within the horizon (WebKit under memory pressure, REL-11) is not covered.

From such a seek until the first release after it is appended, or a trailing member's first trailing credit, the clock is told no end past where it stands, since until the clear goes through the element may play media the member's own pruning left at the target.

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

At a viewer's seek that clears a defended stream's buffer, what the media type had queued (whole segments waiting for their directive, and pieces) is dropped (`DodgeHandler.dropQueued`), and the plan fetches what it needs again from the seek's resume. Kept, it would go into the cleared buffer only in a member that had it waiting, and count in InsufficientBufferRule's warm-up (SW-4). It is dropped:

- by the DashHandler override in `restartInitCycles` for such a seek, unless the seek's resume lies past the plan while cycles remain and the plan goes on (SW-11);
- by the stream processor override at a seek into another period;
- by DodgeHandler for every media type of a period's stream that is deactivated (one loading ahead, one playback has left, or the active one at a track switch that resets the SourceBuffers or at a decode error's recovery), which starts afresh if it comes back.

A switch first seen while such a seek's resume is pending is announced as coming after the clear, and its outgoing queue is dropped (SW-5).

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

`QUALITY_CHANGE_RENDERED` names the representation played: dash.js's check (`ScheduleController._completeQualityChange`) passes over requests marked `padding`, which are discarded and often name another representation. The event follows each member's own real playhead, so a page must not send traffic on it.

| File | Suite | Test |
|---|---|---|
| `streaming.controllers.ScheduleController.js` | QUALITY_CHANGE_RENDERED | names the representation of the request the playhead plays, not a padding request's |
| `streaming.controllers.ScheduleController.js` | QUALITY_CHANGE_RENDERED | names nothing where the first request is missing, as dash.js does |
| `streaming.controllers.ScheduleController.js` | QUALITY_CHANGE_RENDERED | names the first request covering the playhead without Dodge |

---

## The end of the plan

### END-1 - `getIsTrailing()` correctly reflects the trailing phase

`getIsTrailing()` is true from the request of the last content cycle (one cycle before `request.trail`) until the last cycle has been requested, except in progressive streams (PROG-5). A switch does not end the phase: while the floor of the last resume is a trailing index, `getIsTrailing()` and each request's `trail` stay true even where the refetch reaches content cycles (SW-3), keeping the trailing credit (END-9). `PlaybackController.getTimeSinceStreamEnd()` counts from the element's end, stalls left out; only END-10 reads it.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsTrailing() returns false before any cycles are consumed |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | getIsTrailing() returns true when lastCycleIndex == maxNoPad and trailing cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a switch in trailing padding whose refetch reaches back into content stays in the trailing phase |
| `streaming.controllers.PlaybackControllers.js` | Initialized > the time since the stream ended | is 0 before the stream has ended, and counts from the element's ended |
| `streaming.controllers.PlaybackControllers.js` | Initialized > the time since the stream ended | leaves out a stall that begins and ends after the end |

### END-2 - Segment downloading is not marked complete during trailing

`isLastSegmentRequested()` returns `false` while padding cycles remain, so dash.js does not declare the stream finished early. After a switch in the trailing padding, which requests no real cycle again, it still returns `true` at the end of the plan, every segment having been requested before the switch.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | isLastSegmentRequested() returns false when cycles remain |
| `dodge.DodgeDashHandlerOverride.js` | Defended behavior with extended manifest | isLastSegmentRequested() returns true when lastCycleIndex reaches the last cycle |
| `dodge.DodgeDashHandlerOverride.js` | ABR home representation switch | a member that switches in its trailing padding reports its last segment requested at the end of the plan |

### END-3 - In the trailing phase the schedule timer stops where dash.js stops it, as a longer member's does

`_shouldClearScheduleTimer()` returns dash.js's verdict in the trailing phase too, so a shorter member's padding stops scheduling exactly where a longer member's content does (while paused under `streaming.scheduling.scheduleWhilePaused: false`, or for a text track turned off; under default settings never for video or audio). A stream stalled by a download failure stops scheduling, padding included (STALL-5).

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns true (clear timer), during trailing: returns true, as for a longer member |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns true (clear timer), not trailing: returns true (clears normally) |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns false (keep timer), not trailing: returns false |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | parent returns false (keep timer), during trailing: still returns false |
| `dodge.DodgeScheduleControllerOverride.js` | _shouldClearScheduleTimer | dashHandler absent: falls back to parent result without crashing |

### END-4 - Buffering completion is deferred until the trailing cycles are done

`getIsBufferingCompleted()` answers `false` from the start of the trailing phase until END-5 releases it, since dash.js marks the period buffered at the last content append and `ScheduleController.startScheduleTimer()` arms no timer on a completed buffer. `Stream` reads the same getter, so `mediaSource.endOfStream()` waits too. The deferral outlasts `getIsTrailing()` and survives a seek out of the phase and a switch within it. `reset()` clears it, as does a switch outside the phase once the new representation's home init segment arrives, since that plan may not trail.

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

The last trailing padding response, arriving after the handler has left the trailing phase, writes the parent's completion back so that `BUFFERING_COMPLETED` fires again, since dash.js fires it only when its private flag changes. It does so once per phase, again for a phase reached after a seek, and never for a defense that did not trail.

Where the parent has not yet found the period buffered, the release has it look (`BufferController.segmentRequestingCompleted`) once the appends under way have ended, unless the stream was reset, so a trailing member finishes buffering, and starts loading a next period (END-13), when a longer member's last append would. The stream's end then waits for the end of the plan (END-12).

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

`getIsBufferingCompleted()` also answers `false` while the DashHandler has an unrequested cycle (`hasUnrequestedCycles()`; false for undefended and progressive streams, PROG-4), since dash.js can judge the period buffered early, for instance where the mock buffer runs ahead of its content (PACE-7). The first content or non-trailing padding response after the last request releases the hold as END-5 does. The hold does not open the trailing phase; where the plan ends in trailing padding, END-4's deferral takes over. `reset()` clears it.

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

A trailing buffer directive adds one `segmentDuration` to the mock buffer for its trailing index (`request.trailingIndex`, carried on `PADDING_LOADED`, -1 for other responses; SW-3), once per index in the phase and only where it releases no real segment: DodgeHandler sets the event's `buffer` to `request.buffer === true && !hasDataRelease`. Padding with `trail = false` never credits. Directives that a switch in the trailing padding requests again, like a longer member's refetch of buffered segments, credit nothing, nor do the content cycles the refetch reaches, whichever request is answered first. A directive that releases a real segment past the last real cycle is not trailing. The level is reported at once (`updateBufferLevel()`), as the audio scheduler's target reads the video level last reported (SET-4).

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

In the trailing phase, the playhead clock plays through the trailing credit as a longer member's playhead plays its remaining content, so the padding goes out on that content's schedule. `updateBufferLevel()` reports the buffered end plus the mock buffer to the clock, as outside the phase (PACE-11): the clock stands while the viewer pauses, follows the playback rate, waits at the target of a seek of the viewer's for media, and stops where the credit or another media type's media runs out, while the real playhead waits at the end of the real media.

- The mock buffer only grows in the phase and keeps its credit to the plan's end, also after the last trailing cycle is requested, since audio's target is the video level last reported plus a second (SET-4). Only leaving the phase clears it (END-9).
- Where the rate falls while a shorter member's audio trails and its last video segment is still downloading, the clock stops at the end of the video and takes nothing from the audio's credit.
- A seek of the viewer's back within the buffer plays the real media again and then the credit, unchanged; forward, the clock plays the credit from the target.
- A media type the real playhead has passed (Chrome plays on with the sound after the video runs out) reports the end of its last range before the playhead (`getRangeEndBefore`) plus the credit.
- The duration variance (PACE-6) is carried through the phase and not floored at zero (it is negative where the media runs longer than the MPD says).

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

Leaving the trailing phase takes the trailing credit out of `mockBuffer` and clears the credited trailing indices, which the plan's padding then credits anew. The content's duration variance (PACE-6) stays, as a set-mate that never trailed counts it too.

- The phase is left when a cycle that is not trailing padding arrives after a seek out of it (the handler not trailing, `hasUnrequestedCycles()` true), not after the last trailing request (END-8).
- A seek to where nothing is buffered (`prepareForPlaybackSeek`) leaves it at once: at the end of the content the credit is the whole level, and would keep the level within a segment of the target, where the scheduler requests nothing. The cleared media's variance counts for nothing until the first release.
- Nothing is reset by the last content segment's append ending in the phase (its variance is added), by the content cycles a switch in the trailing padding refetches (END-1), or by padding that releases no trailing index or, while the handler trails, carries no `trail`.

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

In defended playback the gap controller never seeks to the stream's end and never applies its stall fix; holes ahead are still jumped.

1. **`DodgeGapControllerOverride._shouldJumpGap({ isToNextRange })`** refuses every jump but one to the next buffered range while `DodgeHandler.isDodgeActive()` or `holdsPlaybackEnd()` holds, since `PlaybackController` announces the jump to the end as a seek of the viewer's, which would move the clock and clear the buffer in that member alone. `holdsPlaybackEnd()` covers the trailing phase as `isDodgeTrailing()` reads it (a handler trailing, or a buffer controller's `isTrailingPhaseOpen()` until the final padding response; after a seek back, until every audio and video stream processor has completed buffering again) and the wait for the end of the plan (END-12). Holes in content still to play are jumped, as a shorter member trails with up to a buffer target of content left (PLAY-1).
2. **`DodgeDashHandlerOverride.getSegmentRequestForTime`**, as a fallback, answers a request within one segment duration of the stream's end with `getNextSegmentRequest()` (the next trailing cycle, or null) once a data cycle has been requested and `getTimeSinceStreamEnd() > 0`, or once every cycle has; after a seek of the viewer's that cleared the buffer, only for a target at or past the plan's end (SW-11, END-13).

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

`StreamController._isPlaybackEndReached()` answers no while `DodgeHandler.holdsPlaybackEnd()` holds: the whole trailing phase, final response included (END-10), and the wait for the end of the plan (END-12). Otherwise dash.js's 200 ms check would fire `PLAYBACK_ENDED` wherever a browser lets the playhead pass the period's end (Firefox does, by a few milliseconds), and a shorter member would stop with padding left, showing its length.

| File | Suite | Test |
|---|---|---|
| `streaming.controllers.StreamController.js` | Well initialized > Dodge: the end of playback while a defended stream trails | the end is reached once the playhead is at the period end |
| `streaming.controllers.StreamController.js` | Well initialized > Dodge: the end of playback while a defended stream trails | not while a defended stream is in its trailing phase, or its end waits for the end of the plan |
| `streaming.controllers.StreamController.js` | Well initialized > start time > static streams | fires PLAYBACK_ENDED from its end check only once the end is reached |

### END-12 - A defended stream ends where the plan does

A defended stream ends where the playhead clock reaches the end of the plan, at the same moment in every member. Otherwise a shorter member's early completion (END-5), or a longer member's media ending short of the plan, would show a page acting on the end where the member's content ends.

**Holding the end.** The end of the plan is where the stream's media and mock buffer end, variance and trailing credit included (PACE-6, END-8), or where the clock stops for want of another media type's media (PACE-11).

- `DodgeBufferControllerOverride.holdsStreamEnd()` says whether the end waits; `DodgeStreamProcessorOverride.isBufferingCompleted()`, which Stream asks, reports completion only once it does not. The buffer controller's own completion, which ABR and the stall check read (PLAY-3), is not held.
- The buffer controller looks at the clock at least every 250 ms and fires `BUFFERING_COMPLETED` again once it is there. A clock arriving between two looks stays held until the next, so StreamController's own check cannot end playback first.
- The end also waits while the end of the plan is unknown (before playback starts, while an earlier period plays), through a pause, and again after a seek to where nothing is buffered. Only a defended stream's end in the last period waits (the others: END-13).

**Putting the element at the end.** Each member's real playhead lags the clock by its own startup, seeks across holes, and stalls. So at `STREAM_BUFFERING_COMPLETED`, before StreamController ends the media source in the same task, DodgeHandler has the buffer controllers call `playToTheEnd()`. With the clock at the end and no SourceBuffer updating, it moves the element by an internal seek (the clock stays, no buffer is cleared) to 1 ms past the largest end of what the SourceBuffers hold, or to the duration where the media source has already ended, from wherever it stands, back too where a seek of the viewer's left it further past. The element fires `ended` at once, and `PLAYBACK_ENDED` follows once, at the same moment in every member.

- The target is past every media type's media because Firefox, at the exact end of audio that outlasts the video, plays it out first; the duration is held past the media until then (END-14).
- The seek comes before the media source ends because WebKitGTK's GStreamer backend takes a seek after the end for a new start and does not end.
- DodgeHandler handles a seek of the viewer's before dash.js's own handlers, so one that moves the clock off the end leaves the element where the viewer put it.
- `DodgeHandler.markPlaybackAtPlanEnd()` then keeps `holdsPlaybackEnd()` true until `ended`, for 1 s at most, so StreamController's check does not seek the element as a viewer would. Until a seek of the viewer's or the source's teardown, it also stops the gap controller jumping any gap (`isPlaybackAtPlanEnd()`), which would end the element twice.

**An empty SourceBuffer.** StreamController ends no media source with an empty SourceBuffer (`MediaSourceController.signalEndOfStream`), as after a seek of the viewer's past the member's own content resumed in its trailing padding. `playToTheEnd()` then moves the element (1 ms past the other SourceBuffers' media; with none, to the duration, or 1 ms short of it where the element stands there already) and only then ends the media source itself: an end that brought the duration below the element would move it in a way dash.js takes for a seek of the viewer's. As Firefox ends no element with an empty SourceBuffer, seeks resume or keep the buffer so that each SourceBuffer holds media at the end of the plan where the member has any (SW-11). Not covered: after a seek into the last period from an earlier one, a shorter member sought to the end of its seek bar holds nothing, and Firefox does not end its element.

`holdsPlaybackEnd()` is true while the end waits, where `isDodgeTrailing()` (COV-8) may not be; it asks the buffer controllers, not the stream's finished buffering, which dash.js leaves set through a seek back after the end.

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

In a source of several periods, a defended period other than the last ends where the playhead clock reaches its end (start plus duration, or the end of its media where the clock stops there), at the same moment in every member, not where dash.js's 200 ms check finds each member's own playhead.

- Once the period has finished buffering (the stream's flag, which dash.js keeps through a seek within the period, and each audio and video stream processor's) and playback has started, `DodgeHandler.holdsPlaybackEnd()` holds the period's end against StreamController and the gap controller (END-10). The clock is looked at at least every 250 ms; once it is there, DodgeHandler fires `PLAYBACK_ENDED` with `isLast: false`, once per period until a seek of the viewer's, and never during a stream switch.
- The last period (END-12) and periods that are undefended, have not finished buffering or are not yet playing are dash.js's.

**Shorter earlier periods.** Members share every period's length but the last's, or a member's next period and its requests would start early. A member whose earlier period is shorter is declared at the set's length (in the MPD the extended manifest carries) and sends trailing padding to its end (END-1 to END-9). So that nothing else follows its own length:

- Only the period that plays tells the clock where its media ends; a period the real playhead has not reached counts its own media from its start, and none before its first release, since what is there is the earlier period's (PACE-11).
- At `PERIOD_SWITCH_COMPLETED` each defended stream of the new period reports its level, and one (defended by its handler or by its selected representation, `DodgeHandler.isDefendedRepresentation`) puts an element still short of the period at its start, or at its first media within `smallGapLimit` after it, by an internal seek (`playFromPeriodStart()`): at once where the element is within 50 ms of the end of its media or has not moved since the last look, otherwise once that media has played.
- `DodgeHandler.holdsGapJump()`, given the jump's ends by `_shouldJumpGap({ isToNextRange, toInSeconds, fromInSeconds })`, holds a jump to or past a defended period's end while that end waits, and one from before the active period (a defended one after the first) into it.
- An end at or past the period's end is told to the clock as the end of the media from there on: the next period's where loaded ahead, otherwise the period's end, so no member's own media takes the clock past it.

**Seeks.**

- In a period other than the last that has sent its plan in full, every seek is taken for unbuffered (`hasBufferAtTime`, `isDefendedPlanFinished`): every member clears its buffer whole (SW-12), fetches from where the seek resumes, init first (`restartInitCycles`), and loads the next period as its plan does, where dash.js would reload it by each member's holes. Where the declared duration runs past the last nominal segment, a target up to 0.5 s past the plan's end has every member send its init cycles and last segment again, and one further on nothing.
- After a seek that clears the buffer, a target counts as dash.js's own seek to the end of the stream, which fetches nothing once the plan is out, only past the plan's nominal end (trailing indices included) and beyond where a seek resumes for the last segment (SW-11); in a plan generated during playback, only once it is finalized.
- A target in a shorter member's trailing padding, where its own SegmentTimeline has no segment, resumes for the trailing index there (SW-9), also in a period started at a seek from another; no trailing index below it is credited again.
- Until the first release after a seek that clears the buffer, the level leaves out the cleared media's variance (not trailing credit brought since) and counts the plan's media from the nominal start of the segment or trailing index resumed for (`getSeekResumeIndex`: the segment before the target's where the target lies within 0.5 s after a nominal start). With no media at the element, the level's real length (`_getRealLengthForLevelInSeconds`, a `BufferController` hook whose default is the real length) runs from the end of the media before it, whatever `getRangeAt` says, else from that nominal start, and may be negative; the stall level still counts real media (PLAY-3).
- A second seek within what a shorter member's credit covers is buffered, as in a longer member; one before the nominal start is not, even within `smallGapLimit` (SW-11).
- A stream that has requested no data cycle yet (after a seek into another period) has no plan to continue, so its request for the target is never taken for the seek to the end of the stream, even where PlaybackController counts playback as ended.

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

### END-14 - The element does not end before the end of the plan where its media reaches the media source's duration

A defended source's open media source keeps its duration 0.25 s past the declared duration (`manifestInfo.duration`) until the end of the plan. WebKit ends an element where its playhead reaches the media source's duration, open or not (`HTMLMediaElement`), whereas Chrome and Firefox wait for the end of the stream, so at the MPD's duration a shorter member's element would end, with `PLAYBACK_ENDED`, while its trailing padding still goes out.

- Any distance works, since WebKit plays media ending exactly at the duration on to it (`MediaSourcePrivate::hasFutureTime`); 0.25 s keeps clear of frame-time rounding.
- The duration is set at every level update (`updateBufferLevel`), so first while every member starts up, not at an append that ends a member's own media (a `durationchange` a page could see). A SourceBuffer updating defers it to the next update, and it is not set again where it already stands.
- Media past the declared duration moves it to 0.25 s past the largest buffered end only where less than 1 ms of the held 0.25 s would remain, as a last audio frame often ends a few milliseconds past.
- At the end of the plan `endOfStream()` brings it back to the media (END-12); an append that reopens an ended media source puts it past the media again.

Nothing changes for an undefended stream or on the wire. A seek of the viewer's can land up to 0.25 s past the end of the media: a member whose trailing credit covers it keeps its buffer, and the set's longest member clears it and finds nothing to fetch (SW-11). The set tests play an element that ends at the duration (`endsAtDuration`), as WebKit's does.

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

---

## Plans generated during playback

### PROG-1 - Progressive flag validation and self-contained seed requirement

A stream may carry an optional `progressive` boolean (the strings `'true'` and `'false'` are coerced; other values are rejected); a progressive stream's data is extended during playback (PROG-2). Its initial data may leave a non-padding index for a later batch to flush; such indices are kept in `pendingIndices`. A complete manifest must flush every index it introduces (MAN-6).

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

`appendDataCycles(label, period, cycles)` appends a batch to a progressive stream atomically; a refused batch changes nothing. The batch must be non-empty, valid (checked on a clone) and self-contained: `full` is computed over the batch alone, and a selective buffer array names only the batch's indices, so a segment's last cycle comes in the batch that releases it. Ranges must tile each segment, `prefetchBursts` must hold over the extended stream, and a real cycle at another representation needs that representation's init among the stream's init cycles (MAN-12). Unflushed indices join `pendingIndices`; the consumed prefix is never touched, `maxNoPad` is recomputed, and the override reads new cycles on its next request.

`finalizeStream(label, period, paddingCycles)` requires no pending index and padding-only cycles; it appends them (outside `maxNoPad`) and clears `progressive`. Both calls fail on a missing or non-progressive stream, so nothing follows a finalize.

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

`DodgeHandler.appendDataCycles` and `DodgeHandler.finalizeStream` return the registry's result unchanged. Pages call them through `MediaPlayer.appendDodgeDataCycles` and `MediaPlayer.finalizeDodgeStream`, which throw before playback is initialized and return `false` without the Dodge module.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | appendDataCycles appends a self-contained batch and returns true |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | appendDataCycles returns false for an unknown label |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | appendDataCycles returns false for a non-progressive stream |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | finalizeStream clears the progressive flag and returns true |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | finalizeStream appends trailing padding cycles |
| `dodge.DodgeHandler.js` | progressive append and finalize delegation | appendDataCycles returns false after finalizeStream |

### PROG-4 - The override stalls, and does not finish, while a manifest is progressive

While a stream is progressive, running off the end of the cycles generated so far, or having none, stalls instead of finishing: `getNextSegmentRequest` returns `null` without setting `mediaHasFinished` or advancing `lastCycleIndex`, `isLastSegmentRequested` returns `false`, and the scheduler retries after the next append. After `finalizeStream` the override serves any trailing padding, then finishes. A page finalizes no later than with the batch carrying the content's last cycles: once all content is buffered, dash.js completes the stream and later padding never goes out.

| File | Suite | Test |
|---|---|---|
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | getNextSegmentRequest stalls (returns null, no parent call) when running off the end while progressive |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | isLastSegmentRequested returns false while progressive, even at the last generated cycle |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | getNextSegmentRequest with empty progressive data stalls instead of finishing |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | appended cycles become available to getNextSegmentRequest via the stream reference |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | after finalizeStream, getNextSegmentRequest finishes when running off the end |
| `dodge.DodgeDashHandlerOverride.js` | Progressive manifests | after finalizeStream with trailing padding, the padding cycles are downloaded then the stream finishes |

### PROG-5 - A progressive stream is never in the trailing phase

While a stream is progressive, `request.trail` and `getIsTrailing()` are false and it has no trailing index, because `maxNoPad` and `data` describe only the cycles generated so far. Finalizing decides where the content ends, so padding at the end of the generated data is trailing only if fetched after `finalizeStream`.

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

One member's plan goes out request for request, init first, its segments appended in order; once the buffer is at its target, a cycle group goes out each time the playhead uses one. SET-2 to SET-7 build on this, playing members side by side in `test/unit/helpers/DodgeSession.js` (the module and dash.js's buffer, schedule and fragment controllers; browser and network simulated on one fake clock; random wait and padding length off) and comparing each request's send time, wire size and response size exactly.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | one member | sends its plan, init first, and buffers every segment in order |
| `dodge.AnonymitySet.js` | one member | fills its buffer to the target, then sends a cycle group as the playhead uses one |

### SET-2 - Members send the same requests: the same sizes, in the same order

At every position both members send the same wire size and get the same response size, whichever requests are real and whatever their URLs and ranges: responses are sized by the plan, requests by padding (WIRE-2). Tested with segment sizes out of step, with audio, with padding cycles from another representation (REQ-11), and with segments fetched whole, in overlapping pieces (REL-2), or with first pieces a burst early (REL-4).

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members whose segments differ in size | send the same requests, of the same sizes, in the same order, at the same times |
| `dodge.AnonymitySet.js` | two members whose segments differ in size | every request of either member is one wire size, whatever its URL and range |
| `dodge.AnonymitySet.js` | two members with audio as well | send the same traffic of both media types |
| `dodge.AnonymitySet.js` | two members, one taking its padding cycles from another representation | send the same traffic |
| `dodge.AnonymitySet.js` | two members whose segments are fetched in pieces | send the same traffic when each segment is fetched in pieces among padding cycles |
| `dodge.AnonymitySet.js` | two members whose segments are fetched in pieces | send the same traffic when each burst carries an early piece of the next segment |

### SET-3 - Members send each request at the same moment, whatever their media's timing

Every request of both members goes out at the same millisecond, whatever their media's timing. The tests vary each of these, then all at once: segments longer or shorter than the MPD says (PACE-6); a hole the hole closer closes (PLAY-2), and holes in video or audio that playback waits out and seeks across (PLAY-1, PACE-11); an element reporting its time at other moments (PACE-9); a cycle group from another representation, with the quality override's appends (REL-6); and a network too slow to keep up, where both stall at the same point (PLAY-3).

Append time does not move requests: the tick after a response comes one drawn wait after it and counts the segment from its release (PACE-13); the tests time appends by size, with a 5 ms wait only one member's appends outlast. Nor does a slower first append, since the playhead clock starts where the plan asks for playback (PACE-11).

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

A shorter member sends the rest of the plan as trailing padding while a longer one still fetches content, and their requests stay simultaneous to the end: the shorter's playhead clock plays through its trailing credit (END-8) as the longer's playhead plays media. Also tested:

- audio: the credit is reported at once (END-7), so the audio target (`ScheduleController._getBufferTargetForAudio`, the video level plus a second) moves in step;
- the shorter's last segments longer or shorter than the MPD says: the variance banked in its mock buffer (PACE-6) carries into the trailing phase, and leaving the phase removes only the credit (END-9); the tests poll every 20 ms, so any shift shows;
- a fall in rate that makes the longer member wait for video: the shorter's clock waits too, at its content's end or with one media type trailing. Representations declare a fragment duration as in dash.js, so audio sits near its target and a small loss would show.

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

While requests remain, every member's ABR is consulted at the same moments and reads the same level and buffer state (SW-4, PACE-11, PLAY-3), through the differences SET-3 lists; later checks cannot change the wire (SW-8) and are not compared. In particular:

- every data buffer directive enables the quality check (SW-2), so a trailing member, whose directives release no segment, is consulted where a longer one is;
- with a defense active (`DodgeHandler.isDodgeActive()`), `AbrController` chooses between BOLA and the throughput rule at the quality check, from the level just reported (PACE-9), not at levels each stream records at its own moments;
- a trailing buffer directive releases a trailing index, which the switch guard and the resume treat as a segment (SW-3, SW-8, END-1, END-7), so a trailing member switches where a longer one does.

The tests compare every ABR check's time and level in two members, and `AbrController`'s choice with and without a defense.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members whose segments differ in size | show ABR the same buffer level at the same moments |
| `dodge.AnonymitySet.js` | two members, one fetching a cycle group from another representation | show ABR the same buffer level at the same moments |
| `dodge.AnonymitySet.js` | two members of different length | ABR is consulted at the same buffer directives while the shorter trails |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() choosing between BOLA and the throughput rule | follows every level reported without Dodge |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() choosing between BOLA and the throughput rule | follows the level at the quality check while a defense is active |
| `streaming.controllers.AbrController.js` | checkPlaybackQuality() choosing between BOLA and the throughput rule | follows every level reported where the module is loaded with no defense active |

### SET-6 - Members end playback at the same moment

Every member's `ended` fires at the same millisecond, so a page acting on it shows no member's length: each stream ends when the playhead clock reaches the end of the plan (END-12), and an internal seek puts each element at the end of its own media. The tests compare `ended` exactly for a shorter and a longer member, with and without audio, also with a real playhead behind the clock after seeks across holes, the whole plan buffered before playback, or a second period buffered during the first; streams and the media source end as Stream and StreamController end them.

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

In a source of several periods, members change period at the same millisecond and send the same traffic in each: a period's end follows the playhead clock (END-13), and the moment dash.js loads the next period follows the level against the clock (PACE-11). The tests compare traffic, period change and end for two members of a two-period source, sizes out of step, also where one member's real playhead trails the clock after a seek across an audio hole, where the first period's last appends take different times, and where one member's first period is two segments shorter, declared at the set's length (it pads to the period's end). The simulation changes period as StreamController does: at its 200 ms check of the real playhead, unless DodgeHandler holds the end, or at DodgeHandler's `PLAYBACK_ENDED`.

| File | Suite | Test |
|---|---|---|
| `dodge.AnonymitySet.js` | two members of a source of two periods | send the same traffic through both periods |
| `dodge.AnonymitySet.js` | two members of a source of two periods | go on to the second period at the same moment, one's playhead behind the clock by a seek across a hole in its audio |
| `dodge.AnonymitySet.js` | two members of a source of two periods | load the second period at the same moment where the first period's last appends take different times |
| `dodge.AnonymitySet.js` | two members of a source of two periods | load the second period at the same moment where one's last append of the first outlasts the wait |
| `dodge.AnonymitySet.js` | two members of a source of two periods | go on to the second period at the same moment where one's first period is shorter, declared at the set's length |

### SET-8 - Members played side by side in dash.js's own player send the same requests at the same moments and end together

`dodge.PlayerSet.js` plays each member in its own MediaPlayer, every dash.js controller real and the module loaded as a page loads it. Only the browser is simulated, on one fake clock (`test/unit/helpers/DodgePlayerSet.js`): a media element (it stands at a hole until a seek, then while its decoder restarts, and fires `timeupdate` every 250 ms), a MediaSource, and a network with one rate the set shares. Each seed draws:

- two or three members of 10 to 40 segments, of one length or, with one request a segment, up to three apart;
- two video representations with their own segment offsets, some segments opening before their keyframe, and audio segments slightly off the MPD's duration;
- whole segments, pieces, pieces a burst early, or segments carried a burst ahead (the last two with `prefetchBursts`);
- 100 Mbit/s, or a rate changing every 3 to 15 s between 0.8 and 100 Mbit/s;
- up to five viewer actions at shared moments (seeks within every member's content, pauses, playback rates), sometimes a quality switch that replaces the buffer, and the starting video representation;
- page settings: `scheduleWhilePaused`, `bufferTimeDefault`, `bufferTimeAtTopQuality`, `fastSwitchEnabled` and `initialBufferLevel`.

Every member must raise no error, release nothing queued at a switch (SW-5), send every request at the same moment with the same wire and response size (bar the extended manifest's own response), and end within 10 ms of the others (two 5 ms element ticks). Seeks past a shorter member's own content are not drawn (a known limitation). If a start level leaves no member playing after an early seek, the viewer presses play in all at once. A run plays seeds 1 to 20; karma client options (`playerSetSeedList` and others) choose other seeds, settings and segment durations.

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
| CFG-2 Every Dodge module reads the player's own `Settings` instance | 8 |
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
| **Total** | **2070** |

The tables list 2,056 tests: 1,984 in the 19 files of `test/unit/test/dodge/`, and 72 in dash.js's own test files
that pin a hook the Dodge overrides use or a change Dodge makes to dash.js's own code. The column above sums to
2,070 because thirteen tests each pin more than one requirement and are listed under each.
