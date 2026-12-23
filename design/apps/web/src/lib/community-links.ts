import { detectOpenDesignHostClientType } from '@open-design/host';
import type { Dict, Locale } from '../i18n/types';

export const COMMUNITY_DISCORD_URL = 'https://discord.gg/mHAjSMV6gz';

const DISCORD_COMMUNITY = { platform: 'discord', href: COMMUNITY_DISCORD_URL } as const;

export const COMMUNITY_FEISHU_URL = 'https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=a38j32fc-756c-4d02-846b-53356fee12a7';
const FEISHU_COMMUNITY = { platform: 'feishu', href: COMMUNITY_FEISHU_URL } as const;

/** Browser builds retain the upstream Discord invite, including in Chinese. */
export function communityForLocale(locale: Locale) {
  return (locale === 'zh-CN' || locale === 'zh-TW') && detectOpenDesignHostClientType() === 'desktop'
    ? FEISHU_COMMUNITY : DISCORD_COMMUNITY;
}

/** Keep the invitation, icon, accessible name and file-panel tip in sync. */
export function communityPresentation(locale: Locale, t: (key: keyof Dict) => string) {
  const community = communityForLocale(locale);
  if (community.platform === 'feishu') {
    const group = locale === 'zh-CN' ? '飞书群' : '飛書群';
    return {
      ...community,
      label: `加入 ${group}`,
      aria: `加入 OpenDesign ${group}`,
      tip: locale === 'zh-CN' ? '遇到问题或有建议？加入 飞书群 和我们聊聊。' : '遇到問題或有建議？加入 飛書群 和我們聊聊。',
    };
  }
  return {
    ...community,
    label: t('entry.communityLabel'),
    aria: t('entry.communityAria'),
    tip: t('designFiles.usefulInfoTip6'),
  };
}
