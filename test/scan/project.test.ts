import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../tmp.ts';
import { fakeHome } from './home.ts';
import { anonymous, projectRoot } from '../../src/scan/project.ts';

test('projects resolve to their git repository', (t) => {
    fakeHome(t);
    const root = tempDir('cc-cost-repos-');
    const repo = path.join(root, 'api');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'core', 'src'), { recursive: true });
    const tree = path.join(root, 'api-feature');
    fs.mkdirSync(tree);
    fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'api-feature')}\n`);
    const plain = path.join(root, 'notes');
    fs.mkdirSync(plain);

    assert.equal(projectRoot(repo), repo);
    assert.equal(projectRoot(path.join(repo, 'core', 'src')), repo, 'a subdirectory the session cd-ed into');
    assert.equal(projectRoot(path.join(repo, 'deleted', 'dir')), repo, 'a directory removed since');
    assert.equal(projectRoot(tree), repo, 'a worktree');
    assert.equal(projectRoot(plain), plain, 'not a repository');
    // must not walk up from wherever the test runs, which may itself be a repository
    assert.equal(projectRoot(path.join('relative', 'app')), path.join('relative', 'app'), 'a path that is not absolute');
});

test('a .git file that is not a worktree: a submodule, or no gitdir line', (t) => {
    fakeHome(t);
    const root = tempDir('cc-cost-repos-');
    const sub = path.join(root, 'app', 'vendor', 'lib');
    fs.mkdirSync(path.join(sub, 'src'), { recursive: true });
    fs.writeFileSync(path.join(sub, '.git'), 'gitdir: ../../.git/modules/lib\n');
    assert.equal(projectRoot(path.join(sub, 'src')), sub);
    const odd = path.join(root, 'odd');
    fs.mkdirSync(odd);
    fs.writeFileSync(path.join(odd, '.git'), 'something else\n');
    assert.equal(projectRoot(odd), odd);
});

test('a dotfiles repository in the home folder does not claim the projects under it', (t) => {
    const home = fakeHome(t);
    fs.mkdirSync(path.join(home, '.git'));
    const notes = path.join(home, 'notes', 'today');
    fs.mkdirSync(notes, { recursive: true });
    assert.equal(projectRoot(notes), notes);
    assert.equal(projectRoot(home), home, 'a session in the home folder itself');
});

test('anonymous: a prefix and the first 8 hex digits of the name\'s sha256, as 2.0 hashed projects', () => {
    assert.equal(anonymous('p', 'app'), 'p-a172cedc');
    assert.equal(anonymous('b', 'main'), 'b-0d6e4079');
});
