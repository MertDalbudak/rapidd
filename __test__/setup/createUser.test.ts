import fs from 'fs';
import os from 'os';
import path from 'path';

const users: any[] = [];
const opened: string[] = [];
jest.mock('../../src/core/adapter', () => ({
    ...jest.requireActual('../../src/core/adapter'),
    createAdapter: (url: string) => { opened.push(url); return { adapter: {}, pool: null, provider: 'postgresql' }; },
}));
import bcrypt from 'bcrypt';
import { createUserCommand, adminStatus } from '../../src/setup/admin';

/** `npm run create-user`: an account without a browser */
describe('create-user', () => {
    let dir: string;
    let out: string[];
    const saved = { ...process.env };
    const run = (...args: string[]) => { out = []; return createUserCommand(args, dir, (line) => out.push(line)); };

    beforeEach(() => {
        users.length = 0;
        opened.length = 0;
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidd-create-user-'));
        fs.mkdirSync(path.join(dir, 'prisma', 'client'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'prisma', 'schema.prisma'), 'datasource db {\n  provider = "postgresql"\n}\nmodel users {\n  id Int @id @default(autoincrement())\n  email String @unique\n  age Int\n  password String\n}\n');
        fs.writeFileSync(path.join(dir, 'prisma', 'client', 'index.js'), `exports.PrismaClient = class {
            users = {
                count: async () => global.__users.length,
                create: async ({ data }) => {
                    if (global.__users.some((u) => u.email === data.email)) throw Object.assign(new Error('unique'), { code: 'P2002' });
                    const row = { id: global.__users.length + 1, ...data };
                    global.__users.push(row);
                    return row;
                },
            };
            async $disconnect() {}
        };`);
        (global as any).__users = users;
        process.env.DATABASE_URL = 'postgresql://api@h/db';
        process.env.AUTH_SALT_ROUNDS = '4';
        delete process.env.DATABASE_URL_ADMIN;
        delete process.env.AUTH_PROVIDERS;
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
        Object.assign(process.env, saved);
    });

    it('creates one with a generated password, shown once — also next to existing users', async () => {
        expect(await run('email=anna@example.com', 'age=30')).toBe(0);
        const password = /^Password \(shown only now\): (\S{16})$/.exec(out[1])![1];
        expect(users[0]).toMatchObject({ email: 'anna@example.com', age: 30 });
        expect(await bcrypt.compare(password, users[0].password)).toBe(true);
        expect(out[0]).not.toContain(users[0].password);
        expect(await run('email=ben@example.com', 'age=31')).toBe(0);
        expect(users).toHaveLength(2);
        // The wizard still offers its form for the first account only
        expect(await adminStatus({ DATABASE_URL: 'postgresql://api@h/db' }, dir)).toMatchObject({ available: false, users: 2 });
    });

    it('says what is missing, wrong or taken', async () => {
        expect(await run()).toBe(1);
        expect(out.join('\n')).toBe('Usage: npm run create-user -- email=… age=… [--password-stdin]\nFields of users: email, age (? optional)');
        expect(await run('email=a@example.com', 'age=old')).toBe(1);
        expect(out[0]).toBe('age: Not a valid Int');
        expect(await run('email=a@example.com', 'agee=3')).toBe(1);
        expect(out[0]).toBe('Not a field to set: agee');
        await run('email=a@example.com', 'age=3');
        expect(await run('email=a@example.com', 'age=3')).toBe(1);
        expect(out).toEqual(['That value is already taken']);
    });

    it('takes no password from the command line', async () => {
        expect(await run('email=a@example.com', 'age=3', 'password=secret-1234')).toBe(1);
        expect(out[0]).toContain('--password-stdin');
        expect(users).toHaveLength(0);
    });

    it('connects as sign-in does: with row-level security the API\'s role would see an empty table', async () => {
        process.env.DATABASE_URL_ADMIN = 'postgresql://owner@h/db';
        await run('email=a@example.com', 'age=3');
        expect(new Set(opened)).toEqual(new Set(['postgresql://owner@h/db']));
    });

    it('explains what stands in the way', async () => {
        process.env.AUTH_PROVIDERS = 'none';
        expect(await run('email=a@example.com')).toBe(1);
        expect(out[0]).toMatch(/^Cannot create a user: Sign-in is off/);
    });
});
