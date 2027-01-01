import assert from 'node:assert/strict';
import { parsePrepareBranch, RELEASE_BRANCH } from './experience-manager.mjs';

assert.equal(parsePrepareBranch([]), RELEASE_BRANCH);
assert.equal(parsePrepareBranch(['--home=C:/TikuExperience']), RELEASE_BRANCH);
assert.equal(parsePrepareBranch(['--branch=feat/isolated-pwa-experience-manager-2026-12']), 'feat/isolated-pwa-experience-manager-2026-12');
assert.equal(parsePrepareBranch(['--branch=integration/product-release-2026-12']), 'integration/product-release-2026-12');
assert.throws(() => parsePrepareBranch(['--branch=']), /分支名称无效/);
assert.throws(() => parsePrepareBranch(['--branch=../main']), /分支名称无效/);
assert.throws(() => parsePrepareBranch(['--branch=-option']), /分支名称无效/);
assert.throws(() => parsePrepareBranch(['--branch=main', '--branch=other']), /只能指定一次/);
console.log('experience manager branch argument tests: PASS');
