# Outbeat UI design and copy

Use this guide when planning, building or reviewing Outbeat UI. It adds product-specific rules to Pivan's [UI design skill](https://github.com/eye1/pivan/blob/main/src-tauri/harness-skills/.agents/skills/ui-design/SKILL.md).

## Keep the layout compact

Treat the current sizes as upper limits, not targets to fill. Keep list and selector columns narrow so the detail or work area gets the space. Size dropdowns such as the trainer model selector to their content, not the full panel, and keep them within the available width. Don't widen a panel to make room for more prose.

| Surface              | Current limit                                                   |
| -------------------- | --------------------------------------------------------------- |
| Main window          | 1280 × 850                                                      |
| Settings window      | 900 × 820                                                       |
| About window         | 420 × 250                                                       |
| Activity list column | `minmax(280px, 400px)`                                          |
| Sync columns         | `0.86fr` / `1.14fr`, with a `280px` minimum on the first column |

Window sizes are set in [`main.rs`](../src-tauri/src/main.rs) and [`about.rs`](../src-tauri/src/about.rs). The column sizes are in [`style.css`](../src/app/style.css).

## Give each surface a text budget

- **Training Plan, Activity, Health and Sync:** Show values with their units and short labels, not explanatory paragraphs.
- **Settings:** Give each field a label and at most one short helper line. Don't describe backends, files or protocols. Keep consequences visible: for example, “Save, then quit and reopen Outbeat to apply.” See [when Settings changes take effect](desktop.md#save-and-live-activation) before choosing that copy.
- **App and window menus:** Use short, standard item names such as **About** and **Quit**.
- **Diagnostics:** Use the existing Settings surfaces: the collapsed Diagnostics card and the native Diagnostics section. Don't put diagnostic detail in the main views or in labels.

## Judge the native window and use the controls

Use [Run and judge](dev-bridge.md#run-and-judge) for native smoke and [Full baseline and captures](smoke/ownership.md#full-baseline-and-captures) to select images of the changed state at the wide (1280 × 850) and narrow (420 × 850) viewports. Open the originals. Check for clutter, columns that crowd the work area, copy that wraps or repeats, and colours or rendering that look wrong. An unrelated baseline image doesn't show that your change fits. For demo stills and frames, use the [demo scene guide](demo-scenes.md).

Use every changed control in the running native app and check its effect, not just that it responds to a click. For example, **Refresh models** should show newly available models without restarting. After saving a Training Plan edit, quit and reopen and confirm the edit is still there. Check after reopen whenever the control is meant to persist a change.
