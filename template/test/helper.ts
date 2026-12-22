/**
 * The API under test, without a port: requests go straight into it.
 *
 *     import { before, test } from 'node:test';
 *     import assert from 'node:assert/strict';
 *     import { database, needsTestDatabase, resetDatabase, signInAs } from './helper';
 *
 *     before(resetDatabase);
 *
 *     test('members see only their own tasks', needsTestDatabase, async () => {
 *         await database.users.create({ data: { email: 'anna@example.com', password: '-' } });
 *         const anna = await signInAs({ email: 'anna@example.com' });
 *         const { status, body } = await anna.get('/api/v1/tasks');
 *         assert.equal(status, 200);
 *         assert.ok(body.data.every((task: any) => task.assignee_id === anna.user.id));
 *     });
 */
import './environment';
import { after } from 'node:test';
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { needsTestDatabase, testDatabase } from './environment';
import '../src/middleware/model';
import { buildApp } from '../src/app';
import { getAuth } from '../src/auth/Auth';
import { splitPostgresSchema } from '../src/core/adapter';
import { authPrisma, dbProvider } from '../src/core/prisma';
import type { RapiddUser, SchemaTypes, Where } from '../src/types';

export { needsTestDatabase, testDatabase };

function refuse(what: string): never {
    throw new Error(`${what} needs a database of its own for the tests: set TEST_DATABASE_URL and run \`npm run test:db\``);
}

/** For test data: access rules and row-level security do not apply. Never the database of the API */
export const database: typeof authPrisma = testDatabase ? authPrisma
    : new Proxy({} as typeof authPrisma, { get: (_, name) => (typeof name === 'string' ? refuse(`database.${name}`) : undefined) });

type UserModel = SchemaTypes extends { userModel: infer U } ? U : any;

export interface Reply {
    status: number;
    /** The parsed JSON, or the text when it is none */
    body: any;
    headers: Record<string, unknown>;
}

export interface Client {
    get(url: string): Promise<Reply>;
    post(url: string, body?: unknown): Promise<Reply>;
    patch(url: string, body?: unknown): Promise<Reply>;
    delete(url: string): Promise<Reply>;
}

/** Every route of routes/, once api() has loaded them */
export const routes: { method: string; url: string }[] = [];

const listRoutes = fp(async (fastify) => {
    fastify.addHook('onRoute', ({ method, url }) => {
        for (const one of [method].flat()) if (!['HEAD', 'OPTIONS'].includes(one) && !url.startsWith('/health')) routes.push({ method: one, url });
    });
});

let app: Promise<FastifyInstance> | null = null;

/**
 * The API with your routes, models, access rules and hooks — built once per test file, closed
 * after its tests. What main.ts passes to startServer(), such as plugins, goes in here as well.
 */
export function api(): Promise<FastifyInstance> {
    return app ??= buildApp({ processHandlers: false, plugins: [listRoutes] });
}

after(async () => {
    if (app) await (await app).close();
});

function client(headers: Record<string, string>): Client {
    const send = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE') => async (url: string, body?: unknown): Promise<Reply> => {
        if (method !== 'GET' && !testDatabase) refuse(`${method} ${url}`);
        const response = await (await api()).inject({ method, url, headers, ...(body === undefined ? {} : { payload: body as object }) });
        let parsed: unknown = response.body;
        try {
            parsed = JSON.parse(response.body);
        } catch {
            // no JSON: the text as it is
        }
        return { status: response.statusCode, body: parsed, headers: response.headers };
    };
    return { get: send('GET'), post: send('POST'), patch: send('PATCH'), delete: send('DELETE') };
}

/** Requests without signing in */
export const anonymous: Client = client({});

/** Requests as this user of the user table — `user` is what access rules and hooks receive */
export async function signInAs(where: Where<UserModel>): Promise<Client & { user: RapiddUser }> {
    await api();
    const auth = getAuth()!;
    const row = await auth.getUserModel()?.findFirst({ where });
    if (!row) throw new Error(`No user in the test database for ${JSON.stringify(where)}`);
    const { user, accessToken } = await auth.createSession(auth.sanitizeUser(row)!);
    return { ...client({ authorization: `Bearer ${accessToken}` }), user };
}

/** Empties every table of the test database: `before(resetDatabase)`. Without one it does nothing */
export async function resetDatabase(): Promise<void> {
    if (!testDatabase) return;
    if (dbProvider === 'mysql') {
        await database.$transaction(async (tx: any) => {
            const tables: { name: string }[] = await tx.$queryRawUnsafe(
                "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'");
            await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0');
            for (const { name } of tables) await tx.$executeRawUnsafe(`DELETE FROM \`${name}\``);
            await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1');
        });
        return;
    }
    const schema = splitPostgresSchema(process.env.DATABASE_URL!).schema ?? 'public';
    const tables: { name: string }[] = await database.$queryRawUnsafe(
        "SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = $1 AND tablename <> '_prisma_migrations'", schema);
    if (tables.length) await database.$executeRawUnsafe(`TRUNCATE ${tables.map((table) => table.name).join(', ')} RESTART IDENTITY CASCADE`);
}
