export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  JD_CONFIG?: string;
  /** Cloudflare Access application AUD tag */
  CF_ACCESS_AUD?: string;
  /** e.g. yourteam.cloudflareaccess.com */
  CF_ACCESS_TEAM_DOMAIN?: string;
  /** development | production — controls local-dev admin bypass availability */
  ENVIRONMENT?: string;
  /** Local wrangler dev only: shared secret for admin API (never set in production) */
  LOCAL_DEV_ADMIN_SECRET?: string;
  /** Optional fixed salt for IP hashing (otherwise derived per isolate) */
  IP_HASH_SALT?: string;
  /** Disable sandbox provider in production when "false" */
  SANDBOX_ENABLED?: string;
}