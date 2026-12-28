/** Makes Postgres itself fail one kind of write, to see what the server does when a later step breaks. */
import type { Pool } from 'pg';

let faults = 0;

export interface DbFault {
  /** e.g. `BEFORE INSERT ON audit_log`. */
  on: string;
  when?: string;
  /** PL/pgSQL; raises by default. `RETURN NULL;` silently skips the row instead. */
  body?: string;
}

/** Installs the fault; the returned function removes it. */
export async function injectDbFault(ownerPool: Pool, fault: DbFault): Promise<() => Promise<void>> {
  const name = `test_fault_${process.pid}_${(faults += 1)}`;
  const table = / ON (\w+)$/.exec(fault.on)![1]!;
  await ownerPool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${fault.body ?? "RAISE EXCEPTION 'injected fault';"} END $$`);
  await ownerPool.query(`CREATE TRIGGER ${name} ${fault.on} FOR EACH ROW ${fault.when ? `WHEN (${fault.when})` : ''} EXECUTE FUNCTION ${name}()`);
  return async () => {
    await ownerPool.query(`DROP TRIGGER ${name} ON ${table}`);
    await ownerPool.query(`DROP FUNCTION ${name}()`);
  };
}
