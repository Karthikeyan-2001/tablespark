#!/usr/bin/env bash
# Deploy TableSpark to Cloud Run and verify live endpoints + double-opt-in privacy flow (Phase 5).
# Run in Google Cloud Shell after ./infra/setup.sh has completed.

set -euo pipefail

PROJECT_ID="${PROJECT_ID:-cultivated-age-516204-m5}"
REGION="${REGION:-asia-south1}"
APP_NAME="tablespark"
SERVICE_NAME="${APP_NAME}-web"
AR_REPO="${APP_NAME}-repo"
IMAGE_TAG="${IMAGE_TAG:-$(date +%Y%m%d-%H%M%S)}"
IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${APP_NAME}:${IMAGE_TAG}"
RUN_SA_EMAIL="${APP_NAME}-run-sa@${PROJECT_ID}.iam.gserviceaccount.com"
BUILD_SA_RESOURCE="projects/${PROJECT_ID}/serviceAccounts/${APP_NAME}-build-sa@${PROJECT_ID}.iam.gserviceaccount.com"
BUILD_BUCKET="gs://${PROJECT_ID}-${APP_NAME}-build"

echo "# 1. Build & push container image via Cloud Build using least-privilege build SA"
gcloud builds submit . \
  --tag="$IMAGE_URI" \
  --gcs-source-staging-dir="${BUILD_BUCKET}/source" \
  --gcs-log-dir="${BUILD_BUCKET}/logs" \
  --service-account="$BUILD_SA_RESOURCE" \
  --project="$PROJECT_ID" \
  --quiet

echo "# 2. Deploy Cloud Run service (scales to zero, max 2 instances for $5 budget safety)"
gcloud run deploy "$SERVICE_NAME" \
  --image="$IMAGE_URI" \
  --region="$REGION" \
  --project="$PROJECT_ID" \
  --service-account="$RUN_SA_EMAIL" \
  --allow-unauthenticated \
  --min-instances=0 \
  --max-instances=2 \
  --memory=512Mi \
  --cpu=1 \
  --concurrency=80 \
  --set-env-vars="NODE_ENV=production,GOOGLE_CLOUD_PROJECT=${PROJECT_ID},GOOGLE_CLOUD_LOCATION=global,GOOGLE_GENAI_USE_ENTERPRISE=true,USE_FIRESTORE=true,GEMINI_MODEL=gemini-3.5-flash-lite" \
  --set-secrets="SESSION_SECRET=tablespark-session-secret:latest" \
  --quiet

SERVICE_URL="$(gcloud run services describe "$SERVICE_NAME" --region="$REGION" --project="$PROJECT_ID" --format="value(status.url)")"

echo ""
echo "# 3. Live verification against ${SERVICE_URL}"
curl -fsS "${SERVICE_URL}/healthz"
echo ""
curl -fsS "${SERVICE_URL}/api/cafes"
echo ""

# Clean live double-opt-in smoke test (cleans up both test sessions afterward)
COOKIE_A="$(mktemp)"
COOKIE_B="$(mktemp)"
trap 'rm -f "$COOKIE_A" "$COOKIE_B"' EXIT

echo "# Checking in two temporary test guests at ROAST42..."
curl -fsS -c "$COOKIE_A" -X POST "${SERVICE_URL}/api/checkin" \
  -H "Content-Type: application/json" \
  -d '{"cafe_code":"ROAST42","tags":["startups","anime","coffee-nerd"],"alias":"SmokeA","seat_hint":"Counter 1"}' >/dev/null

curl -fsS -c "$COOKIE_B" -X POST "${SERVICE_URL}/api/checkin" \
  -H "Content-Type: application/json" \
  -d '{"cafe_code":"ROAST42","tags":["startups","anime","design"],"alias":"SmokeB","seat_hint":"Window 2"}' >/dev/null

MATCH_JSON="$(curl -fsS -b "$COOKIE_A" -X POST "${SERVICE_URL}/api/match/find")"
echo "# Match before consent (partner must be null):"
echo "$MATCH_JSON"

MATCH_ID="$(printf '%s' "$MATCH_JSON" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); if(!d.match || d.match.partner!==null) process.exit(1); console.log(d.match.match_id);")"

curl -fsS -b "$COOKIE_A" -X POST "${SERVICE_URL}/api/match/${MATCH_ID}/respond" \
  -H "Content-Type: application/json" \
  -d '{"decision":"accept"}' >/dev/null

REVEAL_JSON="$(curl -fsS -b "$COOKIE_B" -X POST "${SERVICE_URL}/api/match/${MATCH_ID}/respond" \
  -H "Content-Type: application/json" \
  -d '{"decision":"accept"}')"
echo "# Match after mutual consent (partner revealed):"
echo "$REVEAL_JSON"

# Clean up temporary smoke-test sessions
curl -fsS -b "$COOKIE_A" -X POST "${SERVICE_URL}/api/session/leave" >/dev/null
curl -fsS -b "$COOKIE_B" -X POST "${SERVICE_URL}/api/session/leave" >/dev/null

echo ""
echo "================================================================"
echo "TableSpark is LIVE!"
echo "Public URL:            ${SERVICE_URL}"
echo "Demo Café 1 (BLR):     ${SERVICE_URL}/?cafe=ROAST42"
echo "Demo Café 2 (MUM):     ${SERVICE_URL}/?cafe=BREW88"
echo "Demo Café 3 (DEL):     ${SERVICE_URL}/?cafe=FILTER7"
echo "================================================================"
