import { testDatabaseUrl } from "./global-setup";

// Runs before each test file: point the app at the throwaway database with a throwaway key. The key is the same for every file because
// the files share the database: a list in one file can include rows another file wrote.
process.env.DATABASE_URL = testDatabaseUrl(process.env.TEST_DB_ADMIN_URL!);
process.env.FIELD_ENCRYPTION_KEYS = `v1:${Buffer.alloc(32, 7).toString("base64")}`;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
