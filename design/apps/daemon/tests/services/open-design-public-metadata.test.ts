import { expect, it } from 'vitest';
import { createOpenDesignPublicMetadataService } from '../../src/services/open-design-public-metadata.js';

it('gets the star count and release for the same openhouse repository', async () => {
  const requests: string[] = [];
  const service = createOpenDesignPublicMetadataService({
    fetchImpl: async (url) => {
      requests.push(String(url));
      return Response.json({
        stargazers_count: 3,
        tag_name: 'v1',
        html_url: 'https://github.com/zhuayu/open-house/releases/tag/v1',
      });
    },
  });
  expect(await service.readGithubRepoStats()).toMatchObject({ stargazersCount: 3 });
  expect(await service.readLatestReleaseInfo()).toMatchObject({ tagName: 'v1' });
  expect(requests).toEqual([
    'https://api.github.com/repos/zhuayu/open-house',
    'https://api.github.com/repos/zhuayu/open-house/releases/latest',
  ]);
});
