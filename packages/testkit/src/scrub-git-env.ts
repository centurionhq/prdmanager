/**
 * Vitest setup file (WO-859). Many tests, and the code they exercise, spawn git or shell hooks with the
 * inherited environment, so the repository-location variables are deleted from the worker itself. The same
 * goes for the identity `git commit` hands its hooks, which would override the fixtures' own author.
 */
import { GIT_LOCATION_VARS } from './tmp.js';

const HOOK_IDENTITY_VARS = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE'];

for (const name of [...GIT_LOCATION_VARS, ...HOOK_IDENTITY_VARS]) delete process.env[name];
