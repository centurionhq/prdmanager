#!/usr/bin/env node
/**
 * Repeatable evaluation of design generation (PRD-046 R14.11, SDD-141 F2-28; WO-945): a fixed set of requests,
 * one per kind of design, driven through the same HTTP routes the app uses: ask, confirm the card, wait for the
 * job and read what it wrote. It measures what was delivered, the failures, the tokens of the design quota and
 * the time.
 *
 * Manual only: it talks to the model the server is configured with, so it costs money, and it leaves designs in
 * the project. Point it at a disposable server and project. Tests drive it with a fake model.
 *
 *   EVAL_BASE_URL=... EVAL_EMAIL=... EVAL_PASSWORD=... EVAL_ORG=... EVAL_PROJECT=... \
 *     node packages/server/scripts/eval-design.mjs [case ids...]
 */
import { pathToFileURL } from 'node:url';
import { createHttpDriver } from './eval-construir.mjs';

const design = (id, kind, request) => ({ id, kind, message: `Generá un diseño sin documento: ${request}` });

export const CASES = [
  design('prototipo-web', 'web_prototype', 'un prototipo web de la pantalla donde se cargan las órdenes del día.'),
  design('app-movil', 'mobile_app', 'una app móvil para que un operario marque una orden como terminada.'),
  design('wireframe', 'wireframe', 'un wireframe del alta de un usuario nuevo.'),
  design('tablero', 'dashboard', 'un tablero con las órdenes atrasadas por estación.'),
  design('landing', 'landing', 'una página de presentación de un aviso automático de atrasos.'),
  design('documento', 'document', 'un documento maquetado de una página que explique el proceso de entrega.'),
  design('presentacion', 'deck', 'una presentación de cinco láminas sobre por qué se atrasan las órdenes.'),
  design('pieza', 'graphic', 'una pieza gráfica cuadrada que anuncie el nuevo horario del depósito.'),
  design('correo', 'email', 'un correo que avise a un cliente que su orden se atrasa.'),
];

/** One request per skill that the kinds above do not already exercise (SDD-154 F5-32). */
const skillCase = (skill, kind, request) => ({ id: skill, skill, kind, message: `Generá un diseño sin documento con la skill ${skill}: ${request}` });

export const SKILL_CASES = [
  skillCase('article', 'document', 'un artículo sobre cómo se redujeron los atrasos.'),
  skillCase('brutalist-style', 'landing', 'una portada con aire de ficha técnica para el sistema de órdenes.'),
  skillCase('course-deck', 'deck', 'una clase corta para enseñar a cargar una orden.'),
  skillCase('design-contract', 'document', 'el contrato visual de la app de órdenes antes de diseñarla.'),
  skillCase('design-review', 'dashboard', 'un tablero de estaciones, revisado antes de entregarlo.'),
  skillCase('docs-page', 'document', 'una página de documentación sobre el cierre de turno.'),
  skillCase('faq-page', 'web_prototype', 'las preguntas frecuentes sobre los avisos de atraso.'),
  skillCase('gamified-app', 'mobile_app', 'una app donde un operario junta logros por órdenes a tiempo.'),
  skillCase('invoice', 'document', 'un presupuesto de tres renglones para un cliente.'),
  skillCase('kanban-board', 'dashboard', 'un tablero de trabajo con las órdenes por estado.'),
  skillCase('launch-deck', 'deck', 'la presentación de lanzamiento del aviso de atrasos.'),
  skillCase('login-flow', 'web_prototype', 'el ingreso y el alta de una cuenta.'),
  skillCase('minimal-style', 'landing', 'una portada editorial y sobria para el depósito.'),
  skillCase('motion-polish', 'mobile_app', 'la pantalla de orden terminada, con movimiento medido.'),
  skillCase('motion', 'web_prototype', 'una animación de cómo bajamos de 6 días a 1.'),
  skillCase('onboarding', 'mobile_app', 'los primeros pasos de un operario nuevo.'),
  skillCase('pitch-deck', 'deck', 'una presentación para aprobar el presupuesto del proyecto.'),
  skillCase('pricing-page', 'landing', 'una página con tres planes.'),
  skillCase('release-notes', 'document', 'las novedades de la versión de este mes.'),
  skillCase('report', 'document', 'un informe de entregas del trimestre.'),
  skillCase('social-cards', 'graphic', 'una tarjeta para anunciar el nuevo horario.'),
  skillCase('soft-style', 'landing', 'una portada suave y con profundidad.'),
  skillCase('team-doc', 'document', 'un documento del equipo con el acuerdo de guardias.'),
  skillCase('tech-talk', 'deck', 'una charla técnica sobre la cola de trabajos.'),
  skillCase('waitlist', 'landing', 'una lista de espera para el aviso automático.'),
  skillCase('weekly-update', 'deck', 'el reporte de la semana en cuatro láminas.'),
];

/** What the one-line index of the shipped skills may weigh: it goes in every design prompt. */
export const SKILL_INDEX_BUDGET_BYTES = 4 * 1024;

const POLL_MS = 2_000;
const JOB_TIMEOUT_MS = 10 * 60_000;
const FINISHED = new Set(['succeeded', 'failed', 'cancelled']);

async function finishedJob(driver, conversationId, { pollMs, timeoutMs }) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { jobs, quota } = await driver.jobs(conversationId);
    const job = jobs[0];
    if (job && FINISHED.has(job.status)) return { job, quota };
    if (Date.now() > until) throw new Error('el trabajo no terminó a tiempo');
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

export async function runCase(driver, evalCase, timing = { pollMs: POLL_MS, timeoutMs: JOB_TIMEOUT_MS }) {
  const startedAt = Date.now();
  const conversationId = await driver.createConversation();
  const events = await driver.send(conversationId, evalCase.message);
  const card = events.find((event) => event.type === 'card' && event.card.action === 'generate_design')?.card;
  const result = { id: evalCase.id, passed: false, failures: [], tokens: 0, files: 0, bytes: 0 };
  if (!card) return { ...result, failures: ['no propuso un diseño'], seconds: 0 };
  if (card.designKind !== evalCase.kind) result.failures.push(`propuso ${card.designKind} en lugar de ${evalCase.kind}`);
  const before = (await driver.jobs(conversationId)).quota?.design.used ?? 0;
  await driver.confirm(conversationId, card.id);
  const { job, quota } = await finishedJob(driver, conversationId, timing);
  const files = await driver.files(job.designId);
  if (job.status !== 'succeeded') result.failures.push(`el trabajo terminó ${job.status}${job.errorCode ? ` (${job.errorCode})` : ''}`);
  if (!files.some((file) => file.path === 'index.html')) result.failures.push('no entregó index.html');
  return {
    ...result,
    passed: result.failures.length === 0,
    tokens: Math.max(0, (quota?.design.used ?? 0) - before),
    files: files.length,
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    seconds: Math.round((Date.now() - startedAt) / 1000),
  };
}

export async function runEvaluation(driver, cases = CASES, timing) {
  const results = [];
  // One at a time: jobs share one queue and the tokens of each are told apart by the difference.
  for (const evalCase of cases) {
    try {
      results.push(await runCase(driver, evalCase, timing));
    } catch (error) {
      results.push({ id: evalCase.id, passed: false, failures: [`no se pudo correr: ${error.message}`], tokens: 0, files: 0, bytes: 0, seconds: 0 });
    }
  }
  const sum = (pick) => results.reduce((total, result) => total + pick(result), 0);
  return { cases: results, totals: { cases: results.length, passed: sum((r) => (r.passed ? 1 : 0)), tokens: sum((r) => r.tokens), seconds: sum((r) => r.seconds) } };
}

export function formatReport({ cases, totals }) {
  const lines = cases.map((r) => `${r.passed ? 'OK   ' : 'FALLA'} ${r.id}: archivos ${r.files} (${r.bytes} bytes), tokens ${r.tokens}, ${r.seconds} s${r.failures.length > 0 ? ` -- ${r.failures.join('; ')}` : ''}`);
  return [...lines, '', `Casos cumplidos: ${totals.passed}/${totals.cases}`, JSON.stringify(totals)].join('\n');
}

/** The routes of Construir plus those of the designs it asks for. */
export function createDesignDriver(options) {
  const http = createHttpDriver(options);
  const project = `/api/app/organizations/${options.orgSlug}/projects/${options.projectSlug}`;
  return {
    ...http,
    jobs: (conversationId) => http.get(`${project}/design-jobs?conversationId=${conversationId}`),
    files: async (designId) => (await http.get(`${project}/designs/${designId}`)).files,
  };
}

async function main() {
  const names = ['EVAL_BASE_URL', 'EVAL_EMAIL', 'EVAL_PASSWORD', 'EVAL_ORG', 'EVAL_PROJECT'];
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    console.error(`Faltan ${missing.join(', ')}: no se hizo ninguna llamada.`);
    process.exitCode = 1;
    return;
  }
  const [baseUrl, email, password, orgSlug, projectSlug] = names.map((name) => process.env[name]);
  const wanted = process.argv.slice(2);
  const all = [...CASES, ...SKILL_CASES];
  const cases = wanted.length > 0 ? all.filter((evalCase) => wanted.includes(evalCase.id)) : all;
  const { loadSkillCatalog } = await import('@prdm/design-content');
  const index = Buffer.byteLength((await loadSkillCatalog()).index());
  console.log(`Índice de skills en el prompt: ${index} bytes de ${SKILL_INDEX_BUDGET_BYTES}.`);
  console.log(formatReport(await runEvaluation(createDesignDriver({ baseUrl, email, password, orgSlug, projectSlug }), cases)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
