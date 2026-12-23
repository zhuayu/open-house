import { describe, expect, it, onTestFinished } from 'vitest';
import { installMockOpenDesignHost } from '@open-design/host/testing';
import { LOCALES } from '../../src/i18n/types';
import { zhCN } from '../../src/i18n/locales/zh-CN';
import { zhTW } from '../../src/i18n/locales/zh-TW';
import { COMMUNITY_FEISHU_URL, communityForLocale, communityPresentation } from '../../src/lib/community-links';

describe('community destinations', () => {
  it("includes the complete group invitation", () => {
    expect(new URL(COMMUNITY_FEISHU_URL).searchParams.get("link_token")).toHaveLength(36);
  });
  it.each(LOCALES)('keeps the web Discord invitation for %s', (locale) => {
    expect(communityForLocale(locale)).toEqual({
      platform: 'discord',
      href: 'https://discord.gg/mHAjSMV6gz',
    });
  });
  it.each(LOCALES)('selects the desktop community for %s', (locale) => {
    onTestFinished(installMockOpenDesignHost());
    expect(communityForLocale(locale)).toEqual(locale === 'zh-CN' || locale === 'zh-TW' ? {
      platform: 'feishu', href: COMMUNITY_FEISHU_URL,
    } : {
      platform: 'discord',
      href: 'https://discord.gg/mHAjSMV6gz',
    });
  });
  it.each(['zh-CN', 'zh-TW'] as const)('keeps the %s file-panel tip aligned with the host', locale => {
    const dict = locale === 'zh-CN' ? zhCN : zhTW;
    const copy = () => communityPresentation(locale, key => dict[key]);
    expect(copy().tip).toBe(locale === 'zh-CN' ? '遇到问题或有建议？加入 Discord 和我们聊聊。' : '遇到問題或有建議？加入 Discord 和我們聊聊。');
    onTestFinished(installMockOpenDesignHost());
    expect(copy().tip).toBe(locale === 'zh-CN' ? '遇到问题或有建议？加入 飞书群 和我们聊聊。' : '遇到問題或有建議？加入 飛書群 和我們聊聊。');
  });
});
