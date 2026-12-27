# PlanBuddy — Log

## 2026-12-27 - v1.15.0: interviews in rounds of four tappable questions

Onboarding asks four tappable questions at a time, shows its assumptions (Yes / Sometimes / No) and offers the first plan after each round. Memory has the same interview by topic. Adaptive question choice, switch INTERVIEW_ENABLED, migration 0022_interviews.sql. The interview uses the interface language (English today; Portuguese texts are kept).

## 2026-12-27 - v1.14.2: Workflow request budget and job recovery

A plan on v1.14.1 consumed the Free Worker invocation's external request quota before its save and failure steps could open Neon connections. Cloudflare documents a limit of 50 external subrequests per Free invocation. Adjacent steps can share an invocation, so the budget allows the entire Workflow to run together. [Workflow rules](https://developers.cloudflare.com/workflows/build/rules-of-workflows/) · [Workflow limits](https://developers.cloudflare.com/workflows/reference/limits/) · [Worker limits](https://developers.cloudflare.com/workers/platform/limits/)

Exploration now allows eight model turns and three live searches, down from 16 default or 20 maximum turns and five searches. Each live search can try three Overpass mirrors. The Workflow checkpoints the search allowance and discovered places. The final turn directs the model to submit a route from its evidence. On exhaustion the shortlist and deterministic composer can use the catalogue and discovered places. The validator, scoring and stop counts are unchanged. Only the top two ranked candidates get new photos, and a second fallback scoring pass uses existing photos.

Each step that needs Neon lazily checks out one WebSocket client. Its SQL reads and writes share that client and the step closes it. The parsed catalogue is reused within the current execution and reloaded lazily after a resume. Progress writes occur at stage changes. Cold and stale catalogue refreshes share a 3.5-second deadline across the mirrors, with all I/O awaited inside the step. A failed refresh can still use the existing stale catalogue. The Workflow batches provider usage in one replay-safe insert.

| Phase | Conservative external attempts in v1.14.2 |
| --- | ---: |
| Claim | 1 Neon WebSocket |
| Context | 1 Neon, 1 forecast, 1 OmniBuddy context read |
| Catalogue | 1 Neon, 3 Overpass mirrors on a cold or stale cache |
| Agent | 1 catalogue Neon, 8 OpenRouter calls, 9 Overpass mirrors |
| Shortlist | 1 Neon, 1 OpenRouter |
| Compose | 1 Neon, 4 OpenRouter including validation and reasoning retries |
| Deterministic and quick drafts | 1 catalogue Neon |
| Scoring and enrichment, both passes | 2 Neon, 4 Wikimedia lookups |
| Atomic save | 1 Neon |
| Failure or chat follow-up | Up to 2 Neon |
| Batched usage | 1 Neon |
| Combined | 44 |

Route checks use local distances. Map links are assembled locally. There are no separate route, web search, push or OmniBuddy write requests in the Workflow. The weather, model, Overpass, Wikimedia and OmniBuddy HTTP paths avoid automatic redirects. SQL sent over an open socket adds query traffic but no additional socket handshakes. The new-job HTTP request and the hourly cron run separately.

A representative warm-catalogue run with four agent turns, one Overpass attempt, a forecast, two photo lookups and no linked OmniBuddy comes to about 24 external attempts on v1.14.1 and 15 on v1.14.2, assuming three concurrent Neon sessions for the old context step. The maximal-exploration fixture against archived `eef187f` attempted 87 (49 Neon sockets and 38 fetches), failing the 44-attempt assertion. The same fixture on v1.14.2 recorded 27 (7 sockets and 20 fetches), saved the same five-beat itinerary shape with five distinct OpenStreetMap destinations, and wrote nine model records in one insert. Partial replay exercised the remaining turns after the live-search allowance was spent. Repeating the usage checkpoint produced no duplicate batch. An injected catalogue socket failure stopped exploration after one model call and saved the quick plan in 11 modeled attempts. The old code had no whole-run guard and could also spend requests on redirects, cold catalogue loads and retries.

Status polling, active lookup and new requests recover queued or running jobs after 15 minutes without progress. The previous enqueue sweep could be bypassed by idempotency and early active-job checks, and status polling depended on the next hourly cron. The recovery update rechecks the status and timestamp atomically. Save locks the job row before writing candidates or incrementing the generation count, so a failed job cannot be revived by a late Workflow and a replay cannot save a second plan.

No new migration. The existing `0021_ai_usage.sql` is used. Node tests use mocked HTTP transports and a Neon Pool double with real PGlite SQL. Live Worker execution still needs to confirm Cloudflare request accounting, Neon handshakes, CPU behaviour and observed plan completion under load.

## 2026-12-27 - Plan generation recovery and AI usage accounting

The owner's plan stopped in `generate-1` at “Finding stops around …” after 40 seconds elapsed. The catalogue lookups normalized and searched venue text, checked constraints and recomputed distances on each tool call. Planning now indexes eligible venues once per agent run and uses a spatial filter before calculating exact walking distances. Workflows checkpoint context, the catalogue reference, each agent turn, composition, scoring and enrichment, and the atomic save separately. Failed agent and composition steps log the original error and try the deterministic catalogue planner. If that path exceeds its budget or cannot find a valid route, a separate step can deliver the quick deterministic plan.

On the bundled 11,185 Lisbon venues, the offline Node CPU benchmark against `0ef1b28` measured 60.07 → 13.76 ms for four restaurant searches and four stop lookups, including index construction. Lookups after indexing took 2.18 ms. A warm JSON parse took 5.30 ms, normalization over the whole catalogue took 13.33 ms, and one home-distance scan took 0.61 ms. Shortlisting took 19.82 → 15.87 ms and deterministic catalogue planning took 52.24 → 25.56 ms. Zod, filtering and scoring, and enrichment each measured below 0.6 ms per candidate. Wikimedia I/O was mocked. Run `npx tsx scripts/benchmark-route-agent-cpu.ts` to reproduce the measurements and compare results.

Migration `0021_ai_usage.sql` stores provider-reported model, tokens and cost in one best-effort batch per request or AI step. It groups plan steps by job ID and keeps web-search costs attributable to the chat message that triggered them. `npx tsx scripts/usage-report.ts` reads cost per user, UTC month and feature. Its averages use observed operations with complete recorded costs. Apply the migration before deploying. Local tests covered runtime failures, save replay, catalogue parity, chat and plan usage, and insert failures. Cloudflare Free execution still needs verification after deployment.

## 2026-12-27 - v1.14.0 (fix): old Argon2id accounts are told the truth at login

Accounts made on the old Node server carry Argon2id hashes, which the Worker cannot verify: the right password was refused as "invalid". A pure-JS check was built and measured on the real Cloudflare Free plan: 7 of 11 runs killed (error 1102), so it was dropped. Such an account now gets "this account needs a new password" in the user's language (`code: needs_new_password`, logged); this tells that one email it has an account, which signup already does with its 409. New hashes are always bcrypt, also on the old server. Diogo's account was moved to bcrypt the same day; one other real account and 23 test accounts still have the old format. Live address in docs, defaults and the wikimedia User-Agent is now https://planbuddy.dmc-apps.workers.dev.

## 2026-12-26 - v1.13.3 (fix): shorter web answers

Real questions with the real model (4 of 4 answered with sources). One answer went over the 1200 characters the app accepts and cost a second call; web answers are now asked to stay under 900.

## 2026-12-26 - v1.13.2 (fix): confirmed allergies always reach the planner

Entries confirmed after a web answer were stored but left out of planning, so a confirmed allergy was silently ignored. They now count like any other; web-origin text is saved only as a short plain label (80 characters, no links or markup).

## 2026-12-26 - v1.13.1 (fix): web search review fixes

Buddy chat web search only. The one-click plan is back exactly as on main (one fast model call, `quickPlanQualityIssue`, `generateQuickFallback`); `git diff origin/main` shows no change in `src/server/plans`, `resolver` or the plan prompts. Dead Gemini code stays removed: `geminiPlaces.ts` (only reached from a commented-out block and its own test), the `GEMINI_*`/`GROUNDING_MODEL_ID` env keys and the render.yaml key. Search queries now have private parts removed instead of being refused (`sanitizeSearchQuery`); source links keep their query string and lose only the hash and utm_/fbclid/gclid; search timeout is 20 s; after a web answer a preference is saved only when its words were typed by the user, and anything confirmed from a web turn is stored with source `web` (migration `0020_web_origin.sql`) and left out of planner and prompt reads. `scripts/live-search-check.ts` runs 4 questions against the real provider with no database (needs `OPENROUTER_KEY_FILE`; not run here, no key on this machine). Migrations `0019` and `0020` must be applied before the Worker is deployed.

## 2026-12-14 - v1.12.4 (fix): Buddy chat sees the conversation (chat-agent P16)

Diogo: his agents ignore previous questions. `chatRespond` carried only the new message plus the app snapshot, so "and how much is it?" was answered as a first message.
Now every chat call carries the last 6 turns of the same session, read server-side from `chat_messages` (or `plan_chat_messages` for the plan dock) before the new message is stored, so a refresh or restart keeps them. The system prompt has the continuity rule; the other-Buddies hub lookup uses a standalone query (short follow-up anchored to the previous user turn). New `src/server/chat/continuity.ts`; test `tests/integration/followup.test.ts`. No rolling summary: sessions are capped at 40 messages (`MAX_MESSAGES_PER_SESSION`), and 6 verbatim turns plus the app snapshot cover the thread.

## 2026-10-11 - v1.12.2 "Thor" (infra): plan-chat composer ported (regression fix)

Reported right after the cutover went live: browsers now redirect to the
Worker, and `/api/plan-specs/:id/chat` + `/chat-action` (the "Edit this
plan with Buddy" composer) were still 404 there — a real loss of plan-
editing for anyone hitting the Worker. Ported the same way as moment/
chat: extracted the business logic into `plan-chat.service.ts` (zero
express imports; `plan-chat.routes.ts` is now a thin Express wrapper),
and extended the PlanGenerationWorkflow's params with an optional `edit`
directive (carries the original candidate's id, not the full object,
since Workflow params must be JSON-serializable; the generate step
re-fetches it).

Caught on the first live test: the edit itself worked (job succeeded,
plan's meal stop actually changed), but the chat thread never got its
narrated "I changed the meal stop and kept the two other stops..."
follow-up — because that line was written by jobs.ts's `execute` closure
on the Node path, and the Workflow's generate step is generic (shared
with plan-specs/moment, neither of which has a chat thread to write to).
Fixed by adding a `planChatFollowUp` field to the Workflow's params; once
generation succeeds, the Workflow itself writes the completion message,
parameterised by which plan-chat action (show_another/edit) and edit
mode asked for it.

Live-verified end to end on the real Worker: generated a plan (33s),
asked the composer twice to change the restaurant — both got a 202 +
background job (2s and 6s to complete, the deterministic edit-
preservation path rather than a full recompose), the candidate's meal
stop changed both times, and the second time the chat thread correctly
showed the narrated completion message. Test account and data deleted
after. Full Node suite (44/433) and Worker tests still green.

### Lesson
A Workflow step that's reused across several callers (plan-specs,
moment, plan-chat) will silently drop whatever side effect only ONE of
those callers needed, if that side effect lived in the Node-only
`execute` closure instead of the shared step itself. Porting "the
generation call" is not the same as porting "everything the generation
call used to trigger" — worth explicitly diffing against the full
original handler, not just the part that obviously maps to runGeneration.

## 2026-10-11 - v1.12.1 "Thor" (infra): Cloudflare Worker cutover

Ported the live app from Render (Node/Express, one long-lived process) to a
Cloudflare Worker `planbuddy` on the Workers Free plan, across 8 phases
(`sdlc/005-cloudflare-worker/plan.md`): Worker skeleton + Neon driver +
auth; every CRUD/read route module; a Workflow for plan generation; the
two sweeps as Cron Triggers; the Buddy Contract; moment/chat/shares
(ported ahead of cutover once it became clear leaving them 404 would
break the live one-click home-page UX); a DB-backed rate limiter (fixing
a real bypass an automated security review caught — the Worker's
per-isolate in-memory limiter shared nothing across isolates); and
finally this cutover: Render now 302-redirects browser page loads to the
Worker while continuing to answer `/api/*` and `/healthz` directly, and
is not suspended or deleted.

Two live findings worth remembering: (1) Neon's HTTP `neon()` driver
silently ignores a libpq `options=-c search_path=...` hint — `Pool`
over WebSocket honors it, so that's what db/client.ts uses; (2) a Pool
must never be cached across Worker requests ("Cannot perform I/O on
behalf of a different request"), and a single unit of work that makes
many DB calls (one Workflow step, one plan generation) must pool its
OWN connection via `withPooledDb()` or it burns one subrequest per
query and can trip the 50-subrequest/invocation Workers Free limit —
exactly what happened on the first real generation attempt, fixed in
the same session.

Not ported: `/api/plan-specs/:id/chat(-action)` (the in-plan "Edit this
plan with Buddy" composer) — needs the Workflow's generate step
extended to carry an edit directive, not done yet. Everything else was
live-verified against the real Neon DB with disposable test accounts
created and deleted in-session, including one real end-to-end plan
generation, a real Buddy Contract signed request/replay check, and the
rate limiter's 429 at the 21st request in 60 seconds.

Full Node suite (43 files / 431 tests) and 22 new Worker-native
fetch-handler tests all green.

### Lesson
Importing an Express `Router()`-based file into a Worker bundle doesn't
just add weight — it can crash the Worker outright at module-eval time
(body-parser/iconv-lite called `require_streams` that doesn't exist in
workerd), with no indication from a successful `wrangler deploy --dry-run`
build. The fix pattern that worked every time: extract the pure business
logic into a sibling file with zero Express imports, leave the original
file as a thin Express wrapper, and have the Worker only ever import the
extracted file.

## 2026-10-08 - v1.12.0 "Thor": connect-with-login (Buddy Contract v1.1 addendum)

POST /api/buddy/connect gained the OmniBuddy hub's "ask for that Buddy's own login" fallback: when the hub cannot auto-link (an existing account it never verified), it now asks the user for PlanBuddy's own email+password and forwards them in `login: {email, password}`. PlanBuddy verifies with its own `/login` password check (`verifyPassword`, `src/server/auth/passwords.ts`), never creates an account on this path, and links that account directly. Same 401 `bad_login` for wrong password / unknown email / malformed login (no account enumeration; a dummy bcrypt hash keeps timing constant when the account doesn't exist). Per-login.email throttle: 5 failures / 15 min -> 429 `too_many_attempts` (new table `omni_connect_login_fail`, migration 0017, same bounded-sweep design as the existing `omni_bad_sig` IP throttle). Password is never logged, stored or echoed back.

3 new tests in `tests/integration/omniConnect.test.ts` (bad_login, success-with-login on a pre-existing non-hub-verified account, too_many_attempts); full suite green.

Live-verified against the real OmniBuddy hub (test account) end-to-end: wrong password -> 401 bad_login; fresh link code + right password -> 200 ok:true and hub `/api/buddies` shows planbuddy "linked"; the manual "paste an OMNI- code" path (no login) still works unchanged.

## 2026-10-07 - v1.11.0 "Itachi": the agent searches the live map on the day

New agent tool live_search_places: a small-radius OpenStreetMap query at request time (restaurants by cuisine/name up to 12 km, stops up to 3 km), merged into the catalogue for that plan so ids validate like any other. Capped at 5 calls per plan, stops after 2 empty results (public Overpass mirrors return HTTP 500/504 often), 8 s per mirror. Agent step limit raised to 14. The 60 km cached catalogue stays as the fast base because a full area query takes over 30 s and has been failing on the mirrors since 2026-10-06.

## 2026-10-07 - v1.10.1: the bundled Lisbon snapshot no longer counts as fresh

The place catalogue is OpenStreetMap data cached in Postgres (7-day TTL, background refresh). The bundled Lisbon JSON (July 2026) only seeds a cold cache, but it was stamped as fetched "now", so it stood for a week. It is now stamped as stale and a live OSM refresh starts straight away. OSM has no closure data, so a closed venue can still appear until its OSM entry is fixed.

## 2026-10-07 - v1.10.0 "Kakashi": the plan maker reasons and uses tools

Plans felt dumb because the planner was a one-shot, reasoning-off call over a fixed shortlist. It is now a DeepSeek tool-calling agent with reasoning on: it reads the profile and history, searches the 11k-place catalogue with several queries, inspects walkable stops, checks the route against server rules and submits. Fallbacks unchanged.

## 2026-10-07 - v1.9.2: Sunday keeps its own morning clock

enrich.ts forced every beat to start after the previous one ended, so Sunday 10:30 was pushed to Saturday evening. Beat-time normalisation now restarts at each Saturday/Sunday boundary.

## 2026-10-07 - v1.9.1: weekend extras stay walkable and in order

Extra stops are capped at 3 km from the previous stop; Sunday opens near Saturday's meal at 10:30, so Saturday items are never listed after Sunday ones.

## 2026-10-07 - v1.9.0 "Goku": plans are no longer locked to three stops

Plan length now follows the time covered: tonight 3, afternoon 4, a day 5 (ending in dinner), a weekend 7 (Saturday and Sunday labelled). Extra stops come from the real catalogue within walking distance of the previous one; short catalogues just yield fewer. Schema allows up to 10 beats, quality gate 3-10, prompts say 3-8 sized to the time. Retime of an already-saved 4+ beat plan falls back to a fresh proposal (retime.ts still 3-beat). Tests in catalogPlanner.test.ts.

## 2026-10-07 - v1.7.1: fun profile quiz visible, hunches stop dying after 6 plans

Quiz rendered below the Home base and distance cards, off-screen, so the button looked dead; Memory now shows the quiz alone while it is open. Hunches were auto-dismissed after 6 plan generations without evidence (every regeneration and New plan counts); threshold now 30 (hunches.repo.ts). Already-dismissed hunches are not revived.

## 2026-10-07 - v1.7.0 "Spider-Man": add people/pets on Memory, smarter Buddy chat

Memory page now has an add person/pet form and a remove button (owner protected). Chat acts on stated facts ("I have a dog called Luke" adds the pet) and no longer claims it can build plans: new `new_plan` action signals the client, which starts the Planner worker via Home (`planbuddy:new-plan`). Test added in appAssistant.test.ts.

## 2026-10-07 - v1.6.4: bound the failure-counter table

omni_bad_sig stays one row per IP (upsert) and is now swept every 500 writes or 30 s: expired windows deleted, then a hard 20,000-row cap evicts oldest first. Counter errors are caught, so a full or broken table can never fail a valid signature or turn a rejection into a 500. 2 new tests.

## 2026-10-07 - v1.6.3: third security pass

Bad-signature counter is now a persistent atomic table (omni_bad_sig, migration 0015) keyed on the trusted proxy hop (req.ip, trust proxy 1) and checked only on the failure path; replay expiry uses one clock (server now + 2x skew + margin) and housekeeping uses the same app clock. 3 new tests; full suite 365 passed.

## 2026-10-07 - v1.6.2: second security pass

Bad-signature throttle moved after verification and keyed per IP (valid signatures never blocked); replay claim is one atomic insert with expiry from the signature's own timestamp; hub response read is streamed with a byte cap before parsing, push batches capped, signed bodies capped at 16kb before parsing (413). 5 new tests.

## 2026-10-07 - v1.6.1: Buddy Contract security fixes

Fixed prompt injection from hub text, signature replay (omni_seen), unscoped tombstone deletes, plaintext link secrets, hub URL/secret exfil, error leakage and body validation. 10 new tests in omniContract.test.ts; lint, typecheck, build and all test files green file by file.

## 2026-10-07 - v1.6.0 "Naruto": Buddy Contract v1 (OmniBuddy)

Added /api/buddy/{health,card,act,suggest,link}, signed requests (HMAC over ts.body), memory push to the hub and the other-Buddies prompt block. Safety/health memories never family-visible. Link route answers `{ok:false}` 401 to cookie-less callers while keeping the same-origin guard for cookie-bearing ones (a classifier refused removing the guard, correctly). Tests: omniContract.test.ts (10), memory/appAssistant/moment/auth/plan + unit/contract suites green file by file; OmniBuddy contract-check conformant against a local server.

## 2026-10-07 - v1.5.0 "Trunks": New plan always available

Faro cause: home base was set to Faro. Diogo named the goal "zero click". Added an always-visible New plan button (Home header) backed by `fresh` on POST /api/moment; test in moment.test.ts.

## 2026-10-07 - v1.4.3: Faro plan for a Lisbon user, planner vs chat

Diogo kept seeing a Faro weekend plan while living in Lisbon. Reuse key ignored the home base and the distance of the stored plan; both now checked (`fingerprint.ts`, `tryReuse`). Separated roles: Buddy chat reads plans and worker progress through the snapshot but never builds them; the Planner worker (jobs queue) does.

## 2026-10-07 - v1.4.0 "Vegeta": Buddy answers and changes anything in the app

Diogo: chat broken on Memory ("Editing this plan", answered "I'm focused on this plan" to a circle question) and wanted it to answer app questions and change any setting. Root cause: `PlanFocusContext` kept the last plan focused after leaving /plan, so the dock used the plan-only lane. Fix: plan lane only when `/plan` is in view and focus cleared on unmount; everything else goes to a unified assistant (snapshot + actions + undo). Also fixed Memory's distance sliders ignoring server-side changes. Lesson: a script that types then presses Enter can miss the send; click the send button when verifying.

## 2026-10-05 - v1.3.0-1.3.1 "Goku": user distance setting, progressive Home, stop quality (1.3.1: stronger closeness preference)

Read real production output as the canary (Fri 19:00, Sat 11:00, Wed 14:00, 5 "show another" each, `scripts/live-read.mjs`). Defects found: museums at 21:05, fountains and a prison fort as stops, a Portuguese-language title, Trafaria picks needing a ferry. Fixes: `stopUnsuitable` in catalogPlanner (evening = no activity venues; name blocklist), picker prompt (prefer closer, opening hours, English). Distance: migration 0012 `travel_day_km`/`travel_weekend_km`, `PUT /api/auth/travel-preferences`, `radiusForScale`, radius in the moment fingerprint, Memory sliders; hard cap removed. Progressive UX: moment `generating` response carries the reason line; picker narrates; Home shows a live step trail. Spec amendment clarified (models stay).

## 2026-10-05 — v1.2.2 Lisbon routes chosen by the model

Diogo: Lisbon suggestions were poor (random OSM picks). The catalogue stays the only source of venues, but DeepSeek now chooses the restaurant and two stops from a validated shortlist (1.4-2.2 s measured); invalid picks fall back to the deterministic planner. Restaurants capped to 10 km from home for tonight/day (25 km weekend) unless the request is a day trip. Overrides spec rule 27 (see spec Amendment).

## 2026-10-05 — v1.2.1 fast role on DeepSeek

Diogo challenged the 12 s ceiling for a reasoning model. Probing showed some OpenRouter providers ignore reasoning-off (38 s) while a latency-sorted one honours it (~8 s). Re-benchmark with a 30 s ceiling: DeepSeek 90% valid, p50 11.6 s, p95 15.3 s (gpt-4o-mini 85%, p95 10.6 s). Fast role now DeepSeek V4 Flash, 25 s ceiling, deterministic fallback unchanged.

## 2026-10-05 — v1.2.0 "Batman": max 1 click life

### What we did
Intent -> spec (reviewed, PASS WITH NOTES) -> plan -> build in `sdlc/001-max-one-click/`.
Home at `/` resolves the device-local moment (tonight / day / weekend), reuses or retimes
an existing proposal by moment key + inputs fingerprint, supports meal-first plans, shows a
server-built reason line, and offers scope chips. Relationship editors and a Buddy confirm
chip, time-off CRUD, and a trip nudge with cached ideas. PlanBrowser extracted from
PlanPage. Benchmarked the fast plan role: DeepSeek 0/20 within 12 s, gpt-4o-mini 17/20.

### Lesson
Two things bit during the build: a moment job started under an earlier clock can hold the
single job slot, so the Home follow-up must tolerate a second "generating" answer; and
demo/model drafts carry their own clock times, so a moment proposal must retime them at
generation or reuse sees them as stale.

## 2026-07-23 — v1.1.4 hero-photo reliability

### What we did
Fixed the missing hero regression reported after a successful Faro test. The
Wikimedia resolver had been appending Lisbon to every photo query and depended
on a single exact venue term. It now searches the route anchor and the actual
home city in parallel, filters document scans and weak location matches, and
falls back to an attributed city photograph when an obscure stop has no usable
Commons media.

### What we tested
Added regressions proving Faro remains Faro and an obscure Lisbon venue uses
the Lisbon city fallback. A real local mobile plan loaded a 1280x360 Lisbon
panorama with attribution and no horizontal overflow. All 162 tests across 23
files, typecheck, lint, and production build passed.

### Production result
Render deploy `dep-d9gscnsvikkc73a1akc0` is live from commit `c8914b3`. A
fresh Lisbon plan used Ruínas do Convento de Penafirme as its opening stop and
loaded a relevant attributed 1280x821 photograph of that exact place. The
390 px mobile page had no horizontal overflow and no browser or request errors.

## 2026-07-23 — v1.1.3 catalogue diversity

### What we did
Removed the hard-coded three-route Lisbon production shortcut. Added a durable
60 km OpenStreetMap/Overpass catalogue cached in Neon, three-provider mirror
failover, request/cuisine scoring, geographic distance bands, compact route
construction, and strict exclusion of every stop in the last 100 surfaced
plans. Added advanced one-click controls, a visible Start over action,
deterministic surgical tweaks, and full learned-hunch edit/delete controls.
The explicit per-setup generation ceiling was also raised from two to twenty;
the old cap was a second direct cause of the reported two-result experience.

### What we tested
The live-source acceptance harness loaded 11,185 places and generated three
plans for each of three different setups: nine plans, 27 unique stops, no
repeats. Restaurant, meal-time, budget, walking, and outdoor tweaks all passed
preservation checks. Typecheck, lint, build, 159 Vitest tests, two Playwright
mobile journeys, and mobile screenshot inspection passed.

### What failed and changed
One Overpass endpoint returned HTTP 504 during the acceptance rerun. Catalogue
refresh now fails over across three independent mirrors and retains the last
known-good Neon snapshot, so an upstream outage cannot collapse the product
back to a tiny route set.

The first Render canary showed that all three large refreshes could fail from
the production network. The verified 11,185-place snapshot now ships with the
server and seeds Neon at boot; external refresh is maintenance, never a cold-
start dependency.

The live tweak canary exposed that outdoor `tourism=attraction` stops were
classified like indoor activities, so their loop time disappeared from the
displayed walking total. Only museums and galleries are now treated as indoor
visits; monuments, viewpoints, gardens, and similar stops count toward the
selected walking range.

### Production result
Render deploy `dep-d9glget7vvec739g8620` is live from commit `93cd33b`.
Production boot seeded Neon from the bundled 11,185-place Lisbon snapshot.
The requested 3-setup x 3-run production matrix returned nine plans with 27
distinct named stops and no repeats; individual plans completed in 2.1-4.6
seconds. A live mobile browser verified v1.1.3, all six planning controls, a
complete detailed plan, and Start over. Live Love feedback created reusable
feature hunches, and both hunch editing and permanent deletion persisted.

## 2026-07-22 — v1.1.1 one-click planner recovery

### What we did
Traced the reported production failure through Render logs. A single request
spent about 90 seconds on DeepSeek web research and 54 seconds composing after
Gemini rejected Lisbon location use twice, then the deterministic filter threw
away the plan solely because of an unverifiable optional memory citation.
Rebuilt the hot path as one structured call to `openai/gpt-4o-mini` with a
12-second ceiling, while keeping DeepSeek V4 Flash for chat, feedback, and
memory. Added a concrete rotating Lisbon/Pom fallback with real places, Maps
links, timing, distance, per-person cost, clothing/pet preparation, and current-
facts checks. Invalid citations are stripped rather than fatal; weather and
photo calls are short best-effort enrichment.

### What we decided
The product invariant is useful plan first. Web research and citation metadata
may improve a plan but may never block the one-click answer. Hard constraints
remain deterministic vetoes; optional explanatory citations do not.

### What did not work
DeepSeek V4 Flash still missed the 12-second plan deadline. GPT-4.1 Mini returned
valid output in 14.5 seconds; GPT-4o Mini returned valid structured output in
8.8 seconds and was selected for the narrow planner role. The first fallback
implementation changed the normal test/demo pool and broke two integration
assumptions; it was isolated to the production failure path and the complete
147-test suite returned green. A final live-model canary exposed a repeated
Cais do Sodré stop and generic food-hall meal; the new deterministic quality
gate rejected it and returned the stronger Estrela → Peixaria da Esquina →
Jardim Teófilo de Braga route in 7.7 seconds.

The first v1.1.1 production canary completed in 9.6 seconds with Maps, clothing,
Pom kit, cost, and History persistence, but it still chose Time Out Market.
That was not good enough. v1.1.2 bypasses the network model for Lisbon's home
flow and selects from a trusted route pack using explicit tastes, feedback
hunches, dislikes, the current request, and recent History. The planner step is
1 ms locally; other cities retain the bounded model plus the stricter market,
duplicate-stop, and lake quality gates. Full suite: 148 Vitest + mobile E2E.

Render deploy `dep-d9gki5vaqgkc73d0vafg` is live from `92f0d73`. The final
production canary completed in 1.5 seconds with the Estrela/Peixaria route,
Maps, cost, apparel, Pom and gluten checks, and History persistence. An
immediate repeat rotated to the Necessidades/Último Porto route with zero place
overlap. The v1.1.2 badge and mobile layout were visually verified live.

## 2026-07-22 — v1.1.0 "Wasp" release candidate

Implemented the approved warm place canvas and persistent Buddy directly,
using the Opus review only as an architectural critique. Buddy is mounted
above routes, understands the visible plan, and uses the same background job
lifecycle as generation. A scoped edit keeps the current ticket visible,
survives tab changes, and resolves into a reversible comparison with the
original plan. The visual layer adds soft coral/plum warmth, editorial heading
scale, scoped real-participant avatars, stronger ticket elevation, and the
responsive Buddy dock. Verification passed: 141 Vitest tests, mobile
Playwright E2E, TypeScript, lint, build, audit, and desktop/mobile visual review.
Committed as `2543f18`, pushed to `main`, and verified live on Render: deploy
`dep-d9gjnl6rnols73drarkg` is live, `/api/health` reports `{ "ok": true }`,
and the served production client contains the v1.1.0 + Buddy dock bundle.

## 2026-07-19 — Project start

### What we did
Named the product PlanBuddy, evaluated whether weekend/travel/vacation should be separate, and converged on one product. Ran three Codex–Fable discussion iterations under the Avengers workflow and froze the v1 contract.

### What we decided
The product’s moat is trusted, inspectable household memory; its magic is a single confident recommendation. Safety constraints are mechanically grounded and deterministic server logic controls filtering and ranking. The MVP includes full chat, memory, history, feedback learning, Render, Neon, and DeepSeek.

### What did not work
Foreground Claude CLI transport hung; background Claude sessions worked. The first background round attempted a broad scan, so subsequent discussion sessions explicitly denied tools and returned clean reasoning-only memos.

### Next
Implement, test, deploy, and verify the live application.

## 2026-07-19 — Local MVP built end-to-end

### What we did
Implemented the complete v1 MVP on branch `build-mvp` per the frozen
product contract: single-package React/Vite/TypeScript client + Express/
TypeScript server; normalized Postgres schema with a zero-setup embedded
PGlite fallback (same SQL runs on both); email/password auth with signed
httpOnly cookies and Argon2id/bcrypt-cost-12 password hashing; participants
including pets; full CRUD for constraints/tastes/hunches with mechanical
quote-or-demote verification of chat-extracted facts; a deterministic
constraint-filter → least-misery-scoring → novelty → diverse-alternates
recommendation pipeline sitting on a pluggable DeepSeek V4 Flash client
with a deterministic offline demo AI (used throughout, since no
`OPENROUTER_API_KEY` was available in this environment); bounded chat
sessions with 30-day raw-transcript retention; History with upcoming/past
plans; post-plan feedback feeding hunch evidence and eventual taste
promotion; and the warm daylight-editorial design system implemented
directly in CSS with vector icons only. Wrote 59 Vitest tests (unit,
AI-contract/schema, and Supertest integration against an in-memory PGlite
database) and one Playwright end-to-end happy-path scenario run against
the real production build.

### What we decided
Application-generated UUIDs instead of DB-generated ones, specifically so
the identical migration SQL runs on Neon and on PGlite with no extension
dependency. Server-side opaque session tokens in a signed cookie rather
than JWTs. A hand-authored, seeded, deterministic demo-AI content pool
(rather than skipping AI entirely) so the whole product — including the
constraint filter and scoring engine — is genuinely exercised without any
external key. A mechanical keyword-based constraint filter rather than an
NLU dependency, deliberately reproducing the venue-firewall and quote-or-
demote principles as testable, replayable server-side logic.

### What did not work (and was fixed)
Two real bugs surfaced only by running the actual build rather than trusting
typecheck/unit tests alone: (1) the server's static-file path pointed at
`dist-server/client` instead of the real Vite output `dist/client`, which
would have 404'd the whole client outside of `npm run dev` — caught by
running Playwright against the production build. (2) History classified a
just-locked, future-dated plan as "past" because node-postgres parses
`DATE`/`TIMESTAMPTZ` columns into JS `Date` objects, silently breaking a
string comparison (`Date >= string` coerces via `NaN`, always false) —
caught by manual curl smoke-testing, fixed with a `toDateOnlyString`
normalization helper.

### Next
Independent QA of `build-mvp`. Then: live DeepSeek canary with a real
`OPENROUTER_API_KEY`, Neon provisioning + `DATABASE_URL` + `npm run migrate`,
Render deployment, and a live Lighthouse/accessibility pass. Not deployed,
pushed, or exercised against live external services in this session.

## 2026-07-19 — Reviewed and released to production

### What we did
Reviewed the Claude/Sonnet handoff independently, fixed persistence and tenant
safety gaps, upgraded vulnerable development dependencies, added explicit
thumbs learning, verified the responsive UI, and merged the MVP to `main`.
Published https://github.com/dmcaetano/planbuddy and deployed
https://planbuddy.onrender.com on Render with dedicated Neon project
`aged-dream-11028120` in Frankfurt.

### Live issues found and fixed
The first database target had exhausted its transfer quota, so PlanBuddy was
moved to its own Neon project. The large DeepSeek request then exposed provider
latency, JSON-envelope variability, and a false positive where “gluten-safe”
was treated as a gluten violation. Added bounded provider routing, conservative
JSON-envelope normalization followed by Zod validation, and safe-context-aware
mechanical filtering with regression tests.

### Result
The final public canary passed health, signup/login, household and pet memory,
real DeepSeek recommendation and chat, two hard constraints on the winning
ticket, lock, feedback-to-hunch learning, chat extraction, and persistence
after a fresh login. All 68 Vitest tests, Playwright, typecheck, lint, build,
visual review, and dependency audit are green.

## 2026-07-19 — v0.1.1 “Lisbon Field Guide” grounded release

### What we did
Compared the desired answer shape across GPT-SOL, Claude Fable, and Claude
Opus, then rebuilt recommendation output around a closed four-place Gemini
Search dossier. Added exact-name place canonicalization and a source firewall,
three distinct chronological stops, server-generated Google Maps place/
directions/full-route links, real Wikimedia Commons photography, reconciled
walking totals and distances, spend, weather-aware apparel and bring lists, a
Pom kit, operational checks, and a compact fallback. Saved plans now reopen as
the same rich ticket in History with the scheduled date.

### Live issues found and fixed
Production canaries exposed mutated grounding redirect URLs, inconsistent
walking classification, transfer-heavy walking totals, NUL characters rejected
by Postgres JSONB, meal descriptions that were misclassified as walks, Lisbon
park ponds described as lakes, impossible activity timing, and a transient
empty Gemini dossier that silently activated generic demo content. Each issue
now has a deterministic guard or provider retry/fallback. Production returns an
honest 503 if all grounded providers fail; it never presents demo inspiration
as a real recommendation.

### Result
Render deploy `dep-d9eg1khoagis7399nd70` at commit `f21acad` is live. The exact
Lisbon/Pom production canary returned three real stops, three Maps and three
directions links, one full route, an attributed photo, €35–50 per person, and
60 independently recomputed walking minutes. Lock, rich History, feedback, and
hunch evidence persisted in Neon. All 77 Vitest tests, the mobile Playwright
journey, typecheck, lint, build, and live 390×844 visual inspection are green.

## 2026-07-19 — v0.1.4 “Social Learning” release

### What we did
Added Like, Dislike, and Love across suggestions and History. Love extracts a
visible, reusable feature summary and writes idempotent evidence into the
existing hunch loop. Added private, immutable itinerary sharing; expiring
one-time friend invites and mutual connections; explicit friend selection with
private least-misery group planning; and a persistent plan-scoped Buddy that can
run every plan-level action. Tweak is now append-only and reversible. Restaurant,
meal-time, budget, and walking edits preserve the smallest possible scope.

### Live issues found and fixed
Mobile visual QA caught a meal detector replacing an arrival walk when every
beat inherited the candidate's `food` category. The live canary then caught a
temporary Gemini demand spike during a restaurant swap; common swaps now use
the plan's already-grounded nearby fallback immediately, preserving the two
route anchors and the source firewall. Public-share inspection caught a generic
`You` label corrupting the word `your`; redaction now uses whole-word matching
and excludes pronouns, with regression coverage.

### Result
Final Render deploy `dep-d9ek30bbc2fs7383judg` at commit `4f28b38` is live.
A real Lisbon canary learned four venue-agnostic preferences from Love, replaced
only Saldanha Mar with Baía do Peixe while keeping Parque Eduardo VII and Jardim
Amália Rodrigues, refreshed the Maps route, kept “Back to original,” and created
a privacy-safe share link. All 86 Vitest tests across 14 files, the full mobile
Playwright journey, typecheck, lint, build, dependency audit, and visual review
are green.

## 2026-07-19 — v0.1.5 “Long Memory” release

### What we did
Made History capture every surfaced winning suggestion immediately, before Lock,
Love, Like, Dislike, or any other action. Added a dedicated Saved suggestions
section whose tickets reopen with full detail and all actions. Lock and rejection
now transition the same plan record instead of creating duplicate history rows.
Expanded the anti-repeat loop from locked-plan titles to the 20 most recent
surfaced plans, carrying titles, categories, and normalized named venues into
both grounding/composition prompts and deterministic novelty scoring. Backfilled
older rank-one candidates so prior recommendations participate immediately.

### Issues found and fixed
The first end-to-end run exposed an ordering regression: putting Saved
suggestions before Upcoming caused an existing history test to reopen the wrong
card. Upcoming remains first, while unselected suggestions stay fully accessible
below it. Direct Dislike now creates reversible negative hunch evidence, and
changing the reaction removes that evidence without duplicating the existing
Not-this or post-plan learning paths.

### Result
Render deploy `dep-d9ekr5bbc2fs738419r0` at commit `af8377d` is live. A production
canary showed the first exact Lisbon request in Saved suggestions before Lock,
preserved its Love reaction on reopen, and moved the same row to Upcoming after
Lock. Repeating the identical request changed the route from Alfama (Miradouro de
Santa Luzia → Restaurante Lautasco → Sé de Lisboa) to Cacilhas (Farol de Cacilhas
→ Escondidinho de Cacilhas → Elevador da Boca do Vento), with no venue overlap.
All 89 Vitest tests across 15 files, the Playwright mobile journey, typecheck,
lint, build, dependency audit, mobile/desktop visual review, and live health and
version checks are green.

## 2026-07-20 — v1.0 alpha release ("Iron Man")

### What we did
Ran the avengers-assemble campaign to take v0.1.5 to an alpha-shareable v1.0:
async plan-generation jobs with live named-stage progress surviving tab
switches and reloads; optional 10-question taste-profile quiz; social v1
(block, circles/labels, one-tap circle chips, "Last group"); visual polish
(skeletons, form classes, empty states); logout control. Shipped v1.0.0
(111dc4e) then v1.0.1 (612653a) after adversarial review and live QA.

### What we decided
Architecture dual-tracked with GPT-5.6 sol (independent convergence on the
DB-backed job design). Circles shipped lightweight against sol's
defer-recommendation because Diogo asked explicitly; RSVP/feeds/profiles
deferred. Provider doctrine: one fast Gemini attempt then DeepSeek, reasoning
caps + direct-answer retry mandatory for DeepSeek reasoning models.

### What did not work (and was fixed)
E2E caught fold+dismiss losing a finished plan on remount. Sol's repros caught
a job-uniqueness race, failed→succeeded resurrection, stale-plan resurrection
after Buddy edits, post-logout polling, blocked friends leaking into circle
summaries, and a quiz payload writing 160 rows. Live canary caught production
generation failing 4/4 during a Gemini 503 storm — root cause was our own
DeepSeek composition call (6k max_tokens, no reasoning cap → 24.5k reasoning
tokens, zero content) plus a too-tight abort budget; also a silently vanishing
failure banner and the complete absence of a logout button. A pre-existing
1-in-6 e2e flake (fixed banner overlapping bottom controls) was root-caused
and fixed in passing.

### Next
Alpha testers on v1.0.1; watch failover behavior in Render logs; then
place/booking truth and calendar awareness.

## 2026-07-21 — v1.0.2 hotfix: fallback compose timeout

### What we did
Diogo hit "Grounded planning is temporarily unavailable" live. Render logs
showed the Gemini failover working but the DeepSeek web-search fallback
aborting at exactly its 90s AI_COMPOSE_TIMEOUT_MS with no second attempt.
Raised the compose budget to 210s (background jobs have no HTTP deadline;
only the 10-minute sweep bounds it) and added exactly one retry on
abort-like errors for webSearch/heavy calls. Shipped v1.0.2 (aaba309);
live canary then produced a real Belém itinerary in under a minute on the
first attempt.

### Lesson
When adding provider timeouts, budget for the fallback chain end-to-end,
not per-call in isolation — a "resilience" cap that is tighter than the
provider's real latency under load just converts slow successes into
failures.

## 2026-10-07 v1.8.0 Batman
- Buddy Contract v1 addendum: POST /api/buddy/connect (HMAC key = OMNI_CONNECT_SECRET, replay + skew + throttle, hub-verified accounts only, existing unverified account => manual_required). Migration 0016 adds users.hub_verified. 7 tests, signature check mutation-tested.

## 2026-12-27 — Adaptive interview (replaces the fixed 10-question quiz; version not bumped, caller does it)

- Shared model in `src/shared/interview/` (16 dimensions with belief + confidence, 47-question bilingual bank, selector by expected information, guess templates, projection of answers into Memory rows, AI-wording validator). Server: `src/server/interview/service.ts`, `src/server/ai/interview.ts`, `src/worker/interview.routes.ts`, migration `0022_interviews.sql` (`interview_rounds`, `interview_answers`, `interview_key` + source `interview` on tastes/constraints). Client: `Interview.tsx`, `InterviewsSection.tsx`, new onboarding, Memory "Interviews". `TasteQuiz.tsx` removed; `POST /tastes/quiz` kept for old clients/tests.
- Rows are a projection of the stored answers: a changed answer touches only its own slots, opposite poles never coexist, old `onboarding_quiz` rows count as knowledge and are removed only when the person now contradicts them.
- Simulation (9 invented users, real `scoring.ts`): top-3 overlap with true day types 0.704 for 2 rounds (8 questions) vs 0.528 for the old 10-question quiz.
- Found by the browser run: prefetching the next round expired the pending guesses round (409). Fixed (only open rounds are expired) and guarded by a test.
- Onboarding no longer shows the bottom nav/Buddy dock; "who's along" with names lives in Memory (People & pets).
