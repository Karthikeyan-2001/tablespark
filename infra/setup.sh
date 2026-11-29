#!/usr/bin/env bash
# Idempotent GCP bootstrap script for TableSpark (Phase 2).
# Run in Google Cloud Shell or any authenticated shell with gcloud installed.

set -euo pipefail

# Core project configuration
PROJECT_ID="${PROJECT_ID:-cultivated-age-516204-m5}"
REGION="${REGION:-asia-south1}"
APP_NAME="tablespark"
AR_REPO="${APP_NAME}-repo"
RUN_SA_NAME="${APP_NAME}-run-sa"
BUILD_SA_NAME="${APP_NAME}-build-sa"
RUN_SA_EMAIL="${RUN_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
BUILD_SA_EMAIL="${BUILD_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
SECRET_NAME="${APP_NAME}-session-secret"
BUILD_BUCKET="${PROJECT_ID}-${APP_NAME}-build"
BUDGET_DISPLAY_NAME="TableSpark 5 USD Monthly Cap"

# Helper to print each step and command before running it
run_cmd() {
  local desc="$1"
  shift
  printf '\n# %s\n' "$desc"
  printf '+ %s\n' "$*"
  "$@"
}

# 1. Set active project and default Cloud Run region
run_cmd "Set active GCP project" \
  gcloud config set project "$PROJECT_ID" --quiet

run_cmd "Set default Cloud Run region" \
  gcloud config set run/region "$REGION" --quiet

# 2. Enable required Google Cloud APIs
APIS=(
  run.googleapis.com
  aiplatform.googleapis.com
  firestore.googleapis.com
  secretmanager.googleapis.com
  artifactregistry.googleapis.com
  cloudbuild.googleapis.com
  logging.googleapis.com
  monitoring.googleapis.com
  billingbudgets.googleapis.com
  storage.googleapis.com
)
run_cmd "Enable required GCP services" \
  gcloud services enable "${APIS[@]}" --project="$PROJECT_ID" --quiet

# 3. Create dedicated least-privilege service accounts (never use default Compute SA)
if ! gcloud iam service-accounts describe "$RUN_SA_EMAIL" --project="$PROJECT_ID" >/dev/null 2>&1; then
  run_cmd "Create Cloud Run runtime service account" \
    gcloud iam service-accounts create "$RUN_SA_NAME" \
      --display-name="TableSpark Cloud Run Runtime SA" \
      --project="$PROJECT_ID" \
      --quiet
else
  printf '\n# Runtime service account already exists: %s\n' "$RUN_SA_EMAIL"
fi

if ! gcloud iam service-accounts describe "$BUILD_SA_EMAIL" --project="$PROJECT_ID" >/dev/null 2>&1; then
  run_cmd "Create Cloud Build deployer service account" \
    gcloud iam service-accounts create "$BUILD_SA_NAME" \
      --display-name="TableSpark Cloud Build SA" \
      --project="$PROJECT_ID" \
      --quiet
else
  printf '\n# Build service account already exists: %s\n' "$BUILD_SA_EMAIL"
fi

# 4. Bind least-privilege IAM roles to the runtime service account
RUNTIME_ROLES=(
  roles/datastore.user
  roles/aiplatform.user
  roles/logging.logWriter
  roles/monitoring.metricWriter
)
for role in "${RUNTIME_ROLES[@]}"; do
  run_cmd "Grant ${role} to runtime SA" \
    gcloud projects add-iam-policy-binding "$PROJECT_ID" \
      --member="serviceAccount:${RUN_SA_EMAIL}" \
      --role="$role" \
      --condition=None \
      --quiet >/dev/null
done

# 5. Bind least-privilege IAM roles to the Cloud Build service account
BUILD_ROLES=(
  roles/run.builder
  roles/run.developer
  roles/artifactregistry.writer
  roles/logging.logWriter
)
for role in "${BUILD_ROLES[@]}"; do
  run_cmd "Grant ${role} to build SA" \
    gcloud projects add-iam-policy-binding "$PROJECT_ID" \
      --member="serviceAccount:${BUILD_SA_EMAIL}" \
      --role="$role" \
      --condition=None \
      --quiet >/dev/null
done

run_cmd "Allow build SA to act as runtime SA when deploying Cloud Run" \
  gcloud iam service-accounts add-iam-policy-binding "$RUN_SA_EMAIL" \
    --member="serviceAccount:${BUILD_SA_EMAIL}" \
    --role="roles/iam.serviceAccountUser" \
    --project="$PROJECT_ID" \
    --quiet >/dev/null

# 6. Create regional Cloud Storage bucket for Cloud Build logs/source staging with 7-day auto-delete
if ! gcloud storage buckets describe "gs://${BUILD_BUCKET}" --project="$PROJECT_ID" >/dev/null 2>&1; then
  run_cmd "Create Cloud Build staging bucket in ${REGION}" \
    gcloud storage buckets create "gs://${BUILD_BUCKET}" \
      --project="$PROJECT_ID" \
      --location="$REGION" \
      --uniform-bucket-level-access \
      --quiet
else
  printf '\n# Bucket already exists: gs://%s\n' "$BUILD_BUCKET"
fi

LIFECYCLE_FILE="$(mktemp)"
cat >"$LIFECYCLE_FILE" <<'EOF'
{"rule":[{"action":{"type":"Delete"},"condition":{"age":7}}]}
EOF
run_cmd "Set 7-day lifecycle cleanup on build bucket to keep storage near \$0" \
  gcloud storage buckets update "gs://${BUILD_BUCKET}" \
    --lifecycle-file="$LIFECYCLE_FILE" \
    --project="$PROJECT_ID" \
    --quiet
rm -f "$LIFECYCLE_FILE"

run_cmd "Grant build SA objectAdmin on build staging bucket" \
  gcloud storage buckets add-iam-policy-binding "gs://${BUILD_BUCKET}" \
    --member="serviceAccount:${BUILD_SA_EMAIL}" \
    --role="roles/storage.objectAdmin" \
    --project="$PROJECT_ID" \
    --quiet >/dev/null

# 7. Create Artifact Registry Docker repository
if ! gcloud artifacts repositories describe "$AR_REPO" --location="$REGION" --project="$PROJECT_ID" >/dev/null 2>&1; then
  run_cmd "Create Artifact Registry Docker repository" \
    gcloud artifacts repositories create "$AR_REPO" \
      --repository-format=docker \
      --location="$REGION" \
      --description="TableSpark container images" \
      --project="$PROJECT_ID" \
      --quiet
else
  printf '\n# Artifact Registry repository already exists: %s\n' "$AR_REPO"
fi

# 8. Create Cloud Firestore Native database and configure TTL on ephemeral collections
if ! gcloud firestore databases describe --database="(default)" --project="$PROJECT_ID" >/dev/null 2>&1; then
  run_cmd "Create Firestore Native database in ${REGION}" \
    gcloud firestore databases create \
      --database="(default)" \
      --location="$REGION" \
      --type=firestore-native \
      --project="$PROJECT_ID" \
      --quiet
else
  printf '\n# Firestore (default) database already exists\n'
fi

run_cmd "Enable Firestore TTL on sessions.expires_at (auto-purges old check-ins)" \
  gcloud firestore fields ttls update expires_at \
    --collection-group=sessions \
    --enable-ttl \
    --database="(default)" \
    --project="$PROJECT_ID" \
    --async \
    --quiet || true

run_cmd "Enable Firestore TTL on matches.expires_at (auto-purges old matches)" \
  gcloud firestore fields ttls update expires_at \
    --collection-group=matches \
    --enable-ttl \
    --database="(default)" \
    --project="$PROJECT_ID" \
    --async \
    --quiet || true

# 9. Create Secret Manager secret for HMAC cookie signing (no secrets stored in code/repo)
if ! gcloud secrets describe "$SECRET_NAME" --project="$PROJECT_ID" >/dev/null 2>&1; then
  run_cmd "Create Secret Manager secret for anonymous session cookie signing" \
    gcloud secrets create "$SECRET_NAME" \
      --replication-policy="user-managed" \
      --locations="$REGION" \
      --project="$PROJECT_ID" \
      --quiet
else
  printf '\n# Secret already exists: %s\n' "$SECRET_NAME"
fi

EXISTING_VERSIONS="$(gcloud secrets versions list "$SECRET_NAME" --project="$PROJECT_ID" --filter="state:ENABLED" --format="value(name)" --limit=1)"
if [ -z "$EXISTING_VERSIONS" ]; then
  printf '\n# Add initial random 32-byte HMAC secret version (piped directly, never written to disk)\n'
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add "$SECRET_NAME" --data-file=- --project="$PROJECT_ID" --quiet
  else
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' | gcloud secrets versions add "$SECRET_NAME" --data-file=- --project="$PROJECT_ID" --quiet
  fi
else
  printf '\n# Secret %s already has an enabled version\n' "$SECRET_NAME"
fi

run_cmd "Grant runtime SA access ONLY to ${SECRET_NAME}" \
  gcloud secrets add-iam-policy-binding "$SECRET_NAME" \
    --member="serviceAccount:${RUN_SA_EMAIL}" \
    --role="roles/secretmanager.secretAccessor" \
    --project="$PROJECT_ID" \
    --quiet >/dev/null

# 10. Create $5 monthly billing budget with alerts at 50%, 90%, and 100%
BILLING_RESOURCE="$(gcloud billing projects describe "$PROJECT_ID" --format="value(billingAccountName)")"
BILLING_ACCOUNT_ID="${BILLING_RESOURCE#billingAccounts/}"

if [ -n "$BILLING_ACCOUNT_ID" ]; then
  EXISTING_BUDGET="$(gcloud billing budgets list --billing-account="$BILLING_ACCOUNT_ID" --filter="displayName=\"${BUDGET_DISPLAY_NAME}\"" --format="value(name)" --limit=1)"
  if [ -z "$EXISTING_BUDGET" ]; then
    run_cmd "Create \$5 monthly budget alert (50%, 90%, 100%)" \
      gcloud billing budgets create \
        --billing-account="$BILLING_ACCOUNT_ID" \
        --display-name="$BUDGET_DISPLAY_NAME" \
        --budget-amount=5USD \
        --filter-projects="projects/${PROJECT_ID}" \
        --threshold-rule=percent=0.5 \
        --threshold-rule=percent=0.9 \
        --threshold-rule=percent=1.0 \
        --quiet
  else
    printf '\n# Billing budget already exists: %s\n' "$EXISTING_BUDGET"
  fi
else
  printf '\n# WARNING: Project %s has no linked billing account; skipping budget creation.\n' "$PROJECT_ID"
fi

printf '\n# Bootstrap complete for project %s in %s.\n' "$PROJECT_ID" "$REGION"
