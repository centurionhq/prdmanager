/**
 * The developer path of the Planta's entry band (SDD-055/PRD-033 R4),
 * `/o/:orgSlug/p/:projectSlug/construir/developer`: the steps to install the Centurion plugin (WO-857),
 * copyable, with the real state of the installation for this person and this project, and the data of the
 * project beside them.
 *
 * The steps and their commands come from one data table (`./construir/developer-setup.ts`); the state comes
 * from the only two things the server can know (`./construir/installation-state.ts`). Everything else about
 * someone's machine is unknowable from here, and the copy says so rather than guessing.
 */
import { Fragment, type ReactElement } from 'react';
import { Link } from 'react-router';
import { listPersonalTokens } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { useApiQuery } from '../api/use-api-query.js';
import { CopyBlock, IdTag, PageHeader } from '../components/index.js';
import { projectBasePath } from '../components/shell/project-nav.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { PLUGIN_UPDATE_COMMAND, developerSetupSteps, type SetupStepId } from './construir/developer-setup.js';
import { installationState, type InstallationState } from './construir/installation-state.js';
import styles from './ConstruirDeveloper.module.css';
import { useProjectShellContext } from './ProjectShell.js';

const STEP_DONE: Readonly<Record<SetupStepId, (state: InstallationState) => boolean>> = {
  credencial: (state) => state.hasCredential,
  // Installing, entering the token and opening the repository are proven by the same single fact: something
  // authenticated with the credential, which only the plugin running on that person's machine does.
  instalar: (state) => state.everConnected,
  token: (state) => state.everConnected,
  repositorio: (state) => state.everConnected,
};

function stateLabel(state: InstallationState): string {
  if (state.everConnected) return 'Conectado';
  return state.hasCredential ? 'Credencial creada, falta instalar el plugin' : 'Sin conectar';
}

export function ConstruirDeveloper(): ReactElement {
  const { orgSlug, projectSlug, project } = useProjectShellContext();
  useDocumentTitle('Conectar tu entorno');
  const base = projectBasePath(orgSlug, projectSlug);
  const origin = window.location.origin;

  const tokensQuery = useApiQuery(`personal-tokens:${orgSlug}`, () => listPersonalTokens(orgSlug), [orgSlug], () => false);
  const state = installationState(tokensQuery.data ?? [], new Date());
  const steps = developerSetupSteps({ orgSlug, projectSlug, projectId: project.graphProjectId, projectName: project.name, origin });

  return (
    <div className={styles.page}>
      <PageHeader
        eyebrow={
          <>
            <Link to={base}>Planta</Link> / Conectar tu entorno
          </>
        }
        title="Conectar tu entorno a este proyecto"
        subtitle="Cuatro pasos. Al final, Claude Code ve las órdenes de trabajo de este proyecto y puede tomarlas sin que le pegues el contexto a mano."
        actions={
          <span className={styles.status}>
            <span className={[styles.dot, state.everConnected ? styles.dotOn : null].filter(Boolean).join(' ')} aria-hidden="true" />
            {stateLabel(state)}
          </span>
        }
      />

      {tokensQuery.status === 'error' ? (
        <p role="status" className={styles.notice}>
          No pudimos leer tus credenciales, así que no podemos decirte en qué paso estás. Los pasos de abajo valen igual.
        </p>
      ) : null}

      <div className={styles.columns}>
        <ol aria-label="Pasos de puesta en marcha" className={styles.steps}>
          {steps.map((step, index) => {
            const done = STEP_DONE[step.id](state);
            const current = state.currentStep === step.id;
            return (
              <li key={step.id} className={styles.step} {...(current ? { 'aria-current': 'step' as const } : {})}>
                <span className={[styles.number, done ? styles.numberDone : current ? styles.numberCurrent : null].filter(Boolean).join(' ')} aria-hidden="true">
                  {index + 1}
                </span>
                <div className={styles.stepBody}>
                  <div className={styles.stepHeading}>
                    <span className={styles.stepTitle}>{step.title}</span>
                    <span className={styles.stepState}>{done ? 'Listo' : current ? 'Te toca esto' : 'Pendiente'}</span>
                  </div>
                  <p className={styles.stepText}>{step.body}</p>

                  {step.id === 'credencial' ? (
                    <div className={styles.stepActions}>
                      {state.hasCredential ? (
                        <Link to={`${base}/ajustes/tokens-personales`}>Ver mis credenciales</Link>
                      ) : (
                        <Link to={`${base}/ajustes/tokens-personales`} className={styles.cta}>
                          Crear credencial
                        </Link>
                      )}
                    </div>
                  ) : null}

                  {step.blocks.map((block) => (
                    <Fragment key={block.label}>
                      {block.intro ? <p className={styles.stepText}>{block.intro}</p> : null}
                      <CopyBlock label={block.label} text={block.text} />
                    </Fragment>
                  ))}

                  {step.id === 'instalar' && state.hasCredential && !state.everConnected ? (
                    <p className={styles.stepText}>Todavía no vimos ninguna conexión con esa credencial. En cuanto el plugin se conecte, los pasos se marcan solos.</p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>

        <aside aria-label="Datos de este proyecto" className={styles.aside}>
          <div className={styles.card}>
            <span className={styles.cardTitle}>Datos de este proyecto</span>
            <div className={styles.datum}>
              <span className={styles.datumLabel}>Identificador del proyecto</span>
              <IdTag id={project.graphProjectId} />
            </div>
            <div className={styles.datum}>
              <span className={styles.datumLabel}>Servidor</span>
              <IdTag id={origin} />
            </div>
            <div className={styles.datum}>
              <span className={styles.datumLabel}>Rama oficial</span>
              <IdTag id={project.settings.default_branch} />
            </div>
          </div>

          {project.awaitingFirstReport ? (
            <div className={styles.warning}>
              <span className={styles.cardTitle}>El árbol va a estar vacío hasta el primer reporte</span>
              <p className={styles.stepText}>Este proyecto todavía no recibió ningún reporte de integración continua. Hasta que corra el primero, el Árbol de features no muestra código.</p>
            </div>
          ) : null}

          <div className={styles.card}>
            <span className={styles.cardTitle}>Actualizar el plugin</span>
            <p className={styles.stepText}>No se actualiza solo. Cuando cambie, corré esto y reiniciá Claude Code.</p>
            <CopyBlock label="Comandos para actualizar el plugin" text={PLUGIN_UPDATE_COMMAND} />
          </div>

          <div className={styles.after}>
            <span className={styles.cardTitle}>Después de conectar</span>
            <p className={styles.stepText}>Pedile a Claude Code las órdenes pendientes de este proyecto. Cada commit tiene que referenciar la orden que resuelve con una línea «Refs: WO-número». El plugin solo revisa los commits que hace Claude Code, y si no puede leer el mensaje avisa sin bloquear; en los que hacés a mano, agregala vos.</p>
            <Link to={`${base}/ordenes`}>Ver órdenes pendientes</Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
