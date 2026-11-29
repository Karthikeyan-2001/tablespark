#!/usr/bin/env bash
# infra/trigger.sh — Wire up Cloud Build CI/CD trigger for TableSpark
# Run this ONCE in Google Cloud Shell after setup.sh has completed.
#
# What it does:
#   1. Connects your repo (GitHub or Cloud Source Repositories) to Cloud Build
#   2. Creates a push-to-main trigger pointing at cloudbuild.yaml
#   3. Grants tablespark-build-sa the roles it needs to deploy
#
# Usage:
#   chmod +x infra/trigger.sh
#   ./infra/trigger.sh [--github]        # GitHub repo (default: Cloud Source Repo)
#   ./infra/trigger.sh --github-owner ORG --github-repo REPO
#
# Prerequisites:
#   - setup.sh has already run successfully
#   - If --github: you have already connected your GitHub account to Cloud Build
#     in the Cloud Console → Cloud Build → Triggers → Connect Repository

set -euo pipefail

# ── Config ──────────────────────────────────────────────────────────────────
PROJECT_ID="cultivated-age-516204-m5"
REGION="asia-south1"
SERVICE="tablespark-web"
AR_REPO="tablespark-images"
BUILD_SA="tablespark-build-sa@${PROJECT_ID}.iam.gserviceaccount.com"
RUN_SA="tablespark-run-sa@${PROJECT_ID}.iam.gserviceaccount.com"
TRIGGER_NAME="tablespark-push-to-main"
REPO_MODE="${1:-}"          # pass --github to use GitHub; otherwise CSR
GITHUB_OWNER="${2:-}"       # your GitHub org/username
GITHUB_REPO="${3:-}"        # your GitHub repository name

# Helper — print and run
run_cmd() {
  local desc="$1"; shift
  echo ""
  echo "▶ $desc"
  echo "  $ $*"
  "$@"
}

# ── 0. Set project ───────────────────────────────────────────────────────────
run_cmd "Set active project" \
  gcloud config set project "$PROJECT_ID"

# ── 1. Additional IAM roles for tablespark-build-sa ─────────────────────────
# Cloud Build SA needs to:
#   - Deploy Cloud Run revisions          → roles/run.admin
#   - Act as the Cloud Run SA             → roles/iam.serviceAccountUser (on run-sa)
#   - Pull/push Artifact Registry images  → roles/artifactregistry.writer (already in setup.sh)
#   - Access Secret Manager               → roles/secretmanager.secretAccessor (already in setup.sh)

echo ""
echo "── Granting additional IAM roles to tablespark-build-sa ──"

run_cmd "Grant run.admin to build-sa" \
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${BUILD_SA}" \
    --role="roles/run.admin" \
    --condition=None

# Allow build-sa to deploy using run-sa identity
run_cmd "Allow build-sa to impersonate run-sa (iam.serviceAccountUser)" \
  gcloud iam service-accounts add-iam-policy-binding "$RUN_SA" \
    --member="serviceAccount:${BUILD_SA}" \
    --role="roles/iam.serviceAccountUser" \
    --project="$PROJECT_ID"

# Cloud Build itself (the managed SA) also needs logging
BUILD_NUMBER_SA="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')@cloudbuild.gserviceaccount.com"
run_cmd "Grant logs.writer to Cloud Build managed SA" \
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${BUILD_NUMBER_SA}" \
    --role="roles/logging.logWriter" \
    --condition=None

# ── 2. Create the Cloud Build trigger ───────────────────────────────────────
echo ""
echo "── Creating Cloud Build trigger: ${TRIGGER_NAME} ──"

# Delete existing trigger if it exists (idempotent)
if gcloud builds triggers describe "$TRIGGER_NAME" --region="$REGION" &>/dev/null 2>&1; then
  run_cmd "Delete existing trigger (idempotent)" \
    gcloud builds triggers delete "$TRIGGER_NAME" \
      --region="$REGION" \
      --quiet
fi

if [ "$REPO_MODE" = "--github" ]; then
  # ── GitHub trigger ────────────────────────────────────────────────────────
  if [ -z "$GITHUB_OWNER" ] || [ -z "$GITHUB_REPO" ]; then
    echo ""
    echo "ERROR: --github requires --github-owner ORG and --github-repo REPO"
    echo "Usage: ./infra/trigger.sh --github YOUR_ORG YOUR_REPO_NAME"
    exit 1
  fi

  run_cmd "Create GitHub push-to-main trigger" \
    gcloud builds triggers create github \
      --name="$TRIGGER_NAME" \
      --region="$REGION" \
      --repo-name="$GITHUB_REPO" \
      --repo-owner="$GITHUB_OWNER" \
      --branch-pattern="^main$" \
      --build-config="cloudbuild.yaml" \
      --service-account="projects/${PROJECT_ID}/serviceAccounts/${BUILD_SA}" \
      --substitutions="_REGION=${REGION},_AR_REPO=${AR_REPO},_SERVICE=${SERVICE},_RUN_SA=${RUN_SA}" \
      --description="Push-to-main CI/CD for TableSpark"
else
  # ── Cloud Source Repositories trigger (manual / local upload) ────────────
  # CSR repo name must match the repo you push to in Cloud Shell.
  # If you're uploading a zip, use: gcloud source repos create tablespark
  CSR_REPO="tablespark"

  # Create the CSR repo if it doesn't exist
  if ! gcloud source repos describe "$CSR_REPO" &>/dev/null 2>&1; then
    run_cmd "Create Cloud Source Repository: ${CSR_REPO}" \
      gcloud source repos create "$CSR_REPO"
  fi

  run_cmd "Create CSR push-to-main trigger" \
    gcloud builds triggers create cloud-source-repositories \
      --name="$TRIGGER_NAME" \
      --region="$REGION" \
      --repo="$CSR_REPO" \
      --branch-pattern="^main$" \
      --build-config="cloudbuild.yaml" \
      --service-account="projects/${PROJECT_ID}/serviceAccounts/${BUILD_SA}" \
      --substitutions="_REGION=${REGION},_AR_REPO=${AR_REPO},_SERVICE=${SERVICE},_RUN_SA=${RUN_SA}" \
      --description="Push-to-main CI/CD for TableSpark"

  echo ""
  echo "──────────────────────────────────────────────────────────────────────"
  echo "CSR remote URL (run these commands in your project directory):"
  echo ""
  echo "  git init"
  echo "  git remote add google \\"
  echo "    https://source.developers.google.com/p/${PROJECT_ID}/r/${CSR_REPO}"
  echo "  git add . && git commit -m 'feat: initial TableSpark'"
  echo "  git push google main"
  echo ""
  echo "Every subsequent push to main will trigger a Cloud Build run."
  echo "──────────────────────────────────────────────────────────────────────"
fi

# ── 3. Verify trigger was created ───────────────────────────────────────────
run_cmd "Describe trigger (verify)" \
  gcloud builds triggers describe "$TRIGGER_NAME" \
    --region="$REGION"

# ── 4. Manual test run (dry-run to validate cloudbuild.yaml syntax) ──────────
echo ""
echo "── Running a manual build to verify cloudbuild.yaml ──"
echo "(This will run all steps against the current HEAD and deploy.)"
read -rp "Run manual build now? [y/N] " RUN_NOW
if [[ "${RUN_NOW:-n}" =~ ^[Yy]$ ]]; then
  run_cmd "Trigger manual Cloud Build run" \
    gcloud builds triggers run "$TRIGGER_NAME" \
      --region="$REGION" \
      --branch=main
  echo ""
  echo "Watch progress:"
  echo "  https://console.cloud.google.com/cloud-build/builds?project=${PROJECT_ID}"
fi

echo ""
echo "✅ trigger.sh complete."
echo "   Trigger: ${TRIGGER_NAME} (region: ${REGION})"
echo "   Fires on: push to main"
echo "   Build config: cloudbuild.yaml"
