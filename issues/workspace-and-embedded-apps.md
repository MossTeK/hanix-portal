# Corrective issue: Workspace canvas and embedded applications

**Status:** In progress  
**Reported from:** Authenticated production screenshot, 2026-12-29  
**Acceptance source:** User report and screenshot attached to this issue; existing HaNix Portal design renders and app access policy remain authoritative.

## Defects and acceptance checklist

### Sidebar app navigation

- [ ] Put authorized applications under the collapsible **Home** navigation group.
- [ ] Keep each authorized app reachable from the Home group without opening an unsolicited browser window.
- [ ] Opening an embedded app from the sidebar renders it in the portal content area alongside the sidebar; app navigation remains available.
- [ ] Respect each user's existing app permissions and distinguish apps that cannot be embedded.

### Workspace canvas and app selection

- [ ] Replace the workspace app ID prompt with a dialog that lists every HaNix app the signed-in user can access, with useful identity (name/icon/description) and search where needed.
- [ ] Replace the widget type prompt with a dialog listing supported widgets and their required configuration.
- [ ] Let users drag a pane resize handle and arrange panes with direct, understandable controls; persist the chosen size and position.
- [ ] Support useful pane sizes including half-screen and full-screen, with a clear restore-to-canvas action.
- [ ] Make the canvas responsive on desktop and mobile while preserving saved layout intent.

### Embedded application behavior

- [ ] Workspace app panes render the authorized app inside the portal canvas rather than presenting only a new-tab link.
- [ ] Remove the in-pane "open in a new tab" fallback from the normal embedded-app experience; show a clear in-portal load/access error only when embedding is actually unavailable.
- [ ] Make the pane full-screen control fill the usable portal page while retaining an obvious exit action.
- [ ] Ensure embedded app pane sizes follow canvas resize and maximize state.

### Remove unrelated history panel

- [ ] Remove the telemetry "History window" panel from the Workspace page; keep it only in the relevant status/telemetry experience if still required.
- [ ] Verify Workspace navigation does not leave stale status UI or overlays on screen.

### Verification and release evidence

- [ ] Add focused regression coverage for sidebar expansion, workspace picker dialogs, resize/persist, half/full-screen layout, embedded app loading, permission filtering, and no history panel on Workspaces.
- [ ] Verify desktop and mobile in Chrome with DevTools, including console and failed network requests.
- [ ] Compare deployed screenshots against the approved render and the user's reported defects.
- [ ] Record source, registry, and fleet revisions plus authenticated deployed verification evidence before closing this issue.
