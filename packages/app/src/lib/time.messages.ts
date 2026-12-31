// WO-1384: relative ages.
import { defineMessages } from '../i18n/messages.js';

export const timeMessages = defineMessages({
  es: {
    now: 'ahora',
    instantsAgo: 'hace instantes',
    minutesAgo: (n: number) => `hace ${n} min`,
    hoursAgo: (n: number) => `hace ${n} h`,
    daysAgo: (n: number) => `hace ${n} d`,
  },
  en: {
    now: 'now',
    instantsAgo: 'just now',
    minutesAgo: (n) => `${n} min ago`,
    hoursAgo: (n) => `${n} h ago`,
    daysAgo: (n) => `${n} d ago`,
  },
  zh: {
    now: '刚刚',
    instantsAgo: '刚刚',
    minutesAgo: (n) => `${n} 分钟前`,
    hoursAgo: (n) => `${n} 小时前`,
    daysAgo: (n) => `${n} 天前`,
  },
});
