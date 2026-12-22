import fs from 'fs';
import os from 'os';
import path from 'path';
import { readSchema } from '../../src/setup/project';
import { planRls, planRemoval, RlsPlanError } from '../../src/setup/rlsPlan';
import type { PlanInput, RlsDatabase, RlsPlan } from '../../src/setup/rlsPlan';
import { scramVerifier, urlForRole, rlsConfig } from '../../src/setup/rlsSetup';
import { validateRlsRules } from '../../src/core/rlsRules';
import type { DMMF } from '../../src/types';

const HEAD = 'datasource db {\n  provider = "postgresql"\n}\n';
const TEAMS = `${HEAD}
enum Standing {
  invited
  active @map("is_active")
}
model organizations {
  id       String        @id @db.Uuid
  members  memberships[]
  projects projects[]
}
model users {
  id       Int           @id
  email    String        @unique
  password String
  is_staff Boolean       @default(false)
  members  memberships[]
  tasks    tasks[]
  notes    notes[]
}
model memberships {
  org_id   String        @db.Uuid
  user_id  Int
  standing Standing
  left_at  DateTime?
  org      organizations @relation(fields: [org_id], references: [id])
  user     users         @relation(fields: [user_id], references: [id])
  @@id([org_id, user_id])
}
model projects {
  id     Int           @id
  org_id String        @db.Uuid
  org    organizations @relation(fields: [org_id], references: [id])
  tasks  tasks[]
}
model tasks {
  id          Int      @id
  project_id  Int
  assignee_id Int?
  project     projects @relation(fields: [project_id], references: [id])
  assignee    users?   @relation(fields: [assignee_id], references: [id])
}
model notes {
  id      Int   @id
  user_id Int
  user    users @relation(fields: [user_id], references: [id])
}
model countries {
  code String @id
}
`;
const COMPANY = `${HEAD}
model Company {
  id       String    @id
  users    User[]
  invoices Invoice[]
  @@map("companies")
}
model User {
  id        BigInt    @id
  email     String    @unique
  password  String
  companyId String    @map("company_id")
  roleId    Int
  company   Company   @relation(fields: [companyId], references: [id])
  role      Role      @relation(fields: [roleId], references: [id])
  comments  Comment[]
  @@map("app users")
}
model Role {
  id    Int    @id
  users User[]
}
model Invoice {
  id        Int       @id
  companyId String    @map("company_id")
  company   Company   @relation(fields: [companyId], references: [id])
  comments  Comment[]
}
model Comment {
  id        Int     @id
  invoiceId Int
  authorId  BigInt
  invoice   Invoice @relation(fields: [invoiceId], references: [id])
  author    User    @relation(fields: [authorId], references: [id])
}
`;
const BLOG = `${HEAD}
model user {
  id       Int    @id
  email    String @unique
  password String
  posts    post[]
  likes    like[]
}
model post {
  id        Int    @id
  author_id Int
  author    user   @relation(fields: [author_id], references: [id])
  likes     like[]
}
model like {
  post_id Int
  user_id Int
  post    post @relation(fields: [post_id], references: [id])
  user    user @relation(fields: [user_id], references: [id])
  @@id([post_id, user_id])
}
`;

const dirs: string[] = [];
async function dmmfOf(schema: string): Promise<DMMF> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidd-rls-plan-'));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, 'prisma'));
    fs.writeFileSync(path.join(dir, 'prisma', 'schema.prisma'), schema);
    return (await readSchema(dir)).dmmf!;
}
afterAll(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const SQL_TYPES: Record<string, string> = { Int: 'integer', BigInt: 'bigint', String: 'text', Boolean: 'boolean', DateTime: 'timestamp without time zone' };
/** The database as the schema describes it, without any policy */
function database(dmmf: DMMF): RlsDatabase {
    return {
        functions: {},
        tables: Object.fromEntries(dmmf.datamodel.models.map((m) => [(m as any).dbName || m.name, {
            enabled: false, forced: false, policies: [],
            columns: Object.fromEntries(m.fields.filter((f) => f.kind !== 'object').map((f) => [(f as any).dbName || f.name, { type: (f as any).nativeType?.[0] === 'Uuid' ? 'uuid' : SQL_TYPES[f.type] ?? 'text' }])),
        }])),
    };
}
const input = (dmmf: DMMF, userModel: string, more: Partial<PlanInput> = {}): PlanInput => ({ dmmf, userModel, db: database(dmmf), schema: 'public', namespace: 'app', variables: {}, ...more });
const rules = (plan: RlsPlan) => Object.fromEntries(plan.tables.map((t) => [t.model, `${t.rule}:${t.via ?? '-'}`]));
const policiesOf = (plan: RlsPlan, table: string) => plan.statements.filter((s) => s.startsWith('CREATE POLICY') && s.includes(`ON "public"."${table}"`));

/** The database after running the plan: its marks and switches */
function applied(db: RlsDatabase, plan: RlsPlan): RlsDatabase {
    const next: RlsDatabase = JSON.parse(JSON.stringify(db));
    for (const sql of plan.statements) {
        const table = / ON "public"\."([^"]+)"/.exec(sql)?.[1] ?? /ALTER TABLE "public"\."([^"]+)"/.exec(sql)?.[1];
        let m;
        if ((m = /^COMMENT ON POLICY (\w+) .* IS '(.+)';$/.exec(sql))) next.tables[table!].policies.push({ name: m[1], comment: m[2] });
        else if ((m = /^DROP POLICY "(\w+)"/.exec(sql))) next.tables[table!].policies = next.tables[table!].policies.filter((p) => p.name !== m![1]);
        else if ((m = /^COMMENT ON FUNCTION "public"\."(\w+)"\(\) IS '(.+)';$/.exec(sql))) next.functions[m[1]] = m[2];
        else if ((m = /^DROP FUNCTION "public"\."(\w+)"/.exec(sql))) delete next.functions[m[1]];
        else if (sql.includes('ENABLE ROW')) next.tables[table!].enabled = true;
        else if (sql.includes('DISABLE ROW')) next.tables[table!].enabled = false;
        else if (sql.includes('NO FORCE')) next.tables[table!].forced = false;
    }
    return next;
}

describe('whose rows: read from the schema', () => {
    it('an organization users join through a table of members', async () => {
        const plan = planRls(input(await dmmfOf(TEAMS), 'users'));
        expect(plan.choice).toMatchObject({ owner: 'organizations', through: 'memberships.org' });
        expect(plan.owners.map((o) => o.model)).toEqual(['organizations', 'users']);
        expect(plan.variables).toEqual({ current_user_id: 'user.id' });
        // notes belong to a user, countries to nobody
        expect(rules(plan)).toEqual({ organizations: 'own:', users: 'people:-', memberships: 'own:org', projects: 'own:org', tasks: 'own:project.org', notes: 'own:user', countries: 'open:-' });
        expect(plan.tables.find((t) => t.model === 'countries')!.notes).toEqual(['Leads to no owner: everyone shares its rows']);
    });

    it('a company in a column of the user table — not the role next to it; names as the database has them', async () => {
        const plan = planRls(input(await dmmfOf(COMPANY), 'User'));
        expect(plan.choice).toMatchObject({ owner: 'Company', through: 'User.company' });
        expect(plan.variables).toEqual({ current_company_id: 'user.companyId' });
        expect(rules(plan)).toMatchObject({ Company: 'own:', User: 'own:company', Invoice: 'own:company', Comment: 'own:invoice.company', Role: 'open:-' });
        expect(policiesOf(plan, 'app users')).toEqual([[
            'CREATE POLICY rapidd_own ON "public"."app users" FOR ALL',
            `    USING ("company_id" = (SELECT NULLIF(current_setting('app.current_company_id', true), '')::text))`,
            `    WITH CHECK ("company_id" = (SELECT NULLIF(current_setting('app.current_company_id', true), '')::text));`,
        ].join('\n')]);
    });

    it('without an organization: the user — a table of likes makes posts no organization', async () => {
        const plan = planRls(input(await dmmfOf(BLOG), 'user'));
        expect(plan.choice).toMatchObject({ owner: 'user', through: null });
        expect(rules(plan)).toEqual({ user: 'own:', post: 'own:author', like: 'own:user' });
        expect(policiesOf(plan, 'post')[0]).toContain(`USING ("author_id" = (SELECT NULLIF(current_setting('app.current_user_id', true), '')::integer))`);
    });

    it('a user table with a composite key is left to hand-written policies', async () => {
        const dmmf = await dmmfOf(`${HEAD}model users {\n  a Int\n  b Int\n  password String\n  @@id([a, b])\n}\n`);
        expect(() => planRls(input(dmmf, 'users'))).toThrow(RlsPlanError);
    });
});

describe('the policies', () => {
    it('deeper rows are found through arrays, asked once per query', async () => {
        const plan = planRls(input(await dmmfOf(TEAMS), 'users'));
        expect(policiesOf(plan, 'tasks')[0]).toContain('USING ("project_id" = ANY (ARRAY(SELECT "id" FROM "public"."projects" WHERE "org_id" = ANY ((SELECT "public"."rapidd_own_organizations"())::uuid[]))))');
        expect(plan.statements[0]).toContain('LANGUAGE sql STABLE SECURITY DEFINER SET search_path = \'\'');
    });

    it('only members in good standing count; staff sees everything', async () => {
        const dmmf = await dmmfOf(TEAMS);
        const start = planRls(input(dmmf, 'users'));
        expect(start.memberConditions).toEqual([
            { field: 'standing', options: [{ is: 'invited', label: 'is invited' }, { is: 'active', label: 'is active' }] },
            { field: 'left_at', options: [{ is: 'notNull', label: 'is set' }, { is: 'null', label: 'is empty' }] },
        ]);
        expect(start.everythingConditions).toEqual([{ field: 'is_staff', options: [{ is: 'true', label: 'is true' }] }]);
        const plan = planRls(input(dmmf, 'users', { choice: { ...start.choice, members: { field: 'standing', is: 'active' }, everything: { field: 'is_staff', is: 'true' } } }));
        // The enum's name in the database
        expect(plan.statements[0]).toContain(`AND m."standing"::text = 'is_active')`);
        expect(plan.variables).toEqual({ current_user_id: 'user.id', current_is_staff: 'user.is_staff' });
        expect(policiesOf(plan, 'projects')[0]).toContain(`OR (SELECT current_setting('app.current_is_staff', true)) = 'true')`);
        const left = planRls(input(dmmf, 'users', { choice: { ...start.choice, members: { field: 'left_at', is: 'null' } } }));
        expect(left.statements[0]).toContain('AND m."left_at" IS NULL)');
    });

    it('everyone reads: a policy for reading, one for writing; nobody writes shared rows', async () => {
        const dmmf = await dmmfOf(TEAMS);
        const { choice } = planRls(input(dmmf, 'users'));
        const plan = planRls(input(dmmf, 'users', { choice: { ...choice, tables: { ...choice.tables, projects: { rule: 'read', via: 'org' }, countries: { rule: 'shared', via: null } } } }));
        expect(policiesOf(plan, 'projects').map((p) => p.split('\n')[0])).toEqual([
            'CREATE POLICY rapidd_read ON "public"."projects" FOR SELECT', 'CREATE POLICY rapidd_own ON "public"."projects" FOR ALL']);
        expect(policiesOf(plan, 'countries')).toEqual(['CREATE POLICY rapidd_read ON "public"."countries" FOR SELECT\n    USING (true);']);
    });

    it('answers from the browser never reach the SQL: unknown ones become the proposal', async () => {
        const dmmf = await dmmfOf(TEAMS);
        const evil = `x"; DROP TABLE users; --`;
        const plan = planRls(input(dmmf, 'users', { choice: {
            owner: evil, through: evil, members: { field: 'standing', is: evil }, everything: { field: evil, is: 'true' },
            tables: { projects: { rule: evil as any, via: evil }, tasks: { rule: 'own', via: evil } },
        } }));
        expect(plan.statements).toEqual(planRls(input(dmmf, 'users')).statements);
        expect(JSON.stringify(plan)).not.toContain('DROP TABLE');
    });

    it('a variable the API sets already is used by its name; a taken name is not overwritten', async () => {
        const dmmf = await dmmfOf(COMPANY);
        expect(planRls(input(dmmf, 'User', { variables: { tenant: 'user.companyId' } })).variables).toEqual({ tenant: 'user.companyId' });
        expect(planRls(input(dmmf, 'User', { variables: { current_company_id: 'header.x-company' } })).variables).toEqual({ current_company_id_2: 'user.companyId' });
    });
});

describe('what applying changes', () => {
    it('nothing the second time; one table when one answer changes; everything back on removal', async () => {
        const dmmf = await dmmfOf(TEAMS);
        const first = input(dmmf, 'users');
        const plan = planRls(first);
        const db = applied(first.db, plan);
        const again = planRls({ ...first, db, choice: plan.choice });
        expect(again.statements).toEqual([]);
        expect(again.tables.map((t) => t.state)).toEqual(['applied', 'applied', 'applied', 'applied', 'applied', 'applied', 'none']);

        const edited = planRls({ ...first, db, choice: { ...plan.choice, tables: { ...plan.choice.tables, tasks: { rule: 'own', via: 'assignee' } } } });
        expect(edited.tables.filter((t) => t.state !== 'applied').map((t) => `${t.model}:${t.state}`)).toEqual(['tasks:change', 'countries:none']);
        expect(edited.statements.map((s) => s.split('\n')[0].split(' ').slice(0, 2).join(' '))).toEqual(['DROP POLICY', 'CREATE POLICY', 'COMMENT ON']);
        expect(edited.tables.find((t) => t.model === 'tasks')!.notes).toEqual(['Rows without assignee are hidden from everyone']);

        const removal = planRemoval({ ...first, db, choice: plan.choice });
        expect(removal.statements.at(-1)).toBe('DROP FUNCTION "public"."rapidd_own_organizations"();');
        expect(applied(db, removal)).toEqual(first.db);
    });

    it('policies written by hand stay, and are pointed out', async () => {
        const dmmf = await dmmfOf(TEAMS);
        const start = input(dmmf, 'users');
        start.db.tables.projects = { ...start.db.tables.projects, enabled: true, policies: [{ name: 'mine', comment: null }] };
        const plan = planRls(start);
        expect(plan.tables.find((t) => t.model === 'projects')!.notes).toEqual(['Also has mine: rows it allows stay visible']);
        expect(plan.statements.join()).not.toContain('"mine"');
        const removal = planRemoval({ ...start, db: applied(start.db, plan), choice: plan.choice });
        expect(removal.statements).not.toContain('ALTER TABLE "public"."projects" DISABLE ROW LEVEL SECURITY;');
    });

    it('a new table gets a proposal next to the saved answers; one missing in the database waits', async () => {
        const dmmf = await dmmfOf(TEAMS);
        const { choice } = planRls(input(dmmf, 'users'));
        const { tasks: _tasks, ...older } = choice.tables;
        const start = input(dmmf, 'users', { choice: { ...choice, tables: older } });
        delete start.db.tables.notes;
        const plan = planRls(start);
        expect(plan.choice.tables.tasks).toEqual({ rule: 'own', via: 'project.org' });
        expect(plan.tables.find((t) => t.model === 'notes')).toMatchObject({ exists: false, state: 'none', notes: ['No table in the database yet'] });
    });

    it('the user and member tables are not forced: sign-in reads them as their owner', async () => {
        const start = input(await dmmfOf(TEAMS), 'users');
        for (const t of ['users', 'memberships', 'projects']) start.db.tables[t].forced = true;
        expect(planRls(start).statements.filter((s) => s.includes('NO FORCE'))).toEqual([
            'ALTER TABLE "public"."users" NO FORCE ROW LEVEL SECURITY;', 'ALTER TABLE "public"."memberships" NO FORCE ROW LEVEL SECURITY;']);
    });
});

describe('the role and the file', () => {
    it('the connection string of the new role keeps host, options and a pooler\'s suffix', () => {
        expect(urlForRole('postgresql://postgres:p%40ss@db.example:6543/app?schema=crm&sslmode=require', 'postgres', 'app_api', 'new')).toBe('postgresql://app_api:new@db.example:6543/app?schema=crm&sslmode=require');
        expect(urlForRole('postgresql://postgres.abcd:x@pooler.example/app', 'postgres', 'app_api', 'new')).toBe('postgresql://app_api.abcd:new@pooler.example/app');
    });

    it('the password travels as a SCRAM verifier (RFC 7677 example)', () => {
        expect(scramVerifier('pencil', Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64')))
            .toBe('SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=');
    });

    it('config/rls.json holds the answers next to the variables; an unreadable one counts as empty', () => {
        expect(validateRlsRules({ variables: { current_user_id: 'user.id' }, rules: { owner: 'users' } })).toEqual([]);
        expect(rlsConfig('/nowhere', '{ broken')).toEqual({ variables: {} });
        expect(rlsConfig('/nowhere', '{"rules":{"owner":"x"}}')).toEqual({ variables: {}, rules: { owner: 'x' } });
    });
});
