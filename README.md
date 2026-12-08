# T3 Code su Umbrel (Community App Store)

App per umbrelOS che esegue **T3 Code in modalità headless** (`t3 serve`) in un container costruito con il **nostro Dockerfile**:

- l'interfaccia web di T3 Code si apre come app dalla home di Umbrel (`http://umbrel.local:3773`);
- pagina di setup (`/__setup`) per creare link di pairing con QR, protetta dalla password dell'app;
- accesso dalle app desktop/mobile di T3 Code (LAN, Tailscale o T3 Connect);
- **workspace gestiti in automatico**: clone, aggiornamento e registrazione dei progetti;
- agenti (Claude Code, Codex, OpenCode) e toolchain (mise: Node LTS, Java 21, Python 3.12) installati sul volume al primo avvio;
- GitHub pronto all'uso: token e identità git dalla pagina di setup, `gh` come credential helper;
- regole comuni per gli agenti: istruzioni (`CLAUDE.md` / `AGENTS.md`), permessi di Claude Code a livello di sistema e un hook git che blocca push su main/master e force push.

## Struttura

```
umbrel-app-store.yml                 id dello store: t3store
t3store-t3code/
  umbrel-app.yml                     manifest dell'app (porta 3773)
  docker-compose.yml                 app_proxy + container T3 Code
  icon.svg
image/
  Dockerfile                         node:22-bookworm-slim + binario ufficiale T3 Code (SHA256 verificato)
  update-t3-version.sh               aggiorna versione e checksum di T3 Code
  rootfs/opt/t3-umbrel/
    entrypoint.sh                    PUID/PGID, permessi, avvio e supervisione dei processi
    router.mjs                       porta 8080: /__setup + proxy (HTTP e WebSocket) verso T3 Code
    workspace-manager.sh             clone / pull / registrazione progetti
    install-agents.sh                agenti npm sul volume
    install-toolchain.sh             toolchain mise sul volume (MISE_TOOLS)
    config/AGENTS.md                 istruzioni per gli agenti (→ /etc/claude-code/CLAUDE.md, ~/.codex, ~/.config/opencode)
    config/managed-settings.json     permessi di Claude Code (→ /etc/claude-code/managed-settings.json)
    git-hooks/_hook                  hook git globali: pre-push protetto + hook del repository
    t3                               comando `t3` che gira sempre come utente t3
.github/workflows/image.yml          build multi-arch (amd64 + arm64) e push su GHCR
```

Dentro il container:

```
Umbrel app_proxy :3773 ──► router :8080 ──┬─ /__setup/*  pagina di setup
                                          └─ tutto il resto ──► t3 serve 127.0.0.1:3773
```

`t3 serve` ascolta solo su loopback; tutto passa dal router. T3 Code chiede comunque il pairing anche alle connessioni locali.

## Installazione

Umbrel non compila immagini dai Community Store, scarica solo immagini già pubblicate. Il Dockerfile viene quindi compilato da GitHub Actions e pubblicato su GitHub Container Registry.

1. Crea un repository GitHub **pubblico** (es. `UmbrelT3codeStore`) e carica tutti questi file, compresa `.github/`.
2. Sostituisci i segnaposto:
   - in `t3store-t3code/docker-compose.yml`: `tuo-utente-github`, **in minuscolo**;
   - in `t3store-t3code/umbrel-app.yml`: `TUO-UTENTE-GITHUB` e `TUO-NOME`.
3. Fai push su `main`. La GitHub Action **Build T3 Code image** pubblica `ghcr.io/<utente>/t3code-umbrel:0.1.15`; la trovi anche in Actions, dove puoi avviarla a mano.
4. Su GitHub apri **Packages → t3code-umbrel → Package settings** e imposta la visibilità su **Public**, altrimenti Umbrel non riesce a scaricarla.
5. Su Umbrel: **App Store → ⋯ → Community App Stores**, incolla l'URL del repo, apri "T3 Code Store" e installa **T3 Code**.

Al primo avvio gli agenti si installano in background, quindi possono servire alcuni minuti prima che compaiano in T3 Code.

## Primo accesso e pairing

1. Nella scheda dell'app su Umbrel copia la **password**: è la chiave di setup.
2. Apri `http://umbrel.local:3773/__setup` e inserisci la chiave.
3. Controlla l'**indirizzo pubblico**: per default è quello da cui apri la pagina. Puoi salvarne un altro, es. l'IP LAN o l'IP Tailscale con porta 3773.
4. Premi **Crea link di pairing**, poi **Collega questo browser**. Da quel momento l'icona dell'app apre direttamente T3 Code.
5. Per gli altri dispositivi crea altri link: il QR serve per l'app mobile, il link per l'app desktop (Add environment).
6. In T3 Code → Settings → Providers accedi agli agenti (Claude, Codex…).

Da SSH sull'Umbrel, in alternativa alla pagina di setup:

```bash
sudo docker exec -it t3store-t3code_server_1 t3 pair
sudo docker exec -it t3store-t3code_server_1 t3 auth pairing create --base-url http://umbrel.local:3773 --label laptop
```

## Workspace automatici

La cartella `t3code-workspaces` compare nell'app **File** di Umbrel ed è montata come `/workspace`.

- Ogni repository Git al suo interno (anche copiato a mano o creato da T3 Code) viene registrato come progetto entro un giro del gestore, senza riavvio.
- `t3code-workspaces/repos.txt` contiene i repository da gestire (il file viene creato al primo avvio):

  ```
  https://github.com/utente/progetto.git
  https://github.com/utente/altro.git  altro-dev  develop
  git@github.com:utente/privato.git
  ```

  Mancanti → clonati. Esistenti → `fetch` e pull fast-forward **solo con working tree pulito**, così il lavoro in corso tuo o degli agenti non viene mai toccato.
- Repository privati: aggiungi il token GitHub dalla pagina di setup (vedi [GitHub](#github)). Per SSH metti la chiave in `/home/t3/.ssh`. Entrambi restano sul volume.
- Lo stato del gestore si vede nella pagina di setup e nei log dell'app.

## Impostazioni (`docker-compose.yml`)

| Variabile | Default | Significato |
| --- | --- | --- |
| `T3_SETUP_KEY` | `${APP_PASSWORD}` | Chiave della pagina di setup |
| `T3_PUBLIC_URL` | vuoto | Fissa l'indirizzo dei link di pairing (altrimenti si sceglie dal setup) |
| `T3_PAIR_TTL` | `30d` | Validità predefinita dei link di pairing |
| `T3_WS_SYNC_INTERVAL` | `300` | Secondi tra un giro del gestore e l'altro (`0` = solo all'avvio) |
| `T3_WS_UPDATE` | `ff` | `off`, `fetch` oppure `ff` (fetch + pull fast-forward) |
| `T3_AGENTS` | Claude Code, Codex, OpenCode | Pacchetti npm degli agenti; `none` per nessuno |
| `MISE_TOOLS` | `node@lts java@temurin-21 python@3.12` | Toolchain installate con mise; `none` per nessuna |
| `GH_TOKEN` | vuoto | Token GitHub; vuoto = quello salvato dalla pagina di setup |
| `GIT_USER_NAME` / `GIT_USER_EMAIL` | vuoti | Identità dei commit; vuoti = quella salvata dalla pagina di setup |
| `PUID` / `PGID` | `1000` | Utente proprietario dei file (l'utente `umbrel`) |

## GitHub

Dalla pagina di setup, sezione **GitHub**:

1. incolla un **token fine-grained** limitato ai repository che gli agenti possono usare, con permessi **Contents**, **Pull requests** e **Issues** in lettura e scrittura e **Metadata** in lettura. Aggiungi **Workflows** solo se devono modificare `.github/workflows`. Il token viene salvato con `gh auth login` sul volume;
2. imposta nome ed email dei commit (per esempio `id+utente@users.noreply.github.com`).

Git usa `gh` come credential helper, quindi clone, push e `gh pr create` funzionano subito. In alternativa imposta `GH_TOKEN`, `GIT_USER_NAME` e `GIT_USER_EMAIL` nel docker-compose: in quel caso vincono su quelli salvati.

> ⚠️ Attiva la branch protection sul default branch dei tuoi repository, così ogni modifica passa da una pull request.

## Toolchain

Al primo avvio `mise` installa sul volume le toolchain di `MISE_TOOLS` (default Node LTS, Java 21 Temurin, Python 3.12) e le mette nel `PATH` di agenti e terminali. Il primo avvio richiede qualche minuto in più. Altre toolchain dal terminale di T3 Code: `mise use -g go@latest`. Restano sul volume.

## Regole per gli agenti

- **Istruzioni**: `image/rootfs/opt/t3-umbrel/config/AGENTS.md` descrive cartelle, flusso issue → branch → test → PR e regole di sicurezza. Viene installato come `/etc/claude-code/CLAUDE.md` (Claude Code), `~/.codex/AGENTS.md` (Codex) e `~/.config/opencode/AGENTS.md` (OpenCode), e riscritto ad ogni avvio. Per personalizzarlo modifica il file nel repository e ricompila l'immagine; oppure togli la prima riga dalla copia sul volume, che da lì in poi non viene più toccata.
- **Permessi di Claude Code** (`/etc/claude-code/managed-settings.json`, non modificabili dall'utente `t3`):
  - sempre chiesti: merge di PR, release, `npm publish`, cancellazione di branch remoti;
  - sempre negati: force push, push su `main`/`master`, `gh repo delete`/`edit`, lettura dei file con credenziali (Claude, gh, Codex, OpenCode, SSH, chiave di setup);
  - nessuna attribuzione all'AI nei commit e nelle PR.
- **Hook git** (`core.hooksPath` globale, vale per tutti gli agenti e per il terminale): `pre-push` blocca push su `main`/`master` e force push, poi esegue gli hook del repository (husky, pre-commit…). Per un push voluto fatto da te: `T3_ALLOW_PROTECTED_PUSH=1 git push …`. Un repository che imposta un suo `core.hooksPath` locale scavalca questo hook.
- La modalità di permessi di ogni thread (supervisionato / accesso completo) si sceglie in T3 Code; le regole qui sopra valgono in entrambi i casi.

## Accesso remoto (headless)

- **LAN**: link di pairing verso `http://umbrel.local:3773` o verso l'IP dell'Umbrel.
- **Tailscale** (app Tailscale di Umbrel): indirizzo pubblico `http://<ip-tailscale>:3773`.
- **app.t3.codes / telefono fuori casa**: l'app web ospitata richiede HTTPS. In T3 Code apri Settings e attiva **T3 Connect**; non serve un dominio.

## Aggiornare T3 Code

```bash
image/update-t3-version.sh 0.1.16     # nuova versione di T3 Code → immagine e app 0.1.16-1
image/update-t3-version.sh 0.1.15 2   # stessa versione, nuova revisione dell'immagine → 0.1.15-2
git commit -am "T3 Code 0.1.16" && git push
```

La versione dell'app e il tag dell'immagine sono `<versione T3 Code>-<revisione>`: ogni modifica all'immagine richiede una revisione nuova, altrimenti Umbrel non propone l'aggiornamento.

Quando l'Action ha finito, Umbrel propone l'aggiornamento dell'app. Gli agenti invece si aggiornano da soli sul volume.

## Sicurezza

- Il login di Umbrel è disattivato per questa app (`PROXY_AUTH_ADD: "false"`), perché le app desktop/mobile non saprebbero superarlo. Protezioni attive:
  - il pairing di T3 Code;
  - la chiave di setup, con al massimo 10 tentativi ogni 15 minuti per indirizzo;
  - i cookie `HttpOnly` / `SameSite=Strict` e il controllo dell'origine sulle form.
- Il token di pairing temporaneo del banner di avvio viene oscurato nei log.
- Server, agenti e terminali girano come utente `t3` (UID 1000), senza sudo.
- Non esporre la porta 3773 su internet senza HTTPS: chi ha accesso a T3 Code ha una shell nel container.

## Dati e backup

- `~/umbrel/app-data/t3store-t3code/data/home`: thread, sessioni, chiavi, login di agenti e gh, agenti installati.
- `~/umbrel/home/t3code-workspaces`: i tuoi repository.

## Build locale

```bash
docker build -t t3code-umbrel:dev image
docker run --rm -p 8080:8080 -e T3_SETUP_KEY=prova -v t3-home:/home/t3 -v "$PWD/ws:/workspace" t3code-umbrel:dev
# poi http://localhost:8080/__setup
```
