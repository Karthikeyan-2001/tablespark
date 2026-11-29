# TableSpark

An opt-in, privacy-first café web app where solo workers and city newcomers pick 3 curated interest tags and **Gemini** (`gemini-3.5-flash-lite`) generates a shared **Conversation Card** for a nearby match — revealing aliases and optional seat hints **only after explicit two-sided consent**.

## Architecture

- **Runtime:** Node.js (`v26`) + Express on **Cloud Run** (`asia-south1`, `min-instances=0`, scales to zero)
- **AI:** **Gemini API** (`@google/genai`) targeting `gemini-3.5-flash-lite` on Google Cloud's `global` endpoint (`aiplatform.googleapis.com`)
- **Database:** **Cloud Firestore** (Native mode in `asia-south1`, server-only via IAM, 90-minute TTL auto-expiry)
- **Secrets:** **Secret Manager** (`tablespark-session-secret` for HMAC-signed `HttpOnly` anonymous cookies)
- **Container Registry & CI/CD:** **Artifact Registry** + **Cloud Build** (`asia-south1`)
- **Budget Guardrail:** **Cloud Billing Budget** capped at **\$5 USD/month** with alerts at 50%, 90%, and 100%

```mermaid
flowchart LR
    U["Guest Mobile Browser (QR / Cafe Code)"] -->|"HTTPS (Signed HttpOnly Cookie)"| CR["Cloud Run: Node.js + Express (min-instances=0)"]
    subgraph GCP["GCP Project: cultivated-age-516204-m5 (asia-south1)"]
        CR -->|"Ephemeral Sessions & Matches (TTL 90m)"| FS["Cloud Firestore (Native Mode)"]
        CR -->|"Structured JSON Prompt"| GEM["Gemini API: gemini-3.5-flash-lite (global)"]
        CR -->|"HMAC Secret"| SM["Secret Manager"]
        CR -->|"Structured JSON Logs"| LOG["Cloud Logging"]
        CB["Cloud Build"] -->|"Image (<500MB)"| AR["Artifact Registry"]
        AR -->|"Deploy"| CR
    end
```

## Setup (Phase 2 — Bootstrap GCP Infra)

> **Prerequisites:** Because `gcloud` is not installed locally in this Windows environment, run `infra/setup.sh` in **Google Cloud Shell** (inside the Google Cloud Console for project `cultivated-age-516204-m5`) or install the Google Cloud CLI locally first.

1. Open **Google Cloud Shell** and upload/clone this repository, then make the script executable:
   ```bash
   chmod +x infra/setup.sh
   bash -n infra/setup.sh
   ```
2. Run the idempotent bootstrap script:
   ```bash
   ./infra/setup.sh
   ```
3. Verify provisioned resources:
   ```bash
   gcloud services list --enabled --project=cultivated-age-516204-m5
   gcloud iam service-accounts list --project=cultivated-age-516204-m5
   gcloud firestore databases describe --database="(default)" --project=cultivated-age-516204-m5
   gcloud artifacts repositories list --location=asia-south1 --project=cultivated-age-516204-m5
   gcloud secrets list --project=cultivated-age-516204-m5
   ```

## Local Run (Phase 3)

Run locally with the in-memory store and 3 seeded cafés (`ROAST42`, `BREW88`, `FILTER7`) plus sample demo guests:

```bash
npm install
npm run dev
```

Then open **http://localhost:8080/?cafe=ROAST42** in your browser.
- **Single-browser demo:** Check in at `ROAST42` with tags like `Startups`, `Anime`, `Coffee Nerd`, tap **Find a Conversation Card**, verify the partner's alias & seat are hidden (`null`), then tap **Open to chat** to see Maya's mutual reveal.
- **Two-browser test:** Run `npm start` (without `--seed-demo`), open two separate browser profiles/incognito windows to `http://localhost:8080/?cafe=ROAST42`, and walk through the full two-sided opt-in flow.
- **With live Gemini API locally:** Set `GOOGLE_CLOUD_PROJECT=cultivated-age-516204-m5`, `GOOGLE_CLOUD_LOCATION=global`, `GOOGLE_GENAI_USE_ENTERPRISE=true` (requires `gcloud auth application-default login`); otherwise TableSpark automatically falls back to deterministic Conversation Cards when ADC is absent.

## Deploy (Phase 5 — Cloud Run via Google Cloud Shell)

After running `./infra/setup.sh` once:

```bash
chmod +x infra/deploy.sh
bash -n infra/deploy.sh
./infra/deploy.sh
```

`infra/deploy.sh` builds the container image in Cloud Build (using `tablespark-build-sa`), deploys `tablespark-web` to Cloud Run in `asia-south1` (`--min-instances=0`, `--max-instances=2`, `--memory=512Mi`, `tablespark-run-sa`, `SESSION_SECRET` mounted from Secret Manager), runs a live `/healthz`, `/api/cafes`, and double-opt-in smoke test, cleans up the smoke-test sessions, and prints the public `*.run.app` café URLs.

## Demo Steps

1. Open two mobile/incognito browser windows to two café URLs (e.g., `/?cafe=ROAST42`).
2. Check in as two guests with overlapping curated tags (`startups`, `anime`, `coffee-nerd`) and private seat hints.
3. Generate a Gemini Conversation Card — verify neither guest sees the other's alias or seat hint yet.
4. Tap **Open to chat** on both browsers — verify mutual alias + seat hint reveal.
5. Tap **Leave café** — verify immediate session wipe.

---

## CI/CD (Phase 6 — Cloud Build Trigger)

Every push to `main` triggers an automated pipeline defined in [`cloudbuild.yaml`](cloudbuild.yaml):

```
push → main
  ├─ npm ci               (install with locked deps)
  ├─ npm test             (10 unit + integration tests, memory store)
  ├─ npm run eval         (18-case Gemini eval, deterministic mode in CI)
  ├─ docker build + push  (tagged with commit SHA and :latest)
  ├─ gcloud run deploy    (zero-downtime rolling update)
  └─ /healthz smoke test  (fail build if unhealthy)
```

**One-time trigger setup** (run in Cloud Shell after `infra/setup.sh`):

```bash
chmod +x infra/trigger.sh

# Option A — Cloud Source Repositories (no GitHub account needed):
./infra/trigger.sh

# Option B — GitHub repo:
./infra/trigger.sh --github YOUR_GITHUB_ORG YOUR_REPO_NAME
```

> **Note:** For GitHub triggers, first connect your GitHub account in the Cloud Console:  
> Cloud Build → Triggers → Connect Repository → GitHub.

**Watch builds:**  
`https://console.cloud.google.com/cloud-build/builds?project=cultivated-age-516204-m5`

**Run live Gemini eval locally** (requires ADC):

```bash
gcloud auth application-default login
GOOGLE_CLOUD_PROJECT=cultivated-age-516204-m5 RUN_LIVE_GEMINI_EVAL=true npm run eval
```

---

## Monitoring & Alerts (Phase 6)

Set up Cloud Monitoring alert policies (error rate, latency, zero-instances):

```bash
chmod +x infra/alerts.sh
ALERT_EMAIL=your@email.com ./infra/alerts.sh
```

This creates 3 alert policies:
| Alert | Condition | Notify after |
|---|---|---|
| High Error Rate | 5xx responses > 5% | 5-minute window |
| High p95 Latency | request latency > 2 s | 5-minute window |
| Zero Instances | 0 active containers | 10 minutes |

**View all alerts:**  
`https://console.cloud.google.com/monitoring/alerting?project=cultivated-age-516204-m5`

> Budget alerts (50% / 90% / 100% of \$5) are created by `infra/setup.sh` automatically.

---

## Teardown

To remove all cloud resources (reversible; does **not** delete the project, Firestore DB, or billing budget):

```bash
chmod +x infra/teardown.sh

# Safe mode — removes Cloud Run, AR images, trigger, alert policies:
./infra/teardown.sh

# Full purge — also wipes Firestore sessions/matches and disables HMAC secret:
./infra/teardown.sh --purge-data
```

To redeploy from scratch after teardown: `./infra/setup.sh && ./infra/deploy.sh`

---

## QR Code Hints for Café Tables

Generate a QR code pointing to `https://YOUR_SERVICE_URL/?cafe=ROAST42` for each café table using any QR generator (e.g., [qr-code-generator.com](https://www.qr-code-generator.com)).  
Recommended: print one A5 card per table with the café code, the QR, and the TagLine:  
*"Pick 3 things you love. Meet someone interesting."*
