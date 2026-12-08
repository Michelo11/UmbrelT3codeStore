#!/bin/bash
# Installa gli agenti CLI nel prefisso npm sul volume (/home/t3/.local), così
# restano tra un aggiornamento e l'altro dell'immagine e possono aggiornarsi da soli.
# T3_AGENTS: pacchetti npm separati da spazi; "none" per non installare nulla.
set -uo pipefail

AGENTS="${T3_AGENTS:-@anthropic-ai/claude-code @openai/codex opencode-ai}"
PREFIX="${NPM_CONFIG_PREFIX:-/home/t3/.local}"
MARKER="${T3CODE_HOME:-/home/t3/.t3}/umbrel-agents-installed"

[ "$AGENTS" = "none" ] && { echo "nessun agente da installare (T3_AGENTS=none)"; exit 0; }

wanted="$(printf '%s\n' $AGENTS | sort | tr '\n' ' ')"
if [ -f "$MARKER" ] && [ "$(cat "$MARKER")" = "$wanted" ]; then
  echo "agenti già installati: $wanted"
  exit 0
fi

mkdir -p "$PREFIX"
echo "installo: $wanted (può richiedere qualche minuto)"
failed=0
for pkg in $AGENTS; do
  if npm install -g --prefix "$PREFIX" --no-fund --no-audit --loglevel=error "$pkg"; then
    echo "ok: $pkg"
  else
    echo "installazione fallita: $pkg (riprovo al prossimo avvio)"
    failed=1
  fi
done
[ "$failed" -eq 0 ] && printf '%s' "$wanted" > "$MARKER"
echo "fatto. Accedi agli agenti da T3 Code (Settings → Providers) o dal terminale."
