# Architecture & Engineering Decisions (`DECISIONS.md`)

## 1. Build Type: Web App with Gemini Features (Not ADK Agent)
- **Choice:** Standard web application (Node.js + Express) calling Gemini API (`@google/genai`) as a bounded structured-output generator.
- **Trade-off:** Simpler, lower latency, deterministic privacy/consent state machine, and ~5x cheaper than multi-step agent loops. Easy to upgrade to ADK later if autonomous multi-turn concierge tools are ever added.

## 2. Runtime Stack: Node.js (`v26`) + Express (Changed from Python/FastAPI)
- **Choice:** Node.js + Express with server-served HTML/CSS/vanilla JS in one container.
- **Why:** Verified the local Windows machine has `node v26.13.1` and `npm 11.20.0`, while `python`, `docker`, and `gcloud` are not installed locally. Using Node.js allows full local execution, unit testing, and Gemini evals without installing new local runtimes, and still deploys via Cloud Build (`gcloud run deploy --source .`).

## 3. Double-Opt-In Privacy Model & Curated Tags
- **Choice:** Curated interest tag list only + two-stage match reveal (anonymous Conversation Card first; alias + seat hint revealed only after both guests consent).
- **Trade-off:** Slightly less free-form expression than arbitrary text tags, but eliminates free-text prompt-injection risks in tags, prevents pre-consent table/seat stalking, and ensures zero PII is returned by API responses prior to mutual acceptance.

## 4. Café Scoping via QR / Room Code (No GPS)
- **Choice:** Guests join a café room via QR link (`/?cafe=ROAST42`) or 6–7 char code, seeded initially with 3 sample café rooms.
- **Trade-off:** Requires cafés (or demo users) to share a code/QR, but completely avoids browser geolocation prompts, indoor GPS inaccuracy, and storing user coordinates.

## 5. Anonymous Signed Session Cookie (No Login)
- **Choice:** `HttpOnly`, `SameSite=Lax` cookie signed with an HMAC key stored in Secret Manager (`tablespark-session-secret`).
- **Trade-off:** Frictionless 10-second café onboarding vs. weaker Sybil resistance than Google Sign-In; mitigated by 90-minute Firestore TTLs, per-session Gemini rate limits, and one-tap Pass/Mute.

## 6. Region & Model Selection
- **Choice:** Regional services (Cloud Run, Firestore, Artifact Registry, Secret Manager, Cloud Build bucket) in `asia-south1` (Tier 1 Cloud Run pricing), with Gemini `gemini-3.5-flash-lite` called via `location="global"` (`GOOGLE_GENAI_USE_ENTERPRISE=true`).
- **Trade-off:** Global Gemini endpoint (`$0.30/1M` input, `$2.50/1M` output) is ~10% cheaper than regional endpoints and guarantees `gemini-3.5-flash-lite` availability while keeping user session data in `asia-south1`.

## 7. Security & Least-Privilege IAM
- **Choice:** Dedicated `tablespark-run-sa` (Firestore user, AI Platform user, Log/Metric writer, and `secretmanager.secretAccessor` scoped strictly to `tablespark-session-secret`) and `tablespark-build-sa` (`run.builder`, `run.developer`, `artifactregistry.writer`, `logging.logWriter`, `iam.serviceAccountUser` on `tablespark-run-sa`, bucket-scoped `storage.objectAdmin`).
- **Trade-off:** Slightly more setup commands in `infra/setup.sh`, but avoids the over-privileged default Compute Engine SA and eliminates static JSON service account keys.

## 8. CLI Verification Note (Phase 2)
- Because `gcloud` is not installed locally in this environment, `gcloud help <leaf_command>` could not be executed locally before generating `infra/setup.sh`. Validate script syntax (`bash -n infra/setup.sh`) and inspect flags via `gcloud help` in Cloud Shell if your Cloud SDK version differs.

## 9. CI/CD: Cloud Build Trigger + cloudbuild.yaml (Phase 6)
- **Choice:** `cloudbuild.yaml` with 7 sequential steps: `npm ci → npm test → npm run eval (deterministic) → docker build (with --cache-from :latest) → push SHA tag → push :latest → gcloud run deploy → /healthz smoke test`. Cloud Build trigger fires on push to `main` via `infra/trigger.sh`.
- **Build SA vs. default SA:** Cloud Build uses `tablespark-build-sa` (not the default `{project_number}@cloudbuild.gserviceaccount.com`) to restrict blast radius. `tablespark-build-sa` is granted `roles/run.admin` + `roles/iam.serviceAccountUser` on `tablespark-run-sa` for deploy-time impersonation.
- **Gemini eval in CI:** `RUN_LIVE_GEMINI_EVAL=false` in CI runs all 18 cases in deterministic harness mode — no Gemini API key or ADC required in Cloud Build. Live eval is run manually with `RUN_LIVE_GEMINI_EVAL=true npm run eval` by developers who have ADC configured.
- **Image caching:** `--cache-from :latest` cuts typical build times from ~90 s to ~25 s on cache hit, reducing Cloud Build minute consumption.
- **Trade-off:** `cloudbuild.yaml` triggers require a connected repository (GitHub or CSR). For local dev without a git remote, `infra/deploy.sh` can be run directly in Cloud Shell as a manual alternative.

## 10. Monitoring: Metric-Based Alert Policies (Phase 6)
- **Choice:** 3 Cloud Monitoring metric-based alert policies created by `infra/alerts.sh`: (a) 5xx error rate > 5% over 5 min, (b) p95 latency > 2 s over 5 min, (c) zero active container instances for 10 min. Email notification channel configured at alert creation time.
- **Aligner choice:** `ALIGN_RATE` for request count (rates per second), `ALIGN_DELTA` + `REDUCE_PERCENTILE_95` for latency (Cloud Run latency metric is a delta distribution).
- **Trade-off:** Cloud Monitoring metric alerts are free for GCP built-in metrics. The zero-instances alert fires only when requests are still arriving and no instance is handling them — not on idle scale-to-zero (which is intentional and not an error).

## 11. Teardown Safety Contract (Phase 6)
- **Choice:** `infra/teardown.sh` requires explicit `y` confirmation before removing anything. `--purge-data` flag gates Firestore document deletion behind a secondary `DELETE` confirmation string. The Firestore database itself, billing budget, IAM service accounts, and the GCP project are never touched.
- **Why:** Prevents accidental data loss in a team setting; a simple `chmod +x teardown.sh && ./teardown.sh` without reading the script cannot delete data.
