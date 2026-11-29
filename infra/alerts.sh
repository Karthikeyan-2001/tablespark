#!/usr/bin/env bash
# infra/alerts.sh — Cloud Monitoring alert policies for TableSpark
# Run ONCE in Google Cloud Shell after deploy.sh has succeeded.
#
# Creates:
#   1. High error rate alert  — Cloud Run 5xx responses > 5% over 5 min
#   2. High latency alert     — Cloud Run p95 latency > 2 s over 5 min
#   3. Zero-instance alert    — no container starts for 10 min (service may be broken)
#   4. Notification channel   — email to the address you supply (or $ALERT_EMAIL)
#
# Budget: Cloud Monitoring is free for metric-based alerts on GCP metrics.
#
# Usage:
#   ALERT_EMAIL=your@email.com ./infra/alerts.sh
#   # or just run; it will prompt for the email

set -euo pipefail

PROJECT_ID="cultivated-age-516204-m5"
REGION="asia-south1"
SERVICE="tablespark-web"

# ── Prompt for notification email ────────────────────────────────────────────
if [ -z "${ALERT_EMAIL:-}" ]; then
  read -rp "Alert email address: " ALERT_EMAIL
fi

# Helper
run_cmd() {
  local desc="$1"; shift
  echo ""
  echo "▶ $desc"
  echo "  $ $*"
  "$@"
}

run_cmd "Set active project" \
  gcloud config set project "$PROJECT_ID"

# ── 1. Create e-mail notification channel ───────────────────────────────────
echo ""
echo "── Creating email notification channel ──"

CHANNEL_ID=$(gcloud alpha monitoring channels create \
  --display-name="TableSpark Alerts" \
  --type=email \
  --channel-labels="email_address=${ALERT_EMAIL}" \
  --format="value(name)" \
  --project="$PROJECT_ID")

echo "   Channel: $CHANNEL_ID"

# ── Helper: write a temp JSON file, create alert, remove file ────────────────
create_alert() {
  local desc="$1"
  local json_file="$2"
  echo ""
  echo "▶ Creating alert: $desc"
  gcloud alpha monitoring policies create \
    --policy-from-file="$json_file" \
    --project="$PROJECT_ID"
  rm -f "$json_file"
}

# ── 2. High error-rate alert (5xx > 5% over 5 min) ──────────────────────────
cat > /tmp/ts_alert_errors.json << JSONEOF
{
  "displayName": "TableSpark — High Error Rate (5xx > 5%)",
  "documentation": {
    "content": "Cloud Run service **${SERVICE}** is returning > 5% HTTP 5xx responses. Check Error Reporting and Cloud Logging.",
    "mimeType": "text/markdown"
  },
  "conditions": [
    {
      "displayName": "5xx error rate > 5%",
      "conditionThreshold": {
        "filter": "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"${SERVICE}\" AND resource.labels.location = \"${REGION}\" AND metric.type = \"run.googleapis.com/request_count\" AND metric.labels.response_code_class = \"5xx\"",
        "aggregations": [
          {
            "alignmentPeriod": "300s",
            "perSeriesAligner": "ALIGN_RATE",
            "crossSeriesReducer": "REDUCE_SUM",
            "groupByFields": ["resource.labels.service_name"]
          }
        ],
        "denominatorFilter": "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"${SERVICE}\" AND resource.labels.location = \"${REGION}\" AND metric.type = \"run.googleapis.com/request_count\"",
        "denominatorAggregations": [
          {
            "alignmentPeriod": "300s",
            "perSeriesAligner": "ALIGN_RATE",
            "crossSeriesReducer": "REDUCE_SUM",
            "groupByFields": ["resource.labels.service_name"]
          }
        ],
        "comparison": "COMPARISON_GT",
        "thresholdValue": 0.05,
        "duration": "0s",
        "trigger": { "count": 1 }
      }
    }
  ],
  "alertStrategy": {
    "notificationRateLimit": { "period": "1800s" },
    "autoClose": "604800s"
  },
  "combiner": "OR",
  "enabled": true,
  "notificationChannels": ["${CHANNEL_ID}"]
}
JSONEOF

create_alert "High error rate" /tmp/ts_alert_errors.json

# ── 3. High latency alert (p95 > 2 s over 5 min) ────────────────────────────
cat > /tmp/ts_alert_latency.json << JSONEOF
{
  "displayName": "TableSpark — High p95 Latency (> 2 s)",
  "documentation": {
    "content": "Cloud Run service **${SERVICE}** p95 request latency exceeded 2 seconds. Check Gemini response times or cold-start frequency.",
    "mimeType": "text/markdown"
  },
  "conditions": [
    {
      "displayName": "p95 latency > 2000 ms",
      "conditionThreshold": {
        "filter": "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"${SERVICE}\" AND resource.labels.location = \"${REGION}\" AND metric.type = \"run.googleapis.com/request_latencies\"",
        "aggregations": [
          {
            "alignmentPeriod": "300s",
            "perSeriesAligner": "ALIGN_DELTA",
            "crossSeriesReducer": "REDUCE_PERCENTILE_95",
            "groupByFields": ["resource.labels.service_name"]
          }
        ],
        "comparison": "COMPARISON_GT",
        "thresholdValue": 2000,
        "duration": "0s",
        "trigger": { "count": 1 }
      }
    }
  ],
  "alertStrategy": {
    "notificationRateLimit": { "period": "3600s" },
    "autoClose": "604800s"
  },
  "combiner": "OR",
  "enabled": true,
  "notificationChannels": ["${CHANNEL_ID}"]
}
JSONEOF

create_alert "High p95 latency" /tmp/ts_alert_latency.json

# ── 4. Zero-instance warning (possible cold-start loop or crash) ─────────────
cat > /tmp/ts_alert_instances.json << JSONEOF
{
  "displayName": "TableSpark — No Active Instances (10 min)",
  "documentation": {
    "content": "Cloud Run service **${SERVICE}** has had 0 active container instances for 10 minutes while receiving requests. Possible crash loop or container startup failure.",
    "mimeType": "text/markdown"
  },
  "conditions": [
    {
      "displayName": "Active instances = 0 for 10 min",
      "conditionThreshold": {
        "filter": "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"${SERVICE}\" AND resource.labels.location = \"${REGION}\" AND metric.type = \"run.googleapis.com/container/instance_count\"",
        "aggregations": [
          {
            "alignmentPeriod": "600s",
            "perSeriesAligner": "ALIGN_MEAN",
            "crossSeriesReducer": "REDUCE_SUM",
            "groupByFields": ["resource.labels.service_name"]
          }
        ],
        "comparison": "COMPARISON_LT",
        "thresholdValue": 1,
        "duration": "600s",
        "trigger": { "count": 1 }
      }
    }
  ],
  "alertStrategy": {
    "notificationRateLimit": { "period": "3600s" },
    "autoClose": "604800s"
  },
  "combiner": "OR",
  "enabled": true,
  "notificationChannels": ["${CHANNEL_ID}"]
}
JSONEOF

create_alert "Zero instances" /tmp/ts_alert_instances.json

# ── 5. List created policies ─────────────────────────────────────────────────
echo ""
echo "── Alert policies created ──"
gcloud alpha monitoring policies list \
  --filter="displayName:TableSpark" \
  --format="table(displayName, name, enabled)" \
  --project="$PROJECT_ID"

echo ""
echo "✅ alerts.sh complete."
echo "   Alerts → notification email: ${ALERT_EMAIL}"
echo "   View all alerts:"
echo "   https://console.cloud.google.com/monitoring/alerting?project=${PROJECT_ID}"
