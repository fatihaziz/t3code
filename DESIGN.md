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

### Sidebar profiles

Keep the switcher on one line above the footer. Show the selected name on
its chip, a colored initial for other profiles and a fixed add button. Scroll
the chips, not the page. Keep the grid control for All projects. A status dot
summarizes an inactive profile; its tooltip names each activity and count.
Show project paths and environments together in the editor. A profile swipe
can move the list, never the conversation. Keep the name cue without motion
when the user prefers reduced motion.

Keep name, color and membership in the profile dialog. Reuse Settings →
Appearance for each profile's look. Select existing themes and their
backgrounds there, not in a second editor. All projects uses the device
defaults.

### Thread status

Keep the conversation centered. Group the machine, branch, signed changes,
project tools, context and Details on the first row below the composer.
Use the second row for workflow progress, agents, tasks and provider limits.
Collapse it when empty. Keep activity visible when a provider has no quota.
Use 16px labels, tabular counts, 18px icons and 36px controls. Give provider
limits and the next reset priority. Label the local CLI separately from managed
accounts. Never substitute another login for an unavailable limit.
Keep CPU, memory and disk inside Details. Show a context meter only when the
window size is known. Respect item visibility. As the chat narrows, shorten
names and move secondary readings into the upward details popup. Keep its
disclosure reachable by keyboard, even when every item is hidden.

## Composer and team controls

Keep the common action one click away. Swarm turns on automatic routing
until removed. Its chevron opens quick setup. Keep team size, assignments,
sources and evaluation available without expanding them by default.
Applying a setup, saving a preset or reviewing a request never sends a task.

Under each sent Swarm request, show the lead separately from recorded
helpers. Never count a requested seat as a running helper. Show when no
helper started and let Hive open on that request, not the latest turn.

All Hands puts the chair first in a responsive three-, two- or one-column
roster. Keep each seat's role, model and effort visible. Open one full-row
instruction editor below its seat's row. Group matching models only in the
preset summary; the chair and every member retain independent assignments.

### Model and reasoning

- Use a searchable list for **which model** and a horizontal slider for
  **how much reasoning**. Reuse the composer picker and effort column for
  the lead and every helper. Never stack a button per level or make the
  slider cycle through models.
- Keep the selected model name above the track. Show the provider's own
  levels in order, with a visible thumb, filled track and clickable labels.
  Let the labels fit at phone widths. If a model has no reasoning control,
  show that state instead of inventing levels.
- Hovering a row reveals that model's effort choices without moving the
  slider. Clicking a row level picks the model and effort together. Moving
  the slider changes only the selected assignment. Keep Auto distinct from
  an explicit pin, even when both would choose the same model.
- From search, Tab goes to the available effort slider, Shift+Tab to the
  provider rail. Favorite stars never add Tab stops. Alt+Enter toggles the
  highlighted favorite. Keep arrow keys, Home and End native on the slider.
  Escape dismisses the picker before the team editor.
- Reasoning changes take effect in the draft. Permission changes use a
  separate preview and explicit confirmation.

### Task accordion

When a conversation has two or more user tasks, group each task under a
collapsible header row. Auto-collapse earlier completed tasks while keeping
active, failed, and the latest task expanded. Group manual, restart, and
usage-limit retries plus steers under their initiating prompt with tabular
counts rather than creating separate entries. Collapsed headers show status
icon, prompt preview, retry/follow-up badges, timestamp, and disclosure
chevron; expanded headers show status and collapse controls without repeating
the prompt text below them. Keep Thread Find, citations, pending approvals,
minimap jumps, and remembered scroll positions able to reveal folded tasks.

### Requests and results

Keep the task and mode visible first. Fold skills, model eligibility and
assignments into sections with short summaries. Explain unavailable choices
where they appear. Show the affected role when a pin is no longer valid.
Keep the primary action reachable while long lists scroll.

Compare keeps each answer separate, even when the lead adds a synthesis.
Hive distinguishes requested, selected and reported models. Missing execution
data means unknown, not zero tokens or evidence that a requested model ran.

## Do's and Don'ts

- Show only observed events at each replay position.
- Preserve a frozen frame when new activity arrives; Live catches up.
- Keep loading, failed history and incomplete history visible.
- Keep keyboard focus visible and name icon-only controls.
- Preserve provider boundaries; ordinary delegates do not become a native swarm.
- Verify UI through background browser tests without changing desktop focus.
