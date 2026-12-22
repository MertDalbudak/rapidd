import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { anonymous, api, routes, testDatabase } from './helper';
import { auditAcl } from '../src/core/acl';
import { getAcl } from '../src/core/prisma';

/** What holds for every project — these tests only read. Your own go next to this file. */

/** What anyone may call without signing in: add yours on purpose, e.g. 'GET /api/v1/status' */
const PUBLIC: string[] = [];

const signInIsOff = (process.env.AUTH_PROVIDERS ?? '').split(',').map((name) => name.trim()).includes('none');

const root = path.join(__dirname, '..', 'routes');
const files = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));

test('the API starts and reaches its database', async () => {
    const { status, body } = await anonymous.get('/health/ready');
    assert.equal(status, 200, JSON.stringify(body));
});

test('every route file loads', () => {
    // The API logs a route file that throws and starts without it
    for (const file of files) {
        const module = require(path.join(root, file));
        assert.equal(typeof (module.default ?? module), 'function', `routes/${file} exports no plugin`);
    }
});

test('no route answers without signing in', { skip: signInIsOff && 'sign-in is off (AUTH_PROVIDERS=none)' }, async () => {
    const app = await api();
    const open: string[] = [];
    for (const { method, url } of routes) {
        // A route that writes is tried in the test database only: an open one would do it
        if (method !== 'GET' && !testDatabase) continue;
        const { statusCode } = await app.inject({ method: method as 'GET', url: url.replace(/:\w+/g, '1') });
        if (![401, 403].includes(statusCode) && !PUBLIC.includes(`${method} ${url}`)) open.push(`${method} ${url} answered ${statusCode}`);
    }
    assert.deepEqual(open, [], 'call fastify.requireAuth(request) in these, or add them to PUBLIC if anyone may call them');
});

test('every model has access rules', () => {
    const missing = auditAcl(getAcl());
    assert.deepEqual(missing, [], 'add these models to src/config/acl.ts');
});
