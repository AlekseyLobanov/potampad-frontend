import { expect, test } from 'vitest';
import { buildInfo } from './build-info';

const web = '5b06a8d6'.repeat(5);
const server = '67a2ee20'.repeat(5);

test('release and local build labels', () => {
  expect(buildInfo('0.5.0', web, server).label).toBe('PotamPad v0.5.0');
  expect(buildInfo(undefined, web, server).label).toBe(
    'PotamPad · Web 5b06a8d6 · Server 67a2ee20',
  );
  expect(buildInfo(undefined, web + '-dirty', undefined).label).toBe(
    'PotamPad · Web 5b06a8d6-dirty · Server unknown',
  );
  expect(buildInfo(undefined, undefined, undefined).label).toBe(
    'PotamPad · Web unknown · Server unknown',
  );
});
