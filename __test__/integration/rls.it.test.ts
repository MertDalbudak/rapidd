/**
 * The wizard's guided row-level security against a real PostgreSQL: the role it creates, the
 * rules it applies, and whether one company can reach the rows of another.
 * Opt-in: `bash __test__/integration/setup.sh && RAPIDD_IT=1 npx jest __test__/integration --forceExit`
 * (IT_POSTGRES_URL: another server, as a superuser)
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { withPostgres } from '../../src/setup/checks';
import { readSchema } from '../../src/setup/project';
import { modelsOverview } from '../../src/setup/models';
import { applyRlsPlan, createApiRole, planApiRole, previewRls, rlsPlanFor } from '../../src/setup/rlsSetup';
import type { RlsConfig } from '../../src/setup/rlsSetup';
import { rlsStatus } from '../../src/setup/rls';
import type { Values } from '../../src/setup/catalog';
import type { DMMF } from '../../src/types';
import { startWizardServer } from '../../src/setup/server';

const run = process.env.RAPIDD_IT === '1' ? describe : describe.skip;
jest.setTimeout(60000);

const SERVER = process.env.IT_POSTGRES_URL ?? 'postgresql://postgres:pw@127.0.0.1:56543/app';
const id = `rls_${process.pid}`;
const SCHEMA = `datasource db {
  provider = "postgresql"
}
model Company {
  id       String    @id
  users    User[]
  invoices Invoice[]
  @@map("companies")
}
model User {
  id        Int       @id @default(autoincrement())
  email     String    @unique
  password  String
  is_staff  Boolean   @default(false)
  companyId String    @map("company_id") @db.VarChar(20)
  company   Company   @relation(fields: [companyId], references: [id])
  comments  Comment[]
  @@map("app users")
}
model Invoice {
  id        Int       @id @default(autoincrement())
  companyId String    @map("company_id")
  company   Company   @relation(fields: [companyId], references: [id])
  comments  Comment[]
}
model Comment {
  id        Int     @id @default(autoincrement())
  invoiceId Int
  body      String
  invoice   Invoice @relation(fields: [invoiceId], references: [id])
  authorId  Int?
  author    User?   @relation(fields: [authorId], references: [id])
}
`;
const TABLES = `
CREATE TABLE companies (id text PRIMARY KEY);
CREATE TABLE "app users" (id serial PRIMARY KEY, email text UNIQUE NOT NULL, password text NOT NULL, is_staff boolean NOT NULL DEFAULT false, company_id varchar(20) NOT NULL REFERENCES companies);
CREATE TABLE "Invoice" (id serial PRIMARY KEY, company_id text NOT NULL REFERENCES companies);
CREATE TABLE "Comment" (id serial PRIMARY KEY, "invoiceId" int NOT NULL REFERENCES "Invoice", body text NOT NULL, "authorId" int REFERENCES "app users");
INSERT INTO companies VALUES ('acme'), ('globex');
INSERT INTO "app users" (email, password, is_staff, company_id) VALUES ('a@acme', 'x', false, 'acme'), ('b@acme', 'x', false, 'acme'), ('g@globex', 'x', false, 'globex'), ('s@acme', 'x', true, 'acme');
INSERT INTO "Invoice" (company_id) VALUES ('acme'), ('acme'), ('globex');
INSERT INTO "Comment" ("invoiceId", body) VALUES (1, 'x'), (3, 'y'), (3, 'z');
`;

run('guided row-level security ↔ PostgreSQL', () => {
    let dir: string;
    let dmmf: DMMF;
    let values: Values;
    const config: RlsConfig = { variables: {} };
    const owner = () => { const u = new URL(SERVER); u.username = `${id}_owner`; u.password = 'owner-pw'; u.pathname = `/${id}`; return u.toString(); };
    /** As the API asks: over its own connection, the variables of a user set in the transaction */
    const as = (variables: Record<string, string>, sql: string) => withPostgres(values.DATABASE_URL!, async (client) => {
        await client.query('BEGIN');
        for (const [name, value] of Object.entries(variables)) await client.query('SELECT set_config($1, $2, true)', [`app.${name}`, value]);
        try {
            const result = await client.query(sql);
            return { rows: result.rows, changed: result.rowCount as number };
        } finally {
            await client.query('ROLLBACK');
        }
    });

    beforeAll(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidd-rls-it-'));
        fs.mkdirSync(path.join(dir, 'prisma', 'migrations'), { recursive: true });
        fs.symlinkSync(path.join(__dirname, '..', '..', 'node_modules'), path.join(dir, 'node_modules'));
        fs.writeFileSync(path.join(dir, 'prisma', 'schema.prisma'), SCHEMA);
        fs.copyFileSync(path.join(__dirname, '..', '..', 'prisma.config.ts'), path.join(dir, 'prisma.config.ts'));
        fs.mkdirSync(path.join(dir, 'prisma', 'migrations', '20260101000000_init'));
        fs.writeFileSync(path.join(dir, 'prisma', 'migrations', 'migration_lock.toml'), 'provider = "postgresql"\n');
        fs.writeFileSync(path.join(dir, 'prisma', 'migrations', '20260101000000_init', 'migration.sql'), TABLES);
        dmmf = (await readSchema(dir)).dmmf!;
        // The usual hosted database: its owner may create roles, but is no superuser
        await withPostgres(SERVER, async (client) => {
            await client.query(`CREATE ROLE ${id}_owner LOGIN CREATEROLE PASSWORD 'owner-pw'`);
            await client.query(`CREATE DATABASE ${id} OWNER ${id}_owner`);
        });
        const u = new URL(owner());
        u.username = new URL(SERVER).username;
        u.password = new URL(SERVER).password;
        await withPostgres(u.toString(), (client) => client.query(`ALTER SCHEMA public OWNER TO ${id}_owner`));
        const { runAction } = await import('../../src/setup/actions');
        values = { DATABASE_URL: owner() };
        const migrated = await runAction('migrate', values, dir);
        if (!migrated.ok) throw new Error(migrated.output);
    });
    afterAll(async () => {
        await withPostgres(SERVER, async (client) => {
            await client.query(`DROP DATABASE IF EXISTS ${id} WITH (FORCE)`);
            for (const role of [`${id}_api`, `${id}_owner`]) await client.query(`DROP ROLE IF EXISTS ${role}`);
        });
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('creates a role policies apply to; the connection so far becomes the admin one', async () => {
        expect(await planApiRole(values)).toMatchObject({ name: `${id}_api`, owner: `${id}_owner`, allowed: true, exists: false });
        const { ok, settings, message } = await createApiRole(values);
        expect({ ok, message }).toEqual({ ok: true, message: `The API connects as ${id}_api from now on` });
        expect(settings!.DATABASE_URL_ADMIN).toBe(owner());
        values = settings!;
        expect((await as({}, 'SELECT count(*)::int AS n FROM "Invoice"')).rows).toEqual([{ n: 3 }]);
        await expect(as({}, 'CREATE TABLE x (id int)')).rejects.toThrow(/permission denied/);
        await expect(as({}, 'SELECT * FROM _prisma_migrations')).rejects.toThrow(/permission denied/);
        expect(await createApiRole(values)).toEqual({ ok: false, message: `The role ${id}_api exists already — choose another name` });
    });

    it('applies the proposal as a migration — nothing left to do afterwards', async () => {
        const plan = await rlsPlanFor(dmmf, values, config);
        expect(plan.choice).toMatchObject({ owner: 'Company', through: 'User.company' });
        const choice = { ...plan.choice, everything: { field: 'is_staff', is: 'true' } };
        const chosen = await rlsPlanFor(dmmf, values, config, { choice });
        const result = await applyRlsPlan(dir, values, chosen);
        expect({ ok: result.ok, output: result.ok ? '' : result.output }).toEqual({ ok: true, output: '' });
        config.variables = chosen.variables;
        config.rules = chosen.choice;
        expect(fs.readdirSync(path.join(dir, 'prisma', 'migrations')).filter((f) => f.endsWith('_row_level_security'))).toHaveLength(1);
        const after = await rlsPlanFor(dmmf, values, config);
        expect(after.statements).toEqual([]);
        expect(after.tables.map((t) => t.state)).toEqual(['applied', 'applied', 'applied', 'applied']);
        expect((await rlsStatus(values, modelsOverview(dir, dmmf), 'User')).warnings).toEqual([]);
    });

    it('a company reaches its own rows only — reading, changing, deleting, creating, moving', async () => {
        const acme = { current_company_id: 'acme' };
        const counts = 'SELECT (SELECT count(*) FROM companies)::int AS c, (SELECT count(*) FROM "app users")::int AS u, (SELECT count(*) FROM "Invoice")::int AS i, (SELECT count(*) FROM "Comment")::int AS m';
        expect((await as(acme, counts)).rows).toEqual([{ c: 1, u: 3, i: 2, m: 1 }]);
        expect((await as({ current_company_id: 'globex' }, counts)).rows).toEqual([{ c: 1, u: 1, i: 1, m: 2 }]);
        // Longer than the column: not cut to a value that fits another company
        expect((await as({ current_company_id: 'acme'.padEnd(30) }, counts)).rows).toEqual([{ c: 0, u: 0, i: 0, m: 0 }]);
        // Without a user, or with an empty value: nothing
        expect((await as({}, counts)).rows).toEqual([{ c: 0, u: 0, i: 0, m: 0 }]);
        expect((await as({ current_company_id: '' }, counts)).rows).toEqual([{ c: 0, u: 0, i: 0, m: 0 }]);

        expect((await as(acme, `UPDATE "Comment" SET body = 'mine'`)).changed).toBe(1);
        expect((await as(acme, 'DELETE FROM "Comment" WHERE id > 1')).changed).toBe(0);
        expect((await as(acme, `INSERT INTO "Comment" ("invoiceId", body) VALUES (2, 'ok')`)).changed).toBe(1);
        await expect(as(acme, `INSERT INTO "Comment" ("invoiceId", body) VALUES (3, 'theirs')`)).rejects.toThrow(/row-level security/);
        await expect(as(acme, `UPDATE "Invoice" SET company_id = 'globex' WHERE id = 1`)).rejects.toThrow(/row-level security/);
        await expect(as(acme, `UPDATE "app users" SET company_id = 'globex' WHERE id = 1`)).rejects.toThrow(/row-level security/);
        // The staff flag: every row, and only for 'true'
        expect((await as({ ...acme, current_is_staff: 'true' }, counts)).rows).toEqual([{ c: 2, u: 4, i: 3, m: 3 }]);
        expect((await as({ ...acme, current_is_staff: 'false' }, counts)).rows).toEqual([{ c: 1, u: 3, i: 2, m: 1 }]);
    });

    it('the preview shows what a user sees, and leaves the password out of the variables\' user', async () => {
        const seen: any[] = [];
        const context = ({ user }: any) => { seen.push(user); return { current_company_id: user.companyId, current_is_staff: String(user.is_staff) }; };
        const preview = await previewRls(dmmf, values, modelsOverview(dir, dmmf), context, { search: 'globex' });
        expect(preview.user).toEqual({ id: '3', label: 'g@globex' });
        expect(preview.tables!.map((t) => `${t.model} ${t.sees}/${t.of}`)).toEqual(['Company 1/2', 'User 1/4', 'Invoice 1/3', 'Comment 2/3']);
        expect(seen[0]).toEqual({ id: 3, email: 'g@globex', is_staff: false, companyId: 'globex' });
        const staff = await previewRls(dmmf, values, modelsOverview(dir, dmmf), context, { id: '4' });
        expect(staff.tables!.map((t) => t.sees)).toEqual([2, 4, 3, 3]);
    });

    it('a migration that fails leaves neither a file nor a record behind', async () => {
        const plan = await rlsPlanFor(dmmf, values, config, { remove: true });
        const before = fs.readdirSync(path.join(dir, 'prisma', 'migrations'));
        const failed = await applyRlsPlan(dir, values, { ...plan, statements: [...plan.statements, 'SELECT 1 / 0;'] });
        expect(failed).toMatchObject({ ok: false, message: 'prisma migrate deploy failed — the migration is removed again' });
        expect(fs.readdirSync(path.join(dir, 'prisma', 'migrations'))).toEqual(before);
        expect((await rlsPlanFor(dmmf, values, config)).statements).toEqual([]);
    });

    it('removing takes away what it made', async () => {
        const result = await applyRlsPlan(dir, values, await rlsPlanFor(dmmf, values, config, { remove: true }));
        expect(result.ok).toBe(true);
        expect((await as({}, 'SELECT count(*)::int AS n FROM "Invoice"')).rows).toEqual([{ n: 3 }]);
        const status = await rlsStatus(values, modelsOverview(dir, dmmf), 'User');
        expect(status.tables.every((t) => !t.enabled && t.policies.length === 0)).toBe(true);
    });

    it('over the wizard: only the plan on screen is applied, its answers are kept — and forgotten when it is removed', async () => {
        const envFile = process.env.ENV_FILE;
        process.env.ENV_FILE = path.join(dir, '.env');
        const wizard = await startWizardServer({ host: '127.0.0.1', port: 0, password: 'a-password-for-this-test', root: dir });
        try {
            const call = async (url: string, payload: object) => {
                const r = await wizard.app.inject({ method: 'POST', url: `/setup/api/rls/${url}`, headers: { authorization: 'Bearer a-password-for-this-test' }, payload: { changes: values, ...payload } });
                return { status: r.statusCode, ...r.json() };
            };
            const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'config', 'rls.json'), 'utf8'));
            const proposal = await call('plan', {});
            expect(proposal).toMatchObject({ status: 200, saved: false, via: 'migration', choice: { owner: 'Company' } });
            expect(await call('plan/apply', { hash: 'another' })).toEqual({ status: 409, error: 'The database or the schema changed meanwhile — look at the rules again' });
            expect(fs.existsSync(path.join(dir, 'config', 'rls.json'))).toBe(false);

            const tables = { ...proposal.choice.tables, Comment: { rule: 'open', via: null } };
            const plan = await call('plan', { choice: { ...proposal.choice, tables } });
            expect(await call('plan/apply', { choice: plan.choice, hash: plan.hash })).toMatchObject({ status: 200, ok: true });
            expect(saved()).toEqual({ variables: { current_company_id: 'user.companyId' }, rules: plan.choice });
            const active = await call('plan', {});
            expect(active).toMatchObject({ saved: true, statements: [], choice: plan.choice });

            const removal = await call('plan', { remove: true });
            expect(await call('plan/apply', { remove: true, hash: removal.hash })).toMatchObject({ status: 200, ok: true });
            expect(saved()).toEqual({ variables: { current_company_id: 'user.companyId' } });
            expect((await call('plan', {})).choice).toEqual(proposal.choice);
        } finally {
            await wizard.app.close();
            if (envFile === undefined) delete process.env.ENV_FILE;
            else process.env.ENV_FILE = envFile;
        }
    });
});
