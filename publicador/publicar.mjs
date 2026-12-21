#!/usr/bin/env node
// Publicador do Instagram da AUVORA pela Graph API (Página "Auvora" → @auvora.intelligence).
// Todo carrossel novo sai com a @atriumholding como colaboradora (regra do titular, 11/12/2026).
//
// Uso:
//   node publicar.mjs fila <inicio-do-ciclo>   monta/atualiza fila.json a partir de ciclos/<inicio>/
//   node publicar.mjs preparar                 envia a mídia da fila ao repositório público auvora-midia
//   node publicar.mjs testar <id>              cria os contêineres na Meta e confere, SEM publicar
//   node publicar.mjs rodar                    publica o que já passou da hora (chamado pelo launchd a cada 10 min)
//   node publicar.mjs status                   uma linha por item
//
// O token fica em ~/.config/auvora-meta/conta.json (600) e nunca é impresso.
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, appendFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const AQUI = dirname(fileURLToPath(import.meta.url));
const SOCIAL = join(AQUI, "..");
const FILA = process.env.PUBLICADOR_FILA ?? join(AQUI, "fila.json");
const ESTADO = process.env.PUBLICADOR_ESTADO ?? join(homedir(), ".config/auvora-meta/estado.json");
const LOG = process.env.PUBLICADOR_LOG ?? join(homedir(), ".config/auvora-meta/publicador.log");
const LEGENDAS = process.env.PUBLICADOR_LEGENDAS; // na nuvem: pasta com <id>.txt
const MIDIA = join(homedir(), "Projetos/auvora-midia");
const RAW = "https://raw.githubusercontent.com/FelipematosMOROS/auvora-midia/main";
const V = "v23.0";
const COLABORADORES = ["atriumholding"];
const HORA = "19:00";
const ATRASO_MAX_H = 20; // passou disso sem publicar: não publica sozinho, avisa

const ler = (f, padrao) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : padrao);
const log = (msg) => {
  const linha = `${new Date().toISOString()} ${msg}`;
  appendFileSync(LOG, linha + "\n");
  console.log(msg);
};
const conta = () =>
  process.env.META_TOKEN_PAGINA
    ? { igId: process.env.IG_ID, tokenPagina: process.env.META_TOKEN_PAGINA }
    : ler(join(homedir(), ".config/auvora-meta/conta.json"), null);

async function api(metodo, caminho, params = {}) {
  const c = conta();
  const corpo = new URLSearchParams({ ...params, access_token: c.tokenPagina });
  const url = `https://graph.facebook.com/${V}/${caminho}`;
  const r = metodo === "GET" ? await fetch(`${url}?${corpo}`) : await fetch(url, { method: "POST", body: corpo });
  const d = await r.json();
  if (d.error) throw new Error(`${caminho}: ${d.error.message}`);
  return d;
}

function montarFila(inicio) {
  const base = join(SOCIAL, "ciclos", inicio);
  const fila = ler(FILA, []);
  for (const dia of readdirSync(base).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()) {
    const pasta = join(base, dia);
    const laminas = readdirSync(pasta).filter((f) => /^\d{2}\.jpg$/.test(f)).sort();
    if (laminas.length < 2) continue;
    const id = `c${dia}`;
    if (fila.some((i) => i.id === id)) continue;
    fila.push({ id, quando: `${dia}T${HORA}:00-03:00`, tipo: "carrossel", pasta: `ciclos/${inicio}/${dia}`, laminas, colaboradores: COLABORADORES });
  }
  fila.sort((a, b) => a.quando.localeCompare(b.quando));
  writeFileSync(FILA, JSON.stringify(fila, null, 2) + "\n");
  console.log(`fila: ${fila.length} itens`);
}

function preparar() {
  const fila = ler(FILA, []);
  const estado = ler(ESTADO, {});
  let novos = 0;
  for (const item of fila) {
    const e = (estado[item.id] ??= {});
    if (e.urls) continue;
    e.urls = (item.arquivos ?? item.laminas).map((f) => {
      const origem = join(SOCIAL, item.pasta, f);
      const sha = createHash("sha256").update(readFileSync(origem)).digest("hex").slice(0, 16);
      const ext = f.split(".").pop();
      const rel = `${item.quando.slice(0, 10)}/${item.id}-${f.replace(/\.[^.]+$/, "")}-${sha}.${ext}`;
      mkdirSync(join(MIDIA, dirname(rel)), { recursive: true });
      copyFileSync(origem, join(MIDIA, rel));
      return `${RAW}/${rel}`;
    });
    mkdirSync(join(MIDIA, "legendas"), { recursive: true });
    copyFileSync(join(SOCIAL, item.pasta, "instagram.txt"), join(MIDIA, "legendas", `${item.id}.txt`));
    novos++;
  }
  if (novos) {
    execFileSync("git", ["-C", MIDIA, "add", "-A"]);
    execFileSync("git", ["-C", MIDIA, "commit", "-q", "-m", `mídia de ${novos} post(s)`]);
    execFileSync("git", ["-C", MIDIA, "push", "-q"]);
  }
  writeFileSync(ESTADO, JSON.stringify(estado, null, 2), { mode: 0o600 });
  console.log(`preparar: ${novos} post(s) enviados ao auvora-midia`);
}

async function esperarPronto(id) {
  for (let i = 0; i < 30; i++) {
    const { status_code } = await api("GET", id, { fields: "status_code" });
    if (status_code === "FINISHED") return;
    if (status_code === "ERROR" || status_code === "EXPIRED") throw new Error(`contêiner ${id}: ${status_code}`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error(`contêiner ${id}: não ficou pronto`);
}

async function criarContainer(item, urls) {
  const c = conta();
  if (item.tipo === "reels") {
    const legenda = readFileSync(LEGENDAS ? join(LEGENDAS, `${item.id}.txt`) : join(SOCIAL, item.pasta, "instagram.txt"), "utf8").trim();
    const { id } = await api("POST", `${c.igId}/media`, {
      media_type: "REELS", video_url: urls[0], ...(urls[1] ? { cover_url: urls[1] } : {}),
      share_to_feed: "true", caption: legenda, collaborators: JSON.stringify(item.colaboradores ?? []),
    });
    for (let i = 0; i < 6; i++) { try { await esperarPronto(id); return id; } catch (e) { if (!/não ficou pronto/.test(e.message)) throw e; } }
    throw new Error(`reels ${id}: não ficou pronto`);
  }
  const filhos = [];
  for (const url of urls) {
    const { id } = await api("POST", `${c.igId}/media`, { image_url: url, is_carousel_item: "true" });
    filhos.push(id);
  }
  for (const f of filhos) await esperarPronto(f);
  const legenda = readFileSync(LEGENDAS ? join(LEGENDAS, `${item.id}.txt`) : join(SOCIAL, item.pasta, "instagram.txt"), "utf8").trim();
  const { id } = await api("POST", `${c.igId}/media`, {
    media_type: "CAROUSEL",
    children: filhos.join(","),
    caption: legenda,
    collaborators: JSON.stringify(item.colaboradores ?? []),
  });
  await esperarPronto(id);
  return id;
}

async function testar(idItem) {
  const item = ler(FILA, []).find((i) => i.id === idItem);
  const e = ler(ESTADO, {})[idItem];
  if (!item || !e?.urls) throw new Error("item sem mídia preparada (rode preparar)");
  const id = await criarContainer(item, e.urls);
  console.log(`OK: contêiner ${id} pronto (com colaboradores ${item.colaboradores}); não publicado, expira em 24 h`);
}

async function rodar() {
  const fila = ler(FILA, []);
  const estado = ler(ESTADO, {});
  const agora = Date.now();
  for (const item of fila) {
    const e = (estado[item.id] ??= {});
    if (e.publicado || e.falhou) continue;
    const hora = Date.parse(item.quando);
    if (hora > agora) continue;
    if (agora - hora > ATRASO_MAX_H * 3600e3) {
      e.falhou = "atrasado demais, não publicado";
      log(`FALHOU ${item.id}: ${e.falhou}`);
      continue;
    }
    if (!e.urls) { log(`FALHOU ${item.id}: mídia não preparada`); continue; }
    try {
      const criacao = await criarContainer(item, e.urls);
      const { id } = await api("POST", `${conta().igId}/media_publish`, { creation_id: criacao });
      const { permalink } = await api("GET", id, { fields: "permalink" });
      Object.assign(e, { publicado: new Date().toISOString(), mediaId: id, permalink });
      log(`OK ${item.id}: ${permalink}`);
    } catch (err) {
      e.tentativas = (e.tentativas ?? 0) + 1;
      if (e.tentativas >= 3) e.falhou = String(err.message);
      log(`ERRO ${item.id} (tentativa ${e.tentativas}): ${err.message}`);
    }
    writeFileSync(ESTADO, JSON.stringify(estado, null, 2), { mode: 0o600 });
  }
  writeFileSync(ESTADO, JSON.stringify(estado, null, 2), { mode: 0o600 });
}

function status() {
  const estado = ler(ESTADO, {});
  for (const i of ler(FILA, [])) {
    const e = estado[i.id] ?? {};
    console.log(`${i.quando.slice(0, 16)} ${i.id} ${e.publicado ? "publicado " + e.permalink : e.falhou ? "FALHOU: " + e.falhou : e.urls ? "pronto" : "sem mídia"}`);
  }
}

const [cmd, arg] = process.argv.slice(2);
if (!conta()) { console.error("FALHOU: falta ~/.config/auvora-meta/conta.json (rode conectar-meta.sh)"); process.exit(1); }
try {
  if (cmd === "fila") montarFila(arg);
  else if (cmd === "preparar") preparar();
  else if (cmd === "testar") await testar(arg);
  else if (cmd === "rodar") await rodar();
  else if (cmd === "status") status();
  else console.log("uso: fila <inicio> | preparar | testar <id> | rodar | status");
} catch (err) {
  console.error(`FALHOU: ${err.message}`);
  process.exit(1);
}
