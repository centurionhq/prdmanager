import { defineMessages } from '../../i18n/messages.js';

export const userMenuMessages = defineMessages({
  es: {
    account: 'Tu cuenta',
    profile: 'Perfil',
    profileHint: 'Tus datos de cuenta y el idioma.',
    language: 'Idioma',
    languageHint: 'Cambia los menús, los avisos y los estados de toda la app. La pantalla se recarga: guardá antes.',
    signOut: 'Cerrar sesión',
    signOutHint: 'Cerrás la sesión en este equipo.',
  },
  en: {
    account: 'Your account',
    profile: 'Profile',
    profileHint: 'Your account details and language.',
    language: 'Language',
    languageHint: 'Changes the menus, notices and statuses across the whole app. The screen reloads, so save first.',
    signOut: 'Sign out',
    signOutHint: 'Ends your session on this device.',
  },
  zh: {
    account: '你的账号',
    profile: '个人资料',
    profileHint: '账号信息和语言。',
    language: '语言',
    languageHint: '更改整个应用的菜单、提示和状态文字。页面会重新加载，请先保存。',
    signOut: '退出登录',
    signOutHint: '在此设备上退出当前账号。',
  },
});
