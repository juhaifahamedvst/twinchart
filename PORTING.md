# PORTING: TwinChart core → Dart / Flutter

**Status (honest):** there is no Dart code yet. This file is the map for the port. The TypeScript side is real and
tested; the Dart and Flutter names below come from their API docs (links at the end) and have not been compiled here
[U].

## What ports, what is replaced

| Layer | Today (TypeScript) | Dart / Flutter | How |
|---|---|---|---|
| `src/core/` | Pure TS: no DOM, no timers, no clock (enforced by `test/purity.test.ts` and `tsconfig.core.json`) | `twinchart_core`: a **pure Dart package** (no Flutter import), tested with `dart test` | Ported 1:1, file by file |
| `src/render/` | Canvas 2D painter of the `RenderModel` | `CustomPainter`s in `twinchart_flutter` | Rewritten (`canvas.ts` is 248 lines): it only draws plain data |
| `src/platform/` | DOM events, `ResizeObserver`, RAF, timers, one `Disposer` | A `StatefulWidget` | Rewritten: events → the same model calls |
| `src/feed/` | WebSocket + REST adapter with injected deps | `web_socket_channel` + `http` | Ported; same injected-deps shape, so the same test fakes work |
| `server/` | FastAPI | unchanged | The Flutter app talks to the same `/api/history` + `/ws` |

**The seam is `RenderModel`** (`src/core/frame.ts`): plain numbers and strings (`candles`, `gaps`, `ghost`, `grid`,
`timeLabels`, `lastPrice`, `crosshair`, `legend`, `badge`, `counters`). Anything that can draw rectangles, lines and
text can draw it. Keep the same purity rule in Dart: a test that fails if `twinchart_core` imports
`package:flutter` or `dart:ui`.

## Type map

| TypeScript | Dart | Note |
|---|---|---|
| `Timeframe = 60 \| 300 \| 900 \| 3600` | `enum Timeframe { m1(60), m5(300), m15(900), h1(3600) }` (enhanced enum with `final int seconds`) | Invalid values become impossible |
| Time: `number` (UTC epoch seconds) | `int` in the API | |
| Price: `number` | `double` | `NaN` and `±Infinity` exist in Dart too: `double.nan`, `double.negativeInfinity` |
| `Float64Array` columns (`time`, `open` … `volume`, `openSeq`, `closeSeq`) | `Float64List` (`dart:typed_data`) | Keep `time` in a `Float64List` too: whole seconds are exact up to 2^53, and `Int64List` does not work when Dart compiles to JavaScript (Flutter web) [U] |
| `Uint8Array` flags | `Uint8List` | |
| `Flag` const object (`OPEN = 1` …) | `abstract final class Flag { static const open = 1; … }` | Bit math is the same (`&`, `\|`) |
| `volume = NaN` = unknown (D32) | `double.nan`; `BarView.volume` → `double?` (`null` = unknown) | Test with `.isNaN`, never `==` |
| `openSeq = -Infinity` = from history | `double.negativeInfinity` | Comparisons behave the same |
| `TickResult` string union | `enum TickResult { applied, newBar, duplicate, lateFixed, lateDropped, invalid }` | |
| `Provenance`, `FeedStatus['state']`, badge tone | enums | |
| Interfaces (`BarInput`, `TickInput`, `BarView`, `FeedStatus`, `ChartOptions`, `ChartSnapshot`) | Immutable classes with `final` fields and `const` named constructors | Optional fields → nullable (`double? volume`, `int? seq`) |
| `RenderModel` parts (`CandleView`, `GhostView`, …) | Small immutable classes (or records) | Plain data only |
| `#private` fields | `_private` | Dart privacy is per library (file), not per class: keep one class per file where it matters |
| `readonly` | `final` | |
| `Set<number>` + ring (`seenSeq`, 4,096) | `HashSet<int>` + a fixed-length list | Same eviction order |
| `Map` | `Map` (insertion-ordered by default, like JS) | |
| `Math.floor(t / tf) * tf` (bucket) | `(t / tf).floor() * tf` | Not `~/`: it truncates toward zero, which differs from floor for negative times |
| `toFixed(d)` | `toStringAsFixed(d)` | Price labels |
| `Intl.DateTimeFormat('en-GB', { timeZone, … })` | `intl` `DateFormat` on a `TZDateTime` from the `timezone` package | Dart's `DateTime` knows only UTC and local; IANA zones need `timezone`. Bucketing stays UTC either way (D14) |
| `structuredClone` (`getState`) | Immutable snapshot classes; nothing to clone | |

## File map (`src/core/` → `lib/src/`)

| TS file | Dart file | Main pieces |
|---|---|---|
| `types.ts` | `types.dart` | The types above, `Flag`, `SeriesView` (an abstract class with the column getters) |
| `bars.ts` | `bar_store.dart` | `BarStore` (merge rules 1–6 + 11, `seenSeq` ring, `pushBar`, `setHistory`, `prependHistory`, `maxBars`, change log), `bucketOf`, `lowerBound`, `findGaps`, `barView` |
| `timeframe.ts` | `timeframe.dart` | `aggregate`, `DerivedSeries`, `TimeframeCache` (incremental re-aggregation from the earliest changed bucket) |
| `timescale.ts` | `time_scale.dart` | `Viewport` + pure gestures: `panBy`, `zoomAt`, `pinch`, `fit`, `goLive`, `captureAnchor`, `restoreAnchor` |
| `pricescale.ts` | `price_scale.dart` | `fitRange`, `nextRange` (expand now, shrink lazily), `niceTicks`, `formatPrice`, `axisWidth` |
| `state.ts` | `chart_model.dart` | `ChartModel`: headless; takes time as an argument (`frame(nowSec)`), never reads a clock |
| `frame.ts` | `frame.dart` | `buildFrame` → `RenderModel`, `badgeFor`, `countersText`, `formatTime` |
| `platform/disposer.ts` | `disposer.dart` (in `twinchart_flutter`) | Same counting, so `debugStats()` still proves a clean `dispose()` |

`axisWidth` estimates text width from the character count, so the core stays free of font measuring. The Flutter
painter can keep that estimate or measure with `TextPainter`.

## Platform map (`src/platform/web.ts` → a Flutter widget)

| Web | Flutter |
|---|---|
| Container size, `ResizeObserver` | `LayoutBuilder` → `model.setSize(w, h)` |
| Two canvases (candles; crosshair/badge overlay) | `CustomPaint(painter: candles, foregroundPainter: overlay)`, each `CustomPainter` given its own `repaint:` notifier, inside a `RepaintBoundary`, so a crosshair move never repaints the candles |
| One RAF that coalesces draws | Flutter already paints at most once a frame: just notify the dirty layer |
| `devicePixelRatio` scaling | Not needed: Flutter's `Canvas` works in logical pixels |
| `pointerdown/move/up/cancel` + `setPointerCapture` | `Listener(onPointerDown/Move/Up/Cancel)`. Keep our own pan / pinch / long-press code so the behaviour matches the web. Flutter routes a pointer's later events to the widget it went down on, so there is no capture call |
| Wheel (`deltaY` zoom at the cursor, Shift = pan) | `Listener(onPointerSignal:)` with `PointerScrollEvent` |
| Trackpad pinch (`ctrl+wheel` on the web) | `Listener(onPointerPanZoomUpdate:)` |
| Long-press timer (400 ms, 8 px slop) | `Timer` from `dart:async`, cancelled in `dispose()` |
| 1 s badge clock (D64) | `Timer.periodic`, started on the first `setFeedStatus` |
| Keyboard on the focused chart | `Focus(onKeyEvent:)` with `LogicalKeyboardKey` |
| Fit / Live buttons | Ordinary widgets in a `Stack` over the chart |
| `destroy()` + `Disposer` | `State.dispose()`: cancel timers, dispose notifiers; `debugStats()` all 0 |
| Text on canvas | `TextPainter` |

## Tests are the spec: port them first

1. Port `test/helpers.ts`: `mulberry32` needs explicit 32-bit masking (`& 0xFFFFFFFF`, and a 32-bit multiply in
   place of `Math.imul`), because Dart's `int` is 64-bit on the VM. Then the same seeds give the same ticks.
2. Port `test/bars.test.ts` (merge rules, including the property test: 200 tick sets × 50 shuffles must give
   identical bars), then `timeframe`, `timescale`, `pricescale`, `state`, `frame`, `honest`, `ghost`.
3. Port the purity test: no `package:flutter`, `dart:ui`, `dart:io` or `DateTime.now()` in `twinchart_core`.
4. Only then write the painter and the widget. The same `RenderModel` from the same inputs must give the same
   numbers in both languages: a few golden JSON frames exported from the TS tests can check that.

## Order of work

`types` → `bar_store` (+ its tests) → `timeframe` → `time_scale` / `price_scale` → `chart_model` → `frame` →
painters → widget → feed adapter.

## Links

- `dart:typed_data`: https://api.dart.dev/stable/dart-typed_data/dart-typed_data-library.html
- `CustomPainter`: https://api.flutter.dev/flutter/rendering/CustomPainter-class.html
- `Listener`: https://api.flutter.dev/flutter/widgets/Listener-class.html
- `LayoutBuilder`: https://api.flutter.dev/flutter/widgets/LayoutBuilder-class.html
- `intl`: https://pub.dev/packages/intl · `timezone`: https://pub.dev/packages/timezone
- `web_socket_channel`: https://pub.dev/packages/web_socket_channel · `http`: https://pub.dev/packages/http
