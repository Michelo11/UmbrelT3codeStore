#!/bin/bash
# Installa le toolchain globali con mise sul volume (/home/t3/.local/share/mise),
# così restano tra un aggiornamento e l'altro dell'immagine.
# MISE_TOOLS: strumenti separati da spazi (sintassi di "mise use -g"); "none" per nessuno.
# Si ripete solo se l'elenco cambia; per aggiungere altro: "mise use -g go@latest".
set -uo pipefail

TOOLS="${MISE_TOOLS:-node@lts java@temurin-21 python@3.12}"
MARKER="${T3CODE_HOME:-/home/t3/.t3}/umbrel-toolchain-installed"

[ "$TOOLS" = "none" ] && { echo "nessuna toolchain da installare (MISE_TOOLS=none)"; exit 0; }
command -v mise >/dev/null 2>&1 || { echo "mise non trovato nell'immagine"; exit 1; }

wanted="$(printf '%s\n' $TOOLS | sort | tr '\n' ' ')"
if [ -f "$MARKER" ] && [ "$(cat "$MARKER")" = "$wanted" ]; then
  echo "toolchain già installate: $wanted"
  exit 0
fi

mkdir -p "$MISE_DATA_DIR" "$MISE_CONFIG_DIR" "$MISE_CACHE_DIR"
echo "installo: $wanted (al primo avvio può richiedere diversi minuti)"
# shellcheck disable=SC2086
if mise use -g $TOOLS; then
  mise reshim >/dev/null 2>&1 || true
  printf '%s' "$wanted" > "$MARKER"
  echo "fatto: $(mise ls --global --current 2>/dev/null | awk '{print $1"@"$2}' | tr '\n' ' ')"
else
  echo "installazione fallita (riprovo al prossimo avvio)"
  exit 1
fi
