// Router di T3 Code per Umbrel.
//
// Una sola porta (T3_LISTEN_PORT, default 8080):
//   /__setup/*  pagina di setup protetta dalla chiave (pairing, indirizzo pubblico, stato)
//   tutto il resto -> T3 Code su 127.0.0.1:T3_INTERNAL_PORT (HTTP, streaming e WebSocket)
//
// Nessuna dipendenza esterna: solo moduli di Node.

import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";

const LISTEN_PORT = Number(process.env.T3_LISTEN_PORT || 8080);
const T3_PORT = Number(process.env.T3_INTERNAL_PORT || 3773);
const T3_HOME = process.env.T3CODE_HOME || "/home/t3/.t3";
const WORKSPACE = process.env.T3_WORKSPACE || "/workspace";
const T3_BIN = process.env.T3_BIN || "/opt/t3/t3";
const SETUP_KEY = process.env.T3_SETUP_KEY || "";
const ENV_GH_TOKEN = Boolean(process.env.GH_TOKEN || process.env.GITHUB_TOKEN);
const ENV_GIT_NAME = (process.env.GIT_USER_NAME || "").trim();
const ENV_GIT_EMAIL = (process.env.GIT_USER_EMAIL || "").trim();
const TRUST_PROXY = process.env.T3_TRUST_PROXY_HEADERS === "1";
const PAIR_TTL = process.env.T3_PAIR_TTL || "30d";
const ENV_PUBLIC_URL = (process.env.T3_PUBLIC_URL || "").trim().replace(/\/+$/, "");
const PUBLIC_URL_FILE = path.join(T3_HOME, "umbrel-public-url");
const WS_LOG_FILE = path.join(T3_HOME, "umbrel-workspaces.log");
const SETUP = "/__setup";
const SESSION_COOKIE = "t3umbrel_setup";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

delete process.env.T3_SETUP_KEY; // i processi figli (t3 auth ...) non la ricevono

if (!SETUP_KEY) {
  console.error("[router] T3_SETUP_KEY mancante: la pagina di setup resterà chiusa");
}

// Chiave per firmare i cookie di sessione: derivata dalla chiave di setup,
// così le sessioni restano valide dopo un riavvio e decadono se la chiave cambia.
const SESSION_SECRET = crypto.createHash("sha256").update("t3-umbrel-session\0" + SETUP_KEY).digest();

const log = (...a) => console.log("[router]", ...a);

// ---------------------------------------------------------------- utilità

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function clientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (TRUST_PROXY && xff) return String(xff).split(",")[0].trim();
  return req.socket.remoteAddress || "?";
}

function externalOrigin(req) {
  const proto = (TRUST_PROXY && req.headers["x-forwarded-proto"]) || (req.socket.encrypted ? "https" : "http");
  const host = (TRUST_PROXY && req.headers["x-forwarded-host"]) || req.headers.host || `localhost:${LISTEN_PORT}`;
  return `${String(proto).split(",")[0].trim()}://${String(host).split(",")[0].trim()}`;
}

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sign(value) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(value).digest("base64url");
}

function newSession() {
  const exp = String(Date.now() + SESSION_TTL_MS);
  const nonce = crypto.randomBytes(9).toString("base64url");
  const v = `${exp}.${nonce}`;
  return `${v}.${sign(v)}`;
}

function validSession(req) {
  if (!SETUP_KEY) return false;
  const raw = parseCookies(req)[SESSION_COOKIE];
  if (!raw) return false;
  const parts = raw.split(".");
  if (parts.length !== 3) return false;
  const v = `${parts[0]}.${parts[1]}`;
  if (!safeEqual(sign(v), parts[2])) return false;
  return Number(parts[0]) > Date.now();
}

function cookieHeader(value, maxAgeSec, req) {
  const secure = externalOrigin(req).startsWith("https://") ? "; Secure" : "";
  return `${SESSION_COOKIE}=${value}; Path=${SETUP}; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
}

// Le POST devono arrivare dalla stessa origine (protezione CSRF, oltre a SameSite).
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // form inviata da browser senza Origin: il cookie SameSite basta
  try {
    const o = new URL(origin);
    // Il proxy di Umbrel può riscrivere Host: va bene sia Host sia X-Forwarded-Host.
    const hosts = [req.headers.host, req.headers["x-forwarded-host"]]
      .filter(Boolean)
      .map((h) => String(h).split(",")[0].trim());
    return hosts.includes(o.host);
  } catch {
    return false;
  }
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body troppo grande"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
    req.on("error", reject);
  });
}

function run(cmd, args, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024, env: process.env }, (error, stdout, stderr) =>
      resolve({ error, stdout: String(stdout), stderr: String(stderr) }),
    );
  });
}

// Come run(), ma scrive `input` sullo stdin del comando (per i segreti: mai negli argomenti).
function runInput(cmd, args, input, env = process.env, timeout = 30000) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024, env }, (error, stdout, stderr) =>
      resolve({ error, stdout: String(stdout), stderr: String(stderr) }),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// Limite ai tentativi di chiave sbagliata: 10 ogni 15 minuti per indirizzo.
const failures = new Map();
function tooManyFailures(ip) {
  const now = Date.now();
  const list = (failures.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  failures.set(ip, list);
  return list.length >= 10;
}
function noteFailure(ip) {
  const list = failures.get(ip) || [];
  list.push(Date.now());
  failures.set(ip, list);
}

// ----------------------------------------------------------- stato del server

function savedPublicUrl() {
  try {
    return fs.readFileSync(PUBLIC_URL_FILE, "utf8").trim().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function publicUrl(req) {
  if (ENV_PUBLIC_URL) return { url: ENV_PUBLIC_URL, source: "T3_PUBLIC_URL nel docker-compose" };
  const saved = savedPublicUrl();
  if (saved) return { url: saved, source: "salvato da questa pagina" };
  return { url: externalOrigin(req), source: "indirizzo da cui stai aprendo questa pagina" };
}

function validPublicUrl(u) {
  try {
    const p = new URL(u);
    return (p.protocol === "http:" || p.protocol === "https:") && !p.username && !p.password && p.pathname === "/" && !p.search && !p.hash;
  } catch {
    return false;
  }
}

function t3Alive() {
  return new Promise((resolve) => {
    const r = http.get({ host: "127.0.0.1", port: T3_PORT, path: "/.well-known/t3/environment", timeout: 3000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    r.on("error", () => resolve(false));
    r.on("timeout", () => {
      r.destroy();
      resolve(false);
    });
  });
}

let versionCache = "";
async function t3Version() {
  if (!versionCache) {
    const r = await run(T3_BIN, ["--version"], 10000);
    versionCache = r.stdout.trim() || "?";
  }
  return versionCache;
}

function workspaceRepos() {
  try {
    return fs
      .readdirSync(WORKSPACE, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(WORKSPACE, d.name, ".git")))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

async function githubState() {
  const [status, name, email] = await Promise.all([
    run("gh", ["auth", "status", "--hostname", "github.com"], 15000),
    run("git", ["config", "--global", "user.name"], 5000),
    run("git", ["config", "--global", "user.email"], 5000),
  ]);
  const out = status.stdout + status.stderr;
  const account = (out.match(/Logged in to github\.com (?:account|as) ([A-Za-z0-9-]+)/) || [])[1] || "";
  return { ok: !status.error && Boolean(account), account, name: name.stdout.trim(), email: email.stdout.trim() };
}

// Variabili d'ambiente senza i token GitHub: "gh auth login" rifiuta di salvare
// un token se GH_TOKEN è impostato.
function envWithoutGhToken() {
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  return env;
}

function tail(file, n) {
  try {
    const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
    return lines.slice(-n).join("\n");
  } catch {
    return "";
  }
}

// ----------------------------------------------------------------- pagine

const CSS = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--fg:#14171c;--muted:#5d6675;--line:#dfe3ea;--accent:#3d6df2;--ok:#1f9d55;--bad:#d64545}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#181b21;--fg:#e9ecf2;--muted:#9aa3b2;--line:#2a2f38;--accent:#7aa2ff;--ok:#4cd07d;--bad:#ff6b6b}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:760px;margin:0 auto;padding:28px 18px 60px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:0 0 10px}
.sub{color:var(--muted);margin:0 0 22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin:0 0 16px}
label{display:block;font-weight:600;margin:10px 0 6px}
input[type=text],input[type=password],input[type=url],select{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:end}.row>*{flex:1 1 180px}
button,.btn{display:inline-block;margin-top:12px;padding:10px 16px;border-radius:8px;border:0;background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
button.ghost{background:transparent;color:var(--muted);border:1px solid var(--line)}
code,pre{font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace}
pre{white-space:pre-wrap;word-break:break-all;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px;margin:8px 0 0;max-height:260px;overflow:auto}
.pill{display:inline-block;padding:2px 9px;border-radius:99px;font-size:13px;font-weight:600}
.ok{color:var(--ok)}.bad{color:var(--bad)}.muted{color:var(--muted)}
.qr{background:#fff;border-radius:10px;padding:10px;display:inline-block;margin-top:12px}.qr svg{width:220px;height:220px;display:block}
ul{margin:6px 0 0;padding-left:20px}
.err{border-color:var(--bad)}`;

function page(title, body) {
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}

function send(res, status, html, headers = {}) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-frame-options": "SAMEORIGIN",
    "referrer-policy": "same-origin", // "no-referrer" farebbe inviare Origin: null alle form
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'self'",
    ...headers,
  });
  res.end(html);
}

function loginPage(message = "") {
  return page(
    "T3 Code · Setup",
    `<h1>T3 Code · Setup</h1><p class="sub">Inserisci la chiave di setup. Su Umbrel è la password che l'app mostra nella sua scheda.</p>
<form class="card${message ? " err" : ""}" method="post" action="${SETUP}/login">
${message ? `<p class="bad">${esc(message)}</p>` : ""}
<label for="key">Chiave di setup</label><input id="key" name="key" type="password" autocomplete="current-password" autofocus required>
<button type="submit">Entra</button></form>`,
  );
}

async function dashboard(req, extra = "") {
  const [alive, version, gh] = await Promise.all([t3Alive(), t3Version(), githubState()]);
  const pub = publicUrl(req);
  const repos = workspaceRepos();
  const wsLog = tail(WS_LOG_FILE, 15);
  const editable = !ENV_PUBLIC_URL;
  return page(
    "T3 Code · Setup",
    `<h1>T3 Code · Setup</h1><p class="sub">${esc(version)} · server <span class="pill ${alive ? "ok" : "bad"}">${alive ? "attivo" : "in avvio / non raggiungibile"}</span></p>
${extra}
<section class="card"><h2>Collega un dispositivo</h2>
<p class="muted">Crea un link di pairing monouso. Aprilo in questo browser per usare T3 Code da qui, oppure inquadra il QR con l'app mobile o incollalo nell'app desktop (Add environment).</p>
<form method="post" action="${SETUP}/pair"><div class="row">
<div><label for="label">Nome del dispositivo</label><input id="label" name="label" type="text" maxlength="60" placeholder="es. MacBook, iPhone"></div>
<div><label for="ttl">Validità del link</label><select id="ttl" name="ttl">
<option value="15m">15 minuti</option><option value="1h">1 ora</option><option value="1d">1 giorno</option><option value="${esc(PAIR_TTL)}" selected>${esc(PAIR_TTL)}</option></select></div>
</div><button type="submit">Crea link di pairing</button></form></section>

<section class="card"><h2>Indirizzo pubblico</h2>
<p class="muted">È l'indirizzo che i dispositivi usano per raggiungere T3 Code e a cui puntano i link di pairing. Ora: <code>${esc(pub.url)}</code> (${esc(pub.source)}).</p>
${editable ? `<form method="post" action="${SETUP}/public-url"><label for="url">Nuovo indirizzo</label>
<input id="url" name="url" type="url" placeholder="http://umbrel.local:3773" value="${esc(savedPublicUrl())}">
<button type="submit">Salva</button> <span class="muted">Esempi: <code>http://192.168.1.50:3773</code>, <code>http://100.x.y.z:3773</code> (Tailscale). Lascia vuoto per usare l'indirizzo della pagina.</span></form>`
      : `<p class="muted">Fissato con <code>T3_PUBLIC_URL</code> nel docker-compose.</p>`}
</section>

<section class="card"><h2>GitHub</h2>
<p class="muted">Serve agli agenti per clonare repository privati, fare push e aprire pull request (git usa <code>gh</code> come credential helper).
Stato: ${gh.ok ? `<span class="pill ok">collegato come ${esc(gh.account)}</span>` : `<span class="pill bad">non collegato</span>`}${ENV_GH_TOKEN ? " · token da <code>GH_TOKEN</code> nel docker-compose" : ""}</p>
${ENV_GH_TOKEN ? "" : `<form method="post" action="${SETUP}/github-token"><label for="token">Token GitHub</label>
<input id="token" name="token" type="password" autocomplete="off" placeholder="github_pat_…" required>
<p class="muted">Token fine-grained limitato ai repository che gli agenti possono usare: <b>Contents</b>, <b>Pull requests</b> e <b>Issues</b> in lettura e scrittura, <b>Metadata</b> in lettura (più <b>Workflows</b> solo se devono modificare <code>.github/workflows</code>). Viene salvato con <code>gh auth login</code> sul volume.</p>
<button type="submit">Salva token</button></form>
${gh.ok ? `<form method="post" action="${SETUP}/github-logout"><button class="ghost" type="submit">Scollega GitHub</button></form>` : ""}`}
<form method="post" action="${SETUP}/git-identity"><div class="row">
<div><label for="gname">Nome autore dei commit</label><input id="gname" name="name" type="text" maxlength="100" value="${esc(gh.name)}" ${ENV_GIT_NAME ? "disabled" : "required"}></div>
<div><label for="gemail">Email autore dei commit</label><input id="gemail" name="email" type="text" maxlength="200" value="${esc(gh.email)}" placeholder="id+utente@users.noreply.github.com" ${ENV_GIT_EMAIL ? "disabled" : "required"}></div>
</div>${ENV_GIT_NAME || ENV_GIT_EMAIL ? `<p class="muted">Fissati con <code>GIT_USER_NAME</code> / <code>GIT_USER_EMAIL</code> nel docker-compose.</p>` : `<button type="submit">Salva identità</button>`}</form>
</section>

<section class="card"><h2>Workspace</h2>
<p class="muted">Cartella <code>${esc(WORKSPACE)}</code> (su Umbrel: <code>t3code-workspaces</code> nell'app File). Ogni repository Git qui dentro diventa un progetto; i repository da clonare vanno in <code>repos.txt</code>.</p>
${repos.length ? `<ul>${repos.map((r) => `<li><code>${esc(r)}</code></li>`).join("")}</ul>` : `<p class="muted">Ancora nessun repository.</p>`}
${wsLog ? `<pre>${esc(wsLog)}</pre>` : ""}
</section>

<section class="card"><h2>Accesso da fuori casa</h2>
<p class="muted">L'app web su app.t3.codes richiede HTTPS: in T3 Code vai su Settings e attiva T3 Connect, oppure usa Tailscale. In LAN e su Tailscale basta l'indirizzo pubblico qui sopra.</p></section>

<form method="post" action="${SETUP}/logout"><button class="ghost" type="submit">Esci dal setup</button> <a class="btn" href="/">Apri T3 Code</a></form>`,
  );
}

async function qrSvg(text) {
  const r = await run("qrencode", ["-t", "SVG", "-m", "1", "-o", "-", text], 10000);
  if (r.error) return "";
  // Solo l'elemento <svg>: niente intestazioni XML.
  const i = r.stdout.indexOf("<svg");
  return i >= 0 ? r.stdout.slice(i) : "";
}

// ---------------------------------------------------------------- setup

async function handleSetup(req, res, url) {
  const ip = clientIp(req);
  const sub = url.pathname.slice(SETUP.length) || "/";

  if (sub === "/health") {
    const alive = await t3Alive();
    res.writeHead(alive ? 200 : 503, { "content-type": "text/plain", "cache-control": "no-store" });
    return res.end(alive ? "ok" : "t3 non raggiungibile");
  }

  if (req.method === "POST" && !sameOrigin(req)) return send(res, 403, page("Errore", "<p>Richiesta da un'altra origine rifiutata.</p>"));

  if (sub === "/login" && req.method === "POST") {
    if (!SETUP_KEY) return send(res, 503, loginPage("Chiave di setup non configurata nel container."));
    if (tooManyFailures(ip)) return send(res, 429, loginPage("Troppi tentativi: riprova tra 15 minuti."));
    const body = await readBody(req);
    if (!safeEqual(body.get("key") || "", SETUP_KEY)) {
      noteFailure(ip);
      log(`chiave di setup sbagliata da ${ip}`);
      return send(res, 401, loginPage("Chiave non valida."));
    }
    failures.delete(ip);
    res.writeHead(303, { location: `${SETUP}/`, "set-cookie": cookieHeader(newSession(), SESSION_TTL_MS / 1000, req), "cache-control": "no-store" });
    return res.end();
  }

  if (!validSession(req)) {
    if (req.method !== "GET") return send(res, 401, loginPage("Sessione scaduta, accedi di nuovo."));
    return send(res, 200, loginPage());
  }

  if (sub === "/logout" && req.method === "POST") {
    res.writeHead(303, { location: `${SETUP}/`, "set-cookie": cookieHeader("", 0, req) });
    return res.end();
  }

  if (sub === "/public-url" && req.method === "POST") {
    if (ENV_PUBLIC_URL) return send(res, 409, await dashboard(req, `<p class="card bad">L'indirizzo è fissato con T3_PUBLIC_URL.</p>`));
    const value = String((await readBody(req)).get("url") || "").trim().replace(/\/+$/, "");
    if (value === "") {
      fs.rmSync(PUBLIC_URL_FILE, { force: true });
    } else if (!validPublicUrl(value + "/")) {
      return send(res, 400, await dashboard(req, `<p class="card bad">Indirizzo non valido: usa solo schema, host e porta, es. <code>http://umbrel.local:3773</code>.</p>`));
    } else {
      fs.writeFileSync(PUBLIC_URL_FILE, value + "\n", { mode: 0o600 });
    }
    res.writeHead(303, { location: `${SETUP}/` });
    return res.end();
  }

  if (sub === "/github-token" && req.method === "POST") {
    if (ENV_GH_TOKEN) return send(res, 409, await dashboard(req, `<p class="card bad">Il token è fissato con GH_TOKEN nel docker-compose.</p>`));
    const token = String((await readBody(req)).get("token") || "").trim();
    if (!/^(github_pat_|gh[pousr]_)[A-Za-z0-9_]{20,}$/.test(token)) {
      return send(res, 400, await dashboard(req, `<p class="card bad">Token non valido: deve iniziare con <code>github_pat_</code> o <code>ghp_</code>.</p>`));
    }
    const r = await runInput("gh", ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--insecure-storage", "--with-token"], token + "\n", envWithoutGhToken());
    if (r.error) {
      log("gh auth login fallito:", (r.stderr || r.stdout).replace(token, "<token>").slice(-300));
      return send(res, 400, await dashboard(req, `<p class="card bad">GitHub ha rifiutato il token. Controlla che sia valido e non scaduto.</p>`));
    }
    log(`token GitHub salvato da ${ip}`);
    res.writeHead(303, { location: `${SETUP}/` });
    return res.end();
  }

  if (sub === "/github-logout" && req.method === "POST") {
    await run("gh", ["auth", "logout", "--hostname", "github.com"], 15000);
    log(`GitHub scollegato da ${ip}`);
    res.writeHead(303, { location: `${SETUP}/` });
    return res.end();
  }

  if (sub === "/git-identity" && req.method === "POST") {
    if (ENV_GIT_NAME || ENV_GIT_EMAIL) return send(res, 409, await dashboard(req, `<p class="card bad">L'identità è fissata nel docker-compose.</p>`));
    const body = await readBody(req);
    const name = String(body.get("name") || "").trim();
    const email = String(body.get("email") || "").trim();
    if (!name || name.length > 100 || /[\r\n<>]/.test(name) || !/^[^\s@<>]+@[^\s@<>]+$/.test(email) || email.length > 200) {
      return send(res, 400, await dashboard(req, `<p class="card bad">Nome o email non validi.</p>`));
    }
    await run("git", ["config", "--global", "user.name", name], 5000);
    await run("git", ["config", "--global", "user.email", email], 5000);
    res.writeHead(303, { location: `${SETUP}/` });
    return res.end();
  }

  if (sub === "/pair" && req.method === "POST") {
    const body = await readBody(req);
    const label = String(body.get("label") || "").trim().slice(0, 60) || `browser ${new Date().toISOString().slice(0, 10)}`;
    const ttl = String(body.get("ttl") || PAIR_TTL);
    if (!/^\d{1,4}[mhd]$/.test(ttl)) return send(res, 400, await dashboard(req, `<p class="card bad">Validità non valida.</p>`));
    const base = publicUrl(req).url;
    const r = await run(T3_BIN, ["auth", "pairing", "create", "--base-url", base, "--ttl", ttl, "--label", label, "--json"]);
    const jsonStart = r.stdout.indexOf("{");
    let data = null;
    try {
      data = jsonStart >= 0 ? JSON.parse(r.stdout.slice(jsonStart)) : null;
    } catch {}
    if (!data?.pairUrl) {
      log("creazione del link di pairing fallita:", (r.stderr || r.stdout).slice(-500));
      return send(res, 500, await dashboard(req, `<p class="card bad">Non sono riuscito a creare il link di pairing. Il server T3 Code è avviato?</p>`));
    }
    log(`link di pairing creato per "${label}" (scade ${data.expiresAt}) da ${ip}`);
    const pairUrl = String(data.pairUrl);
    const sameHost = pairUrl.startsWith(externalOrigin(req) + "/");
    const svg = await qrSvg(pairUrl);
    const appLink = `t3code://pair?pairingUrl=${encodeURIComponent(pairUrl)}`;
    const extra = `<section class="card"><h2>Link di pairing per “${esc(label)}”</h2>
<p class="muted">Monouso, valido fino a ${esc(data.expiresAt)}. È una credenziale: non condividerlo.</p>
<pre>${esc(pairUrl)}</pre>
${svg ? `<div class="qr">${svg}</div>` : ""}
<p>${sameHost ? `<a class="btn" href="${esc(pairUrl)}">Collega questo browser</a> ` : ""}<a class="btn" href="${esc(appLink)}">Apri nell'app desktop</a></p>
${sameHost ? "" : `<p class="muted">Il link punta a <code>${esc(base)}</code>, diverso dall'indirizzo di questa pagina: aprilo dal dispositivo che lo raggiunge.</p>`}
</section>`;
    return send(res, 200, await dashboard(req, extra));
  }

  if (req.method === "GET") return send(res, 200, await dashboard(req));
  return send(res, 405, page("Errore", "<p>Metodo non consentito.</p>"));
}

// ---------------------------------------------------------------- proxy

function forwardHeaders(req) {
  const h = { ...req.headers };
  const peer = req.socket.remoteAddress || "";
  const incomingXff = TRUST_PROXY && req.headers["x-forwarded-for"] ? `${req.headers["x-forwarded-for"]}, ` : "";
  h["x-forwarded-for"] = incomingXff + peer;
  h["x-forwarded-proto"] = (TRUST_PROXY && req.headers["x-forwarded-proto"]) || "http";
  h["x-forwarded-host"] = (TRUST_PROXY && req.headers["x-forwarded-host"]) || req.headers.host || "";
  return h;
}

const STARTING = page(
  "T3 Code si sta avviando",
  `<h1>T3 Code si sta avviando…</h1><p class="sub">La pagina si ricarica da sola tra qualche secondo.</p>
<p class="muted">Al primo avvio può servire un minuto. Problemi persistenti? Controlla i log dell'app su Umbrel.</p>`,
).replace("<head>", '<head><meta http-equiv="refresh" content="4">');

function proxyHttp(req, res) {
  const upstream = http.request(
    { host: "127.0.0.1", port: T3_PORT, method: req.method, path: req.url, headers: forwardHeaders(req) },
    (up) => {
      res.writeHead(up.statusCode || 502, up.rawHeaders);
      up.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (res.headersSent) return res.destroy();
    const wantsHtml = String(req.headers.accept || "").includes("text/html");
    if (wantsHtml) return send(res, 503, STARTING, { "retry-after": "4" });
    res.writeHead(503, { "retry-after": "4", "content-type": "text/plain" });
    res.end("T3 Code non è ancora pronto");
  });
  req.pipe(upstream);
}

function proxyUpgrade(req, socket, head) {
  const url = new URL(req.url, "http://x");
  if (url.pathname === SETUP || url.pathname.startsWith(SETUP + "/")) return socket.destroy();
  const upstream = net.connect(T3_PORT, "127.0.0.1", () => {
    const headers = forwardHeaders(req);
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (const [k, v] of Object.entries(headers)) {
      for (const one of Array.isArray(v) ? v : [v]) raw += `${k}: ${one}\r\n`;
    }
    upstream.write(raw + "\r\n");
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const close = () => {
    upstream.destroy();
    socket.destroy();
  };
  upstream.on("error", close);
  socket.on("error", close);
  upstream.on("close", close);
  socket.on("close", close);
}

// ---------------------------------------------------------------- server

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, "http://x");
  } catch {
    res.writeHead(400);
    return res.end();
  }
  if (url.pathname === SETUP) {
    res.writeHead(308, { location: `${SETUP}/` });
    return res.end();
  }
  if (url.pathname.startsWith(SETUP + "/")) {
    try {
      return await handleSetup(req, res, url);
    } catch (e) {
      log("errore nella pagina di setup:", e?.message);
      if (!res.headersSent) send(res, 500, page("Errore", "<p>Errore interno.</p>"));
      else res.destroy();
      return;
    }
  }
  proxyHttp(req, res);
});

server.on("upgrade", proxyUpgrade);
server.on("clientError", (_e, socket) => socket.destroy());
server.headersTimeout = 60_000;
server.requestTimeout = 0; // stream lunghi e upload grandi passano senza limiti
server.listen(LISTEN_PORT, "0.0.0.0", () => log(`in ascolto su :${LISTEN_PORT} → T3 Code 127.0.0.1:${T3_PORT}`));

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
