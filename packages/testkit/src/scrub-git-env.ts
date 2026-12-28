/**
 * Vitest setup file (WO-859). Many tests, and the code they exercise, spawn git or shell hooks with the
 * inherited environment, so the repository-location variables are deleted from the worker itself.
 */
import { GIT_LOCATION_VARS } from './tmp.js';

for (const name of GIT_LOCATION_VARS) delete process.env[name];
