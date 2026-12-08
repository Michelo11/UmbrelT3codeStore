#!/bin/bash
# Aggiorna la versione di T3 Code nel Dockerfile, con i checksum della release,
# e la revisione dell'immagine (tag e versione dell'app: <versione>-<revisione>).
# Uso: image/update-t3-version.sh 0.1.16        nuova versione di T3 Code (revisione 1)
#      image/update-t3-version.sh 0.1.15 2      stessa versione, nuova revisione dell'immagine
set -euo pipefail

version="${1:?uso: $0 <versione, es. 0.1.16> [revisione]}"
rev="${2:-1}"
[[ "$rev" =~ ^[0-9]+$ ]] || { echo "revisione non valida: $rev" >&2; exit 1; }
dir="$(cd "$(dirname "$0")" && pwd)"
sums="$(curl -fsSL "https://github.com/pingdotgg/t3code/releases/download/v${version}/SHA256SUMS")"

x64="$(awk -v f="t3-${version}-linux-x64.tar.gz" '$2==f || $2=="*"f {print $1}' <<<"$sums")"
arm64="$(awk -v f="t3-${version}-linux-arm64.tar.gz" '$2==f || $2=="*"f {print $1}' <<<"$sums")"
[ -n "$x64" ] && [ -n "$arm64" ] || { echo "checksum Linux non trovati per v${version}" >&2; exit 1; }

# sed -i portabile (GNU e macOS)
sedi() { local f="${@: -1}"; sed "${@:1:$#-1}" "$f" > "$f.tmp" && mv "$f.tmp" "$f"; }

sedi \
  -e "s/^ARG T3_VERSION=.*/ARG T3_VERSION=${version}/" \
  -e "s/^ARG T3_UMBREL_REVISION=.*/ARG T3_UMBREL_REVISION=${rev}/" \
  -e "s/^ARG T3_SHA256_X64=.*/ARG T3_SHA256_X64=${x64}/" \
  -e "s/^ARG T3_SHA256_ARM64=.*/ARG T3_SHA256_ARM64=${arm64}/" \
  "$dir/Dockerfile"

root="$(dirname "$dir")"
sedi -E "s#(t3code-umbrel:)[0-9][^[:space:]]*#\1${version}-${rev}#" "$root/t3store-t3code/docker-compose.yml"
sedi -E "s/^version: \".*\"/version: \"${version}-${rev}\"/" "$root/t3store-t3code/umbrel-app.yml"

echo "T3 Code ${version}, immagine ${version}-${rev}: Dockerfile, docker-compose.yml e umbrel-app.yml aggiornati."
echo "Aggiorna releaseNotes in umbrel-app.yml, poi commit e push: la GitHub Action pubblica la nuova immagine."
