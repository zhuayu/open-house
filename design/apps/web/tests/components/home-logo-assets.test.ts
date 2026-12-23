import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), 'utf8');

const homeHeroSource = read('../../src/components/HomeHero.tsx');
const entryNavRailSource = read('../../src/components/EntryNavRail.tsx');
const logoSvg = read('../../public/logo.svg');
const brandIconSvg = read('../../public/brand-icon.svg');
const heroLogotypeSvg = read('../../public/logo-03.svg');
const heroPixelScanSvg = read('../../public/logo-scan.svg');
const workspaceTabs = read('../../src/components/WorkspaceTabsBar.tsx');
const metadata = read('../../app/layout.tsx');

describe('Home logo assets', () => {
  it('uses the same house silhouette in the tab, splash wordmark and onboarding', () => {
    const house = brandIconSvg.match(/<path [^>]*d="([^"]+)"/)?.[1];
    expect(house).toBeTruthy();
    for (const asset of [logoSvg, heroLogotypeSvg, heroPixelScanSvg, read('../../public/auth-symbol.svg')]) {
      expect(asset).toContain(house);
    }
    expect(workspaceTabs).toContain('src="/brand-icon.svg"');
    expect(metadata).toContain("title: 'openhouse'");
  });

  it('keeps the brand mask on a transparent background', () => {
    expect(brandIconSvg).not.toContain('<rect');
    expect(brandIconSvg).not.toContain('<image');
  });

  it('keeps the home headline and ships the standalone wordmark', () => {
    expect(heroLogotypeSvg).toContain('<svg');
    // The hero header is a plain headline now (per product): the animated
    // pixel-scan wordmark came off it, so the hero mounts neither that
    // component nor any of the retired logotype images. The assets themselves
    // still ship — the rail, the tab chrome and the installers read them.
    expect(heroPixelScanSvg).toContain('<svg');
    expect(homeHeroSource).not.toContain('<PixelScanLogo');
    // The headline still comes from `homeHero.title`; it just renders through
    // the rotating-noun path now (a locale opts in by writing `{word}` into its
    // own string, so the key stays the single source for the sentence).
    expect(homeHeroSource).toContain("t('homeHero.title')");
    expect(homeHeroSource).toContain('<RotatingTitleWord');
    expect(homeHeroSource).not.toContain('src="/logo-03.svg"');
    expect(homeHeroSource).not.toContain('src="/app-icon.svg"');

    // #6156 cut the rail's signed-out brand header entirely — with no cloud
    // identity the rail now starts at the search box, and expand/collapse moved
    // to the workspace tabs bar's pinned Home toggle. So the rail carries no
    // brand mark at all; what still matters is that it never falls back to the
    // retired raster app icon.
    expect(entryNavRailSource).not.toContain('src="/app-icon.svg"');
  });
});
