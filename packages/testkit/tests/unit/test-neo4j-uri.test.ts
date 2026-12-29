import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { makeTmpDir, removeDir, testNeo4jUri, writeFiles } from '@prdm/testkit';

let root = '';
afterEach(() => root && removeDir(root));

const dotenv = (content: string) => {
  root = makeTmpDir();
  writeFiles(root, { '.env': content });
  return join(root, '.env');
};

describe('testNeo4jUri', () => {
  test('takes NEO4J_TEST_URI from .env, so a suite that loads no .env of its own never lands on the default instance', () => {
    expect(testNeo4jUri({}, dotenv('NEO4J_TEST_URI=neo4j://127.0.0.1:9000\n'))).toBe('neo4j://127.0.0.1:9000');
  });

  test('the real environment wins over .env', () => {
    expect(testNeo4jUri({ NEO4J_TEST_URI: 'neo4j://127.0.0.1:9001' }, dotenv('NEO4J_TEST_URI=neo4j://127.0.0.1:9000\n'))).toBe('neo4j://127.0.0.1:9001');
  });

  test('defaults to neo4j-test', () => {
    expect(testNeo4jUri({}, join('/nonexistent', '.env'))).toBe('neo4j://127.0.0.1:7688');
  });
});
