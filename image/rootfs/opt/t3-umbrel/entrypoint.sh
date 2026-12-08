#!/bin/bash
# Avvio del container T3 Code per Umbrel (gira come root solo per sistemare
# UID/permessi, poi tutto passa all'utente t3).
set -euo pipefail

log() { printf '[t3-umbrel] %s\n' "$*"; }

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
T3CODE_HOME="${T3CODE_HOME:-/home/t3/.t3}"
WS="${T3_WORKSPACE:-/workspace}"
INTERNAL_PORT="${T3_INTERNAL_PORT:-3773}"
LISTEN_PORT="${T3_LISTEN_PORT:-8080}"
APP=/opt/t3-umbrel

# Esegue come utente t3, senza la chiave di setup nell'ambiente.
as_t3() { /usr/sbin/gosu t3 env -u T3_SETUP_KEY HOME=/home/t3 "$@"; }

if [ "$(id -u)" -ne 0 ]; then
  log "ERRORE: l'entrypoint deve partire come root (poi passa all'utente t3)"
  exit 1
fi
if [ "$PUID" = "0" ]; then
  log "ERRORE: PUID=0 non è permesso: T3 Code e gli agenti non girano come root"
  exit 1
fi

# --- utente t3 con PUID/PGID ------------------------------------------------
if [ "$(id -g t3)" != "$PGID" ]; then
  groupmod -o -g "$PGID" t3
fi
if [ "$(id -u t3)" != "$PUID" ]; then
  usermod -o -u "$PUID" t3
fi

# --- cartelle e permessi ------------------------------------------------------
mkdir -p /home/t3 "$T3CODE_HOME" "$WS"
for d in /home/t3 "$T3CODE_HOME" "$WS"; do
  owner="$(stat -c '%u:%g' "$d")"
  if [ "$owner" != "${PUID}:${PGID}" ]; then
    chown "${PUID}:${PGID}" "$d"
  fi
done
# Prima installazione o UID cambiato: sistema la home (non il workspace,
# che contiene i tuoi file e viene solo "adottato" nella cartella radice).
if [ ! -f "${T3CODE_HOME}/.umbrel-owner" ] || [ "$(cat "${T3CODE_HOME}/.umbrel-owner")" != "${PUID}:${PGID}" ]; then
  log "sistemo i permessi di /home/t3 per ${PUID}:${PGID}"
  chown -R "${PUID}:${PGID}" /home/t3
  printf '%s\n' "${PUID}:${PGID}" > "${T3CODE_HOME}/.umbrel-owner"
  chown "${PUID}:${PGID}" "${T3CODE_HOME}/.umbrel-owner"
fi
chmod 700 "$T3CODE_HOME"

# --- git e GitHub (ad ogni avvio) --------------------------------------------
gitset() { as_t3 git config --global "$@"; }
gitset init.defaultBranch main
gitset pull.ff only
gitset push.autoSetupRemote true
# Hook globali: pre-push blocca push su main/master e force push (vedi git-hooks/_hook).
gitset core.hooksPath "$APP/git-hooks"
# gh come credential helper: funziona con GH_TOKEN o dopo il login dalla pagina di setup.
gitset --replace-all credential.https://github.com.helper ''
gitset --add credential.https://github.com.helper '!/usr/bin/gh auth git-credential'
gitset --replace-all credential.https://gist.github.com.helper ''
gitset --add credential.https://gist.github.com.helper '!/usr/bin/gh auth git-credential'
# Identità: le variabili d'ambiente vincono; altrimenti vale quella salvata dalla
# pagina di setup; al primo avvio un valore predefinito.
if [ -n "${GIT_USER_NAME:-}" ]; then
  gitset user.name "$GIT_USER_NAME"
elif ! as_t3 git config --global user.name >/dev/null; then
  gitset user.name "T3 Code on Umbrel"
fi
if [ -n "${GIT_USER_EMAIL:-}" ]; then
  gitset user.email "$GIT_USER_EMAIL"
elif ! as_t3 git config --global user.email >/dev/null; then
  gitset user.email "t3code@umbrel.local"
fi
if [ -n "${GH_TOKEN:-}" ]; then
  log "GitHub: uso GH_TOKEN dal docker-compose"
elif as_t3 gh auth status --hostname github.com >/dev/null 2>&1; then
  log "GitHub: login gh salvato sul volume"
else
  log "GitHub: nessun token. Aggiungilo dalla pagina di setup (/__setup) o con GH_TOKEN."
fi

# --- istruzioni per gli agenti (ad ogni avvio) -------------------------------
# Claude Code le legge da /etc/claude-code/CLAUDE.md (nell'immagine); Codex e
# OpenCode dai loro file globali. Un file senza la riga "t3-umbrel" in testa è
# stato personalizzato: lo lasciamo stare.
for dest in /home/t3/.codex/AGENTS.md /home/t3/.config/opencode/AGENTS.md; do
  if [ ! -e "$dest" ] || head -n1 "$dest" | grep -q 't3-umbrel'; then
    as_t3 mkdir -p "$(dirname "$dest")"
    as_t3 cp "$APP/config/AGENTS.md" "$dest"
  fi
done

# --- chiave della pagina di setup -------------------------------------------
KEY_FILE="${T3CODE_HOME}/setup-key"
if [ -n "${T3_SETUP_KEY:-}" ]; then
  setup_key="$T3_SETUP_KEY"
  log "chiave di setup: quella impostata nel container (su Umbrel: la password dell'app)"
elif [ -s "$KEY_FILE" ]; then
  setup_key="$(cat "$KEY_FILE")"
  log "chiave di setup: quella salvata in ${KEY_FILE}"
else
  setup_key="$(head -c 18 /dev/urandom | base64 | tr -d '/+=' | head -c 24)"
  printf '%s\n' "$setup_key" > "$KEY_FILE"
  chown "${PUID}:${PGID}" "$KEY_FILE"
  chmod 600 "$KEY_FILE"
  log "chiave di setup generata e salvata in ${KEY_FILE}:"
  log "    ${setup_key}"
fi
export T3_SETUP_KEY="$setup_key"   # solo il router la riceve (as_t3 la toglie)

# --- avvio dei processi -------------------------------------------------------
pids=()
# Ferma tutto ciò che gira come t3 (server, router, agenti, gestore) ed esce.
shutdown() {
  local code="${1:-0}" i
  trap - TERM INT HUP
  log "arresto in corso"
  pkill -TERM -u t3 2>/dev/null || true
  for ((i = 0; i < 30; i++)); do
    pgrep -u t3 >/dev/null 2>&1 || break
    sleep 0.5
  done
  pkill -KILL -u t3 2>/dev/null || true
  exit "$code"
}
trap 'shutdown 0' TERM INT HUP

# 1) T3 Code headless, solo su loopback: da fuori si passa dal router.
#    Il banner di avvio contiene un token di pairing (5 minuti): lo togliamo dai log.
as_t3 env T3CODE_HOME="$T3CODE_HOME" T3CODE_NO_BROWSER=true \
  /opt/t3/t3 serve --host 127.0.0.1 --port "$INTERNAL_PORT" "$WS" 2>&1 \
  | sed -u -E -e 's/(token=|token%3D)[A-Za-z0-9_-]+/\1<nascosto>/g' \
       -e 's/^(Token:[[:space:]]*).*/\1<nascosto>/' -e '/[█▀▄]/d' &
pids+=($!)

# 2) Router + pagina di setup sulla porta pubblica del container.
/usr/sbin/gosu t3 env HOME=/home/t3 /usr/local/bin/node "$APP/router.mjs" &
pids+=($!)

# 3) Toolchain (mise) e poi agenti, sul volume (in background, solo se mancano o cambiano).
( as_t3 bash "$APP/install-toolchain.sh" 2>&1 | sed -u 's/^/[toolchain] /'
  as_t3 bash "$APP/install-agents.sh" 2>&1 | sed -u 's/^/[agents] /' ) &

# 4) Gestore dei workspace.
( as_t3 bash "$APP/workspace-manager.sh" 2>&1 | sed -u 's/^/[workspaces] /' ) &

log "T3 Code interno su 127.0.0.1:${INTERNAL_PORT}, accesso su :${LISTEN_PORT} (setup su /__setup)"

# Se il server o il router si fermano, esce anche il container e Docker lo riavvia.
set +e
wait -n "${pids[@]}"
status=$?
log "un processo principale si è fermato (codice $status)"
shutdown "$(( status == 0 ? 1 : status ))"
