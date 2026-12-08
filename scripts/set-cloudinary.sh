#!/usr/bin/env bash
# Connects Cloudinary to the live API (product photos + store logos).
# Asks for Cloud name, API key and API secret one by one (Cloudinary dashboard -> Settings -> API Keys)
# and saves them as one Cloudflare secret. Nothing is written to disk or git.
set -euo pipefail
cd "$(dirname "$0")/../backend"

echo "Cloudinary setup for Apka Bill (live server: orion-pos-api)"
echo "Find these in Cloudinary: Settings -> API Keys"
echo

read -r -p "1) Cloud name: " CLOUD_NAME
read -r -p "2) API key: " API_KEY
read -r -s -p "3) API secret (hidden): " API_SECRET
echo

CLOUD_NAME="$(printf '%s' "$CLOUD_NAME" | tr -d '[:space:]')"
API_KEY="$(printf '%s' "$API_KEY" | tr -d '[:space:]')"
API_SECRET="$(printf '%s' "$API_SECRET" | tr -d '[:space:]')"

if [[ ! "$CLOUD_NAME" =~ ^[A-Za-z0-9_-]+$ ]]; then echo "Cloud name looks wrong. Nothing was saved."; exit 1; fi
if [[ ! "$API_KEY" =~ ^[0-9]+$ ]]; then echo "API key should be only numbers. Nothing was saved."; exit 1; fi
if [[ -z "$API_SECRET" || "$API_SECRET" =~ [:@] ]]; then echo "API secret looks wrong. Nothing was saved."; exit 1; fi

printf 'cloudinary://%s:%s@%s' "$API_KEY" "$API_SECRET" "$CLOUD_NAME" \
  | npx wrangler secret put CLOUDINARY_URL --name orion-pos-api
unset API_SECRET
echo
echo "Done. Product photos and logos now upload to Cloudinary (takes effect within a minute)."
