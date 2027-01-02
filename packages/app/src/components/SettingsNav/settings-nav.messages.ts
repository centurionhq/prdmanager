import { defineMessages } from '../../i18n/messages.js';

export const settingsNavMessages = defineMessages({
  es: {
    label: 'Ajustes',
    account: 'Mi cuenta',
    project: 'Este proyecto',
    profile: { name: 'Perfil', hint: 'Tus datos, tu handle y el idioma.' },
    personalTokens: { name: 'Tokens personales', hint: 'Claves para usar la API en tu nombre.' },
    general: { name: 'General', hint: 'El repositorio, los commits y el triage.' },
    members: { name: 'Miembros', hint: 'Quiénes entran y qué puede hacer cada uno.' },
    ciTokens: { name: 'Tokens de CI', hint: 'Claves para la integración continua.' },
    audit: { name: 'Auditoría', hint: 'Quién cambió qué y cuándo.' },
  },
  en: {
    label: 'Settings',
    account: 'My account',
    project: 'This project',
    profile: { name: 'Profile', hint: 'Your details, handle and language.' },
    personalTokens: { name: 'Personal tokens', hint: 'Keys for using the API as yourself.' },
    general: { name: 'General', hint: 'Repository, commits and triage.' },
    members: { name: 'Members', hint: 'Who has access and what each one can do.' },
    ciTokens: { name: 'CI tokens', hint: 'Keys for continuous integration.' },
    audit: { name: 'Audit log', hint: 'Who changed what, and when.' },
  },
  zh: {
    label: '设置',
    account: '我的账号',
    project: '当前项目',
    profile: { name: '个人资料', hint: '你的信息、代号和语言。' },
    personalTokens: { name: '个人令牌', hint: '以你的身份调用 API 的密钥。' },
    general: { name: '常规', hint: '仓库、提交和自动分类。' },
    members: { name: '成员', hint: '谁能进入项目，各自能做什么。' },
    ciTokens: { name: 'CI 令牌', hint: '供持续集成使用的密钥。' },
    audit: { name: '审计日志', hint: '谁在何时改了什么。' },
  },
});
