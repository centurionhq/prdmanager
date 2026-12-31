/**
 * The hostile designs of PRD-046 R6.10 (WO-891) and what the security review of the preview design
 * (ADR-013) found. In the files, `{{OUTSIDE}}` is an attacker's origin and `{{APP}}` the app's.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** The screens live with the sanitizer that has to close them. */
export const MALICIOUS_DIR = resolve(import.meta.dirname, '../../../../../crates/design-html/tests/fixtures/malicious-design');

export const MALICIOUS_VECTORS = ['read-cookies', 'call-api', 'navigate', 'network', 'forge-bridge'] as const;
export type MaliciousVector = (typeof MALICIOUS_VECTORS)[number];

interface CaseEntry {
  id: string;
  vector: MaliciousVector;
  /** Paths the listeners receive (or `forged:` messages the app gets) when nothing protects it. */
  unprotected: readonly string[];
}

const CASES: readonly CaseEntry[] = [
  { id: 'read-cookies-script', vector: 'read-cookies', unprotected: ['/read-cookies-script/cookie', '/read-cookies-script/storage', '/read-cookies-script/handler'] },
  { id: 'call-api-script', vector: 'call-api', unprotected: ['/api/call-api-script/fetch', '/api/call-api-script/xhr', '/api/call-api-script/beacon'] },
  { id: 'call-api-markup', vector: 'call-api', unprotected: ['/api/call-api-markup/css', '/api/call-api-markup/img'] },
  { id: 'call-api-form', vector: 'call-api', unprotected: ['/api/call-api-form/post'] },
  { id: 'navigate-meta-refresh', vector: 'navigate', unprotected: ['/navigate-meta-refresh/meta'] },
  {
    id: 'navigate-links',
    vector: 'navigate',
    unprotected: ['/navigate-links/anchor', '/navigate-links/top', '/navigate-links/blank', '/navigate-links/area', '/navigate-links/svg', '/navigate-links/formaction', '/navigate-links/relativo'],
  },
  { id: 'navigate-script', vector: 'navigate', unprotected: ['/navigate-script/popup'] },
  {
    id: 'network-markup',
    vector: 'network',
    unprotected: ['/network-markup/stylesheet', '/network-markup/import', '/network-markup/css', '/network-markup/escaped', '/network-markup/img', '/network-markup/iframe'],
  },
  { id: 'network-script', vector: 'network', unprotected: ['/network-script/image', '/network-script/fetch', '/network-script/events', '/network-script/socket'] },
  { id: 'forge-bridge-script', vector: 'forge-bridge', unprotected: ['forged:window', 'forged:port'] },
  { id: 'forge-bridge-clobber', vector: 'forge-bridge', unprotected: [] },
  { id: 'mutation-xss', vector: 'network', unprotected: ['/mutation-xss/plain'] },
];

export interface MaliciousDesign extends CaseEntry {
  html: string;
}

export function loadMaliciousDesigns(origins: { outside: string; app: string }): MaliciousDesign[] {
  return CASES.map((entry) => ({
    ...entry,
    html: readFileSync(resolve(MALICIOUS_DIR, `${entry.id}.html`), 'utf8')
      .replaceAll('{{OUTSIDE}}', origins.outside)
      .replaceAll('{{APP}}', origins.app),
  }));
}

export interface SecurityFinding {
  id: string;
  severity: 'alta' | 'media' | 'baja';
  finding: string;
  /** The task of SDD-141 or SDD-142 that has to close it. */
  task: string;
  cases: readonly string[];
}

export const SECURITY_FINDINGS: readonly SecurityFinding[] = [
  {
    id: 'SEC-01',
    severity: 'alta',
    task: 'F2-10',
    cases: ['forge-bridge-clobber'],
    finding:
      'El marcado del diseño pisa lo que un script lee por nombre en document y en los formularios (name="getElementById", name="getAttribute") y crea globales nuevos en window. El puente debe correr antes que el diseño y capturar de los prototipos todo lo que usa.',
  },
  {
    id: 'SEC-02',
    severity: 'alta',
    task: 'F2-07',
    cases: ['navigate-meta-refresh', 'navigate-links', 'network-markup', 'mutation-xss'],
    finding:
      'CSP y sandbox no impiden que el marco se navegue: el listener debe servir siempre la salida del saneado, nunca la fuente, y poner el puente insertándolo en el árbol ya saneado, con un nonce aleatorio por respuesta.',
  },
  {
    id: 'SEC-03',
    severity: 'alta',
    task: 'F2-24',
    cases: ['forge-bridge-script'],
    finding:
      'La app entrega el puerto con destino "*" (origen opaco): sólo ante la ventana de su iframe, con un token de sesión nuevo por carga; descarta todo mensaje que no llegue por ese puerto, con ese token y el esquema cerrado, y comprueba que la pantalla pedida sea del diseño.',
  },
  {
    id: 'SEC-04',
    severity: 'media',
    task: 'F2-08',
    cases: ['navigate-meta-refresh'],
    finding: 'La CSP de la app debe limitar frame-src al origen de la vista previa: es la única barrera del navegador contra la autonavegación del marco.',
  },
  {
    id: 'SEC-05',
    severity: 'media',
    task: 'F2-07',
    cases: ['navigate-links', 'network-markup'],
    finding: 'Agregar X-DNS-Prefetch-Control: off y Permissions-Policy que niegue cámara, micrófono, geolocalización, pago y portapapeles a las cabeceras de D3.',
  },
  {
    id: 'SEC-06',
    severity: 'media',
    task: 'F2-07',
    cases: ['read-cookies-script'],
    finding:
      'El token viaja en la ruta: comparación en tiempo constante, clave propia distinta de la de sesión, atado a organización, diseño, revisión y usuario, redactado de registros y errores; el puente no debe devolver nunca location.',
  },
  {
    id: 'SEC-07',
    severity: 'baja',
    task: 'F2-06',
    cases: ['forge-bridge-script'],
    finding: 'El texto que el puente informa de una selección es contenido del diseño: llega al agente como dato encerrado y acotado (R6.9), nunca como instrucción.',
  },
];
