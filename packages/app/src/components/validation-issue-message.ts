/**
 * The server writes each validation issue in English. The text is rebuilt from the issue's `code`, keeping the
 * ids and names the person needs; where the code alone does not say what is wrong, the server's detail goes
 * inside a translated sentence.
 */
import type { ValidationIssueSummary } from '@prdm/contracts';
import { defineMessages } from '../i18n/messages.js';

const issueMessages = defineMessages({
  es: {
    kinds: { Feature: 'feature', Blueprint: 'blueprint', WorkOrder: 'orden de trabajo', Artifact: 'artefacto', Feedback: 'feedback' },
    or: ' o ',
    brokenLink: (rel: string, id: string) => `${rel} apunta a ${id}, que no existe o no está publicado.`,
    brokenLinkOther: (detail: string) => `Un enlace apunta a un documento que no existe o no está publicado: ${detail}`,
    wrongTarget: (rel: string, expected: string, got: string, id: string) => `${rel} tiene que apuntar a ${expected}, pero ${id} es ${got}.`,
    wrongTargetOther: (detail: string) => `Un enlace apunta a un tipo de documento no permitido: ${detail}`,
    draftDependency: (rel: string, ref: string) => `${rel} depende del borrador ${ref}, que todavía no está confirmado.`,
    forbidden: (field: string) => `El campo ${field} lo gestiona el ciclo de vida y no se puede cambiar a mano.`,
    gone: (id: string) => `${id} ya no existe.`,
    changed: (id: string) => `${id} cambió desde que abriste esta edición. Descartala y volvé a abrirlo.`,
    stale: (detail: string) => `El documento cambió desde que lo abriste: ${detail}`,
    lifecycle: (detail: string) => `Regla de ciclo de vida: ${detail}`,
    schema: (detail: string) => `El contenido del documento no es válido: ${detail}`,
    limit: (detail: string) => `Se superó un límite: ${detail}`,
    unknown: (detail: string) => `Problema de validación: ${detail}`,
  },
  en: {
    kinds: { Feature: 'a feature', Blueprint: 'a blueprint', WorkOrder: 'a work order', Artifact: 'an artifact', Feedback: 'feedback' },
    or: ' or ',
    brokenLink: (rel, id) => `${rel} points to ${id}, which doesn't exist or isn't published.`,
    brokenLinkOther: (detail) => `A link points to a document that doesn't exist or isn't published: ${detail}`,
    wrongTarget: (rel, expected, got, id) => `${rel} must point to ${expected}, but ${id} is ${got}.`,
    wrongTargetOther: (detail) => `A link points to a document type that isn't allowed: ${detail}`,
    draftDependency: (rel, ref) => `${rel} depends on draft ${ref}, which isn't committed yet.`,
    forbidden: (field) => `The ${field} field is managed by the lifecycle and can't be changed by hand.`,
    gone: (id) => `${id} no longer exists.`,
    changed: (id) => `${id} changed since you opened this edit. Discard it and open it again.`,
    stale: (detail) => `The document changed since you opened it: ${detail}`,
    lifecycle: (detail) => `Lifecycle rule: ${detail}`,
    schema: (detail) => `The document content isn't valid: ${detail}`,
    limit: (detail) => `A limit was exceeded: ${detail}`,
    unknown: (detail) => `Validation problem: ${detail}`,
  },
  zh: {
    kinds: { Feature: '功能', Blueprint: '蓝图', WorkOrder: '工单', Artifact: '资料', Feedback: '反馈' },
    or: '或',
    brokenLink: (rel, id) => `${rel} 指向的 ${id} 不存在或尚未发布。`,
    brokenLinkOther: (detail) => `有链接指向不存在或尚未发布的文档：${detail}`,
    wrongTarget: (rel, expected, got, id) => `${rel} 必须指向${expected}，但 ${id} 是${got}。`,
    wrongTargetOther: (detail) => `有链接指向了不允许的文档类型：${detail}`,
    draftDependency: (rel, ref) => `${rel} 依赖尚未提交的草稿 ${ref}。`,
    forbidden: (field) => `字段 ${field} 由生命周期管理，不能手动修改。`,
    gone: (id) => `${id} 已不存在。`,
    changed: (id) => `打开编辑之后 ${id} 已发生变化。请放弃本次编辑并重新打开。`,
    stale: (detail) => `打开文档之后它已发生变化：${detail}`,
    lifecycle: (detail) => `生命周期规则：${detail}`,
    schema: (detail) => `文档内容无效：${detail}`,
    limit: (detail) => `超出限制：${detail}`,
    unknown: (detail) => `校验问题：${detail}`,
  },
});

export function validationIssueMessage(issue: ValidationIssueSummary): string {
  const t = issueMessages();
  const kinds: Readonly<Record<string, string>> = t.kinds;
  const raw = issue.message;
  switch (issue.code) {
    case 'broken_link': {
      const match = /^(\S+) links to missing (\S+)$/.exec(raw);
      return match ? t.brokenLink(match[1]!.toLowerCase(), match[2]!) : t.brokenLinkOther(raw);
    }
    case 'invalid_link_target': {
      const match = /^(\S+) must target a (.+), got (\S+) \((\S+)\)$/.exec(raw);
      if (!match) return t.wrongTargetOther(raw);
      const expected = match[2]!.split(' or ').map((kind) => kinds[kind] ?? kind);
      return t.wrongTarget(match[1]!.toLowerCase(), expected.join(t.or), kinds[match[3]!] ?? match[3]!, match[4]!);
    }
    case 'draft_dependency': {
      const match = /^(\S+) depends on uncommitted draft ([^;\s]+)/.exec(raw);
      return match ? t.draftDependency(match[1]!, match[2]!) : t.unknown(raw);
    }
    case 'forbidden_field': {
      const field = issue.field ?? /^"?([a-z_]+)/.exec(raw)?.[1];
      return field ? t.forbidden(field) : t.unknown(raw);
    }
    case 'stale_base': {
      const gone = /^(\S+) no longer exists/.exec(raw);
      if (gone) return t.gone(gone[1]!);
      const changed = /^(\S+) changed /.exec(raw);
      return changed ? t.changed(changed[1]!) : t.stale(raw);
    }
    case 'lifecycle':
      return t.lifecycle(raw);
    case 'schema':
      return t.schema(raw);
    case 'limit':
      return t.limit(raw);
    default:
      return t.unknown(raw);
  }
}
