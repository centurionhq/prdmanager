/** `db` project setup file, only registered for parallel runs (see vitest.config.ts). */
import { useWorkerDb } from './worker-db.js';

useWorkerDb(Number(process.env.VITEST_POOL_ID));
