import { defineMessages } from '../../i18n/messages.js';

/** The «qué puede hacer cada rol» table (PRD-056, «Contenido exacto de cada pantalla»). */
export const roleCapabilitiesMessages = defineMessages({
  es: {
    title: 'Qué puede hacer cada rol',
    hint: 'Cada fila es algo que se puede hacer en el proyecto y cada columna es un rol. El cuadro marca que ese rol puede; la raya, que no.',
    capability: 'Qué puede hacer',
    actions: {
      view: 'Ver',
      comment: 'Comentar',
      edit_document: 'Editar documentos',
      publish: 'Publicar',
      claim_work_order: 'Tomar órdenes de trabajo',
      acknowledge_drift: 'Reconocer drift',
      close_feature: 'Cerrar features',
      manage_members: 'Gestionar miembros',
    },
    yes: 'Sí',
    no: 'No',
  },
  en: {
    title: 'What each role can do',
    hint: "Each row is something that can be done in the project and each column is a role. A square means that role can do it; a dash means it can't.",
    capability: 'What it can do',
    actions: {
      view: 'View',
      comment: 'Comment',
      edit_document: 'Edit documents',
      publish: 'Publish',
      claim_work_order: 'Claim work orders',
      acknowledge_drift: 'Acknowledge drift',
      close_feature: 'Close features',
      manage_members: 'Manage members',
    },
    yes: 'Yes',
    no: 'No',
  },
  zh: {
    title: '各角色的权限',
    hint: '每一行是项目中的一项操作，每一列是一个角色。方块表示该角色可以执行，横线表示不可以。',
    capability: '可执行的操作',
    actions: {
      view: '查看',
      comment: '评论',
      edit_document: '编辑文档',
      publish: '发布',
      claim_work_order: '认领工单',
      acknowledge_drift: '确认 Drift',
      close_feature: '关闭功能',
      manage_members: '管理成员',
    },
    yes: '是',
    no: '否',
  },
});
