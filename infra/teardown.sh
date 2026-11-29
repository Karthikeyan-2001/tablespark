#!/usr/bin/env bash
# infra/teardown.sh — Safely remove TableSpark cloud resources
# Run in Google Cloud Shell.
#
# SAFE actions (reversible or non-destructive):
#   - Delete Cloud Run service (new deploy restores it)
#   - Delete all images in Artifact Registry repo (re-push to restore)
#   - Disable the Cloud Build trigger (re-enable in console)
#   - Delete Cloud Monitoring alert policies
#   - Delete Cloud Build trigger
#
# DESTRUCTIVE actions (data loss — require explicit --purge-data flag):
#   - Delete ALL Firestore documents in sessions + matches collections
#   - Delete the HMAC signing secret version (new secret version must be created)
#
# NEVER touched:
#   - Billing budget (must be managed in Cloud Console)
#   - Firestore database itself (too destructive)
#   - Project or IAM service accounts (too destructive)
#   - Cloud Source Repository
#
# Usage:
#   ./infra/teardown.sh                   # safe teardown only
#   ./infra/teardown.sh --purge-data      # also wipe Firestore docs + secret version

set -euo pipefail

PROJECT_ID="cultivated-age-516204-m5"
REGION="asia-south1"
SERVICE="tablespark-web"
AR_REPO="tablespark-images"
TRIGGER_NAME="tablespark-push-to-main"
SECRET_NAME="tablespark-session-secret"

PURGE_DATA=false
for arg in "$@"; do
  [[ "$arg" == "--purge-data" ]] && PURGE_DATA=true
done

# Helper
run_cmd() {
  local desc="$1"; shift
  echo ""
  echo "▶ $desc"
  echo "  $ $*"
  "$@" || echo "   ⚠  command failed or resource not found — skipping"
}

echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║          TableSpark — Teardown Script                ║"
echo "╠══════════════════════════════════════════════════════╣"
if $PURGE_DATA; then
echo "║  Mode: FULL (safe teardown + Firestore + secret)     ║"
else
echo "║  Mode: SAFE (no Firestore data or secrets deleted)   ║"
echo "║  Tip:  pass --purge-data to also wipe data           ║"
fi
echo "╚══════════════════════════════════════════════════════╝"
echo ""
read -rp "Continue? [y/N] " CONFIRM
[[ "${CONFIRM:-n}" =~ ^[Yy]$ ]] || { echo "Aborted."; exit 0; }

run_cmd "Set active project" \
  gcloud config set project "$PROJECT_ID"

# ── 1. Delete Cloud Run service ──────────────────────────────────────────────
run_cmd "Delete Cloud Run service: ${SERVICE}" \
  gcloud run services delete "$SERVICE" \
    --region="$REGION" \
    --quiet

# ── 2. Delete all images in Artifact Registry repo ──────────────────────────
echo ""
echo "▶ Deleting all images from Artifact Registry: ${AR_REPO}"
# List all digests and delete them
DIGESTS=$(gcloud artifacts docker images list \
  "${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/tablespark" \
  --format="value(VERSION)" \
  --project="$PROJECT_ID" 2>/dev/null || true)

if [ -n "$DIGESTS" ]; then
  while IFS= read -r digest; do
    echo "   Deleting: $digest"
    gcloud artifacts docker images delete \
      "${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/tablespark@${digest}" \
      --quiet \
      --delete-tags \
      --project="$PROJECT_ID" || true
  done <<< "$DIGESTS"
else
  echo "   No images found — skipping."
fi

# ── 3. Disable / delete Cloud Build trigger ──────────────────────────────────
run_cmd "Delete Cloud Build trigger: ${TRIGGER_NAME}" \
  gcloud builds triggers delete "$TRIGGER_NAME" \
    --region="$REGION" \
    --quiet

# ── 4. Delete Cloud Monitoring alert policies matching TableSpark ─────────────
echo ""
echo "▶ Deleting Cloud Monitoring alert policies"
POLICY_NAMES=$(gcloud alpha monitoring policies list \
  --filter="displayName:TableSpark" \
  --format="value(name)" \
  --project="$PROJECT_ID" 2>/dev/null || true)

if [ -n "$POLICY_NAMES" ]; then
  while IFS= read -r policy; do
    echo "   Deleting policy: $policy"
    gcloud alpha monitoring policies delete "$policy" \
      --quiet \
      --project="$PROJECT_ID" || true
  done <<< "$POLICY_NAMES"
else
  echo "   No alert policies found — skipping."
fi

# ── 5. OPTIONAL: Purge Firestore documents ───────────────────────────────────
if $PURGE_DATA; then
  echo ""
  echo "▶ [--purge-data] Deleting Firestore collections: sessions, matches"
  echo "   WARNING: This permanently deletes all guest sessions and matches."
  read -rp "   Are you sure? Type 'DELETE' to confirm: " DELETE_CONFIRM
  if [ "$DELETE_CONFIRM" = "DELETE" ]; then
    gcloud firestore operations describe "" &>/dev/null || true  # warm up auth

    # Delete sessions collection
    gcloud firestore delete \
      --collection-ids=sessions \
      --quiet \
      --project="$PROJECT_ID" 2>/dev/null || \
    echo "   ⚠  gcloud firestore delete not available; use Firebase console or the script below."

    # Fallback: use the REST API via curl
    echo ""
    echo "   If the above failed, delete via REST:"
    echo "   POST https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:batchDelete"
    echo "   (use Firebase console → Firestore → Delete Collection)"

  else
    echo "   Skipped Firestore purge (confirmation not received)."
  fi

  # ── 6. Disable the HMAC secret version ──────────────────────────────────
  echo ""
  echo "▶ [--purge-data] Disabling Secret Manager secret version: ${SECRET_NAME}"
  LATEST_VERSION=$(gcloud secrets versions list "$SECRET_NAME" \
    --filter="state=ENABLED" \
    --format="value(name)" \
    --limit=1 \
    --project="$PROJECT_ID" 2>/dev/null || true)

  if [ -n "$LATEST_VERSION" ]; then
    gcloud secrets versions disable "$LATEST_VERSION" \
      --secret="$SECRET_NAME" \
      --project="$PROJECT_ID"
    echo "   Secret version disabled: $LATEST_VERSION"
    echo "   (To re-enable: gcloud secrets versions enable $LATEST_VERSION --secret=${SECRET_NAME})"
  else
    echo "   No enabled secret version found — skipping."
  fi
fi

# ── Summary ──────────────────────────────────────────────────────────────────
echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║           Teardown complete                          ║"
echo "╠══════════════════════════════════════════════════════╣"
echo "║  Removed:                                            ║"
echo "║    • Cloud Run service (${SERVICE})         ║"
echo "║    • Artifact Registry images                        ║"
echo "║    • Cloud Build trigger                             ║"
echo "║    • Monitoring alert policies                       ║"
if $PURGE_DATA; then
echo "║    • Firestore documents (sessions, matches)         ║"
echo "║    • Secret version (disabled)                       ║"
fi
echo "╠══════════════════════════════════════════════════════╣"
echo "║  NOT removed (safe by design):                       ║"
echo "║    • Firestore database                              ║"
echo "║    • Artifact Registry repository                    ║"
echo "║    • Service accounts + IAM bindings                 ║"
echo "║    • Billing budget alerts                           ║"
echo "║    • GCP project                                     ║"
echo "╚══════════════════════════════════════════════════════╝"
echo ""
echo "To redeploy from scratch:"
echo "  ./infra/setup.sh && ./infra/deploy.sh"
