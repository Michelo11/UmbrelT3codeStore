#!/bin/bash
# Aggiorna la versione di T3 Code nel Dockerfile, con i checksum della release.
# Uso: image/update-t3-version.sh 0.1.16
set -euo pipefail

version="${1:?uso: $0 <versione, es. 0.1.16>}"
dir="$(cd "$(dirname "$0")" && pwd)"
sums="$(curl -fsSL "https://github.com/pingdotgg/t3code/releases/download/v${version}/SHA256SUMS")"

x64="$(awk -v f="t3-${version}-linux-x64.tar.gz" '$2==f || $2=="*"f {print $1}' <<<"$sums")"
arm64="$(awk -v f="t3-${version}-linux-arm64.tar.gz" '$2==f || $2=="*"f {print $1}' <<<"$sums")"
[ -n "$x64" ] && [ -n "$arm64" ] || { echo "checksum Linux non trovati per v${version}" >&2; exit 1; }

sed -i \
  -e "s/^ARG T3_VERSION=.*/ARG T3_VERSION=${version}/" \
  -e "s/^ARG T3_SHA256_X64=.*/ARG T3_SHA256_X64=${x64}/" \
  -e "s/^ARG T3_SHA256_ARM64=.*/ARG T3_SHA256_ARM64=${arm64}/" \
  "$dir/Dockerfile"

root="$(dirname "$dir")"
sed -i -E "s#(t3code-umbrel:)[0-9][^[:space:]]*#\1${version}#" "$root/t3store-t3code/docker-compose.yml"
sed -i -E "s/^version: \".*\"/version: \"${version}\"/" "$root/t3store-t3code/umbrel-app.yml"

echo "T3 Code ${version}: Dockerfile, docker-compose.yml e umbrel-app.yml aggiornati."
echo "Fai commit e push: la GitHub Action pubblica la nuova immagine, poi aggiorna l'app da Umbrel."
