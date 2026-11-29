# Routing UI (directions) for Rerouted

Adds a Directions mode to the map: pick a start (A) and an end (B), see a route drawn on the map and a summary with steps.
It uses a **sample route** until the backend has a routing endpoint.

## Add it to the repo

Option 1, the patch (best if `frontend/` hasn't changed much since this snapshot). From the repo root:

```
git checkout -b routing-ui
git apply routing-ui.patch
```

If it says the patch doesn't apply, someone has edited the same files. Use option 2 for the new files and copy the changes into the edited ones by hand.

Option 2, the files: copy the `frontend/` folder in this zip over the repo's `frontend/`.

Then `cd frontend && npm run dev` and open http://localhost:3000.

## What's new

| File | What it is |
| --- | --- |
| `src/lib/routing.ts` | **New.** `fetchRoute(start, end)` and the route types. Returns a sample route for now. |
| `src/hooks/useRouteLayer.ts` | **New.** Draws the route: solid blue along roads, dashed for off-road bits. |
| `src/components/DirectionsPanel.tsx` | **New.** The Start / End panel that replaces the search bar. |
| `src/components/PlaceField.tsx` | **New.** One Start or End field (place search, `lat, lon`, Your location, Choose on map). |
| `src/components/RouteSheet.tsx` | **New.** Bottom sheet: distance, time, warnings, steps. |
| `src/components/RouteMap.tsx` | Changed. Directions button, mode, A/B markers, holding the map sets A or B. |
| `src/components/RoadDetails.tsx` | Changed. Adds a "Route here" button (one optional prop). |
| `src/components/PlaceSearch.tsx` | Changed. Exports `coordsPlace` so the new fields can reuse it. |
| `src/components/ui.tsx` | Changed. 4 new icons and `fmtDuration`. |
| `src/app/globals.css` | Changed. A "directions (routing)" block of styles, added before the toast styles. |

## How to use it

- Tap the **route icon** in the top bar (left of road types). Tap it again, or the back arrow, to leave.
- **Start / End**: type a place or `lat, lon`, or pick "Your location" or "Choose on map" from the list.
- **Press and hold the map** to set a point: it fills the field you chose with the target button, else the first empty field, else the end.
- **Drag the A or B marker** to move it. **⇅** swaps them.
- If you had a pin dropped (closest roads), it becomes the start when you open Directions.
- On any road's details, **Route here** routes to the closest point on that road.
- Tap a step in the list to zoom to that part of the route.

## Connecting the real backend

Only `fetchRoute` in `src/lib/routing.ts` needs to change. The bottom of that file has a suggested request/response and the fetch code, commented out.
Return `preview: false` and the "Sample route" note disappears. If a leg is a real road, set `road_id` to its OBJECTID.
