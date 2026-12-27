#!/usr/bin/env bash
# Legt App, Volume und Schlüssel bei Fly.io an, falls sie fehlen, und liefert aus. Beliebig oft ausführbar.
# Erwartet: FLY_API_TOKEN, APP_PASSWORD, APP. Optional: ORG, REGION.
set -euo pipefail
: "${FLY_API_TOKEN:?}" "${APP_PASSWORD:?}" "${APP:?}"
ORG=${ORG:-personal} REGION=${REGION:-fra}

# Jede Abfrage steht einzeln, damit ein Fehler abbricht und nicht als "fehlt" gilt.
apps=$(flyctl apps list --json)
if ! jq -e --arg a "$APP" 'any(.[]?; .Name == $a or .name == $a)' <<<"$apps" >/dev/null; then
  flyctl apps create "$APP" --org "$ORG" --yes
fi

volumes=$(flyctl volumes list -a "$APP" --json)
if ! jq -e 'any(.[]?; .name == "data" or .Name == "data")' <<<"$volumes" >/dev/null; then
  flyctl volumes create data -a "$APP" --region "$REGION" --size 3 --snapshot-retention 14 --yes
fi

# Der Schlüssel entsteht einmal und bleibt. Ein neuer würde die Garmin-Verbindung unlesbar machen.
known=$(flyctl secrets list -a "$APP" --json)
{
  printf 'APP_PASSWORD="""%s"""\n' "$APP_PASSWORD"
  if ! jq -e 'any(.[]?; .name == "SECRET_KEY" or .Name == "SECRET_KEY")' <<<"$known" >/dev/null; then
    printf 'SECRET_KEY=%s\n' "$(openssl rand -hex 32)"
  fi
} | flyctl secrets import -a "$APP" --stage

flyctl deploy -a "$APP" --ha=false --remote-only --yes

url="https://$APP.fly.dev"
for _ in $(seq 30); do
  if curl -fsS -m 10 "$url/api/health" >/dev/null 2>&1; then
    echo "Läuft: $url"
    if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "Der Sport-Monitor läuft: $url" >>"$GITHUB_STEP_SUMMARY"; fi
    exit 0
  fi
  sleep 5
done
echo "Ausgeliefert, aber $url antwortet nicht." >&2
exit 1
