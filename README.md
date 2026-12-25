# NEXUS: infrastructure dependency map

A map of the physical internet that you can break on purpose. Scrolling over a dark Earth reveals a network layer by layer: power
plants, substations and fuel pipelines, then submarine cables and land links, then landing stations, data centres and ports.
Moving dots show the traffic. The story then hands over to a resilience workspace on the same globe. There you can select a cable,
cut it, and watch traffic reroute under capacity limits. You can see which alternate paths run hot, escalate to the worst next
facility failure, and generate a resilience report with remediation options ranked by benefit per dollar.

Built from blueprint 07 of the *Motion-First Interactive Product Engineering Build Book (Volume V)* as a **vertical slice**: the
demo scenario is built end to end on the book's stack. The parts that are not built are listed under
[Not built, and why](#not-built-and-why).

**The network is synthetic.** The places are real coastal cities (approximate public coordinates, so the map reads correctly).
Every cable, station, substation, data centre, owner, capacity, route and dependency is invented. This is not a map of real
infrastructure and makes no claim about any real system.

- Live sandbox (static, runs entirely in your browser): https://mrrishit909.github.io/projects/nexus-infrastructure-map/demo/
- 2 min 6 s captioned recording: [`docs/video/demo.mp4`](docs/video/demo.mp4)
- Case study: https://mrrishit909.github.io/projects/nexus-infrastructure-map/

## Run it

```bash
docker compose up --build -d --wait   # web :8491, API :8490, Postgres :55490, mail sink :8492, OTel collector, generator
make test                             # 37 unit + API tests in Docker against a throwaway Postgres
make e2e                              # 8 Playwright journeys against the static export (needs Google Chrome)
make load-test                        # reads, path queries and full scenario runs against a running API
make seed | make reset | make record  # regenerate data (2,000-year Monte Carlo, ~1 min) / wipe and reseed / re-record the video
```

Open http://localhost:8491. This is the same site as the public sandbox, but built against the API. Each scenario you run there is
also saved, run and audited through the API, and a summary e-mail lands at http://localhost:8492. The
demo tokens are for local use only:
- `meridian-analyst-demo`: a telecom tenant with a private layer
- `meridian-viewer-demo`: read-only
- `harbor-analyst-demo`: an insurer tenant with no private assets, used to test isolation

## The demo, step by step (blueprint section 17)

1. **Reveal infrastructure layers.** Four scroll chapters show a dark Earth, then power (31 plants, 44 substations, 6 pipelines),
   then telecom (31 submarine cables carrying 3,665 Tbps each way, 16 land links, 31 landing stations), then 41 data centres and
   17 ports. The network has 380 dependencies. Over 2,000 simulated years of random failures, it loses or delays about
   **85,667 Tbps-hours of traffic a year** (90% interval 83,671–87,662).
2. **Select a submarine cable.** Selecting NX-14 Red Sea North (210 Tbps each way, by search or by clicking the globe) flies the
   camera to it, globe to region, keeping north up. The dependency arcs show it needs power at both landing stations.
3. **Cut it.** The cascade engine runs 48 hours.
4. **Traffic reroutes.** Capacity-aware routing serves all 1,265 Tbps of demand by moving Europe–Asia traffic onto the West
   Africa route. NX-09 runs at 88% and NX-08 at 87%, both into their 20% reserve. Latency rises: Frankfurt→Jeddah goes from
   29 ms to 229 ms, and Marseille→Singapore from 73 ms to 154 ms.
5. **Overloaded alternate paths.** Plain shortest-path routing (no traffic engineering) would push four links to 180–212% of
   capacity. The capacity-aware router keeps every link at or under 100%; it never exceeds it, and the tests check that after
   every single-cable cut.
6. **Escalate to a secondary facility failure.** The engine tries each of the 19 substations that are a landing station's only
   grid feed, on top of the cut, and picks the one that degrades the most traffic: **Bude substation A** (14,530 Tbps-h, ahead
   of Lisbon at 14,063 and Lagos at 13,504). Bude's landing station runs on generators for 12 hours. At hour 13 it goes dark and
   takes two transatlantic cables (NX-01, NX-03) and the London land link with it. **145 Tbps cannot be carried** and six links
   are full. Over the 48 hours, degraded traffic rises from 11,534 Tbps-h (cut alone) to 14,531.
7. **Resilience report.** Seven remedies are each tested on this scenario and on 1,000 simulated years. The years are paired:
   the same random failures hit both variants, so the difference has a tight interval.

   | Remedy | Cost | Less per year (Tbps-h) | Per $M | This scenario |
   |---|---|---|---|---|
   | 72-hour generator fuel at every single-feed landing station | $9M | 2,494 (2,271–2,716) | 277 | −2,997 |
   | Marseille landing station onto substation B | $3M | 671 (498–844) | 224 | 0 |
   | New 150 Tbps Jeddah–Mumbai cable | $240M | 24,700 (22,896–26,504) | 103 | +124 |
   | Second feed for Bude | $5M | 61 (42–79) | 12 | −2,997 |

   The cheapest full fix *for this scenario* is Bude's second feed ($5M), which removes the whole 2,997 Tbps-h the escalation
   added. But it is worth only 61 Tbps-h in a normal year, because Bude's substation rarely fails. Generator fuel everywhere
   ranks first per dollar, and the new cable buys the most in total. The report also lists the most critical assets (failure
   rate × impact) and the minimum cuts between regions; for example, Europe → East Asia is 530 Tbps across three links. It
   exports to JSON or prints to PDF.

The URL tracks the state. For example, `?fail=NX-14,SUB-BUD-A@1&t=14&view=report` reopens the report with the scenario at hour 14.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js + React UI<br/>store = source of truth] --> MO[packages/motion<br/>state machine + tweens]
    MO --> R3F[React Three Fiber<br/>dark Earth, fat lines,<br/>traffic pulses, facilities]
    UI --> WK[Web Worker<br/>cascade, rerouting,<br/>escalation, remedies]
  end
  UI -- static --> FX[(fixtures:<br/>network, analysis)]
  UI -- api mode, packages/sdk --> API
  subgraph Docker
    API[Fastify API<br/>OpenAPI 3.1, idempotency,<br/>audit chain, rate limits] --> PG[(Postgres 16<br/>RLS: shared + private layers)]
    API --> MAIL[Mailpit]
    API --> OTEL[OTel collector]
    GEN[generator] --> FX
  end
  WK & API --> DOM[packages/domain]
```

| Piece | What it does |
|---|---|
| Network generator | 31 real coastal cities, each with a landing station, one or two substations, a plant, and optionally data centres and a port. Has 31 cables with sea waypoints, 16 land links, 6 pipelines and 48 directed demands. Big metros get two substations that also feed each other; small landing towns get one substation feeding everything. Those are the hidden single points of failure. |
| Graph algorithms (`graph.ts`) | Dijkstra (binary heap), Dinic max-flow with min cut, min-cost flow by successive shortest paths with Johnson potentials, and Brandes edge betweenness. |
| Routing (`flow.ts`) | Capacity-aware: demands largest first, each a min-cost flow on the capacity left. A first pass keeps every link under the 80% engineering target, and a second lets what did not fit use the last 20%. This is a sequential multi-commodity heuristic, not an optimum. Naive: each demand on its single shortest path, ignoring capacity. A conservation check verifies in − out = sent − received at every node. |
| Cascade (`cascade.ts`) | Event-driven over time. An asset needs every one of its dependency groups. A group holds while up members carry ≥ 25% of its weight, so one of two feeds is enough and a plant outage alone does not black out a substation with a grid tie. Losing power starts the generators (3% fail to start, decided by the seed), and when their fuel runs out the asset fails. Repairs restore. Each instant is the fixed point of "up if not failed and every group satisfied", which handles mutual-feed cycles. Every failure records its cause. |
| Scenario + escalation (`scenario.ts`) | Routing at every state, cached by which telecom assets are down. Degraded traffic counts unserved Tbps in full and delayed Tbps in proportion to extra latency (full weight at +100 ms). Escalation tries every single-feed substation. |
| Resilience (`resilience.ts`) | Monte Carlo years with Poisson failures (cables at 0.1 per 1,000 km a year, a typical order of magnitude) and lognormal repairs, using common random numbers per asset so variants can be compared. Also criticality = rate × single-failure impact, with redundancy shown (link-disjoint routes; other feeds); min cuts between regions; and seven remedies evaluated paired by year. |
| `apps/web` | Intro chapters over a persistent canvas. Fat lines (`Line2`) with width by capacity, colour by state and dashes when down. Traffic dots move in the direction of flow, their count proportional to load. Critical links get a slow 0.1–0.6 Hz brightness rhythm instead of an extra colour. Facilities get shape by type and colour by state. Selection shows dependency arcs. Also: command palette, keyboard, deep links, list view, a failure lab (engine crash, GPU loss), tenant layer, telemetry HUD. |
| `apps/api` | `/v1/assets`, `/v1/assets/{id}/dependencies`, `/v1/scenarios`, `/v1/scenarios/{id}/run`, `/v1/scenarios/{id}/events`, `/v1/path/criticality`, `/v1/regions/{id}/resilience`, plus `/v1/network` and `/v1/analysis`. Mutations take Idempotency-Keys. Errors are structured; there are RateLimit headers, a hash-chained audit log (canonical JSON), `/metrics` with p50/p95/p99, OpenTelemetry HTTP and Postgres spans, and an e-mail per scenario run. |
| Postgres | `infrastructure_assets`, `dependencies`, `scenarios` and `simulation_events` from section 5, with tenant_id added. Row-level security: shared rows (tenant NULL) are readable by everyone, private rows only by their tenant, and writes only to your own. Scenarios and events are tenant-only. `NULLIF(current_setting('app.tenant'), '')` makes a pooled connection's empty setting mean "no tenant", not a cast error. |

## Motion system (sections 3, 9, 15)

- **Motion follows state.** The store holds failures, the scenario result, the scrubbed hour and the selection. The journey
  machine picks the view, and the scene draws the stage in force at that hour. A scenario is computed in the worker before
  anything animates, so playback only moves the clock through precomputed states.
- **What moves means something.** Dots carry traffic in its direction, and their number shows the volume. A dashed grey line is
  a down link; amber is a link in its reserve, red a full one. Critical links breathe slowly (0.1–0.6 Hz by rank), so
  criticality is not shown by colour alone. Camera flights go globe → region → facility, the short way round, north up.
- **Reduced motion** (OS setting, toggle or `?rm=1`): no autoplay, no camera travel, no moving dots and no rhythm. States change
  instantly, and every number stays. An e2e test runs the flow this way. **Pause** stops time and all tweens.
- **List view** has tables of every asset (state, capacity, load) and the event log. It is also the fallback without WebGL or
  after a GPU context loss.
- **Keyboard:** ⌘K / `/` search, C cut, R run, E escalate, Space play, ← → hours, L list, M reduced motion, P pause, Esc back,
  Alt + arrows to turn the globe.

## What the tests check

| Test (section 16 item) | Result |
|---|---|
| Graph consistency and cycle handling | Ids unique, dependency ends exist, links join landing stations. Mutual-feed substation pairs neither loop nor fail spuriously, and dependents() is cycle-safe. |
| Capacity conservation during rerouting | After every single link cut: no link above 100%, in − out = sent − received at every node (error < 1e-6). The baseline sits at ≤ 80%. |
| Deterministic replay with fixed seeds | Same failures + seed → identical events and stages. Generator start failures change with the seed. The API re-run stores identical events. The UI's crash recovery replays to the same digest. |
| Performance on a million-edge synthetic graph | 200,000 nodes and 1,000,000 edges: model build + propagation 2.4 s, Dijkstra 0.6 s. |
| Visual tests for propagation and reroute | Baselines of the layer reveal, the reroute after the cut, the cascade at hour 14 and the report (headless Chrome, Metal). |
| Authorization for private asset layers | The other tenant cannot see the private assets (API and SQL), cannot fail them (404) and cannot insert into another tenant's layer (RLS error). Plus the authz matrix: anonymous, unknown token, viewer, operator. |
| Algorithms | Max-flow equals min cut, min-cost flow matches a hand-solved case, Dijkstra and betweenness on known graphs. Monte Carlo is reproducible, sampled failure counts match the rates, and the remedy ranking is ordered with intervals. |
| Coverage | 99% of statements in domain + motion (threshold 85%). |
| Playwright (8) | The section 17 walk with deep-link restore; reduced motion; keyboard only; engine crash → restart → identical replay; GPU context loss → list view → restore; tenant layer; performance; visual baselines. |

The visual baselines are macOS renders, so `tests/e2e/visual.spec.ts` runs on macOS only and skips on Linux CI, where other system fonts and software WebGL change a few percent of the pixels. The frame-rate and load-time budgets in `tests/e2e/performance.spec.ts` depend on the hardware, so they are enforced on local macOS runs only; on CI the spec still runs and records them.

## Performance and observability

- Browser (headless Chrome with Metal, i.e. a real GPU): **60 FPS**, p95 frame 17.1 ms, 0 dropped frames, with every layer and
  traffic pulse on. Interactive 204 ms on localhost; a 48-hour scenario takes 5 ms in the worker; 1.5 MB of JavaScript
  (uncompressed). See `docs/performance-e2e.json`.
- API on one process, on a laptop shared with other builds (`docs/load-test.json`):
  - reads: 2,386 req/s, p95 17.5 ms
  - path criticality (max-flow + one max-flow per link): 1,115 req/s, p95 69 ms
  - full scenario runs (cascade + rerouting at every state + storing events), 8 clients: 202 per second, p95 79 ms
  - all with 0 errors
- Traces: the browser sends `traceparent`, the API logs it on every line, returns it in error bodies and exports spans to the
  collector.

## Tradeoffs

- **One process instead of ten services.** The services the blueprint lists (asset registry, dependency graph, geospatial,
  simulation, routing, scenario, risk, event stream, reporting, identity) share one in-memory graph. The book warns against
  services that wrap one table.
- **The engine runs in the browser too.** The same TypeScript domain package powers the worker and the API, so the public demo
  needs no backend, and the API's results are the sandbox's results.
- **Sequential min-cost routing**, not an optimal multi-commodity LP. It is fast enough to recompute at every cascade state (a
  few ms) and never exceeds capacity, but a different demand order can give somewhat different loads.
- **Degraded traffic as one number** (unserved in full, delay weighted up to +100 ms) makes remedies comparable. The weighting
  is a choice; the report shows unserved Tbps separately.
- **Synthetic failure rates** are of realistic order (cable faults per 1,000 km a year, substations a few percent a year) but
  not fitted to any operator's history, so the yearly figures are only as good as those settings.

## Not built, and why

- Real cable maps or facility data: the book requires demo mode on synthetic or redistributable fixtures, and real routes with
  invented dependencies would read as claims about real systems.
- Neo4j/TigerGraph, PostGIS, Kafka, ClickHouse, Redis, MinIO: the graph fits in memory (217 assets; the million-edge test shows
  headroom), geometries are GeoJSON in JSONB, and nothing needs streaming or a separate analytics store at this size.
- Kubernetes simulation workers, Terraform, cloud deployment, canary releases, SBOM/signing: no cloud account. The public
  deployment is the static export on GitHub Pages; `.github/workflows/ci.yml` runs audit, type-check, unit + coverage and
  Playwright.
- OIDC/SAML, MFA, billing: demo bearer tokens with roles stand in for identity.
- Enterprise asset import (the private layer is seeded, not uploaded), live event streaming over WebSocket, chaos testing of
  the database, SLO burn-rate alerting, KTX2/glTF assets.

## Layout

```
apps/web          Next.js site (intro + sandbox), scene, worker, UI
apps/api          Fastify API, migrations (RLS), seed
packages/domain   network, graph, routing, cascade, scenario, resilience + tests
packages/motion   state machines, tweens + tests      packages/telemetry  Web Vitals, FPS, GPU      packages/sdk  typed client
data/simulators   generator      data/fixtures  network, analysis, provenance
tests/e2e         Playwright     tests/performance  load test      infra  Dockerfiles, nginx (CSP), OTel collector
docs              OpenAPI, load and performance results, video
```
