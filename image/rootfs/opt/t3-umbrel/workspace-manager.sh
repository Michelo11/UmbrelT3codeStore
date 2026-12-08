#!/bin/bash
# Gestore dei workspace (gira come utente t3).
#
# Ad ogni giro:
#   1. legge $T3_WORKSPACE/repos.txt e clona i repository mancanti;
#   2. aggiorna quelli elencati (T3_WS_UPDATE = off | fetch | ff);
#   3. registra in T3 Code ogni checkout Git presente in $T3_WORKSPACE
#      (anche quelli copiati a mano o creati da T3), senza riavviare.
#
# repos.txt: una riga per repository,  <url-git> [nome-cartella] [branch]
set -u

WS="${T3_WORKSPACE:-/workspace}"
INTERVAL="${T3_WS_SYNC_INTERVAL:-300}"
UPDATE="${T3_WS_UPDATE:-ff}"
PORT="${T3_INTERNAL_PORT:-3773}"
STATE_DIR="${T3CODE_HOME:-/home/t3/.t3}"
STATE_FILE="${STATE_DIR}/umbrel-registered-projects"
LOG_FILE="${STATE_DIR}/umbrel-workspaces.log"
REPOS_FILE="${WS}/repos.txt"
T3_BIN="${T3_BIN:-/opt/t3/t3}"
export GIT_TERMINAL_PROMPT=0

log() {
  local line
  line="$(date '+%Y-%m-%d %H:%M:%S') $*"
  printf '%s\n' "$line"
  printf '%s\n' "$line" >> "$LOG_FILE" 2>/dev/null || true
}

trim_log() {
  [ -f "$LOG_FILE" ] || return 0
  if [ "$(wc -l < "$LOG_FILE")" -gt 500 ]; then
    tail -n 200 "$LOG_FILE" > "${LOG_FILE}.tmp" && mv "${LOG_FILE}.tmp" "$LOG_FILE"
  fi
}

wait_for_server() {
  local i
  for ((i = 0; i < 300; i++)); do
    curl -fsS --max-time 3 "http://127.0.0.1:${PORT}/.well-known/t3/environment" >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}

write_template() {
  [ -e "$REPOS_FILE" ] && return 0
  cat > "$REPOS_FILE" <<'EOF'
# Repository gestiti in automatico da T3 Code su Umbrel.
# Una riga per repository:  <url-git> [nome-cartella] [branch]
# Esempi:
#   https://github.com/utente/progetto.git
#   https://github.com/utente/altro.git  altro-dev  develop
#   git@github.com:utente/privato.git
#
# Repository privati: via HTTPS dopo "gh auth login" nel terminale di T3 Code,
# via SSH con una chiave in /home/t3/.ssh.
# Ogni cartella con un repository Git qui dentro diventa un progetto in T3 Code.
EOF
  log "creato ${REPOS_FILE} di esempio"
}

valid_dir_name() {
  [[ "$1" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*$ ]] && [ "$1" != "repos.txt" ]
}

sync_repos() {
  [ -f "$REPOS_FILE" ] || return 0
  local url dir branch extra path
  while read -r url dir branch extra || [ -n "${url:-}" ]; do
    url="${url%$'\r'}"; dir="${dir%$'\r'}"; branch="${branch%$'\r'}"
    [ -z "$url" ] && continue
    case "$url" in \#*) continue ;; -*) log "URL non valido, salto: $url"; continue ;; esac

    if [ -z "$dir" ]; then
      dir="${url%/}"; dir="${dir##*/}"; dir="${dir##*:}"; dir="${dir%.git}"
    fi
    if ! valid_dir_name "$dir"; then
      log "nome cartella non valido per $url: '$dir', salto"
      continue
    fi
    path="${WS}/${dir}"

    if [ ! -e "$path" ]; then
      log "clono $url in $dir${branch:+ (branch $branch)}"
      if [ -n "$branch" ]; then
        timeout 900 git clone --quiet --branch "$branch" -- "$url" "$path" </dev/null || log "clone fallito: $url"
      else
        timeout 900 git clone --quiet -- "$url" "$path" </dev/null || log "clone fallito: $url"
      fi
      continue
    fi

    [ -e "${path}/.git" ] || { log "$dir esiste ma non è un repository Git, lo lascio stare"; continue; }

    case "$UPDATE" in
      off) ;;
      fetch)
        timeout 300 git -C "$path" fetch --all --prune --quiet </dev/null || log "fetch fallito: $dir"
        ;;
      *)
        timeout 300 git -C "$path" fetch --all --prune --quiet </dev/null || { log "fetch fallito: $dir"; continue; }
        # Pull solo con working tree pulito e upstream: mai sopra lavoro in corso.
        if [ -z "$(git -C "$path" status --porcelain 2>/dev/null)" ] \
           && git -C "$path" rev-parse --abbrev-ref '@{u}' >/dev/null 2>&1; then
          before="$(git -C "$path" rev-parse HEAD)"
          if git -C "$path" merge --ff-only --quiet '@{u}' >/dev/null 2>&1; then
            [ "$before" != "$(git -C "$path" rev-parse HEAD)" ] && log "$dir aggiornato"
          else
            log "$dir: fast-forward non possibile, lascio com'è"
          fi
        fi
        ;;
    esac
  done < "$REPOS_FILE"
}

register_projects() {
  local dir
  touch "$STATE_FILE"
  for dir in "$WS"/*/; do
    [ -d "$dir" ] || continue
    dir="${dir%/}"
    [ -e "${dir}/.git" ] || continue
    grep -qxF -- "$dir" "$STATE_FILE" && continue
    if "$T3_BIN" project add "$dir" </dev/null >/dev/null 2>&1; then
      printf '%s\n' "$dir" >> "$STATE_FILE"
      log "progetto registrato: $dir"
    else
      log "registrazione non riuscita per $dir, riprovo al prossimo giro"
    fi
  done
  # Dimentica le cartelle eliminate: se ne ricrei una con lo stesso nome viene
  # registrata di nuovo.
  local kept tmp="${STATE_FILE}.tmp"
  : > "$tmp"
  while IFS= read -r kept; do
    [ -e "${kept}/.git" ] && printf '%s\n' "$kept" >> "$tmp"
  done < "$STATE_FILE"
  mv "$tmp" "$STATE_FILE"
}

main() {
  log "attendo che T3 Code sia pronto"
  wait_for_server || { log "T3 Code non risponde: gestore dei workspace non avviato"; return 1; }
  [ -d "$WS" ] && [ -w "$WS" ] || { log "$WS non esiste o non è scrivibile"; return 1; }
  write_template
  log "pronto: workspace $WS, ogni ${INTERVAL}s, aggiornamento '$UPDATE'"

  while :; do
    sync_repos
    register_projects
    trim_log
    [ "$INTERVAL" -gt 0 ] 2>/dev/null || break
    sleep "$INTERVAL"
  done
}

main
