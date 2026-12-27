# Independent review: intent and spec

Verdict: CHANGES REQUESTED (2026-12-27). Reviewed independently from implementation.

The intent identifies the user-visible failure and terminal/replay risks. The spec's acceptance criterion “per relevant Workflow step” is insufficient: adjacent steps may run in the same invocation, and the task explicitly requires their combined physical outbound attempts to remain below 50. Amend the acceptance criterion to count the entire uninterrupted run, include concurrent/background operations and retries, and demonstrate the same portable test failing on the old revision. Specify a replay-safe single usage batch, equal stop counts for deterministic fallback, and physical socket/fetch seams with their limitations. The retry/reconnection bounds and failure behavior need explicit acceptance coverage; a mocked pool does not demonstrate actual Neon reconnect behavior or deployed Cloudflare accounting. The implementation owner must review and sign the amended intent/spec separately.

## Independent re-review — 2026-12-27

Verdict: APPROVED for intent and spec. The amended spec sets a whole-workflow ceiling of 44 with phase allocations, bounded retries, a step-scoped Neon client, replay-safe usage and terminal writes, and 15-minute inactivity recovery. The updated physical integration test checks five distinct OpenStreetMap URLs, with one food beat among the first three, before the budget assertion. I independently ran that test: both the normal and catalogue-failure cases passed. The log reports 87 attempts on the archived old revision and 27 on the patch; I did not independently rerun the old archive.

This is approval of the documents, not proof of the production quota or transport behavior. The test models Neon socket opens, intercepts fetches, and substitutes a local catalogue and weather response; it does not exercise real reconnects, redirects, or Cloudflare accounting. The specified live Cloudflare Free and Neon verification remains necessary. The implementation owner's separate sign-off remains outstanding unless recorded elsewhere.
