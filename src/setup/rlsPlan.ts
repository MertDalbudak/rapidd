import crypto from 'crypto';
import { keyOf } from '../core/dmmf';
import type { DMMF, DMMFField, DMMFModel } from '../types';

/**
 * Row-level security from a few answers: whose rows are they (an organization's or a user's),
 * and per table what everyone else may do. The rest is in the schema — how a user belongs to the
 * organization, and by which relations each row leads to its owner. The answers are kept in
 * config/rls.json (`rules`), so the same policies can be made in every environment; the SQL is
 * always generated here from the schema's names, never taken from the browser.
 */

export type RlsRule =
    /** Only the owner's rows, for reading and writing */
    | 'own'
    /** Everyone reads, the owner writes */
    | 'read'
    /** The user table when users belong to several organizations: read the people one shares an organization with, write oneself */
    | 'people'
    /** Everyone reads, nobody writes */
    | 'shared'
    /** No policy: src/config/acl.ts alone decides */
    | 'open';

export interface FieldCondition {
    field: string;
    /** true | false (flags), null | notNull (dates), or an enum value */
    is: string;
}

export interface TableRule {
    rule: RlsRule;
    /** The relations from a row to its owner: 'project.org' — '' when the row is the owner */
    via: string | null;
}

/** The answers — `rules` in config/rls.json */
export interface RlsChoice {
    /** The model rows belong to: an organization, a tenant — or the user table */
    owner: string;
    /** How a user belongs to it: 'users.org' (a column of the user table) or 'memberships.org' (a table of members) */
    through: string | null;
    /** Only these rows of the member table count, e.g. accepted ones */
    members: FieldCondition | null;
    /** Users this is true for see every row, e.g. the platform's own staff */
    everything: FieldCondition | null;
    tables: Record<string, TableRule>;
}

export interface ColumnInfo {
    /** As written in SQL, without a length: a cast to varchar(5) would cut the value */
    type: string;
}

/** What the database has now */
export interface RlsDatabase {
    tables: Record<string, {
        enabled: boolean;
        forced: boolean;
        columns: Record<string, ColumnInfo>;
        policies: { name: string; comment: string | null }[];
    }>;
    /** Functions this module made: name → comment */
    functions: Record<string, string | null>;
}

export interface FieldOption {
    field: string;
    options: { is: string; label: string }[];
}

export interface OwnerOption {
    model: string;
    kind: 'user' | 'tenant';
    through: { id: string; label: string }[];
}

export interface PathOption {
    id: string;
    label: string;
    /** The rows belong to the organization, or to one user */
    target: 'tenant' | 'user';
}

export interface TablePlan {
    model: string;
    table: string;
    exists: boolean;
    rule: RlsRule;
    via: string | null;
    rules: RlsRule[];
    paths: PathOption[];
    /** applied: the database has exactly this — add / change / remove: applying does it — none: no rule, none there */
    state: 'applied' | 'add' | 'change' | 'remove' | 'none';
    notes: string[];
}

export interface RlsPlan {
    owners: OwnerOption[];
    choice: RlsChoice;
    /** Conditions a member row can have */
    memberConditions: FieldOption[];
    /** Conditions for users who see everything */
    everythingConditions: FieldOption[];
    /** The session variables the policies read: name → where the API takes it from */
    variables: Record<string, string>;
    tables: TablePlan[];
    statements: string[];
    /** Of the statements: applying refuses another plan than the one that was shown */
    hash: string;
}

export class RlsPlanError extends Error {}

const POLICY_OWN = 'rapidd_own';
const POLICY_READ = 'rapidd_read';
const FUNCTION_PREFIX = 'rapidd_own_';
const MARK = 'rapidd:';
const MAX_HOPS = 4;
const MAX_PATHS = 6;

const quote = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;
const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
const hashOf = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
const snake = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9_]/g, '_').toLowerCase();

const tableOf = (model: DMMFModel) => (model as { dbName?: string | null }).dbName || model.name;
const columnOf = (field: DMMFField) => (field as { dbName?: string | null }).dbName || field.name;

// ── The schema: who owns what ───────────────────────────────────────────────

interface Hop {
    relation: string;
    /** The foreign key and what it references */
    column: string;
    model: string;
    referenced: string;
    required: boolean;
}

interface OwnerPath {
    hops: Hop[];
    target: 'tenant' | 'user';
}

/** The relations of a model that hold its foreign key — one column each */
function toOne(model: DMMFModel): Hop[] {
    return model.fields.flatMap((f) => {
        if (f.kind !== 'object' || f.isList || f.relationFromFields?.length !== 1 || f.relationToFields?.length !== 1) return [];
        const column = model.fields.find((x) => x.name === f.relationFromFields![0]);
        return column ? [{ relation: f.name, column: column.name, model: f.type, referenced: f.relationToFields[0], required: column.isRequired }] : [];
    });
}

/** Column sets no two rows share */
function uniques(model: DMMFModel): string[][] {
    return [
        ...(model.primaryKey?.fields?.length ? [[...model.primaryKey.fields]] : []),
        ...model.fields.filter((f) => f.isId || f.isUnique).map((f) => [f.name]),
        ...((model as { uniqueFields?: string[][] }).uniqueFields ?? []).map((fields) => [...fields]),
    ];
}

const TENANT_NAME = /^(tenant|mandant|organi[sz]ation|org|compan(y|ie)|compan|firm|firma|team|workspace|account|client|customer|school|clinic|club|shop|store|business|agenc(y|ie)|group|household|famil(y|ie))(e?s)?$/i;
const LOOKUP_NAME = /(role|permission|status|type|categor|countr|language|locale|currenc|plan|level|tag)/i;
const MEMBER_NAME = /(member|employee|staff|participant|collaborator|seat)/i;

/** Everything about the schema the plan needs */
class Schema {
    readonly models: Map<string, DMMFModel>;
    /** Enum → its values: the name in the schema and in the database (@map) */
    readonly enums: Map<string, { name: string; dbName: string }[]>;

    constructor(dmmf: DMMF, readonly user: string) {
        this.models = new Map(dmmf.datamodel.models.map((m) => [m.name, m]));
        const enums = (dmmf.datamodel as { enums?: readonly { name: string; values: readonly { name: string; dbName?: string | null }[] }[] }).enums ?? [];
        this.enums = new Map(enums.map((e) => [e.name, e.values.map((v) => ({ name: v.name, dbName: v.dbName || v.name }))]));
    }

    model(name: string): DMMFModel {
        return this.models.get(name)!;
    }

    field(model: string, name: string): DMMFField | undefined {
        return this.model(model).fields.find((f) => f.name === name);
    }

    /** The one column that identifies a row — null for composite keys, which policies here do not cover */
    key(model: string): string | null {
        const key = keyOf(this.model(model));
        return key.length === 1 && this.field(model, key[0]) ? key[0] : null;
    }

    /** What rows can belong to: the user, and every model users are linked to — the likely one first */
    owners(): OwnerOption[] {
        const found = new Map<string, OwnerOption>();
        const add = (model: string, id: string, label: string) => {
            if (model === this.user || !this.models.has(model) || !this.key(model)) return;
            if (!found.has(model)) found.set(model, { model, kind: 'tenant', through: [] });
            found.get(model)!.through.push({ id, label });
        };
        for (const hop of toOne(this.model(this.user))) {
            if (hop.referenced === this.key(hop.model)) add(hop.model, `${this.user}.${hop.relation}`, `${this.user}.${hop.column}`);
        }
        for (const model of this.models.values()) {
            if (model.name === this.user) continue;
            const hops = toOne(model);
            for (const toUser of hops.filter((h) => h.model === this.user && h.referenced === this.key(this.user))) {
                for (const toOwner of hops.filter((h) => h.model !== this.user && h.referenced === this.key(h.model))) {
                    const pair = [toUser.column, toOwner.column];
                    const member = MEMBER_NAME.test(model.name)
                        || uniques(model).some((set) => set.includes(toUser.column) && set.every((c) => pair.includes(c)));
                    if (member) add(toOwner.model, `${model.name}.${toOwner.relation}`, `${model.name} (${toOwner.column}, ${toUser.column})`);
                }
            }
        }
        const reach = (owner: string) => [...this.models.keys()].filter((name) => name !== this.user && name !== owner
            && this.paths(name, owner).some((p) => p.target === 'tenant' && p.hops.every((h) => h.required && h.model !== this.user))).length;
        const score = (o: OwnerOption) => reach(o.model) + (TENANT_NAME.test(o.model) ? 1000 : 0) - (LOOKUP_NAME.test(o.model) ? 500 : 0);
        const tenants = [...found.values()].map((o) => ({ o, score: score(o) })).sort((a, b) => b.score - a.score);
        const user: OwnerOption = { model: this.user, kind: 'user', through: [] };
        // An organization by its name — or a model without an owner of its own that others lead to
        const likely = tenants[0] && (tenants[0].score >= 1000
            || (tenants[0].score >= 2 && !toOne(this.model(tenants[0].o.model)).some((h) => h.model === this.user)));
        return likely ? [...tenants.map((t) => t.o), user] : [user, ...tenants.map((t) => t.o)];
    }

    /** The ways from a row to its owner and to a user — the best first: required, not through the user, short */
    paths(from: string, owner: string): OwnerPath[] {
        const found: OwnerPath[] = [];
        const walk = (name: string, hops: Hop[], seen: string[]) => {
            if (hops.length > 0 && name === owner) {
                found.push({ hops, target: owner === this.user ? 'user' : 'tenant' });
                return;
            }
            if (hops.length > 0 && name === this.user) found.push({ hops, target: 'user' });
            if (hops.length === MAX_HOPS) return;
            for (const hop of toOne(this.model(name))) {
                if (!seen.includes(hop.model) && this.models.has(hop.model)) walk(hop.model, [...hops, hop], [...seen, hop.model]);
            }
        };
        if (from === owner) return [{ hops: [], target: owner === this.user ? 'user' : 'tenant' }];
        walk(from, [], [from]);
        if (from === this.user) found.push({ hops: [], target: 'user' });
        const rank = (p: OwnerPath) => (p.target === 'user' && owner !== this.user ? 1000 : 0)
            + (p.hops.some((h) => !h.required) ? 100 : 0)
            + (p.hops.slice(0, -1).some((h) => h.model === this.user) ? 10 : 0)
            + p.hops.length;
        return found.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map(({ p }) => p).slice(0, MAX_PATHS);
    }

    /** Columns a condition can be about: flags, enums, and dates that are empty or not */
    conditions(model: string): FieldOption[] {
        return this.model(model).fields.flatMap((f): FieldOption[] => {
            if (f.isList || f.kind === 'object') return [];
            if (f.type === 'Boolean') return [{ field: f.name, options: [{ is: 'true', label: 'is true' }, { is: 'false', label: 'is false' }] }];
            if (f.kind === 'enum') return [{ field: f.name, options: (this.enums.get(f.type) ?? []).map((v) => ({ is: v.name, label: `is ${v.name}` })) }];
            if (f.type === 'DateTime' && !f.isRequired) return [{ field: f.name, options: [{ is: 'notNull', label: 'is set' }, { is: 'null', label: 'is empty' }] }];
            return [];
        });
    }
}

const pathId = (path: OwnerPath) => path.hops.map((h) => h.relation).join('.');
const allowed = (condition: FieldCondition | null | undefined, options: FieldOption[]): FieldCondition | null =>
    (condition && options.some((o) => o.field === condition.field && o.options.some((x) => x.is === condition.is)) ? { field: condition.field, is: condition.is } : null);

// ── The plan ────────────────────────────────────────────────────────────────

export interface PlanInput {
    dmmf: DMMF;
    userModel: string;
    /** The answers so far; what is missing or no longer in the schema gets the proposal */
    choice?: Partial<RlsChoice> | null;
    db: RlsDatabase;
    schema: string;
    /** RLS_NAMESPACE */
    namespace: string;
    /** The variables the API sets already: name → source */
    variables: Record<string, string>;
}

export function planRls(input: PlanInput): RlsPlan {
    const { dmmf, userModel, db, namespace } = input;
    const schema = new Schema(dmmf, userModel);
    if (!schema.models.has(userModel)) throw new RlsPlanError(`${userModel} is not in the schema`);
    const userKey = schema.key(userModel);
    if (!userKey) throw new RlsPlanError(`${userModel} has a key of several columns — write its policies by hand, under Tables & policies`);

    // ── Whose rows, and how a user belongs to them
    const owners = schema.owners();
    const owner = owners.find((o) => o.model === input.choice?.owner) ?? owners[0];
    const through = owner.kind === 'user' ? null : (owner.through.find((t) => t.id === input.choice?.through) ?? owner.through[0]).id;
    const [throughModel, throughRelation] = through?.split('.') ?? [null, null];
    const members = throughModel && throughModel !== userModel ? throughModel : null;
    const memberConditions = members ? schema.conditions(members) : [];
    const everythingConditions = schema.conditions(userModel)
        .map((c) => ({ ...c, options: c.options.filter((o) => !['false', 'null', 'notNull'].includes(o.is)) }))
        .filter((c) => c.options.length > 0);
    const choice: RlsChoice = {
        owner: owner.model, through,
        members: allowed(input.choice?.members, memberConditions),
        everything: allowed(input.choice?.everything, everythingConditions),
        tables: {},
    };

    // ── The variables, by the names the API uses already
    const variables: Record<string, string> = {};
    const variable = (source: string, proposed: string): string => {
        const known = Object.entries({ ...input.variables, ...variables }).find(([, s]) => s === source)?.[0];
        let name = known ?? proposed;
        for (let n = 2; !known && input.variables[name] !== undefined; n++) name = `${proposed}_${n}`;
        variables[name] = source;
        return `current_setting(${literal(`${namespace}.${name}`)}, true)`;
    };
    const table = (model: string) => `${quote(input.schema)}.${quote(tableOf(schema.model(model)))}`;
    const column = (model: string, field: string) => quote(columnOf(schema.field(model, field)!));
    const typeOf = (model: string, field: string): string => {
        const type = db.tables[tableOf(schema.model(model))]?.columns[columnOf(schema.field(model, field)!)]?.type;
        if (!type) throw new RlsPlanError(`The database has no ${tableOf(schema.model(model))}.${columnOf(schema.field(model, field)!)} yet — create the tables first`);
        return type;
    };
    const userValue = () => `NULLIF(${variable('user.id', 'current_user_id')}, '')::${typeOf(userModel, userKey)}`;

    // ── The organizations of the signed-in user
    const functions: { name: string; sql: string }[] = [];
    let tenant = (): string => { throw new RlsPlanError('No organization'); };
    if (owner.kind === 'tenant') {
        const ownerKey = schema.key(owner.model)!;
        if (members) {
            const hop = toOne(schema.model(members)).find((h) => h.relation === throughRelation)!;
            const toUser = toOne(schema.model(members)).find((h) => h.model === userModel && h.referenced === userKey)!;
            const c = choice.members;
            const field = c && schema.field(members, c.field)!;
            const test = !c || !field ? '' : ` AND m.${column(members, c.field)}${c.is === 'null' ? ' IS NULL' : c.is === 'notNull' ? ' IS NOT NULL'
                : field.type === 'Boolean' ? ` = ${c.is}` : `::text = ${literal(schema.enums.get(field.type)?.find((v) => v.name === c.is)?.dbName ?? c.is)}`}`;
            const name = `${FUNCTION_PREFIX}${snake(tableOf(schema.model(owner.model)))}`.slice(0, 63);
            const call = `${quote(input.schema)}.${quote(name)}()`;
            tenant = () => {
                const type = typeOf(owner.model, ownerKey);
                if (functions.length === 0) {
                    // As its owner, past the policy of the member table — which asks this function itself
                    functions.push({ name, sql: [
                        `CREATE OR REPLACE FUNCTION ${call} RETURNS ${type}[]`,
                        "    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''",
                        `    AS $rapidd$ SELECT ARRAY(SELECT m.${column(members, hop.column)} FROM ${table(members)} m WHERE m.${column(members, toUser.column)} = ${userValue()}${test}) $rapidd$;`,
                    ].join('\n') });
                }
                return `= ANY ((SELECT ${call})::${type}[])`;
            };
        } else {
            const hop = toOne(schema.model(userModel)).find((h) => h.relation === throughRelation)!;
            const base = snake(hop.column);
            tenant = () => `= (SELECT NULLIF(${variable(`user.${hop.column}`, `current_${base.endsWith('_id') || base === 'id' ? base : `${base}_id`}`)}, '')::${typeOf(owner.model, ownerKey)})`;
        }
    }
    const me = () => `= (SELECT ${userValue()})`;
    const everything = (): string | null => {
        const c = choice.everything;
        if (!c) return null;
        return `(SELECT ${variable(`user.${c.field}`, `current_${snake(c.field)}`)}) = ${literal(c.is)}`;
    };

    /** The rows of `model` that lead to the signed-in user or their organization */
    const owned = (model: string, path: OwnerPath, at = 0): string => {
        const target = path.target === 'user' ? me : tenant;
        const hop = path.hops[at];
        if (!hop) return `${column(model, schema.key(model)!)} ${target()}`;
        const own = column(model, hop.column);
        if (at === path.hops.length - 1 && hop.referenced === schema.key(hop.model)) return `${own} ${target()}`;
        // An array, not IN (SELECT …): asked once per query, and the index on the foreign key serves it
        return `${own} = ANY (ARRAY(SELECT ${column(hop.model, hop.referenced)} FROM ${table(hop.model)} WHERE ${owned(hop.model, path, at + 1)}))`;
    };
    const people = (): string => {
        const hop = toOne(schema.model(members!)).find((h) => h.relation === throughRelation)!;
        const toUser = toOne(schema.model(members!)).find((h) => h.model === userModel && h.referenced === userKey)!;
        return `${column(userModel, userKey)} ${me()} OR ${column(userModel, userKey)} = ANY (ARRAY(SELECT ${column(members!, toUser.column)} FROM ${table(members!)} WHERE ${column(members!, hop.column)} ${tenant()}))`;
    };

    // ── Table by table
    const known = input.choice?.tables ?? {};
    const creations: string[] = [];
    const tables: TablePlan[] = [...schema.models.values()].map((model) => {
        const name = tableOf(model);
        const now = db.tables[name];
        const paths = schema.paths(model.name, owner.model).filter((p) => p.hops.length > 0 || schema.key(model.name));
        const isPeople = model.name === userModel && !!members;
        const rules: RlsRule[] = [...(isPeople ? ['people' as const] : []), ...(paths.length ? ['own' as const, 'read' as const] : []), 'shared', 'open'];
        const wanted = known[model.name];
        const rule: RlsRule = wanted && rules.includes(wanted.rule) ? wanted.rule : isPeople ? 'people' : paths.length ? 'own' : 'open';
        const path = rule === 'own' || rule === 'read' ? paths.find((p) => pathId(p) === wanted?.via) ?? paths[0] : null;
        const via = path ? pathId(path) : null;
        choice.tables[model.name] = { rule, via };

        const label = (p: OwnerPath): string => {
            if (p.hops.length === 0) return p.target === 'user' ? 'the user' : `the ${owner.model} row itself`;
            return p.hops.map((h) => h.relation).join(' → ');
        };
        const plan: TablePlan = {
            model: model.name, table: name, exists: !!now, rule, via, rules,
            paths: paths.map((p) => ({ id: pathId(p), label: label(p), target: p.target })), state: 'none', notes: [],
        };
        if (!now) {
            plan.notes.push('No table in the database yet');
            return plan;
        }

        // The policies this rule means
        const all = everything();
        const policy = (policyName: string, command: 'ALL' | 'SELECT', expression: string) => {
            const lines = [`CREATE POLICY ${policyName} ON ${table(model.name)} FOR ${command}`, `    USING (${expression})`];
            if (command === 'ALL') lines.push(`    WITH CHECK (${expression})`);
            return { name: policyName, sql: `${lines.join('\n')};` };
        };
        const orAll = (expression: string) => (all ? `(${expression}) OR ${all}` : expression);
        const policies: { name: string; sql: string }[] = [];
        if (rule === 'own') policies.push(policy(POLICY_OWN, 'ALL', orAll(owned(model.name, path!))));
        if (rule === 'read') policies.push(policy(POLICY_READ, 'SELECT', 'true'), policy(POLICY_OWN, 'ALL', orAll(owned(model.name, path!))));
        if (rule === 'people') policies.push(policy(POLICY_READ, 'SELECT', orAll(people())), policy(POLICY_OWN, 'ALL', orAll(`${column(userModel, userKey)} ${me()}`)));
        if (rule === 'shared') policies.push(policy(POLICY_READ, 'SELECT', 'true'), ...(all ? [policy(POLICY_OWN, 'ALL', all)] : []));

        const ours = now.policies.filter((p) => p.name === POLICY_OWN || p.name === POLICY_READ);
        const others = now.policies.filter((p) => !ours.includes(p));
        const mark = (sql: string) => `${MARK}${hashOf(sql)}`;
        // The owner's connection signs users in and answers the member question: past the policies
        const unforce = now.forced && policies.length > 0 && (model.name === userModel || model.name === members);
        const same = ours.length === policies.length && policies.every((p) => ours.some((o) => o.name === p.name && o.comment === mark(p.sql)));
        if (policies.length === 0) {
            plan.state = ours.length ? 'remove' : 'none';
            if (ours.length) {
                creations.push(...ours.map((p) => `DROP POLICY ${quote(p.name)} ON ${table(model.name)};`));
                if (now.enabled && others.length === 0) creations.push(`ALTER TABLE ${table(model.name)} DISABLE ROW LEVEL SECURITY;`);
            }
        } else if (same && now.enabled && !unforce) {
            plan.state = 'applied';
        } else {
            plan.state = ours.length ? 'change' : 'add';
            if (!same) {
                creations.push(...ours.map((p) => `DROP POLICY ${quote(p.name)} ON ${table(model.name)};`));
                for (const p of policies) creations.push(p.sql, `COMMENT ON POLICY ${p.name} ON ${table(model.name)} IS ${literal(mark(p.sql))};`);
            }
            if (!now.enabled) creations.push(`ALTER TABLE ${table(model.name)} ENABLE ROW LEVEL SECURITY;`);
            if (unforce) creations.push(`ALTER TABLE ${table(model.name)} NO FORCE ROW LEVEL SECURITY;`);
        }

        // What the reader should know about it
        const optional = path?.hops.find((h) => !h.required);
        if (optional) plan.notes.push(rule === 'read' ? `Nobody can change rows without ${optional.relation}` : `Rows without ${optional.relation} are hidden from everyone`);
        if (others.length && policies.length) plan.notes.push(`Also has ${others.map((p) => p.name).join(', ')}: rows it allows stay visible`);
        if (rule === 'open' && paths.length === 0) plan.notes.push('Leads to no owner: everyone shares its rows');
        if (rule === 'open' && now.enabled && others.length === 0 && ours.length === 0) plan.notes.push('Row-level security is on without a policy: nobody sees a row');
        return plan;
    });

    // ── The statements in order: the function first, the ones no longer needed last
    const statements: string[] = [];
    for (const fn of functions) {
        const comment = `${MARK}${hashOf(fn.sql)}`;
        if (db.functions[fn.name] !== comment) statements.push(fn.sql, `COMMENT ON FUNCTION ${quote(input.schema)}.${quote(fn.name)}() IS ${literal(comment)};`);
    }
    statements.push(...creations);
    for (const [name, comment] of Object.entries(db.functions)) {
        if (comment?.startsWith(MARK) && !functions.some((f) => f.name === name)) statements.push(`DROP FUNCTION ${quote(input.schema)}.${quote(name)}();`);
    }
    return { owners, choice, memberConditions, everythingConditions, variables, tables, statements, hash: hashOf(statements.join('\n')) };
}

/** Every rule removed again: the policies and the function this module made */
export function planRemoval(input: PlanInput): RlsPlan {
    const plan = planRls(input);
    return planRls({ ...input, choice: { ...plan.choice, tables: Object.fromEntries(Object.keys(plan.choice.tables).map((m) => [m, { rule: 'open' as const, via: null }])) } });
}

/** What the plan needs from the database — asked with a connection that sees every table */
export async function readRlsDatabase(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, schema: string): Promise<RlsDatabase> {
    const db: RlsDatabase = { tables: {}, functions: {} };
    // Types with their schema unless built in, as a statement with any search_path needs them
    await client.query("SET search_path = ''");
    const { rows: columns } = await client.query(
        `SELECT c.relname AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced, a.attname AS column,
                CASE WHEN t.typname = 'bpchar' THEN 'bpchar' ELSE format_type(a.atttypid, NULL) END AS type
           FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
           JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
          WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')`, [schema]);
    for (const row of columns) {
        const table = (db.tables[row.table] ??= { enabled: row.enabled, forced: row.forced, columns: {}, policies: [] });
        table.columns[row.column] = { type: row.type };
    }
    const { rows: policies } = await client.query(
        `SELECT c.relname AS table, p.polname AS name, obj_description(p.oid, 'pg_policy') AS comment
           FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid = p.polrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 ORDER BY p.polname`, [schema]);
    for (const row of policies) db.tables[row.table]?.policies.push({ name: row.name, comment: row.comment });
    const { rows: functions } = await client.query(
        `SELECT p.proname AS name, obj_description(p.oid, 'pg_proc') AS comment
           FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = $1 AND starts_with(p.proname, $2) AND p.pronargs = 0`, [schema, FUNCTION_PREFIX]);
    for (const row of functions) db.functions[row.name] = row.comment;
    return db;
}
