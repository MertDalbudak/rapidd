/**
 * The environment of a test run — imported first by helper.ts, before any module reads its
 * configuration. With TEST_DATABASE_URL (in .env or the shell) the tests use that database;
 * without it, the one of DATABASE_URL, and tests marked `needsTestDatabase` are skipped.
 */
import fs from 'fs';
import path from 'path';
import '../src/setup/env';

process.env.NODE_ENV = 'test';

if (!fs.existsSync(path.join(__dirname, '..', 'prisma', 'client'))) {
    console.error('The Prisma client is not generated yet: run `npx prisma generate && npx rapidd build`, or `npm run dev` for the setup page');
    process.exit(1);
}

/** True when the tests have a database of their own, so they may write to it */
export const testDatabase = !!process.env.TEST_DATABASE_URL;

if (testDatabase) {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    // With row-level security: the owner's connection, as DATABASE_URL_ADMIN is for the API
    process.env.DATABASE_URL_ADMIN = process.env.TEST_DATABASE_URL_ADMIN ?? '';
}

/** For tests that write: `test('…', needsTestDatabase, async () => { … })` */
export const needsTestDatabase = { skip: testDatabase ? false : 'set TEST_DATABASE_URL and run `npm run test:db`' };
