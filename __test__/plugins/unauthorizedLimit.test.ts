/**
 * The rate limit of 401 answers (the "401" rule): failed Basic authentication and every other
 * request answered 401 — through the real rate limit and auth plugins.
 */
import bcrypt from 'bcrypt';

let mockUserRow: Record<string, any>;
const mockFindFirst = jest.fn(async ({ where }: any) => (where.OR ?? [where]).some((w: any) => w.email === mockUserRow.email) ? mockUserRow : null);

jest.mock('../../src/core/prisma', () => ({
    rlsActive: () => false,
    authPrisma: { users: { findFirst: (args: any) => mockFindFirst(args) } },
    prisma: {},
    dbProvider: 'postgresql',
    getAcl: () => ({ model: {} }),
    rlsEnabled: false,
}));
jest.mock('../../src/core/dmmf', () => ({
    loadDMMF: jest.fn().mockResolvedValue({}),
    findUserModel: jest.fn(() => ({ name: 'users' })),
    findIdentifierFields: jest.fn(() => ['email']),
    findPasswordField: jest.fn(() => 'password'),
    getPrimaryKey: jest.fn(() => 'id'),
    getScalarFields: jest.fn(() => ({ id: {}, email: {}, password: {} })),
    getDMMFSync: jest.fn(() => ({ datamodel: { models: [] } })),
    getModel: jest.fn(), getFields: jest.fn(() => ({})), getRelations: jest.fn(() => []),
    isListRelation: jest.fn(() => false), getRelationInfo: jest.fn(), buildRelationships: jest.fn(() => []),
}));

import Fastify, { FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import authPlugin from '../../src/plugins/auth';
import rateLimit from '../../src/plugins/rateLimit';
import responsePlugin from '../../src/plugins/response';
import { Auth } from '../../src/auth/Auth';
import { ErrorResponse } from '../../src/core/errors';
import { SessionStoreManager } from '../../src/auth/stores';
import { validateRateLimits } from '../../src/setup/files';
import type { AuthOptions } from '../../src/types';

const EMAIL = 'alice@example.com';
const PASSWORD = 'pw-123456';
const LOGIN = { maxRequests: 2, windowMs: 60_000, ignoreSuccessfulRequests: true };
const basic = (password: string) => ({ authorization: `Basic ${Buffer.from(`${EMAIL}:${password}`).toString('base64')}` });

let app: FastifyInstance;
let auth: Auth;
let compare: jest.SpyInstance;

async function start(rateLimits: Record<string, any>, options: AuthOptions = {}): Promise<void> {
    app = Fastify();
    await app.register(fastifyCookie);
    await app.register(responsePlugin);
    await app.register(rateLimit, { maxRequests: 10_000, rateLimits });
    auth = new Auth({
        jwt: { secret: 's'.repeat(40), refreshSecret: 'r'.repeat(40), accessExpiry: '15m', refreshExpiry: '7d' },
        saltRounds: 4, strategies: ['bearer', 'basic'], ...options,
    });
    auth.setSessionStore(new SessionStoreManager({ store: 'memory', ttl: 3600 }));
    await app.register(authPlugin, { auth });
    app.get('/private', async (request) => {
        app.requireAuth(request);
        return { ok: true };
    });
    app.get('/public', async (request) => ({ user: request.user?.email ?? null }));
    app.get('/open', { config: { rateLimit: false } as any }, async (request) => { app.requireAuth(request); return {}; });
    await app.ready();
}
const get = async (url: string, headers: Record<string, string> = {}, ip = '10.0.0.1') => app.inject({ method: 'GET', url, headers, remoteAddress: ip });
const login = async (password: string) => app.inject({ method: 'POST', url: '/auth/login', payload: { user: EMAIL, password }, remoteAddress: '10.0.0.1' });
const statuses = async (count: number, send: () => Promise<{ statusCode: number }>) => {
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push((await send()).statusCode);
    return out;
};

const savedEnv = process.env.NODE_ENV;
beforeAll(async () => { mockUserRow = { id: 1, email: EMAIL, password: await bcrypt.hash(PASSWORD, 4) }; });
beforeEach(() => {
    process.env.NODE_ENV = 'production';
    compare = jest.spyOn(bcrypt, 'compare');
});
afterEach(async () => {
    compare.mockRestore();
    await app.close();
    process.env.NODE_ENV = savedEnv;
});

describe('the rate limit of 401 answers', () => {
    it('Basic: used up, a password is not even checked — the right one gets a 429 too', async () => {
        await start({ '401': { maxRequests: 3, windowMs: 60_000 } });
        expect(await statuses(4, () => get('/private', basic('wrong')))).toEqual([401, 401, 401, 429]);
        const checks = compare.mock.calls.length;
        const refused = await get('/private', basic(PASSWORD));
        expect(refused.statusCode).toBe(429);
        expect(refused.json()).toMatchObject({ status_code: 429, key: 'rate_limit_exceeded' });
        expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
        expect(compare.mock.calls.length).toBe(checks);
        // Another client is not affected
        expect((await get('/private', basic(PASSWORD), '10.0.0.2')).statusCode).toBe(200);
    });

    it('Basic: right passwords are not counted, however many at once', async () => {
        await start({ '401': { maxRequests: 3, windowMs: 60_000 } });
        const answers = await Promise.all(Array.from({ length: 30 }, () => get('/private', basic(PASSWORD))));
        expect(answers.every((r) => r.statusCode === 200)).toBe(true);
    });

    it('Basic: guesses sent at once don\'t learn which was right', async () => {
        await start({ '401': { maxRequests: 3, windowMs: 60_000 } });
        // The right one is verified last
        compare.mockImplementation(async (password: any) => {
            await new Promise((resolve) => setTimeout(resolve, password === PASSWORD ? 150 : 5));
            return password === PASSWORD;
        });
        const answers = await Promise.all([...Array.from({ length: 20 }, (_, i) => get('/private', basic(`guess-${i}`))), get('/private', basic(PASSWORD))]);
        const codes = answers.map((r) => r.statusCode);
        expect(codes.filter((code) => code === 401)).toHaveLength(3);
        expect(codes[20]).toBe(429);
    });

    it('Basic: wrong passwords count on a route that answers without a user', async () => {
        await start({ '401': { maxRequests: 3, windowMs: 60_000 } });
        expect(await statuses(4, () => get('/public', basic('wrong')))).toEqual([200, 200, 200, 429]);
        // Without credentials the route is served
        expect((await get('/public')).statusCode).toBe(200);
    });

    it('missing and invalid tokens count, sessions go on', async () => {
        await start({ '401': { maxRequests: 3, windowMs: 60_000 }, '/auth/login': LOGIN });
        const { accessToken } = (await login(PASSWORD)).json();
        expect(await statuses(2, () => get('/private'))).toEqual([401, 401]);
        expect(await statuses(2, () => get('/private', { authorization: 'Bearer nonsense' }))).toEqual([401, 429]);
        const refused = await get('/private');
        expect([refused.statusCode, refused.json().key]).toEqual([429, 'rate_limit_exceeded']);
        expect((await get('/private', { authorization: `Bearer ${accessToken}` })).statusCode).toBe(200);
    });

    it('/auth/login keeps to its own rule — and comes under this one without it', async () => {
        await start({ '401': { maxRequests: 3, windowMs: 60_000 }, '/auth/login': LOGIN });
        expect(await statuses(3, () => login('wrong'))).toEqual([401, 401, 429]);
        expect(await statuses(4, () => get('/private'))).toEqual([401, 401, 401, 429]);
        await app.close();

        await start({ '401': { maxRequests: 3, windowMs: 60_000 } });
        expect(await statuses(4, () => login('wrong'))).toEqual([401, 401, 401, 429]);
        const checks = compare.mock.calls.length;
        expect((await login(PASSWORD)).statusCode).toBe(429);
        expect(compare.mock.calls.length).toBe(checks);
    });

    it('a directory that is down does not lock its users out', async () => {
        let down = true;
        await start({ '401': { maxRequests: 3, windowMs: 60_000 } }, {
            providers: [{
                name: 'dir', type: 'custom',
                authenticate: async () => {
                    if (down) throw new ErrorResponse(503, 'auth_provider_unavailable', { provider: 'dir' });
                    return { provider: 'dir', subject: '1', groups: [], roles: [], claims: {}, user: { id: 1, email: EMAIL } };
                },
            } as any],
        });
        expect(await statuses(6, () => get('/private', basic(PASSWORD)))).toEqual(Array(6).fill(401));
        down = false;
        expect((await get('/private', basic(PASSWORD))).statusCode).toBe(200);
    });

    it('100 per 15 minutes without the entry; nothing on routes that opt out, or outside production', async () => {
        await start({});
        const answers = await statuses(101, () => get('/private'));
        expect(answers.filter((code) => code === 401)).toHaveLength(100);
        expect(answers[100]).toBe(429);
        expect((await get('/open')).statusCode).toBe(401);
        process.env.NODE_ENV = 'development';
        expect((await get('/private')).statusCode).toBe(401);
    });

    it('config/rate-limit.json: "401" is a rule, other keys are paths', async () => {
        await start({});
        expect(validateRateLimits({ '401': { maxRequests: 5, windowMs: 1000 } })).toEqual([]);
        expect(validateRateLimits({ '401': { maxRequests: -1, ignoreSuccessfulRequests: true } })).toHaveLength(2);
        expect(validateRateLimits({ '403': { maxRequests: 5 } })).toEqual(['403: paths start with /']);
    });
});
