# AGENTS.md

## Do

- Use `bun` for dependency management and scripts in this repository.
- Keep the app client-side unless the user explicitly asks for a server component.
- Put UI code in [`src/main.js`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/main.js).
- Put shared spatial logic in [`src/calculator.js`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/calculator.js).
- Put worker-only orchestration in [`src/calculation-worker.js`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/calculation-worker.js).
- Keep long-running geospatial calculations off the main thread. Extend the existing worker flow instead of moving heavy Turf work back into the UI thread.
- Preserve the current product shape: upload point GeoJSON, tweak parameters, compare methods, preview geometry, and export GeoJSON outputs.
- Prefer incremental, inspectable changes over broad rewrites.

## Don't

- Do not add a backend, database, or authentication layer unless the user explicitly requests it.
- Do not introduce a frontend framework just to reorganize the current app.
- Do not add geospatial dependencies if Turf or the existing utilities can handle the task.
- Do not commit generated `dist/` output unless the user explicitly asks for built assets.

## Commands

- Install dependencies: `bun i`
- Start local dev server: `bun run dev`
- Create production build: `bun run build`
- Preview production build: `bun run preview`

## Safety and Permissions

- Ask before adding new production dependencies when the feature can reasonably be implemented with the current stack.
- Ask before deleting saved profile behavior or changing export formats in a breaking way.
- Treat user-supplied GeoJSON as untrusted input: validate assumptions about geometry type and handle malformed files gracefully.

## Project Structure Hints

- [`package.json`](/home/luandro/Dev/digidem/comapeo-area-calculator/package.json): project scripts and dependencies
- [`src/config.js`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/config.js): default parameters and built-in presets
- [`src/calculator.js`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/calculator.js): spatial calculation engine shared by UI and worker
- [`src/calculation-worker.js`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/calculation-worker.js): background job execution and progress messages
- [`src/main.js`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/main.js): DOM wiring, map rendering, profile management, worker messaging
- [`src/styles.css`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/styles.css): layout and visual styling

## PR Checklist

- Run `bun run build`.
- If calculation behavior changed, verify at least one real GeoJSON upload manually in the browser.
- Keep exported GeoJSON feature shapes and metadata fields intentional and documented in code.
- Update this file when commands, architecture, or workflow expectations change.

## When Stuck

- Prefer reading the current worker/UI boundary before refactoring.
- If a new area method is expensive, implement it in [`src/calculation-worker.js`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/calculation-worker.js).
- Reuse helpers from [`src/calculator.js`](/home/luandro/Dev/digidem/comapeo-area-calculator/src/calculator.js) instead of duplicating logic.
- If the right instruction scope becomes unclear after adding subdirectories, add a nested `AGENTS.md` only for the subtree with genuinely different rules.
