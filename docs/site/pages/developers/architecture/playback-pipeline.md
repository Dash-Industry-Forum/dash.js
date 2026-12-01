---
title: Playback Pipeline
---

# Playback Pipeline

The playback pipeline turns a parsed manifest into appended media segments. It is a hierarchy of controllers, each
with a single responsibility. The [Architecture](index.html) overview shows how the pipeline fits into the player;
the diagram below shows one iteration of the loop that every `StreamProcessor` runs for its media type.

<!-- Generated with Archify from docs/diagrams/playback-loop.archify.json -->
<div class="diagram">

[![One iteration of the schedule, load and append loop: ScheduleController checks the quality with AbrController and fires MEDIA_FRAGMENT_NEEDED. StreamProcessor gets the next FragmentRequest from DashHandler and executes it through FragmentModel, which loads the segment from the CDN. MEDIA_FRAGMENT_LOADED hands the bytes to BufferController; after the append, BYTES_APPENDED_END_FRAGMENT makes StreamProcessor restart the schedule timer.](/assets/images/architecture/playback-loop-light.svg){.only-light}](../../../assets/images/architecture/playback-loop-light.svg){target="_blank" rel="noreferrer"}
[![One iteration of the schedule, load and append loop: ScheduleController checks the quality with AbrController and fires MEDIA_FRAGMENT_NEEDED. StreamProcessor gets the next FragmentRequest from DashHandler and executes it through FragmentModel, which loads the segment from the CDN. MEDIA_FRAGMENT_LOADED hands the bytes to BufferController; after the append, BYTES_APPENDED_END_FRAGMENT makes StreamProcessor restart the schedule timer.](/assets/images/architecture/playback-loop-dark.svg){.only-dark}](../../../assets/images/architecture/playback-loop-dark.svg){target="_blank" rel="noreferrer"}

</div>

Dashed purple arrows are events on the [EventBus](event-bus.html). *Loader* stands for `FragmentModel`,
`FragmentLoader` and `FragmentController` together with the `net/` stack (`URLLoader`, `HTTPLoader`); between the
HTTP response and `MEDIA_FRAGMENT_LOADED` they pass the data on through the `LOADING_COMPLETED` and
`FRAGMENT_LOADING_COMPLETED` events. *Buffer* appends through `SourceBufferSink` to the MSE `SourceBuffer`. If
`AbrController` switches the quality, the next iteration fires `INIT_FRAGMENT_NEEDED` instead: `StreamProcessor`
appends the init segment from the cache if it has it, requests it otherwise, and continues with the media segment
directly if the Representation has no init segment. Select the diagram to open it at full size.

## The hierarchy

- **`StreamController`** — owns the set of `Stream` objects (one per DASH period), performs period transitions and
  stream switching, decides which stream is active. See [Multiperiod Streams](../../usage/multiperiod.html).
- **`Stream`** — represents one period. Creates and manages one `StreamProcessor` per media type present in the
  period (video, audio, text) and coordinates their activation.
- **`StreamProcessor`** — the workhorse for one media type. Owns the schedule/load/append loop and the associated
  controllers.

## The schedule → load → append loop

For each media type the loop runs continuously:

1. **`ScheduleController`** decides *whether and when* the next segment should be requested — based on the buffer
   target levels, the playback state and whether a quality/track switch is pending.
2. **`DashHandler`** (dash layer) generates the concrete `FragmentRequest` for the current Representation — resolving
   templates, timelines and byte ranges.
3. **`FragmentModel` / `FragmentLoader`** execute the request through the HTTP loading stack (`streaming/net/`),
   where request interceptors, CMCD reporting and retry handling are applied.
   See [Network Interceptor](../../usage/network-interceptor.html).
4. **`BufferController`** receives the loaded bytes, tracks buffer levels and pruning, and hands the data to
   **`SourceBufferSink`**, which appends it to the Media Source Extensions `SourceBuffer`.
5. Metrics collected along the way (throughput, buffer level, dropped frames) feed **`AbrController`** and its
   [rules](../../usage/abr/index.html), whose decisions flow back into the next scheduling iteration.

## Supporting controllers

- **`PlaybackController`** — wraps the video element: play/pause/seek, live delay, playback rate.
- **`MediaSourceController`** — creates and manages the `MediaSource` object and its lifecycle.
- **`GapController`** — detects and jumps buffer gaps to prevent stalls.
- **`CatchupController`** — low-latency catchup: adjusts playback rate to hold the live delay target.
  See [Low Latency Streaming](../../usage/low-latency.html).
- **`TimeSyncController`** — client/server clock synchronization for live streams.
  See [Clock Synchronization](../../usage/clock-sync.html).
