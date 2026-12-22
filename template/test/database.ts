/**
 * `npm run test:db`: brings the tables of TEST_DATABASE_URL in line with prisma/schema.prisma —
 * with the migrations when the project has them, else directly from the schema.
 */
import fs from 'fs';
import { spawnSync } from 'child_process';
import '../src/setup/env';

const url = process.env.TEST_DATABASE_URL_ADMIN || process.env.TEST_DATABASE_URL;
if (!url) {
    console.error('Set TEST_DATABASE_URL first — a database of its own for the tests, e.g. in .env');
    process.exit(1);
}
if ([process.env.DATABASE_URL, process.env.DATABASE_URL_ADMIN].includes(url)) {
    console.error('TEST_DATABASE_URL is the database of the API — the tests need another one: they write to it');
    process.exit(1);
}
const command = fs.existsSync('prisma/migrations') ? ['migrate', 'deploy'] : ['db', 'push'];
const { status } = spawnSync('npx', ['prisma', ...command], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, DATABASE_URL: url, DATABASE_URL_ADMIN: url },
});
process.exit(status ?? 1);
