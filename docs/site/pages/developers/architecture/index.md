---
title: Architecture
---

# Architecture

dash.js is organized in layers with a strict direction of dependencies: the `streaming/` layer implements the playback
engine and the public API, the `dash/` layer encapsulates everything MPD-related, and the `core/` layer provides the
infrastructure both build on. Smooth Streaming (`mss/`) and offline playback (`offline/`) are optional satellites with
their own bundles.

The diagram below shows the main runtime components and how media data travels from the CDN into the Media Source
Extensions buffer of the browser.

<!-- Generated with Archify from docs/diagrams/architecture-overview.archify.json -->
<div class="diagram">

[![dash.js architecture overview: the web app calls MediaPlayer, which drives StreamController. StreamController loads the manifest through ManifestLoader, queries it through DashAdapter and activates one Stream per period. Each Stream creates one StreamProcessor per media type, which asks AbrController for the quality, loads segments through HTTPLoader from the CDN and appends them to the browser. The optional Protection module handles DRM.](/assets/images/architecture/overview-light.svg){.only-light}](../../../assets/images/architecture/overview-light.svg){target="_blank" rel="noreferrer"}
[![dash.js architecture overview: the web app calls MediaPlayer, which drives StreamController. StreamController loads the manifest through ManifestLoader, queries it through DashAdapter and activates one Stream per period. Each Stream creates one StreamProcessor per media type, which asks AbrController for the quality, loads segments through HTTPLoader from the CDN and appends them to the browser. The optional Protection module handles DRM.](/assets/images/architecture/overview-dark.svg){.only-dark}](../../../assets/images/architecture/overview-dark.svg){target="_blank" rel="noreferrer"}

</div>

The dashed purple arrow is an event on the [EventBus](event-bus.html); the other arrows are calls, some of them
simplified. The arrows from `StreamProcessor` stand for its internal controllers: `ScheduleController` asks
`AbrController` for the quality, `FragmentModel` loads segments through `FragmentLoader` and `URLLoader`, and
`BufferController` appends them through `SourceBufferSink` (see [Playback Pipeline](playback-pipeline.html)).
`ManifestLoader` also reaches `HTTPLoader` through `URLLoader`. Red arrows belong to the optional `Protection` module. Select the diagram to open it
at full size. For readability the diagram leaves out `PlaybackController` (play, pause,
seek), `GapController`, `CatchupController`, `TimeSyncController` and `TextController`.

## The layers

- **`core/`** — dependency injection ([FactoryMaker](dependency-injection.html)), the [EventBus](event-bus.html),
  `Settings`, `Debug`/logging and the [error definitions](error-model.html). No media logic.
- **`dash/`** — the MPD world: manifest parsing (`parser/`), `DashAdapter` (the facade the streaming layer uses to
  query the manifest — see [Manifest Handling](manifest-handling.html)), `DashHandler` (segment request generation)
  and `DashMetrics`.
- **`streaming/`** — the playback engine and the entire public API surface (`MediaPlayer.js`). Contains the
  [playback pipeline](playback-pipeline.html), the controllers, the ABR rules
  (see [Adaptive Bitrate Streaming](../../usage/abr/index.html)), the EME/DRM stack (`protection/`) and the HTTP
  loading stack (`net/`).
- **`mss/`** — Microsoft Smooth Streaming support, shipped as a separate bundle (`dash.mss.min.js`).
- **`offline/`** — offline download and playback.

## Data flow at a glance

1. The application calls `player.initialize(video, url, autoPlay)`.
2. `ManifestLoader` loads the MPD through the `net/` stack and parses it with `DashParser`; the streaming layer queries
   it exclusively through `DashAdapter`.
3. `StreamController` creates the `MediaSource`, attaches it to the video element and creates one `Stream` per period;
   the active `Stream` creates one `StreamProcessor` per media type (video, audio, text). If the `Protection` module is
   loaded, the `Stream` initializes DRM for its media.
4. Each `StreamProcessor` runs a schedule/load/append loop: `ScheduleController` asks `AbrController` for the
   quality, `DashHandler` generates segment requests, `HTTPLoader` loads them, `SourceBufferSink` appends them to the
   Media Source Extensions buffers.
5. Metrics from every step feed the ABR rules, which adjust the selected Representation continuously.

## Entry points

dash.js ships two entry points:

- **`index.js`** (full build, `dash.all.min.js`) — everything: DRM (`Protection`), metrics reporting, text/subtitle
  support, `MediaPlayerFactory` for declarative setup.
- **`index_mediaplayerOnly.js`** (`dash.mediaplayer.min.js`) — the lightweight core: `MediaPlayer`, `FactoryMaker`
  and version info only. DRM, offline and text modules can be added at runtime as needed.

The following pages describe the individual building blocks in detail:

- [Dependency Injection](dependency-injection.html) - the FactoryMaker pattern and per-player contexts
- [Event Bus & Wiring](event-bus.html) - how modules communicate
- [Playback Pipeline](playback-pipeline.html) - from schedule decision to appended segment
- [Manifest Handling](manifest-handling.html) - loading, parsing and the DashAdapter facade
- [Error Model](error-model.html) - error events vs. synchronous throws
