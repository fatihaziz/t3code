# T3 Code design system

## Overview

Keep the existing compact coding workspace. The sidebar shows work that needs
input before ongoing work. Hive opens beside the composer's attachment button;
it uses provider events and opens the existing worker timelines.

## Colors

Use the semantic palette in `apps/web/src/index.css`. The default light primary
is `oklch(0.488 0.217 264)`; the dark primary is `oklch(0.571 0.21 264)`.
Background, foreground, muted, border and destructive colors follow the active
theme. Bee illustrations use the existing Tailwind color tokens. Stable worker
colors identify workers; text labels communicate their status.

## Typography

Preserve the application font and compact type scale. Use tabular numerals for
counts and replay position. Keep worker names readable and expose truncated
names through the shared tooltip.

## Layout

Keep Search above the status groups and the footer anchored. Hide empty Need
attention groups. Hive keeps playback controls above its graph and message
board. Use lagoon and violet for active workers, teal and citrus for finished
workers, and a sunset gradient for the coordinator. Keep a quiet outline on
empty cells. Trace each perimeter clockwise by the share of known workers
that have completed successfully in the displayed frame. On
narrow screens put both worker cells above the coordinator. Keep every worker
reachable in the roster. Raw thread identifiers never serve as worker names.
Bound network and board height with scrolling on narrow or short windows.

## Elevation & Depth

Use the existing dialog, muted surface and thin border treatments. Avoid new
shadows and permanent animation.

## Shapes

Use the existing radius scale, based on `--radius: 0.5rem`. Pixel bees keep
crisp edges. Graph edges show relationships without covering controls.

## Components

Reuse `components/ui` buttons, dialogs and tooltips. Keep native range keyboard
behavior for replay. Worker nodes open the same timeline as Lineage entries.
Use the existing translation layer for visible labels in every shipped locale.

## Do's and Don'ts

- Show only observed events at each replay position.
- Preserve a frozen frame when new activity arrives; Live catches up.
- Keep loading, failed history and incomplete history visible.
- Keep keyboard focus visible and name icon-only controls.
- Preserve provider boundaries; ordinary delegates do not become a native swarm.
- Verify UI through background browser tests without changing desktop focus.
