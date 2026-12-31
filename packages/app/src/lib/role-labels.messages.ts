import { defineMessages } from '../i18n/messages.js';

export const roleMessages = defineMessages({
  es: {
    project: { admin: 'Administrador', editor: 'Editor', developer: 'Developer', commenter: 'Comentarista', viewer: 'Lector' },
    org: { owner: 'Dueño', admin: 'Administrador', member: 'Miembro' },
    none: 'Sin rol asignado',
  },
  en: {
    project: { admin: 'Admin', editor: 'Editor', developer: 'Developer', commenter: 'Commenter', viewer: 'Viewer' },
    org: { owner: 'Owner', admin: 'Admin', member: 'Member' },
    none: 'No role assigned',
  },
  zh: {
    project: { admin: '管理员', editor: '编辑者', developer: '开发者', commenter: '评论者', viewer: '查看者' },
    org: { owner: '所有者', admin: '管理员', member: '成员' },
    none: '未分配角色',
  },
});
