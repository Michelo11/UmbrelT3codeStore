# syntax=docker/dockerfile:1.7
#
# T3 Code headless per Umbrel.
# - binario ufficiale di T3 Code (release GitHub pingdotgg/t3code), checksum verificato
# - router con pagina di setup /__setup per il pairing (porta unica 8080)
# - gestore dei workspace (clone/aggiornamento/registrazione progetti)
# - agenti (Claude Code, Codex, OpenCode) installati sul volume al primo avvio

FROM node:22-bookworm-slim

ARG TARGETARCH
ARG T3_VERSION=0.1.15
ARG T3_SHA256_X64=ea80913cdfb6c823614cac110dc86b32dc7a9fb3369cedacea029ef08414e7a4
ARG T3_SHA256_ARM64=e7dc5bb8d5fd0059fbca314810fd12e5e42b65f4222514059e6cd1b8c4670015

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8

# Strumenti di base per gli agenti e per il gestore dei workspace
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ca-certificates curl git git-lfs openssh-client gnupg \
      tini gosu jq qrencode tzdata procps less nano vim-tiny unzip xz-utils zip \
      ripgrep fd-find tree file bash-completion \
      python3 python3-venv python3-pip make g++ pkg-config \
      libatomic1; \
    ln -sf /usr/bin/fdfind /usr/local/bin/fd; \
    # GitHub CLI (pull request, login per i repository privati)
    install -d -m 0755 /etc/apt/keyrings; \
    curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /etc/apt/keyrings/githubcli-archive-keyring.gpg; \
    chmod a+r /etc/apt/keyrings/githubcli-archive-keyring.gpg; \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends gh; \
    rm -rf /var/lib/apt/lists/*

# T3 Code: binario ufficiale, verificato con lo SHA256 fissato qui sopra
RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      amd64) key=linux-x64;   sum="$T3_SHA256_X64" ;; \
      arm64) key=linux-arm64; sum="$T3_SHA256_ARM64" ;; \
      *) echo "architettura non supportata: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    archive="t3-${T3_VERSION}-${key}.tar.gz"; \
    curl -fsSL -o "/tmp/${archive}" \
      "https://github.com/pingdotgg/t3code/releases/download/v${T3_VERSION}/${archive}"; \
    echo "${sum}  /tmp/${archive}" | sha256sum -c -; \
    mkdir -p /opt/t3; \
    tar -xzf "/tmp/${archive}" -C /opt/t3 --strip-components=1; \
    rm -f "/tmp/${archive}"; \
    /opt/t3/t3 --version

# Utente non root per server e agenti (UID/GID adattati a PUID/PGID all'avvio).
# L'immagine node ha già "node" con UID 1000: lo rinominiamo in t3.
RUN set -eux; \
    usermod -l t3 -d /home/t3 -m -s /bin/bash node; \
    groupmod -n t3 node; \
    mkdir -p /workspace; \
    chown t3:t3 /workspace

COPY --chmod=0755 rootfs/opt/t3-umbrel/ /opt/t3-umbrel/
RUN ln -s /opt/t3-umbrel/t3 /usr/local/bin/t3

ENV HOME=/home/t3 \
    T3CODE_HOME=/home/t3/.t3 \
    T3CODE_MODE=web \
    T3CODE_NO_BROWSER=true \
    T3_INTERNAL_PORT=3773 \
    T3_LISTEN_PORT=8080 \
    T3_WORKSPACE=/workspace \
    NPM_CONFIG_PREFIX=/home/t3/.local \
    PATH=/home/t3/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    T3_IMAGE_T3_VERSION=${T3_VERSION}

WORKDIR /workspace
VOLUME ["/home/t3", "/workspace"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${T3_LISTEN_PORT}/__setup/health" >/dev/null || exit 1

ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/opt/t3-umbrel/entrypoint.sh"]
