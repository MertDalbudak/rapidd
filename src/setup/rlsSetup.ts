import crypto from 'crypto';
import { withPostgres, explain } from './checks';
import { applyRls, RlsSpecError } from './rls';
import { planRls, planRemoval, readRlsDatabase } from './rlsPlan';
import type { PlanInput, RlsChoice, RlsPlan } from './rlsPlan';
import { usesMigrations, writeMigration, undoMigration } from './migrations';
import { runAction } from './actions';
import type { ActionResult } from './actions';
import { describeUserModel } from './project';
import { readConfigText } from './files';
import type { ModelOverview } from './models';
import type { Values } from './catalog';
import { keyOf } from '../core/dmmf';
import type { DMMF, RLSVariables } from '../types';

/**
 * The guided row-level security of the wizard, against the database: a role for the API that
 * policies apply to, the plan (rlsPlan.ts) with what is applied already, applying it, and what a
 * user then sees.
 */

const quote = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;
const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
/** The connection that owns the tables */
const ownerUrl = (values: Values): string => values.DATABASE_URL_ADMIN || values.DATABASE_URL || '';

// ── The answers in config/rls.json ──────────────────────────────────────────

export interface RlsConfig {
    variables: Record<string, string>;
    rules?: Partial<RlsChoice>;
}

/** config/rls.json — or its staged text; an unreadable one counts as empty (the wizard shows its problems elsewhere) */
export function rlsConfig(root: string, staged?: string): RlsConfig {
    try {
        const parsed = JSON.parse(staged ?? readConfigText(root, 'rls') ?? '{}');
        return { ...parsed, variables: parsed?.variables && typeof parsed.variables === 'object' ? parsed.variables : {} };
    } catch {
        return { variables: {} };
    }
}

export async function rlsPlanFor(dmmf: DMMF, values: Values, config: RlsConfig, options: { choice?: Partial<RlsChoice> | null; remove?: boolean } = {}): Promise<RlsPlan> {
    const user = describeUserModel(dmmf, values);
    if (!user) throw new RlsSpecError('The rules need a table of users — without one, write policies by hand under Tables & policies');
    return withPostgres(ownerUrl(values), async (client, schema) => {
        const input: PlanInput = {
            dmmf, userModel: user.model, schema, db: await readRlsDatabase(client, schema),
            namespace: values.RLS_NAMESPACE || 'app', variables: config.variables, choice: options.choice ?? config.rules ?? null,
        };
        return options.remove ? planRemoval(input) : planRls(input);
    });
}

/** Run the plan: as a migration when the project has them, else in one transaction */
export async function applyRlsPlan(root: string, values: Values, plan: RlsPlan): Promise<ActionResult> {
    if (plan.statements.length === 0) return { ok: true, message: 'The database has these rules already', output: '' };
    const sql = plan.statements.join('\n\n');
    if (!usesMigrations(root)) {
        const result = await applyRls(plan.statements, values);
        return { ...result, message: result.ok ? 'The rules are in the database' : result.message, output: sql };
    }
    // Prisma runs a migration statement by statement: failing halfway, without a transaction, it
    // would leave tables without the policies it had dropped
    const migration = writeMigration(root, 'row_level_security', `-- Row-level security, from the rules in config/rls.json (npm run setup → Row-level security)\nBEGIN;\n\n${sql}\n\nCOMMIT;`);
    const deploy = await runAction('migrate', values, root);
    const output = `prisma/migrations/${migration}/migration.sql\n${sql}\n\n$ prisma migrate deploy\n${deploy.output.trim()}`;
    if (deploy.ok) return { ok: true, message: `The rules are in the database — migration ${migration}`, output };
    return { ok: false, message: 'prisma migrate deploy failed — the migration is removed again', output: `${output}\n\n${await undoMigration(root, values, migration)}` };
}

// ── A role for the API ──────────────────────────────────────────────────────

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/** The verifier PostgreSQL stores for a password: sent instead of it, the password is in no server log */
export function scramVerifier(password: string, salt: Buffer = crypto.randomBytes(16), iterations = 4096): string {
    const salted = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
    const hmac = (key: Buffer, text: string) => crypto.createHmac('sha256', key).update(text).digest();
    const storedKey = crypto.createHash('sha256').update(hmac(salted, 'Client Key')).digest('base64');
    return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey}:${hmac(salted, 'Server Key').toString('base64')}`;
}

export interface ApiRolePlan {
    name: string;
    /** The role that creates it and owns the tables */
    owner: string;
    /** May the connection create roles? */
    allowed: boolean;
    exists: boolean;
    database: string;
    schema: string;
    /** For the preview: the password left out */
    statements: string[];
}

function roleStatements(name: string, database: string, schema: string, password: string): { create: string[]; undo: string[] } {
    const role = quote(name);
    const inSchema = quote(schema);
    return {
        create: [
            `CREATE ROLE ${role} LOGIN PASSWORD ${literal(password)};`,
            `GRANT CONNECT ON DATABASE ${quote(database)} TO ${role};`,
            `GRANT USAGE ON SCHEMA ${inSchema} TO ${role};`,
            `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${inSchema} TO ${role};`,
            `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${inSchema} TO ${role};`,
            // Tables made later, by migrations of this connection
            `ALTER DEFAULT PRIVILEGES IN SCHEMA ${inSchema} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role};`,
            `ALTER DEFAULT PRIVILEGES IN SCHEMA ${inSchema} GRANT USAGE, SELECT ON SEQUENCES TO ${role};`,
        ],
        undo: [
            `ALTER DEFAULT PRIVILEGES IN SCHEMA ${inSchema} REVOKE ALL ON SEQUENCES FROM ${role};`,
            `ALTER DEFAULT PRIVILEGES IN SCHEMA ${inSchema} REVOKE ALL ON TABLES FROM ${role};`,
            `REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${inSchema} FROM ${role};`,
            `REVOKE ALL ON ALL TABLES IN SCHEMA ${inSchema} FROM ${role};`,
            `REVOKE ALL ON SCHEMA ${inSchema} FROM ${role};`,
            `REVOKE ALL ON DATABASE ${quote(database)} FROM ${role};`,
            `DROP ROLE ${role};`,
        ],
    };
}

/** What creating the role does — `name` defaults to <database>_api */
export async function planApiRole(values: Values, name?: string): Promise<ApiRolePlan> {
    return withPostgres(ownerUrl(values), async (client, schema) => {
        const { rows: [me] } = await client.query(
            'SELECT current_user AS owner, current_database() AS database, rolsuper OR rolcreaterole AS allowed FROM pg_roles WHERE rolname = current_user');
        const chosen = name?.trim() || `${me.database}_api`.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^(?=[0-9])/, '_').slice(0, 63);
        if (!ROLE_NAME.test(chosen)) throw new RlsSpecError('Role names use a–z, digits and _ (63 at most)');
        const { rows } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [chosen]);
        const migrations = await client.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = '_prisma_migrations'", [schema]);
        return {
            name: chosen, owner: me.owner, allowed: me.allowed, exists: rows.length > 0, database: me.database, schema,
            statements: [
                ...roleStatements(chosen, me.database, schema, '…').create,
                ...(migrations.rows.length ? [`REVOKE ALL ON ${quote(schema)}."_prisma_migrations" FROM ${quote(chosen)};`] : []),
            ],
        };
    });
}

/** The connection string of another role — a pooler's suffix (postgres.projectref) is kept */
export function urlForRole(url: string, currentRole: string, role: string, password: string): string {
    const parsed = new URL(url);
    const user = decodeURIComponent(parsed.username);
    parsed.username = encodeURIComponent(user.startsWith(`${currentRole}.`) ? `${role}${user.slice(currentRole.length)}` : role);
    parsed.password = encodeURIComponent(password);
    return parsed.toString();
}

/**
 * Create the role and try it: signs in, and no policy is skipped for it. Undone when that fails.
 * Returns the settings to save — the connection so far becomes DATABASE_URL_ADMIN.
 */
export async function createApiRole(values: Values, name?: string): Promise<{ ok: boolean; message: string; settings?: { DATABASE_URL: string; DATABASE_URL_ADMIN: string } }> {
    const url = ownerUrl(values);
    const plan = await planApiRole(values, name);
    if (plan.exists) return { ok: false, message: `The role ${plan.name} exists already — choose another name` };
    if (!plan.allowed) return { ok: false, message: `${plan.owner} may not create roles — have the statements run by someone who may, and set DATABASE_URL to the new role` };
    const password = crypto.randomBytes(24).toString('base64url');
    const run = (statements: string[]) => withPostgres(url, async (client) => {
        await client.query('BEGIN');
        try {
            for (const sql of statements) await client.query(sql);
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw err;
        }
    });
    const statements = (secret: string) => [plan.statements[0].replace("'…'", () => literal(secret)), ...plan.statements.slice(1)];
    try {
        await run(statements(scramVerifier(password)));
    } catch (first: any) {
        // Some hosts take only the password itself (they check its strength)
        if (first?.code === '42501') return { ok: false, message: explain(first) };
        try {
            await run(statements(password));
        } catch (err) {
            return { ok: false, message: explain(err) };
        }
    }
    const settings = { DATABASE_URL: urlForRole(values.DATABASE_URL || url, await currentRole(values.DATABASE_URL || url), plan.name, password), DATABASE_URL_ADMIN: url };
    try {
        const role = await withPostgres(settings.DATABASE_URL, async (client) =>
            (await client.query('SELECT current_user AS name, rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user')).rows[0]);
        if (role.name !== plan.name || role.bypass) throw new Error(`the connection arrives as ${role.name}${role.bypass ? ', which skips policies' : ''}`);
    } catch (err) {
        const undone = await run(roleStatements(plan.name, plan.database, plan.schema, '').undo).then(() => 'it is removed again', (e) => `removing it failed: ${explain(e)}`);
        return { ok: false, message: `The new role cannot be used (${explain(err)}) — ${undone}` };
    }
    return { ok: true, message: `The API connects as ${plan.name} from now on`, settings };
}

const currentRole = (url: string): Promise<string> => withPostgres(url, async (client) => (await client.query('SELECT current_user AS name')).rows[0].name);

// ── What a user sees ────────────────────────────────────────────────────────

/** Counting stops here: enough to see whether a rule fits */
const COUNT_LIMIT = 10_000;

export interface RlsPreview {
    users: { id: string; label: string }[];
    /** Of the chosen user (the first one without a choice) */
    user?: { id: string; label: string };
    variables?: RLSVariables;
    tables?: { model: string; table: string; sees: number | null; of: number | null; error?: string }[];
    limit: number;
    error?: string;
}

/**
 * The rows of each table a user sees, asked as the API asks: over its connection, with the
 * variables src/config/rls.ts makes of the user — next to all rows, over the owner's.
 */
export async function previewRls(dmmf: DMMF, values: Values, models: ModelOverview[], context: (request: any) => RLSVariables | Promise<RLSVariables>, request: { id?: string; search?: string } = {}): Promise<RlsPreview> {
    const info = describeUserModel(dmmf, values);
    const user = models.find((m) => m.name === info?.model);
    const model = dmmf.datamodel.models.find((m) => m.name === info?.model);
    const key = model ? keyOf(model) : [];
    if (!info || !user || key.length !== 1) throw new RlsSpecError('The preview needs a table of users with one key column');
    const column = (field: string) => quote(user.fields.find((f) => f.name === field)!.column);
    const labels = info.identifierFields.filter((f) => user.fields.some((x) => x.name === f));
    const label = labels.length ? `concat_ws(' · ', ${labels.map(column).join(', ')})` : `${column(key[0])}::text`;

    const { users, row, totals } = await withPostgres(ownerUrl(values), async (client, schema) => {
        const from = `${quote(schema)}.${quote(user.table)}`;
        const search = request.search?.trim();
        const listed = await client.query(
            `SELECT ${column(key[0])}::text AS id, ${label} AS label FROM ${from}${search ? ` WHERE ${label} ILIKE $1 OR ${column(key[0])}::text = $2` : ''} ORDER BY ${column(key[0])} LIMIT 25`,
            search ? [`%${search.replace(/[\\%_]/g, '\\$&')}%`, search] : []);
        const id = request.id ?? listed.rows[0]?.id;
        const fields = user.fields.filter((f) => !user.sensitive.includes(f.name));
        const found = id === undefined ? null : (await client.query(
            `SELECT ${label} AS "$label", ${fields.map((f) => `${quote(f.column)} AS ${quote(f.name)}`).join(', ')} FROM ${from} WHERE ${column(key[0])}::text = $1`, [id])).rows[0];
        const counts: Record<string, number | null> = {};
        if (found) for (const m of models) counts[m.name] = await count(client, schema, m.table).catch(() => null);
        return { users: listed.rows as { id: string; label: string }[], row: found, totals: counts };
    }, 5000, 6000);
    if (!row) return { users, limit: COUNT_LIMIT, ...(request.id ? { error: 'There is no such user' } : {}) };

    // The user as a request has it: the row, its key as id
    const { $label: shown, ...fields } = row;
    const all = await context({ user: { ...fields, id: row[key[0]] }, headers: {}, query: {}, params: {}, body: {} });
    const variables = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null && v !== undefined)) as RLSVariables;
    const namespace = values.RLS_NAMESPACE || 'app';
    const tables = await withPostgres(values.DATABASE_URL!, async (client, schema) => {
        const out: NonNullable<RlsPreview['tables']> = [];
        for (const m of models) {
            try {
                await client.query('BEGIN READ ONLY');
                for (const [name, value] of Object.entries(variables)) await client.query('SELECT set_config($1, $2, true)', [`${namespace}.${name}`, String(value)]);
                out.push({ model: m.name, table: m.table, sees: await count(client, schema, m.table), of: totals[m.name] });
            } catch (err) {
                out.push({ model: m.name, table: m.table, sees: null, of: totals[m.name], error: explain(err) });
            } finally {
                await client.query('ROLLBACK').catch(() => undefined);
            }
        }
        return out;
    }, 5000, 6000);
    return { users, user: { id: String(row[key[0]]), label: shown }, variables, tables, limit: COUNT_LIMIT };
}

async function count(client: any, schema: string, table: string): Promise<number> {
    await client.query('SET statement_timeout = 5000');
    const { rows } = await client.query(`SELECT count(*)::int AS n FROM (SELECT 1 FROM ${quote(schema)}.${quote(table)} LIMIT ${COUNT_LIMIT}) x`);
    return rows[0].n;
}
