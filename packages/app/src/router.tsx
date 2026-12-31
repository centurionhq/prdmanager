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
// SDD-089/WO-697: the two account screens (perfil, tokens personales) live at the organization level
// (`/o/:orgSlug/ajustes/{perfil,tokens-personales}`, under `OrgShell`) so they are reachable without
// belonging to any project. The project-scoped paths they used to have stay as `Navigate` redirects, the
// same ADR-008 pattern as `.../graph` and `.../settings`.
import { lazy, Suspense, type ComponentType, type ReactElement } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { LoadingState } from '@prdm/ui';
import { importOrReload } from './lib/lazy-screen.js';
import { AdminOrganizations } from './routes/AdminOrganizations.js';
import { AjustesAuditoria } from './routes/AjustesAuditoria.js';
import { AjustesGeneral } from './routes/AjustesGeneral.js';
import { AjustesLayout } from './routes/AjustesLayout.js';
import { AjustesMiembros } from './routes/AjustesMiembros.js';
import { AjustesPerfil } from './routes/AjustesPerfil.js';
import { AjustesTokens } from './routes/AjustesTokens.js';
import { DocumentRedirect } from './routes/DocumentRedirect.js';
import { DocumentsList } from './routes/DocumentsList.js';
import { DriftDashboard } from './routes/DriftDashboard.js';
import { Entrada } from './routes/Entrada.js';
import { InviteAccept } from './routes/InviteAccept.js';
import { Login } from './routes/Login.js';
import { NotFound, OrgNotFound, ProjectNotFound } from './routes/NotFound.js';
import { Ordenes } from './routes/Ordenes.js';
import { OrgAjustesAuditoria } from './routes/OrgAjustesAuditoria.js';
import { OrgMembersSettings } from './routes/OrgMembersSettings.js';
import { OrgShell } from './routes/OrgShell.js';
import { PersonalTokensSettings } from './routes/PersonalTokensSettings.js';
import { Planta } from './routes/Planta.js';
import { ProjectAccountRedirect } from './routes/ProjectAccountRedirect.js';
import { ProjectGraph } from './routes/ProjectGraph.js';
import { ProjectShell } from './routes/ProjectShell.js';
import { ProjectsDashboard } from './routes/ProjectsDashboard.js';
import { OrgScreenError, ProjectScreenError, RootScreenError } from './routes/RouteError.js';
import { ResetPassword } from './routes/ResetPassword.js';
import { RootRedirect } from './routes/RootRedirect.js';
import { SettingsTokensRedirect } from './routes/SettingsTokensRedirect.js';
import { commonMessages } from './components/common.messages.js';

// SDD-173 (WO-1248): Construir carries the editor (CodeMirror, Yjs), more than half of the app's code. It and its
// sibling screens download when first opened.
function onDemand(name: string, load: () => Promise<ComponentType>): ReactElement {
  const Screen = lazy(() => importOrReload(name, load).then((component) => ({ default: component })));
  return (
    <Suspense fallback={<LoadingState label={commonMessages().loading} />}>
      <Screen />
    </Suspense>
  );
}

const construir = onDemand('construir', () => import('./routes/Construir.js').then((m) => m.Construir));
const construirDeveloper = onDemand('construir-developer', () => import('./routes/ConstruirDeveloper.js').then((m) => m.ConstruirDeveloper));
const deckProjection = onDemand('deck-projection', () => import('./routes/construir/deck/DeckProjection.js').then((m) => m.DeckProjection));

// SDD-103 D1: the error boundary lives in a path-less route ONE LEVEL BELOW each shell — never on the shell's own
// route, which would swap the whole chrome for the plate (the FB-189 bug). React Router truncates the branch at the
// deepest route that declares `errorElement` and renders it in that route's place, parents intact. The root
// boundary is the last resort for when the chrome itself throws: no sidebar to keep, so no navigation either.
export const routes: RouteObject[] = [
  {
    errorElement: <RootScreenError />,
    children: [
      { path: '/', element: <RootRedirect /> },
      { path: '/login', element: <Login /> },
      { path: '/reset-password', element: <ResetPassword /> },
      { path: '/invite/:id', element: <InviteAccept /> },
      { path: '/admin', element: <AdminOrganizations /> },
      { path: '/settings/tokens', element: <SettingsTokensRedirect /> },
      {
        path: '/o/:orgSlug',
        element: <OrgShell />,
        children: [
          {
            errorElement: <OrgScreenError />,
            children: [
              { index: true, element: <ProjectsDashboard /> },
              { path: 'ajustes/miembros', element: <OrgMembersSettings /> },
              { path: 'ajustes/auditoria', element: <OrgAjustesAuditoria /> },
              { path: 'ajustes/perfil', element: <AjustesPerfil /> },
              { path: 'ajustes/tokens-personales', element: <PersonalTokensSettings /> },
              { path: '*', element: <OrgNotFound /> },
            ],
          },
        ],
      },
      {
        path: '/o/:orgSlug/p/:projectSlug',
        element: <ProjectShell />,
        children: [
          {
            errorElement: <ProjectScreenError />,
            children: [
              { index: true, element: <Planta /> },
              { path: 'construir', element: construir },
              { path: 'construir/negocio', element: <Navigate to="../construir?tipo=BC" replace /> },
              { path: 'construir/developer', element: construirDeveloper },
              { path: 'construir/proyeccion/:designId', element: deckProjection },
              { path: 'construir/producto', element: <Navigate to="../construir?tipo=PRD" replace /> },
              { path: 'arbol/:id?', element: <ProjectGraph /> },
              { path: 'documents', element: <DocumentsList /> },
              { path: 'documents/:docId', element: <DocumentRedirect /> },
              { path: 'ordenes', element: <Ordenes /> },
              { path: 'drift', element: <DriftDashboard /> },
              { path: 'entrada', element: <Entrada /> },
              {
                path: 'ajustes',
                element: <AjustesLayout />,
                children: [
                  { index: true, element: <Navigate to="general" replace /> },
                  { path: 'general', element: <AjustesGeneral /> },
                  { path: 'miembros', element: <AjustesMiembros /> },
                  { path: 'tokens', element: <AjustesTokens /> },
                  { path: 'tokens-personales', element: <ProjectAccountRedirect screen="tokens-personales" /> },
                  { path: 'perfil', element: <ProjectAccountRedirect screen="perfil" /> },
                  { path: 'auditoria', element: <AjustesAuditoria /> },
                ],
              },
              { path: 'settings', element: <Navigate to="../ajustes/general" replace /> },
              { path: 'graph', element: <Navigate to="../arbol" replace /> },
              { path: '*', element: <ProjectNotFound /> },
            ],
          },
        ],
      },
      { path: '*', element: <NotFound /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
