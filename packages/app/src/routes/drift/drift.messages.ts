/** WO-1388: the Drift screen's own copy (dashboard, list, modals, previews). */
import { defineMessages } from '../../i18n/messages.js';

const noun = (count: number): string => (count === 1 ? 'issue' : 'issues');

export const driftMessages = defineMessages({
  es: {
    reasonLegendTip:
      'La razón la reporta el motor: el archivo cambió, el archivo ya no existe, cambió el diseño después de este código o cambió la feature.',
    refreshTitle: 'Vuelve a leer el último reporte de CI; no dispara una corrida nueva.',
    forcePushRisk: 'Acepta un reporte de CI sobre una historia reescrita: la línea base pasa a ese commit y el permiso se consume una sola vez.',
    acknowledged: (scope: string | null, count: number | null, remaining: number | null) => {
      const counted = count === null ? '' : `: ${count} ${noun(count)}`;
      const head = `Reconociste ${scope ?? 'todo el proyecto'}${counted}.`;
      return remaining === null ? head : `${head} Quedan ${remaining} en el proyecto.`;
    },
    loadFailed: 'No pudimos cargar el drift',
    issuesLoadFailed: 'No pudimos cargar los issues de drift',
    forcePushAuthorized: 'Force-push autorizado',
    reportReread: 'Reporte releído',
    officialReportOf: 'Reporte oficial de',
    unknownBranch: '(rama desconocida)',
    noOfficialReport: 'Todavía no hay un reporte oficial verificado por CI para este proyecto.',
    refreshReport: 'Actualizar reporte',
    requiresAdmin: 'Requiere admin',
    authorizeForcePushDestructive: 'Autorizar force-push (destructivo)',
    acknowledgeDrift: 'Reconocer drift',
    awaitingFirstReport: 'Esperando el primer reporte de CI verificado sobre la rama por defecto.',
    staleReport: (days: number, absolute: string, branch: string) =>
      `El reporte oficial tiene ${days} días (${absolute}). Los números pueden no reflejar el código actual: se renueva cuando CI reporta un push sobre ${branch}.`,
    summaryLabel: 'Resumen de drift',
    errorsUnit: 'errores',
    warningsUnit: 'avisos',
    issuesTitle: 'Issues',
    legendStart: 'Un ',
    legendBlueprint: 'blueprint',
    legendOpen: ' (',
    legendMiddle: ') es el diseño que gobierna ese código. Cada fila dice qué pasó y qué hacer; pasá el mouse por la ',
    legendReason: 'razón',
    legendEnd: ' para ver el detalle.',
    filtersLabel: 'Filtros de drift',
    severity: 'Severidad',
    all: 'Todas',
    errors: 'Errores',
    warnings: 'Avisos',
    type: 'Tipo',
    blueprint: 'Blueprint',
    allBlueprints: 'Todos los blueprints',
    searchLabel: 'Buscar en los issues',
    searchPlaceholder: 'id, ruta o mensaje',
    filterSummary: (shown: number, total: number) => `${shown} de ${total} issues`,
    clearFilters: 'Limpiar filtros',
    issuesRegion: 'Issues de drift',
    history: 'Historial',
    noHistory: 'Todavía no se reportó ningún código para este proyecto.',
    historyCaption: 'Historial de reportes de drift, del más reciente al más antiguo.',
    date: 'Fecha',
    commit: 'Commit',
    token: 'Token',

    noRowTarget:
      'Esta fila no se reconoce sola. «Reconocer» avanza la línea base de un documento entero: usá el subgrupo de su blueprint o «Todo el proyecto».',
    noPendingDrift: 'No hay drift pendiente de revisar.',
    acknowledgeSubgroupLabel: (count: number, target: string) => `Reconocer ${count === 1 ? 'el issue' : `los ${count} issues`} de ${target}`,
    acknowledging: 'Reconociendo…',
    acknowledge: 'Reconocer',
    acknowledgeAll: (count: number) => `Reconocer los ${count} issues`,
    whatToDo: (action: string) => `Qué hacer: ${action}`,
    acknowledgeRowLabel: (target: string, count: number) => `Reconocer ${target}: cubre ${count} ${noun(count)}`,
    showMore: (page: number, remaining: number) => `Mostrar ${page} más (quedan ${remaining})`,

    noTargetIssues: 'Este target no tiene issues en el reporte actual.',
    nothingResolves: (count: number) =>
      count === 1
        ? 'El único issue no se resuelve al reconocer: depende del grafo o del estado de una orden, no de la línea base (ciclo de vida, impacts_paths o ya aterrizadas).'
        : `Ninguno de los ${count} issues se resuelve al reconocer: dependen del grafo o del estado de una orden, no de la línea base (ciclo de vida, impacts_paths o ya aterrizadas).`,
    allResolve: (count: number) =>
      count === 1
        ? 'El único issue se resuelve al reconocer: es código u orden fuera de sincronía.'
        : `Los ${count} issues se resuelven al reconocer: son código y órdenes fuera de sincronía.`,
    someResolve: (resolvable: number, remaining: number) =>
      `${resolvable} se ${resolvable === 1 ? 'resuelve' : 'resuelven'} al reconocer (código y órdenes fuera de sincronía); ${remaining} no ${remaining === 1 ? 'depende' : 'dependen'} de la línea base (ciclo de vida, impacts_paths o ya aterrizadas).`,
    projectExplanation: (documents: number, count: number) =>
      `Es el reconocimiento más amplio: avanza la línea base de ${documents === 1 ? 'el único documento' : `los ${documents} documentos`} del proyecto y ${count === 1 ? 'se reconoce su único issue' : `se reconocen sus ${count} issues juntos`}.`,
    documentExplanation: (target: string, count: number) =>
      `La línea base de ${target} avanza al último commit reportado: ${count === 1 ? 'se reconoce su único issue' : `se reconocen sus ${count} issues juntos`}.`,
    acknowledgeProject: 'Reconocer todo el proyecto',
    acknowledgeCount: (count: number) => `Reconocer ${count} ${noun(count)}`,
    cancel: 'Cancelar',
    whatToAcknowledge: 'Qué reconocer',
    scope: 'Alcance',
    document: 'Documento',
    issuesCovered: 'Issues que cubre',
    covered: (count: number, documents: number | null) =>
      `${count} ${noun(count)}${documents === null ? '' : ` en ${documents} ${documents === 1 ? 'documento' : 'documentos'}`}`,
    advancesTo: 'Avanza al commit',
    lastReportedCommit: 'el último commit reportado',
    broadestStrong: 'Es el reconocimiento más amplio.',
    broadestRest: ' Si no revisaste todos, reconocelos de a uno.',
    understood: (documents: number) =>
      `Entiendo que avanza la línea base de todo el proyecto (${documents} ${documents === 1 ? 'documento' : 'documentos'})`,
    recordedInDriftHistory: 'Queda registrado en el historial de drift.',

    forcePushTitle: 'Autorizar force-push',
    authorize: 'Autorizar',
    headShaLabel: 'Commit (head_sha) a autorizar',
    headShaPlaceholder: 'ej. 821e376...',
    forcePushExplanation:
      'El reporte de CI para este commit fue rechazado porque su historial no verificó como un fast-forward de la línea base registrada. Pegá el sha exacto que reportó el job de CI que falló (visible en su log, o con ',
    forcePushExplanationEnd: ' en la rama que se pusheó).',
    recordedInAudit: 'Queda registrado en el historial de auditoría.',

    previewBadgeTitle: 'Reporte de vista previa: no es el reporte oficial de la rama por defecto.',
    previewsTitle: 'Previews por rama',
    noPreviews: 'No hay reportes de vista previa todavía.',
    branch: 'Rama',
    viewReport: (count: number, branch: string) => `Ver los ${count} issues del reporte de ${branch}`,
    preview: 'vista previa',
    unknownBranchTitle: 'Rama del reporte: (desconocida)',
    branchTitle: (branch: string) => `Rama del reporte: ${branch}`,

    reportDetail: 'Detalle del reporte',
    reportLoadFailed: 'No pudimos cargar el reporte',
    reportEmpty: 'Este reporte no encontró issues.',
  },
  en: {
    reasonLegendTip:
      'The engine reports the reason: the file changed, the file no longer exists, the design changed after this code, or the feature changed.',
    refreshTitle: 'Reads the latest CI report again; it does not start a new run.',
    forcePushRisk: 'Accepts a CI report over rewritten history: the baseline moves to that commit and the permission is used only once.',
    acknowledged: (scope, count, remaining) => {
      const counted = count === null ? '' : `: ${count} ${noun(count)}`;
      const head = `You acknowledged ${scope ?? 'the whole project'}${counted}.`;
      return remaining === null ? head : `${head} ${remaining} left in the project.`;
    },
    loadFailed: "We couldn't load the drift",
    issuesLoadFailed: "We couldn't load the drift issues",
    forcePushAuthorized: 'Force-push authorized',
    reportReread: 'Report reloaded',
    officialReportOf: 'Official report for',
    unknownBranch: '(unknown branch)',
    noOfficialReport: 'This project has no official CI-verified report yet.',
    refreshReport: 'Reload report',
    requiresAdmin: 'Requires admin',
    authorizeForcePushDestructive: 'Authorize force-push (destructive)',
    acknowledgeDrift: 'Acknowledge drift',
    awaitingFirstReport: 'Waiting for the first verified CI report on the default branch.',
    staleReport: (days, absolute, branch) =>
      `The official report is ${days} days old (${absolute}). The numbers may not reflect the current code: it refreshes when CI reports a push to ${branch}.`,
    summaryLabel: 'Drift summary',
    errorsUnit: 'errors',
    warningsUnit: 'warnings',
    issuesTitle: 'Issues',
    legendStart: 'A ',
    legendBlueprint: 'blueprint',
    legendOpen: ' (',
    legendMiddle: ') is the design that governs that code. Each row says what happened and what to do; hover over the ',
    legendReason: 'reason',
    legendEnd: ' for details.',
    filtersLabel: 'Drift filters',
    severity: 'Severity',
    all: 'All',
    errors: 'Errors',
    warnings: 'Warnings',
    type: 'Type',
    blueprint: 'Blueprint',
    allBlueprints: 'All blueprints',
    searchLabel: 'Search issues',
    searchPlaceholder: 'id, path or message',
    filterSummary: (shown, total) => `${shown} of ${total} issues`,
    clearFilters: 'Clear filters',
    issuesRegion: 'Drift issues',
    history: 'History',
    noHistory: 'No code has been reported for this project yet.',
    historyCaption: 'Drift report history, newest first.',
    date: 'Date',
    commit: 'Commit',
    token: 'Token',

    noRowTarget:
      'This row cannot be acknowledged on its own. “Acknowledge” moves the baseline of a whole document: use its blueprint subgroup or “Whole project”.',
    noPendingDrift: 'There is no drift to review.',
    acknowledgeSubgroupLabel: (count, target) => `Acknowledge ${count === 1 ? 'the issue' : `the ${count} issues`} of ${target}`,
    acknowledging: 'Acknowledging…',
    acknowledge: 'Acknowledge',
    acknowledgeAll: (count) => `Acknowledge all ${count} issues`,
    whatToDo: (action) => `What to do: ${action}`,
    acknowledgeRowLabel: (target, count) => `Acknowledge ${target}: covers ${count} ${noun(count)}`,
    showMore: (page, remaining) => `Show ${page} more (${remaining} left)`,

    noTargetIssues: 'This target has no issues in the current report.',
    nothingResolves: (count) =>
      count === 1
        ? 'Acknowledging does not resolve the only issue: it depends on the graph or on the state of a work order, not on the baseline (lifecycle, impacts_paths or already landed).'
        : `Acknowledging resolves none of the ${count} issues: they depend on the graph or on the state of a work order, not on the baseline (lifecycle, impacts_paths or already landed).`,
    allResolve: (count) =>
      count === 1
        ? 'Acknowledging resolves the only issue: it is code or a work order out of sync.'
        : `Acknowledging resolves all ${count} issues: they are code and work orders out of sync.`,
    someResolve: (resolvable, remaining) =>
      `Acknowledging resolves ${resolvable} (code and work orders out of sync); ${remaining} ${remaining === 1 ? 'does' : 'do'} not depend on the baseline (lifecycle, impacts_paths or already landed).`,
    projectExplanation: (documents, count) =>
      `This is the broadest acknowledgement: it moves the baseline of ${documents === 1 ? 'the only document' : `all ${documents} documents`} in the project and ${count === 1 ? 'acknowledges its only issue' : `acknowledges its ${count} issues together`}.`,
    documentExplanation: (target, count) =>
      `The baseline of ${target} moves to the last reported commit: ${count === 1 ? 'its only issue is acknowledged' : `its ${count} issues are acknowledged together`}.`,
    acknowledgeProject: 'Acknowledge the whole project',
    acknowledgeCount: (count) => `Acknowledge ${count} ${noun(count)}`,
    cancel: 'Cancel',
    whatToAcknowledge: 'What to acknowledge',
    scope: 'Scope',
    document: 'Document',
    issuesCovered: 'Issues covered',
    covered: (count, documents) =>
      `${count} ${noun(count)}${documents === null ? '' : ` in ${documents} ${documents === 1 ? 'document' : 'documents'}`}`,
    advancesTo: 'Moves to commit',
    lastReportedCommit: 'the last reported commit',
    broadestStrong: 'This is the broadest acknowledgement.',
    broadestRest: ' If you have not reviewed them all, acknowledge them one at a time.',
    understood: (documents) =>
      `I understand this moves the baseline of the whole project (${documents} ${documents === 1 ? 'document' : 'documents'})`,
    recordedInDriftHistory: 'This is recorded in the drift history.',

    forcePushTitle: 'Authorize force-push',
    authorize: 'Authorize',
    headShaLabel: 'Commit (head_sha) to authorize',
    headShaPlaceholder: 'e.g. 821e376...',
    forcePushExplanation:
      'The CI report for this commit was rejected because its history did not verify as a fast-forward of the registered baseline. Paste the exact sha reported by the failed CI job (visible in its log, or with ',
    forcePushExplanationEnd: ' on the branch that was pushed).',
    recordedInAudit: 'This is recorded in the audit log.',

    previewBadgeTitle: 'Preview report: not the official report of the default branch.',
    previewsTitle: 'Previews by branch',
    noPreviews: 'No preview reports yet.',
    branch: 'Branch',
    viewReport: (count, branch) => `View the ${count} ${noun(count)} in the report for ${branch}`,
    preview: 'preview',
    unknownBranchTitle: 'Report branch: (unknown)',
    branchTitle: (branch) => `Report branch: ${branch}`,

    reportDetail: 'Report details',
    reportLoadFailed: "We couldn't load the report",
    reportEmpty: 'This report found no issues.',
  },
  zh: {
    reasonLegendTip: '原因由引擎报告：文件发生了变更、文件已不存在、设计在这段代码之后发生了变更，或功能发生了变更。',
    refreshTitle: '重新读取最新的 CI 报告；不会触发新的运行。',
    forcePushRisk: '接受基于改写历史的 CI 报告：基线将移到该 commit，且授权仅能使用一次。',
    acknowledged: (scope, count, remaining) => {
      const counted = count === null ? '' : `：${count} 个问题`;
      const head = `已确认 ${scope ?? '整个项目'}${counted}。`;
      return remaining === null ? head : `${head}项目中还剩 ${remaining} 个。`;
    },
    loadFailed: '无法加载 Drift',
    issuesLoadFailed: '无法加载 Drift 问题',
    forcePushAuthorized: '已授权 force-push',
    reportReread: '报告已重新读取',
    officialReportOf: '正式报告分支',
    unknownBranch: '（未知分支）',
    noOfficialReport: '该项目还没有经 CI 验证的正式报告。',
    refreshReport: '刷新报告',
    requiresAdmin: '需要管理员权限',
    authorizeForcePushDestructive: '授权 force-push（破坏性操作）',
    acknowledgeDrift: '确认 Drift',
    awaitingFirstReport: '正在等待默认分支上的第一份经验证的 CI 报告。',
    staleReport: (days, absolute, branch) =>
      `正式报告已是 ${days} 天前的（${absolute}）。这些数字可能无法反映当前代码：当 CI 报告 ${branch} 上的推送时会更新。`,
    summaryLabel: 'Drift 概览',
    errorsUnit: '个错误',
    warningsUnit: '个警告',
    issuesTitle: '问题',
    legendStart: '',
    legendBlueprint: '蓝图',
    legendOpen: '（',
    legendMiddle: '）是管控这段代码的设计。每一行说明发生了什么以及该怎么做；将鼠标悬停在',
    legendReason: '原因',
    legendEnd: '上可查看详情。',
    filtersLabel: 'Drift 筛选',
    severity: '严重程度',
    all: '全部',
    errors: '错误',
    warnings: '警告',
    type: '类型',
    blueprint: '蓝图',
    allBlueprints: '所有蓝图',
    searchLabel: '搜索问题',
    searchPlaceholder: 'id、路径或消息',
    filterSummary: (shown, total) => `显示 ${shown} / ${total} 个问题`,
    clearFilters: '清除筛选',
    issuesRegion: 'Drift 问题',
    history: '历史记录',
    noHistory: '该项目尚未报告过任何代码。',
    historyCaption: 'Drift 报告历史，按时间从新到旧。',
    date: '日期',
    commit: 'Commit',
    token: '令牌',

    noRowTarget: '此行无法单独确认。“确认”会推进整个文档的基线：请使用其蓝图子分组或“整个项目”。',
    noPendingDrift: '没有待处理的 Drift。',
    acknowledgeSubgroupLabel: (count, target) => `确认 ${target} 的 ${count} 个问题`,
    acknowledging: '正在确认…',
    acknowledge: '确认',
    acknowledgeAll: (count) => `确认全部 ${count} 个问题`,
    whatToDo: (action) => `处理方法：${action}`,
    acknowledgeRowLabel: (target, count) => `确认 ${target}：涵盖 ${count} 个问题`,
    showMore: (page, remaining) => `再显示 ${page} 条（还剩 ${remaining} 条）`,

    noTargetIssues: '当前报告中该目标没有问题。',
    nothingResolves: (count) =>
      `确认操作不会解决这 ${count} 个问题中的任何一个：它们取决于图谱或工单状态，而不是基线（生命周期、impacts_paths 或已合入）。`,
    allResolve: (count) => `确认后这 ${count} 个问题都会解决：它们是不同步的代码和工单。`,
    someResolve: (resolvable, remaining) =>
      `确认后会解决 ${resolvable} 个（不同步的代码和工单）；另有 ${remaining} 个与基线无关（生命周期、impacts_paths 或已合入）。`,
    projectExplanation: (documents, count) => `这是范围最大的确认：将推进项目中全部 ${documents} 个文档的基线，并一次确认 ${count} 个问题。`,
    documentExplanation: (target, count) => `${target} 的基线将推进到最后报告的 commit：一次确认它的 ${count} 个问题。`,
    acknowledgeProject: '确认整个项目',
    acknowledgeCount: (count) => `确认 ${count} 个问题`,
    cancel: '取消',
    whatToAcknowledge: '确认对象',
    scope: '范围',
    document: '文档',
    issuesCovered: '涵盖的问题',
    covered: (count, documents) => (documents === null ? `${count} 个问题` : `${documents} 个文档中的 ${count} 个问题`),
    advancesTo: '推进到 commit',
    lastReportedCommit: '最后报告的 commit',
    broadestStrong: '这是范围最大的确认。',
    broadestRest: '如果还没有逐一检查，请一个一个地确认。',
    understood: (documents) => `我了解这将推进整个项目的基线（${documents} 个文档）`,
    recordedInDriftHistory: '此操作会记录在 Drift 历史中。',

    forcePushTitle: '授权 force-push',
    authorize: '授权',
    headShaLabel: '要授权的 commit（head_sha）',
    headShaPlaceholder: '例如 821e376...',
    forcePushExplanation:
      '此 commit 的 CI 报告被拒绝，因为其历史未能验证为已登记基线的 fast-forward。请粘贴失败的 CI 任务报告的完整 sha（可在其日志中查看，或在推送的分支上运行 ',
    forcePushExplanationEnd: '）。',
    recordedInAudit: '此操作会记录在审计日志中。',

    previewBadgeTitle: '预览报告：不是默认分支的正式报告。',
    previewsTitle: '分支预览',
    noPreviews: '还没有预览报告。',
    branch: '分支',
    viewReport: (count, branch) => `查看 ${branch} 报告中的 ${count} 个问题`,
    preview: '预览',
    unknownBranchTitle: '报告分支：（未知）',
    branchTitle: (branch) => `报告分支：${branch}`,

    reportDetail: '报告详情',
    reportLoadFailed: '无法加载报告',
    reportEmpty: '该报告未发现问题。',
  },
});
