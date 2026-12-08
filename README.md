# T3 Code su Umbrel (Community App Store)

App per umbrelOS che esegue **T3 Code in modalità headless** (`t3 serve`) in un container costruito con il **nostro Dockerfile**:

- l'interfaccia web di T3 Code si apre come app dalla home di Umbrel (`http://umbrel.local:3773`);
- pagina di setup (`/__setup`) per creare link di pairing con QR, protetta dalla password dell'app;
- accesso dalle app desktop/mobile di T3 Code (LAN, Tailscale o T3 Connect);
- **workspace gestiti in automatico**: clone, aggiornamento e registrazione dei progetti;
- agenti (Claude Code, Codex, OpenCode) installati sul volume al primo avvio.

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

1. Crea un repository GitHub **pubblico** (es. `umbrel-t3code-store`) e carica tutti questi file, compresa `.github/`.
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
- Repository privati: dal terminale di T3 Code esegui `gh auth login`; git usa già `gh` come credential helper per GitHub. Per SSH metti la chiave in `/home/t3/.ssh`. Entrambi restano sul volume.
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
| `GIT_USER_NAME` / `GIT_USER_EMAIL` | — | Identità git dei commit (solo al primo avvio) |
| `PUID` / `PGID` | `1000` | Utente proprietario dei file (l'utente `umbrel`) |

## Accesso remoto (headless)

- **LAN**: link di pairing verso `http://umbrel.local:3773` o verso l'IP dell'Umbrel.
- **Tailscale** (app Tailscale di Umbrel): indirizzo pubblico `http://<ip-tailscale>:3773`.
- **app.t3.codes / telefono fuori casa**: l'app web ospitata richiede HTTPS. In T3 Code apri Settings e attiva **T3 Connect**; non serve un dominio.

## Aggiornare T3 Code

```bash
image/update-t3-version.sh 0.1.16   # scarica i checksum della release e aggiorna i file
git commit -am "T3 Code 0.1.16" && git push
```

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
