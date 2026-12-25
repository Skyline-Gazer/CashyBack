import {bindWorkerContext} from '../server/db/context.ts';
import {ensureSchemaAndSeed} from '../server/db/database.ts';
import {runContractTests} from './verify-contracts.ts';
import {runSyncBudgetTests} from './verify-sync-budget.ts';
import {bootstrapTestD1, teardownTestD1} from './test-d1-bootstrap.ts';

async function main() {
  const env = await bootstrapTestD1();
  bindWorkerContext(env);
  await ensureSchemaAndSeed();
  const {getDb} = await import('../server/db/context.ts');
  await getDb().prepare(`DELETE FROM orders WHERE provider_id IN ('jd', 'sandbox')`).run();
  await runContractTests(env);
  await runSyncBudgetTests(env);
  await teardownTestD1();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});