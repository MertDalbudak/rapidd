import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcrypt';
import { createAdapter } from '../core/adapter';
import { parseScalar } from '../orm/values';
import { readSchema, describeUserModel, userModelCandidates } from './project';
import type { UserModelInfo } from './project';
import { listItems, SECTIONS } from './catalog';
import { currentValues, plainValues } from './settings';
import type { Values } from './catalog';

/**
 * User accounts without the API: the wizard creates the first one, and only while the user table
 * is empty — on a running system, accounts are managed through the API, never through a setup
 * screen. `npm run create-user` (whoever runs it has the database password anyway) adds any.
 */

/**
 * A standalone Prisma client for the given settings (not the app's — that one doesn't exist yet).
 * With DATABASE_URL_ADMIN when set, as sign-in: row-level security on the user table would show
 * the API's own role an empty one.
 */
function openClient(values: Values, root: string): { client: any; close: () => Promise<void> } {
    const clientDir = path.join(root, 'prisma', 'client');
    // The wizard may have regenerated the client since it was first loaded
    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(clientDir)) delete require.cache[key];
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PrismaClient } = require(clientDir);
    const { adapter, pool } = createAdapter(values.DATABASE_URL_ADMIN || values.DATABASE_URL || '', values.DATABASE_PROVIDER || null);
    const client = new PrismaClient({ adapter });
    return {
        client,
        close: async () => {
            await client.$disconnect().catch(() => undefined);
            await (pool as { end?: () => Promise<void> } | null)?.end?.().catch(() => undefined);
        },
    };
}

export interface AdminStatus {
    available: boolean;
    reason?: string;
    /** Tables that look like users, when none is detected */
    candidates?: string[];
    model?: UserModelInfo;
    users?: number;
}

/** Can a first user be created — and which fields does it need? */
export async function adminStatus(values: Values, root: string = process.cwd()): Promise<AdminStatus> {
    if (listItems(values.AUTH_PROVIDERS).includes('none')) return { available: false, reason: 'Sign-in is off (AUTH_PROVIDERS=none) — the API needs no accounts' };
    const schema = await readSchema(root);
    if (!schema.dmmf) return { available: false, reason: schema.exists ? 'The Prisma schema cannot be read' : 'There is no Prisma schema yet' };
    const model = describeUserModel(schema.dmmf, values);
    if (!model) {
        const candidates = userModelCandidates(schema.dmmf);
        return { available: false, reason: `No user table detected (user, users, account, accounts — or set DB_USER_TABLE)${candidates.length ? ` — ${candidates.join(' or ')} looks like one` : ''}`, candidates };
    }
    if (!model.passwordField) return { available: false, reason: `${model.model} has no password column`, model };
    if (!values.DATABASE_URL) return { available: false, reason: 'Set the database connection first', model };

    let db;
    try {
        db = openClient(values, root);
    } catch (err) {
        return { available: false, reason: `The Prisma client is not ready (${(err as Error).message.split('\n')[0]}) — generate it first`, model };
    }
    try {
        const users = await db.client[model.model].count();
        return users === 0
            ? { available: true, model, users }
            : { available: false, reason: `${model.model} already has ${users} account(s)`, model, users };
    } catch (err) {
        return { available: false, reason: `Cannot read ${model.model}: ${(err as Error).message.split('\n').pop()}`, model };
    } finally {
        await db.close();
    }
}

export interface CreatedUser {
    ok: boolean;
    message: string;
    /** Per field: what is wrong with its value */
    errors?: Record<string, string>;
    user?: Record<string, unknown>;
}

/** Create the first user. `input` holds the field values and `password`. */
export async function createFirstUser(values: Values, input: Record<string, unknown>, root: string = process.cwd()): Promise<CreatedUser> {
    const status = await adminStatus(values, root);
    if (!status.available || !status.model) return { ok: false, message: status.reason || 'Not available' };
    return createUser(values, status.model, input, root, { first: true });
}

/** Create a user from field values and `password`; `first`: only into an empty user table */
async function createUser(values: Values, target: UserModelInfo, input: Record<string, unknown>, root: string, options: { first?: boolean } = {}): Promise<CreatedUser> {
    const { model, passwordField, fields } = target;

    const errors: Record<string, string> = {};
    const data: Record<string, unknown> = {};
    for (const field of fields) {
        const raw = input[field.name];
        if (raw === undefined || raw === null || raw === '') {
            if (field.required) errors[field.name] = 'Required';
            continue;
        }
        const parsed = parseScalar({ name: field.name, type: field.type, kind: field.kind } as any, raw);
        if (parsed === undefined || (field.enumValues && !field.enumValues.includes(String(parsed)))) {
            errors[field.name] = field.enumValues ? `One of: ${field.enumValues.join(', ')}` : `Not a valid ${field.type}`;
            continue;
        }
        data[field.name] = parsed;
    }
    const password = typeof input.password === 'string' ? input.password : '';
    if (password.length < 8) errors.password = 'At least 8 characters';
    if (Object.keys(errors).length > 0) return { ok: false, message: 'Check the highlighted fields', errors };

    const rounds = parseInt(values.AUTH_SALT_ROUNDS || '10', 10) || 10;
    data[passwordField!] = await bcrypt.hash(password, rounds);

    const db = openClient(values, root);
    try {
        // Re-check inside the same connection: never a second "first" user
        if (options.first && await db.client[model].count() > 0) return { ok: false, message: `${model} is no longer empty` };
        const created = await db.client[model].create({ data });
        const { [passwordField!]: _hash, ...user } = created;
        return { ok: true, message: options.first ? `Created the first ${model} account` : `Created an account in ${model}`, user };
    } catch (err: any) {
        return { ok: false, message: err?.code === 'P2002' ? 'That value is already taken' : (err?.message ?? String(err)).split('\n').pop() };
    } finally {
        await db.close();
    }
}

/**
 * `npm run create-user -- email=anna@example.com name=Anna` (main.ts create-user, in the image:
 * `docker run … create-user …`): an account without a browser. The password comes from standard
 * input (--password-stdin) or is generated and printed once — never from the command line, where
 * the shell history and the process list keep it. Returns the exit code.
 */
export async function createUserCommand(args: string[], root: string = process.cwd(), print: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Promise<number> {
    const values = plainValues(currentValues(SECTIONS));
    const status = await adminStatus(values, root);
    // Accounts there already are no obstacle here — anything else is
    if (!status.model || (!status.available && status.users === undefined)) {
        print(`Cannot create a user: ${status.reason}`);
        return 1;
    }
    const fields = status.model.fields.map((f) => `${f.name}${f.required ? '' : '?'}`);
    const usage = `Usage: npm run create-user -- ${status.model.fields.filter((f) => f.required).map((f) => `${f.name}=…`).join(' ')} [--password-stdin]\nFields of ${status.model.model}: ${fields.join(', ')} (? optional)`;
    const input: Record<string, unknown> = {};
    const unknown: string[] = [];
    for (const arg of args) {
        if (arg === '--password-stdin') continue;
        const at = arg.indexOf('=');
        const name = at > 0 ? arg.slice(0, at) : arg;
        if (at < 1 || !status.model.fields.some((f) => f.name === name)) unknown.push(name);
        else input[name] = arg.slice(at + 1);
    }
    if (unknown.length > 0 || args.length === 0) {
        if (unknown.includes('password') || unknown.includes(status.model.passwordField ?? '')) print('The password is generated, or read from standard input with --password-stdin');
        else if (unknown.length) print(`Not a field to set: ${unknown.join(', ')}`);
        print(usage);
        return 1;
    }
    const generated = args.includes('--password-stdin') ? null : crypto.randomBytes(12).toString('base64url');
    input.password = generated ?? fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
    const result = await createUser(values, status.model, input, root);
    if (!result.ok) {
        print(result.errors ? Object.entries(result.errors).map(([field, problem]) => `${field}: ${problem}`).join('\n') : result.message);
        if (result.errors) print(usage);
        return 1;
    }
    print(`${result.message}: ${JSON.stringify(result.user)}`);
    if (generated) print(`Password (shown only now): ${generated}`);
    return 0;
}
