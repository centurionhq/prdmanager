// `npm run setup`: a .env ready to run, with its own secrets, from .env.example.
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PLACEHOLDER = /change-me[a-z0-9-]*/g;
const SECRET_BYTES = 32;

/** The same placeholder always gets the same secret: the database URLs repeat the passwords. */
export function renderEnv(example, newSecret = () => randomBytes(SECRET_BYTES).toString('hex')) {
  const secrets = new Map();
  return example.replace(PLACEHOLDER, (placeholder) => {
    if (!secrets.has(placeholder)) secrets.set(placeholder, newSecret());
    return secrets.get(placeholder);
  });
}

function main() {
  const root = resolve(import.meta.dirname, '..');
  const target = resolve(root, '.env');
  const env = renderEnv(readFileSync(resolve(root, '.env.example'), 'utf8'));
  try {
    writeFileSync(target, env, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    process.stdout.write('.env already exists, left as it is.\n');
    return;
  }
  process.stdout.write('.env created with new secrets.\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
