import type {Env} from '../env.ts';

let boundDb: D1Database | null = null;
let boundEnv: Env | null = null;

export function bindWorkerContext(env: Env): void {
  boundEnv = env;
  boundDb = env.DB;
}

export function getEnv(): Env {
  if (!boundEnv) {
    throw new Error('Worker context not bound');
  }
  return boundEnv;
}

export function getDb(): D1Database {
  if (!boundDb) {
    throw new Error('D1 database not bound');
  }
  return boundDb;
}