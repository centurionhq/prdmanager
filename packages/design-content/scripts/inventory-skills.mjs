#!/usr/bin/env node
/**
 * SDD-154 F5-03: writes `skills/index.json`, one card per skill of the pinned upstream. The status and the
 * reason of each were decided reading it, and are the tables below: nothing here is taken from what a skill
 * says of itself. A card is `ready` only when the skill of our own it was adapted into is.
 *
 * The clone is untrusted data: only the bytes of each `SKILL.md` are read, to record their sha256.
 *
 * Usage: node scripts/inventory-skills.mjs <clone>   (checked out, detached, at the pinned commit)
 */
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { UPSTREAM_COMMIT } from '../src/upstream.ts';

const PACKAGE_DIR = resolve(import.meta.dirname, '..');
const ROOTS = ['skills', 'design-templates'];
const words = (list) => list.trim().split(/\s+/);

/**
 * Upstream skills taken out of the package, with no card either: their palettes and layout lists come from
 * a repository that is AGPL-3.0 today, whatever the upstream's Apache-2.0 says (see NOTICE).
 */
export const WITHDRAWN = words('skills/deck-guizang-editorial skills/deck-swiss-international');

/** Skill of our own -> the upstream ones it covers. */
export const ADAPTED = {
  'web-prototype': words('design-templates/web-prototype skills/frontend-design'),
  dashboard: words('design-templates/dashboard skills/data-report'),
  'mobile-app': words('design-templates/mobile-app design-templates/dating-web'),
  wireframe: words('design-templates/wireframe-greybox design-templates/wireframe-sketch design-templates/wireframe-annotated design-templates/wireframe-mobile-flow'),
  landing: words('design-templates/saas-landing design-templates/kami-landing design-templates/aster-atelier skills/taste-skill skills/taste-skill-v1 skills/gpt-tasteskill'),
  document: words('design-templates/digital-eguide skills/doc-kami-parchment skills/article-magazine skills/resume-modern'),
  deck: words(`design-templates/simple-deck design-templates/kami-deck
    skills/after-hours-editorial-template skills/digits-fintech-swiss-template skills/editorial-burgundy-principles-template
    skills/field-notes-editorial-template skills/swiss-creative-mode-template design-templates/html-ppt-graphify-dark-graph
    design-templates/html-ppt-hermes-cyber-terminal design-templates/html-ppt-knowledge-arch-blueprint design-templates/html-ppt-obsidian-claude-gradient
    design-templates/html-ppt-taste-brutalist design-templates/html-ppt-taste-editorial design-templates/html-ppt-testing-safety-alert
    design-templates/html-ppt-xhs-pastel-card design-templates/html-ppt-xhs-white-editorial design-templates/html-ppt-zhangzara-8-bit-orbit
    design-templates/html-ppt-zhangzara-biennale-yellow design-templates/html-ppt-zhangzara-block-frame design-templates/html-ppt-zhangzara-blue-professional
    design-templates/html-ppt-zhangzara-bold-poster design-templates/html-ppt-zhangzara-broadside design-templates/html-ppt-zhangzara-capsule
    design-templates/html-ppt-zhangzara-cartesian design-templates/html-ppt-zhangzara-cobalt-grid design-templates/html-ppt-zhangzara-coral
    design-templates/html-ppt-zhangzara-creative-mode design-templates/html-ppt-zhangzara-daisy-days design-templates/html-ppt-zhangzara-editorial-tri-tone
    design-templates/html-ppt-zhangzara-grove design-templates/html-ppt-zhangzara-long-table design-templates/html-ppt-zhangzara-mat
    design-templates/html-ppt-zhangzara-monochrome design-templates/html-ppt-zhangzara-neo-grid-bold design-templates/html-ppt-zhangzara-peoples-platform
    design-templates/html-ppt-zhangzara-pin-and-paper design-templates/html-ppt-zhangzara-pink-script design-templates/html-ppt-zhangzara-playful
    design-templates/html-ppt-zhangzara-raw-grid design-templates/html-ppt-zhangzara-retro-windows design-templates/html-ppt-zhangzara-retro-zine
    design-templates/html-ppt-zhangzara-sakura-chroma design-templates/html-ppt-zhangzara-scatterbrain design-templates/html-ppt-zhangzara-signal
    design-templates/html-ppt-zhangzara-soft-editorial design-templates/html-ppt-zhangzara-stencil-tablet design-templates/html-ppt-zhangzara-studio
    design-templates/html-ppt-zhangzara-vellum`),
  graphic: words('design-templates/magazine-poster skills/poster-hero skills/mockup-device-3d'),
  email: words('design-templates/email-marketing'),
  article: words('design-templates/blog-post'),
  'docs-page': words('design-templates/docs-page'),
  'pricing-page': words('design-templates/pricing-page'),
  'faq-page': words('skills/faq-page'),
  'login-flow': words('skills/login-flow'),
  waitlist: words('design-templates/waitlist-page design-templates/contact-widget'),
  'kanban-board': words('design-templates/kanban-board design-templates/team-okrs'),
  report: words('design-templates/finance-report design-templates/clinical-case-report design-templates/dcf-valuation skills/research-decision-room'),
  'team-doc': words('design-templates/pm-spec design-templates/meeting-notes design-templates/eng-runbook'),
  invoice: words('design-templates/invoice'),
  onboarding: words('design-templates/mobile-onboarding design-templates/hr-onboarding'),
  'social-cards': words('design-templates/social-carousel skills/social-reddit-card skills/social-x-post-card skills/social-spotify-card skills/card-twitter skills/card-xiaohongshu'),
  'release-notes': words('skills/release-notes-one-pager'),
  'gamified-app': words('design-templates/gamified-app'),
  'weekly-update': words('design-templates/weekly-update design-templates/html-ppt-weekly-report'),
  'pitch-deck': words('design-templates/html-ppt-pitch-deck design-templates/ib-pitch-book'),
  'launch-deck': words('design-templates/html-ppt-product-launch'),
  'tech-talk': words('design-templates/html-ppt-tech-sharing design-templates/html-ppt-presenter-mode-reveal'),
  'course-deck': words('design-templates/html-ppt-course-module'),
  'motion-polish': words('skills/animate skills/emil-design-eng skills/emilkowalski-motion skills/motion-design skills/review-animations design-templates/motion-frames'),
  'design-review': words('design-templates/critique skills/web-design-guidelines skills/impeccable-design-polish skills/redesign-skill'),
  'minimal-style': words('skills/minimalist-skill design-templates/web-prototype-taste-editorial'),
  'brutalist-style': words('skills/brutalist-skill design-templates/web-prototype-taste-brutalist'),
  'soft-style': words('skills/soft-skill design-templates/web-prototype-taste-soft'),
  'design-contract': words('skills/design-brief skills/reference-design-contract skills/stitch-skill'),
};

export const REASONS = {
  media: ['needs_provider', 'Genera imagen, audio o video: necesita un proveedor externo y no hay ninguno autorizado.'],
  service: ['needs_provider', 'Lee o escribe en un servicio externo o en la web: no hay conector ni proveedor autorizado.'],
  code: ['needs_code', 'Necesita ejecutar código, una terminal o scripts, y un diseño no los corre.'],
  link: ['no_content', 'La ficha del origen remite a otro repositorio: no trae un flujo que adaptar.'],
  off: ['no_content', 'No describe cómo hacer un diseño.'],
  pending: ['no_content', 'Tiene contenido propio del origen, todavía sin adaptar.'],
};

/** Not adaptable, by why. */
const BLOCKED = {
  media: words(`8-bit-orbit-video-template ai-music-album algorithmic-art brandkit canvas-design ecommerce-image-workflow hatch-pet image-enhancer
    image-to-code-skill imagegen imagegen-frontend-mobile imagegen-frontend-web imagen nanobanana-ppt od-next-media-inputs oil-motion speech sora
    gif-sticker-maker slack-gif-creator replicate remotion pixelbin-media video-downloader youtube-clipper vfx-text-cursor video-hyperframes
    frame-data-chart-nyt frame-flowchart-sticky frame-glitch-title frame-light-leak-cinema frame-liquid-bg-hero frame-logo-outro
    frame-macos-notification swiss-user-research-video-template weread-year-in-review-video-template
    audio-jingle hyperframes image-poster video-shortform sprite-animation`),
  service: words(`brand-extract figma-code-connect-components figma-create-design-system-rules figma-create-new-file figma-generate-design
    figma-generate-library figma-implement-design figma-use full-page-screenshot screenshot screenshots-marketing
    github-dashboard orbit-general orbit-github orbit-gmail orbit-linear orbit-notion last30days x-research live-artifact live-dashboard
    flowai-live-dashboard-template social-media-matrix-tracker-template trading-analysis-dashboard-template social-media-dashboard`),
  code: words(`agent-browser web-clone chat-motion-overlay export-download-debugging gsap-core gsap-frameworks gsap-performance gsap-plugins gsap-react
    gsap-scrolltrigger gsap-timeline gsap-utils motion-lab huashu-art-motion ui-animation d3-visualization shader-dev threejs flutter-animating-apps
    pptx-html-fidelity-audit open-design-landing open-design-landing-deck webgl-experience worker-visualizer tweaks guizang-ppt html-ppt replit-deck`),
  off: words('output-skill pr-feedback-quality-gate library-curator domain-name-brainstormer marketing-psychology competitive-ads-extractor writing-guidelines'),
};

/** The upstream's own one-paragraph pointers to other repositories, and templates of one look, not yet adapted. */
const DEFAULTS = [
  [/^design-templates\/html-ppt-/, 'pending'],
  [/-template$/, 'pending'],
  [/^skills\//, 'link'],
  [/./, 'pending'],
];

async function ownReadySkills(packageDir) {
  const ready = new Set();
  const visit = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = await readFile(join(dir, entry.name, 'SKILL.md'), 'utf8').catch(() => null);
      if (manifest === null) await visit(join(dir, entry.name));
      else if (/^status: ready$/m.test(manifest)) ready.add(entry.name);
    }
  };
  await visit(join(packageDir, 'skills'));
  return ready;
}

async function upstreamSkills(cloneDir) {
  const found = [];
  for (const root of ROOTS) {
    for (const entry of (await readdir(join(cloneDir, root), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(cloneDir, root, entry.name, 'SKILL.md');
      const info = entry.isDirectory() && /^[a-z0-9][a-z0-9-]*$/.test(entry.name) ? await lstat(path).catch(() => null) : null;
      if (info?.isFile() && !WITHDRAWN.includes(`${root}/${entry.name}`)) found.push({ upstream: `${root}/${entry.name}`, name: entry.name, sha256: createHash('sha256').update(await readFile(path)).digest('hex') });
    }
  }
  return found;
}

export async function inventorySkills({ cloneDir, packageDir = PACKAGE_DIR }) {
  const head = (await readFile(join(cloneDir, '.git/HEAD'), 'utf8')).trim();
  if (head !== UPSTREAM_COMMIT) throw new Error(`the clone must be checked out at ${UPSTREAM_COMMIT} (detached), its HEAD is ${head}`);
  const ready = await ownReadySkills(packageDir);
  const skills = (await upstreamSkills(cloneDir)).map(({ upstream, name, sha256 }) => {
    const skill = Object.keys(ADAPTED).find((id) => ADAPTED[id].includes(upstream)) ?? null;
    if (skill && ready.has(skill)) return { upstream, sha256, status: 'ready', reason: null, skill };
    const why = skill ? 'pending' : (Object.keys(BLOCKED).find((key) => BLOCKED[key].includes(name)) ?? DEFAULTS.find(([pattern]) => pattern.test(upstream))[1]);
    const [status, reason] = REASONS[why];
    return { upstream, sha256, status, reason, skill };
  });
  const inventory = { commit: UPSTREAM_COMMIT, skills };
  await writeFile(join(packageDir, 'skills/index.json'), `${JSON.stringify(inventory, null, 1)}\n`);
  return inventory;
}

if (import.meta.url === new URL(`file://${process.argv[1] ?? ''}`).href) {
  const [cloneDir] = process.argv.slice(2);
  if (!cloneDir) {
    console.error('usage: node scripts/inventory-skills.mjs <clone-dir>');
    process.exit(1);
  }
  const { skills } = await inventorySkills({ cloneDir: resolve(cloneDir) });
  const count = (status) => skills.filter((card) => card.status === status).length;
  console.log(`inventory-skills: ${skills.length} cards, ${['ready', 'needs_provider', 'needs_code', 'no_content'].map((status) => `${count(status)} ${status}`).join(', ')}`);
}
