// O agendador do GitHub atrasa horas. Se o próximo post vence em até 5 h, esta execução espera a hora certa.
import { readFileSync } from "node:fs";
const MAX_MIN = 300;
const ler = (p) => JSON.parse(readFileSync(p, "utf8"));
const estado = ler(process.env.PUBLICADOR_ESTADO ?? "publicador/estado.json");
const fila = ler(process.env.PUBLICADOR_FILA ?? "publicador/fila.json");
const agora = Date.now();
const pendentes = fila.filter((i) => !estado[i.id]?.publicado && !estado[i.id]?.falhou)
  .map((i) => ({ id: i.id, t: Date.parse(i.quando) })).sort((a, b) => a.t - b.t);
const prox = pendentes[0];
const min = prox ? (prox.t - agora) / 60e3 : Infinity;
if (!prox) console.log("fila vazia");
else if (min <= 0) console.log(`${prox.id}: já venceu, publicar agora`);
else if (min > MAX_MIN) console.log(`${prox.id}: faltam ${Math.round(min)} min, fica para outra execução`);
else {
  console.log(`${prox.id}: esperando ${Math.round(min)} min`);
  if (!process.argv.includes("--so-ver")) await new Promise((r) => setTimeout(r, prox.t - agora + 5000));
}
