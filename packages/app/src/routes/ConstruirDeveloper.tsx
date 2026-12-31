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
import { developerMessages } from './construir/developer.messages.js';

const STEP_DONE: Readonly<Record<SetupStepId, (state: InstallationState) => boolean>> = {
  credencial: (state) => state.hasCredential,
  // Installing, entering the token and opening the repository are proven by the same single fact: something
  // authenticated with the credential, which only the plugin running on that person's machine does.
  instalar: (state) => state.everConnected,
  token: (state) => state.everConnected,
  repositorio: (state) => state.everConnected,
};

function stateLabel(state: InstallationState): string {
  const t = developerMessages();
  if (state.everConnected) return t.connected;
  return state.hasCredential ? t.credentialOnly : t.disconnected;
}

export function ConstruirDeveloper(): ReactElement {
  const { orgSlug, projectSlug, project } = useProjectShellContext();
  const t = developerMessages();
  useDocumentTitle(t.documentTitle);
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
            <Link to={base}>{t.plant}</Link> / {t.documentTitle}
          </>
        }
        title={t.title}
        subtitle={t.subtitle}
        actions={
          <span className={styles.status}>
            <span className={[styles.dot, state.everConnected ? styles.dotOn : null].filter(Boolean).join(' ')} aria-hidden="true" />
            {stateLabel(state)}
          </span>
        }
      />

      {tokensQuery.status === 'error' ? (
        <p role="status" className={styles.notice}>
          {t.credentialsFailed}
        </p>
      ) : null}

      <div className={styles.columns}>
        <ol aria-label={t.stepsLabel} className={styles.steps}>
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
                    <span className={styles.stepState}>{done ? t.done : current ? t.yourTurn : t.pending}</span>
                  </div>
                  <p className={styles.stepText}>{step.body}</p>

                  {step.id === 'credencial' ? (
                    <div className={styles.stepActions}>
                      {state.hasCredential ? (
                        <Link to={`${base}/ajustes/tokens-personales`}>{t.seeCredentials}</Link>
                      ) : (
                        <Link to={`${base}/ajustes/tokens-personales`} className={styles.cta}>
                          {t.createCredential}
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
                    <p className={styles.stepText}>{t.noConnectionYet}</p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>

        <aside aria-label={t.projectData} className={styles.aside}>
          <div className={styles.card}>
            <span className={styles.cardTitle}>{t.projectData}</span>
            <div className={styles.datum}>
              <span className={styles.datumLabel}>{t.projectId}</span>
              <IdTag id={project.graphProjectId} />
            </div>
            <div className={styles.datum}>
              <span className={styles.datumLabel}>{t.server}</span>
              <IdTag id={origin} />
            </div>
            <div className={styles.datum}>
              <span className={styles.datumLabel}>{t.officialBranch}</span>
              <IdTag id={project.settings.default_branch} />
            </div>
          </div>

          {project.awaitingFirstReport ? (
            <div className={styles.warning}>
              <span className={styles.cardTitle}>{t.emptyTree}</span>
              <p className={styles.stepText}>{t.emptyTreeBody}</p>
            </div>
          ) : null}

          <div className={styles.card}>
            <span className={styles.cardTitle}>{t.updatePlugin}</span>
            <p className={styles.stepText}>{t.updatePluginBody}</p>
            <CopyBlock label={t.updateCommands} text={PLUGIN_UPDATE_COMMAND} />
          </div>

          <div className={styles.after}>
            <span className={styles.cardTitle}>{t.afterConnecting}</span>
            <p className={styles.stepText}>{t.afterBody}</p>
            <Link to={`${base}/ordenes`}>{t.seeOrders}</Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
