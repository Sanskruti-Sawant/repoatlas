# RepoAtlas

RepoAtlas turns a public GitHub repository written in JavaScript, TypeScript, Python, Java, or Go into an interactive dependency map. The bundled Northstar Orders example includes an HTTP entry point, an order route, validation, payment and storage adapters, and a representative test.

## Run locally

Use Node.js 24 or later and Git.

```sh
npm ci
npm run build
npm start
```

Open http://localhost:3000. Set `PORT` to change the listener or `ARCHITECTURE_DATA_DIR` to relocate SQLite state and graph snapshots.

Scroll through the landing page to the repository connection section. Select Add GitHub repo link to open the workspace with the URL field focused, or choose Open workspace to go directly there. Menu links open the graph, onboarding path, file list, or analysis coverage. The rising glass edge follows the scroll position and reveals the animated repository connection section beneath it. The transition respects the reduced-motion system preference.

Paste an HTTPS GitHub repository URL to analyze its default branch. Start with the module overview, expand a module, or search by file path, symbol, or feature. Select a file to see **Depends on** and **Used by** with source line links. For JavaScript and TypeScript, use **Calls & flow** to switch to symbol calls and inferred value flow. The onboarding path gives a reading order and links each step to the evidence behind it.

## Deploy on Render

[Deploy to Render](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2FSanskruti-Sawant%2Frepoatlas)

Sign in to Render and approve the free web service defined in `render.yaml`. Render builds the Docker image with Node.js and Git, starts the server on its assigned port, and checks the bundled example endpoint.

The free service sleeps when idle, so the first visit after a pause may take longer. Render also resets its local filesystem when an instance spins down, restarts, or redeploys. Run the analysis again if a saved analysis link expires. AI summaries are optional and the free setup starts with static and source-based summaries.

## Analysis behavior

- The worker reads regular blobs from a shallow, bare Git clone. It skips dependencies and generated output and does not run repository code, install repository packages, or check out repository files.
- A completed snapshot records its repository, commit SHA, and analyzer version. Repeating an analysis for the same snapshot reuses the saved graph. The worker limits fetch and analysis time, Git pack size, file count, individual file size, and total source bytes. The coverage panel identifies skipped eligible files and resolution gaps.
- Mixed-language snapshots report source counts by language. Python analysis resolves static imports, including relative imports. Java analysis uses package imports and same-package type references. Go analysis uses package imports and repository `go.mod` module paths. Runtime imports in Python, Java build classpaths, and Go build tags and same-package symbol references can leave gaps.
- For JavaScript and TypeScript, runtime imports, type-only references, resolved function calls, and inferred data flow use distinct relationship types. Static value tracing covers common assignments, property reads, direct call arguments, and returns. Dynamic dispatch, mutation, branches, and missing dependency declarations can leave gaps.
- Role labels are heuristic and show their evidence in the inspector. The structural impact count walks reverse dependencies and deduplicates files and modules. High impact marks files with at least four reachable runtime dependents across two or more modules. Type-only reach is counted separately.
- Search ranks repository paths, names, symbols, and summaries. A query containing “flow” opens the matching file’s call graph. Architecture history and orphan reports are outside this version.

## AI summaries

Set `OPENAI_API_KEY` before starting to enable evidence-based summaries for inspected modules and files. Optional `OPENAI_MODEL` defaults to `gpt-4.1-mini`. The server sends bounded repository metadata, source documentation where available, and nearby relationship evidence to the configured model. Summaries are cached using the evidence, commit, model, and prompt version. The server validates source citations against the evidence supplied to the model. Without an API key, or when the model response is unavailable, the UI uses labeled source or static summaries.

## API

- `POST /api/analyses` accepts a JSON body with `url` and returns a job `id`.
- `GET /api/analyses/:id` returns job status or completed snapshot metadata and coverage.
- `GET /api/analyses/:id/graph` returns the graph and onboarding path. Optional `node`, `depth`, and `kind` query parameters return a scoped neighborhood. Optional `group` selects the onboarding start module.
- `GET /api/analyses/:id/summary?node=...` returns the component summary.

Run `npm test` to check import direction, alias and package resolution, type-only impact, cycle handling, computed calls, onboarding, and the request-to-storage value trace.
