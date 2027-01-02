// SDD-006 "Dashboard (shell)" / SDD-013 "Shell y router": react-router 8.3.1 in data mode. `createBrowserRouter`/
// `RouterProvider` are both exported from the top-level `react-router` package (v7+ absorbed what used to be
// `react-router-dom`; verified against `node_modules/react-router`'s own `dist/production/index.d.ts` rather than
// assumed) — there is no separate `react-router-dom` dependency in this package.
//
// ADR-008's route map: `/o/:orgSlug` (Proyectos, org-level ajustes) stays on `OrgShell`; every project screen
// moved under its own `/o/:orgSlug/p/:projectSlug` route (`ProjectShell`, WO-351), which renders the ported
// Centurion Factory `AppShell` instead of `OrgShell`'s own header. Three legacy paths (`/settings/tokens`,
// `.../graph`, `.../settings`) redirect to their new home rather than disappear outright.
//
// SDD-186 (WO-1390): paths follow the language. The tree below is written once and `withLocalizedAliases` adds the
// other spelling of each route; `LocalizedPaths` moves the URL to the current one. `.../settings` needs no route of its
// own: it is the English form of `.../ajustes`.
//
// SDD-089/WO-697: the two account screens (perfil, tokens personales) live at the organization level
// (`/o/:orgSlug/ajustes/{perfil,tokens-personales}`, under `OrgShell`) so they are reachable without
// belonging to any project. The project-scoped paths they used to have stay as `Navigate` redirects, the
// same ADR-008 pattern as `.../graph` and `.../settings`.
import { lazy, Suspense, type ComponentType, type ReactElement } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { LoadingState } from '@prdm/ui';
import { importOrReload } from './lib/lazy-screen.js';
import { withLocalizedAliases } from './lib/localized-routes.js';
import { LocalizedPaths } from './routes/LocalizedPaths.js';
import { NotFound, OrgNotFound, ProjectNotFound } from './routes/NotFound.js';
import { OrgShell } from './routes/OrgShell.js';
import { ProjectAccountRedirect } from './routes/ProjectAccountRedirect.js';
import { ProjectShell } from './routes/ProjectShell.js';
import { OrgScreenError, ProjectScreenError, RootScreenError } from './routes/RouteError.js';
import { RootRedirect } from './routes/RootRedirect.js';
import { SettingsTokensRedirect } from './routes/SettingsTokensRedirect.js';
import { commonMessages } from './components/common.messages.js';

// SDD-173 (WO-1248): screens download when first opened. Construir carries the editor (CodeMirror, Yjs), and every
// screen carries its own three-language catalog; only the shells, redirects and error screens are in the first load.
function ScreenFallback(): ReactElement {
  // Resolved at render: the elements below are built before `main.tsx` sets the locale.
  return <LoadingState label={commonMessages().loading} />;
}

function onDemand(name: string, load: () => Promise<ComponentType>): ReactElement {
  const Screen = lazy(() => importOrReload(name, load).then((component) => ({ default: component })));
  return (
    <Suspense fallback={<ScreenFallback />}>
      <Screen />
    </Suspense>
  );
}

const adminOrganizations = onDemand('admin-organizations', () => import('./routes/AdminOrganizations.js').then((m) => m.AdminOrganizations));
const ajustesCuentaLayout = onDemand('ajustes-cuenta-layout', () => import('./routes/AjustesCuentaLayout.js').then((m) => m.AjustesCuentaLayout));
const ajustesAuditoria = onDemand('ajustes-auditoria', () => import('./routes/AjustesAuditoria.js').then((m) => m.AjustesAuditoria));
const ajustesGeneral = onDemand('ajustes-general', () => import('./routes/AjustesGeneral.js').then((m) => m.AjustesGeneral));
const ajustesLayout = onDemand('ajustes-layout', () => import('./routes/AjustesLayout.js').then((m) => m.AjustesLayout));
const ajustesMiembros = onDemand('ajustes-miembros', () => import('./routes/AjustesMiembros.js').then((m) => m.AjustesMiembros));
const ajustesPerfil = onDemand('ajustes-perfil', () => import('./routes/AjustesPerfil.js').then((m) => m.AjustesPerfil));
const ajustesTokens = onDemand('ajustes-tokens', () => import('./routes/AjustesTokens.js').then((m) => m.AjustesTokens));
const documentRedirect = onDemand('document-redirect', () => import('./routes/DocumentRedirect.js').then((m) => m.DocumentRedirect));
const documentsList = onDemand('documents-list', () => import('./routes/DocumentsList.js').then((m) => m.DocumentsList));
const driftDashboard = onDemand('drift-dashboard', () => import('./routes/DriftDashboard.js').then((m) => m.DriftDashboard));
const entrada = onDemand('entrada', () => import('./routes/Entrada.js').then((m) => m.Entrada));
const inviteAccept = onDemand('invite-accept', () => import('./routes/InviteAccept.js').then((m) => m.InviteAccept));
const login = onDemand('login', () => import('./routes/Login.js').then((m) => m.Login));
const ordenes = onDemand('ordenes', () => import('./routes/Ordenes.js').then((m) => m.Ordenes));
const orgAjustesAuditoria = onDemand('org-ajustes-auditoria', () => import('./routes/OrgAjustesAuditoria.js').then((m) => m.OrgAjustesAuditoria));
const orgMembersSettings = onDemand('org-members-settings', () => import('./routes/OrgMembersSettings.js').then((m) => m.OrgMembersSettings));
const personalTokensSettings = onDemand('personal-tokens-settings', () => import('./routes/PersonalTokensSettings.js').then((m) => m.PersonalTokensSettings));
const planta = onDemand('planta', () => import('./routes/Planta.js').then((m) => m.Planta));
const projectGraph = onDemand('project-graph', () => import('./routes/ProjectGraph.js').then((m) => m.ProjectGraph));
const projectsDashboard = onDemand('projects-dashboard', () => import('./routes/ProjectsDashboard.js').then((m) => m.ProjectsDashboard));
const resetPassword = onDemand('reset-password', () => import('./routes/ResetPassword.js').then((m) => m.ResetPassword));
const construir = onDemand('construir', () => import('./routes/Construir.js').then((m) => m.Construir));
const construirDeveloper = onDemand('construir-developer', () => import('./routes/ConstruirDeveloper.js').then((m) => m.ConstruirDeveloper));
const deckProjection = onDemand('deck-projection', () => import('./routes/construir/deck/DeckProjection.js').then((m) => m.DeckProjection));

// SDD-103 D1: the error boundary lives in a path-less route ONE LEVEL BELOW each shell — never on the shell's own
// route, which would swap the whole chrome for the plate (the FB-189 bug). React Router truncates the branch at the
// deepest route that declares `errorElement` and renders it in that route's place, parents intact. The root
// boundary is the last resort for when the chrome itself throws: no sidebar to keep, so no navigation either.
export const routes: RouteObject[] = [
  {
    element: <LocalizedPaths />,
    errorElement: <RootScreenError />,
    children: [
      { path: '/', element: <RootRedirect /> },
      { path: '/login', element: login },
      { path: '/reset-password', element: resetPassword },
      { path: '/invite/:id', element: inviteAccept },
      { path: '/admin', element: adminOrganizations },
      { path: '/settings/tokens', element: <SettingsTokensRedirect /> },
      {
        path: '/o/:orgSlug',
        element: <OrgShell />,
        children: [
          {
            errorElement: <OrgScreenError />,
            children: withLocalizedAliases([
              { index: true, element: projectsDashboard },
              { path: 'ajustes/miembros', element: orgMembersSettings },
              { path: 'ajustes/auditoria', element: orgAjustesAuditoria },
              {
                element: ajustesCuentaLayout,
                // Aliased here: a route without a path is not walked into by the outer call.
                children: withLocalizedAliases([
                  { path: 'ajustes/perfil', element: ajustesPerfil },
                  { path: 'ajustes/tokens-personales', element: personalTokensSettings },
                ]),
              },
              { path: '*', element: <OrgNotFound /> },
            ]),
          },
        ],
      },
      {
        path: '/o/:orgSlug/p/:projectSlug',
        element: <ProjectShell />,
        children: [
          {
            errorElement: <ProjectScreenError />,
            children: withLocalizedAliases([
              { index: true, element: planta },
              { path: 'construir', element: construir },
              { path: 'construir/negocio', element: <Navigate to="../construir?tipo=BC" replace /> },
              { path: 'construir/developer', element: construirDeveloper },
              { path: 'construir/proyeccion/:designId', element: deckProjection },
              { path: 'construir/producto', element: <Navigate to="../construir?tipo=PRD" replace /> },
              { path: 'arbol/:id?', element: projectGraph },
              { path: 'documents', element: documentsList },
              { path: 'documents/:docId', element: documentRedirect },
              { path: 'ordenes', element: ordenes },
              { path: 'drift', element: driftDashboard },
              { path: 'entrada', element: entrada },
              {
                path: 'ajustes',
                element: ajustesLayout,
                children: [
                  { index: true, element: <Navigate to="general" replace /> },
                  { path: 'general', element: ajustesGeneral },
                  { path: 'miembros', element: ajustesMiembros },
                  { path: 'tokens', element: ajustesTokens },
                  { path: 'tokens-personales', element: <ProjectAccountRedirect screen="tokens-personales" /> },
                  { path: 'perfil', element: <ProjectAccountRedirect screen="perfil" /> },
                  { path: 'auditoria', element: ajustesAuditoria },
                ],
              },
              { path: 'graph', element: <Navigate to="../arbol" replace /> },
              { path: '*', element: <ProjectNotFound /> },
            ]),
          },
        ],
      },
      { path: '*', element: <NotFound /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
