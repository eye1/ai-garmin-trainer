# Architecture: dashboard, charts and terrain

Part of [architecture](../architecture.md). Product field meanings belong to [Garmin visibility](../garmin-extra-data.md#visibility-in-health-and-activity); plan/history behavior belongs to [Training Plan](../training-plan.md) and [weekly KPIs](../weekly-kpis.md).

## Dashboard ownership and lifetime

`trainer-dashboard.tsx` owns navigation, visibility, focus/scroll restoration, startup and cross-feature refresh. One active view is either chat or one destination. Plan, Activities, Health and Sync replace chat and restore its scroll position on return. Memory and Profile & data stay overlays over mounted chat. The shell shares destination close and focus return; Escape gives rename and menus priority.

Feature hooks run unconditionally in the persistent shell; hiding views does not reset request/state ownership or repeat startup fetches. Conditional views own presentation lifetime, including Health mode/charts. No shared dashboard store, sibling-hook imports or client provider/storage access.

Hooks own request generations, loading/errors and mutations; views render. Superseded reads cannot replace newer intent or dirty drafts; Cancel restores saved state and saves invalidate older reads. Shared transport/contracts/formatting/Markdown own decoding/defaults/labels/safe links, not server capabilities.

Native mobile dialog owns modality/focus trap/dismissal/breakpoint cleanup; shell owns destination focus. Conversation selection remains panel-local, collapsed initially, beside the transcript or above at ≤960px. Shell retains only expansion, closes menus on toggle and preserves arrow focus; no main navigation/drawer/backdrop.

### Refresh and navigation

Startup schedules conversation/memory/Profile/plan/summary reads. History waits for resolved selection; bootstrap/create/delete/select mutations serialize and stale list/history/page responses are rejected. Durable identity belongs to [backend selection](backend-roles.md#conversation-titles-and-selection), not browser storage.

Navigation triggers search/plan reload, never saves or remounts owners. Reopening plans selects the current weekly plan. In-view refresh preserves historical selection or reloads through the oldest loaded week with new cursors/deduplication; General Plan refresh preserves drafts. Successful local Sync awaits summary, then refreshes loaded/open Health without losing Daily range. The persistent Sync hook also observes backend summary every five seconds without scheduling Garmin work; changed automatic operation/settlement supersedes stale local presentation, exposes shared Cancel and refreshes Health once after settlement even while Sync is hidden. Passive reads preserve current content and never emit repeated success toasts. Streamed chat completion refreshes memory/conversations and conditionally plans; JSON fallback keeps its distinct conditions. Keyboard effects use current handlers without render-identity restarts. Model settings refresh on chat visibility with explicit retry/save feedback; native Settings owns credentials/configuration.

### Health and Activity

The persistent Health hook owns civil range-end date. Tabs/away-back preserve it; refresh retains overlapping eligible dates. Only initial load, Latest or a lost window reanchors. Display seven ascending calendar dates—not newest rows—with missing fields/dates, outside-loaded history and today's UTC in-progress data distinct. No interpolation/date compression. Exact-value keyboard/pointer controls and roving tabs preserve accessibility without a wide table.

Shared rollups exclude separate Calories and REM/Deep/Light stacks with independently recorded sleep duration. Additional evidence uses bounded real-key supplements in existing payloads, not per-row detail or automatic Sync. Resort skiing/snowboarding card distance alone uses stored `SKI_RUN_SPLIT`; missing/invalid is a dash, while duration/other sports stay session-based.

Garmin-backed views use one plain, secondary-text source label, not per row or metric. Activity and Health place it in the view footer; other views place it at the heading. Activity list/detail, Health modes, Sync coverage and imported Profile facts label only displayed data; manual Profile fields and KPI targets do not. KPI labels name measured actuals, not reviewed/user-reported values. Chat uses the same label before answers under the existing persisted visible-grounding condition, including reloaded history; it does not infer provenance from prose.

Memory presents state/coverage, not semantic search or new eligibility/privacy policy. Passive reads preserve mounted content; privacy mutations revoke it. Sync state/log disclosure persists across navigation; imported facts stay in Profile & data.

## Selected-activity chart and route calculations

Pure `analytics/activity-dashboard-calculations.ts` builds charts/routes over ordered normalized rows. Repository owns query/order/laps; local-data owns read models/HR zones; HTTP owns serialization/labels. No sorting/mutation or measured-speed/GPS/summary fallback. Chart points remain unsampled; route sampling preserves endpoints and derives bounds from all accepted points, beyond the 400-point cap.

Stored `sourceElapsedSec` stays distinct from timestamp-derived display time. ActivityView owns payload-scoped pointer/keyboard selection/clearing; RouteMap finds nearest retained GPS key (earlier ties, stable duplicates) and draws a non-intercepting dot without moving the viewport. Missing hover metadata or GPS support hides the dot. Hover never interpolates, fetches or persists a position.

Intensity Minutes and Training Effect sit between the summary stats and the chart grid. Each is omitted when it has no available values. Heart rate, Elevation profile, Speed, Route map and Time in HR zones each carry an icon-only enlarge button in their header, hidden for empty or unavailable states. ActivityView owns the single open widget and renders a fresh instance of the same component with the same payload in `activity-widget-modal.tsx`, a native near-window dialog; closing it restores focus to its button, and an activity change closes it. The dialog consumes Escape, so the shell's window handler never closes the dashboard behind it. `RouteMap` takes an optional viewport (inline stays 420×220); the modal passes its measured, bounded body size so the enlarged map covers more tiles, with its own zoom, pan and Fit and the same attribution and offline fallback.

## Shared activity terrain-section evidence

`analytics/terrain-sections.ts` owns pure `terrain-v3` elevation-profile analysis; it is not a coaching score. `createTerrainAnalysis` shares one capped normalized read between dashboard/tool, detects the 100000-point limit and recomputes imported changes without cache/raw/connector/schema dependencies. Its `parameters` include the effective section minimum and grade-change threshold.

The algorithm rejects spikes/gaps, smooths elevation, requires sustained grade/vertical support and refines boundaries without joining disconnected runs or imposing periodic lengths. After classification and same-kind merging, a climb or descent can split again at the largest difference in side mean grades when both sides meet the current minimum. Flat and rolling are not split by this step. Each resulting piece is then labelled by its own grade: it stays a climb or descent only when its mean grade reaches ±3% in that direction, otherwise it becomes flat, rolling or the opposite direction by the same rule, and adjacent flat or rolling pieces join. Ascent/descent integrate filtered edges once; grade is net filtered elevation over recorded distance. Steep support is sustained distance, not instantaneous maxima. Distance/time coverage have separate denominators; unsupported gaps are not silently complete. Timestamp consistency can establish relative time; elapsed keys alone cannot. Missing duration, stationary/moving time, pace or supported time-weighted HR stays null. Exact thresholds/window arithmetic are implementation-owned, with frozen-input tests rather than a second prose algorithm.

`analyzeActivityTerrain` takes one ID and 1–20 rows, omits samples/GPS/paths and keeps whole-analysis totals/coverage before truncation. Only success registers same-turn math rows. Partial/truncated results remain useful with disclosed limits.

Activity sliders change minimum section length and grade difference; Reset restores defaults. `GET /api/terrain-tuning` exposes current values/defaults/ranges and `PUT` strictly admits both on-step values or a reset. The backend holds them in process memory until restart and reads them per dashboard/tool call. The UI debounces and serializes writes, then refreshes only `/api/activities/:garminId/terrain`, ignoring superseded results. Pending edits leave the prior table visible; zero supported sections still leave the sliders and Reset available on hikes and walks.

The grid shows Avg HR, h/m/s duration (zero is 0s), elapsed pace/km and quality support. Data notes explains incomplete rows/global gaps. Selecting a row marks the interval on Heart rate, Elevation profile and Speed, including in enlarged views. The charts share a display clock: a timestamp-derived chart with a different source point count discloses unavailable alignment. The Route map instead marks existing route edges with both supported GPS endpoints inside the section’s stored elapsed interval, independent of chart alignment, zoom/pan and the hover dot. Missing data hides only the affected highlight. Deselecting the row, changing activity or losing the selected section after tuning clears all marks; old missing payloads remain tolerated.

Verification: dashboard hydration/features, Health/Activity/model-settings/memory UI, chart/route-position and terrain suites; real SQLite/API/tool equality, privacy/isolation and interactions complement pure calculations. Public examples stay synthetic; real smoke stays private/local.
