/**
 * The server writes each closure check's `detail` in English (`@prdm/core`'s `evaluateReadiness`). The check's
 * name is its code: the text is rebuilt from it, keeping only the ids and counts the person needs.
 */
import type { ClosureCheck } from '@prdm/core';
import { defineMessages } from '../../i18n/messages.js';

const closureMessages = defineMessages({
  es: {
    names: {
      feature_exists: 'la feature existe',
      feature_approved: 'la feature está aprobada',
      blueprints_have_work_orders: 'blueprints con órdenes de trabajo',
      work_orders_done: 'órdenes de trabajo hechas',
      project_clean: 'proyecto sin errores',
    },
    isFeature: (id: string) => `${id} es una feature`,
    notFeature: (id: string) => `${id} no existe o no es una feature`,
    approved: (id: string) => `${id} está aprobada`,
    notApproved: (id: string) => `${id} tiene que estar aprobada`,
    allBlueprintsCovered: 'todos sus blueprints tienen al menos una orden de trabajo',
    blueprintsWithoutOrders: (ids: string) => `blueprints sin orden de trabajo: ${ids}`,
    allOrdersDone: 'todas las órdenes de trabajo de sus blueprints están hechas',
    pendingOrders: (ids: string) => `órdenes de trabajo pendientes: ${ids}`,
    clean: 'el proyecto no tiene errores',
    dirty: (count: string) => `el proyecto tiene ${count} error(es) o documento(s) no válido(s)`,
    failed: (detail: string) => `El control no pasó: ${detail}`,
    passed: 'Control superado',
  },
  en: {
    names: {
      feature_exists: 'the feature exists',
      feature_approved: 'the feature is approved',
      blueprints_have_work_orders: 'blueprints with work orders',
      work_orders_done: 'work orders done',
      project_clean: 'project free of errors',
    },
    isFeature: (id) => `${id} is a feature`,
    notFeature: (id) => `${id} was not found or is not a feature`,
    approved: (id) => `${id} is approved`,
    notApproved: (id) => `${id} must be approved`,
    allBlueprintsCovered: 'every one of its blueprints has at least one work order',
    blueprintsWithoutOrders: (ids) => `blueprints without a work order: ${ids}`,
    allOrdersDone: "all of its blueprints' work orders are done",
    pendingOrders: (ids) => `pending work orders: ${ids}`,
    clean: 'the project has no errors',
    dirty: (count) => `the project has ${count} error(s) or invalid document(s)`,
    failed: (detail) => `Check failed: ${detail}`,
    passed: 'Check passed',
  },
  zh: {
    names: {
      feature_exists: '功能存在',
      feature_approved: '功能已批准',
      blueprints_have_work_orders: '蓝图都有工单',
      work_orders_done: '工单已完成',
      project_clean: '项目无错误',
    },
    isFeature: (id) => `${id} 是一个功能`,
    notFeature: (id) => `${id} 不存在或不是功能`,
    approved: (id) => `${id} 已批准`,
    notApproved: (id) => `${id} 必须处于已批准状态`,
    allBlueprintsCovered: '它的每个蓝图都至少有一个工单',
    blueprintsWithoutOrders: (ids) => `没有工单的蓝图：${ids}`,
    allOrdersDone: '其蓝图的工单已全部完成',
    pendingOrders: (ids) => `待处理的工单：${ids}`,
    clean: '项目没有错误',
    dirty: (count) => `项目有 ${count} 个错误或无效文档`,
    failed: (detail) => `检查未通过：${detail}`,
    passed: '检查通过',
  },
});

export function closureCheckName(name: string): string {
  const names: Readonly<Record<string, string>> = closureMessages().names;
  return names[name] ?? name;
}

function after(detail: string, prefix: RegExp): string | null {
  return prefix.exec(detail)?.[1] ?? null;
}

export function closureCheckDetail(check: ClosureCheck, featureId: string): string {
  const t = closureMessages();
  const fallback = check.ok ? t.passed : t.failed(check.detail);
  switch (check.name as string) {
    case 'feature_exists':
      return check.ok ? t.isFeature(featureId) : t.notFeature(featureId);
    case 'feature_approved':
      return check.ok ? t.approved(featureId) : t.notApproved(featureId);
    case 'blueprints_have_work_orders': {
      if (check.ok) return t.allBlueprintsCovered;
      const ids = after(check.detail, /without a work order: (.+)$/);
      return ids ? t.blueprintsWithoutOrders(ids) : fallback;
    }
    case 'work_orders_done': {
      if (check.ok) return t.allOrdersDone;
      const ids = after(check.detail, /^pending work order\(s\): (.+)$/);
      return ids ? t.pendingOrders(ids) : fallback;
    }
    case 'project_clean': {
      if (check.ok) return t.clean;
      const count = after(check.detail, /^refresh reports (\d+) error-level/);
      return count ? t.dirty(count) : fallback;
    }
    default:
      return fallback;
  }
}
