import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';

/**
 * The compiler against a real Prisma client: with src/models/schema-types.ts in place, a wrong
 * model, field, relation or value is an error — and correct code, old and new style, is none.
 */
const root = path.join(__dirname, '..', '..');
const bin = (pkg: string, file: string) => path.join(path.dirname(require.resolve(`${pkg}/package.json`)), file);
let dir: string;
let errors: { file: string; line: number; message: string }[];

/** The code blocks of the AGENTS.md every project gets, in one file */
function agentsExamples(): string {
    const text = fs.readFileSync(path.join(root, 'template', 'AGENTS.md'), 'utf8');
    const blocks = [...text.matchAll(/```typescript\n(.*?)```/gs)].map(([, code]) => code);
    const block = (start: string) => {
        const found = blocks.filter((code) => code.startsWith(start));
        if (found.length !== 1) throw new Error(`AGENTS.md has ${found.length} code blocks starting with ${start}`);
        return found[0];
    };
    const inside = (code: string) => code.replaceAll('../../../src/', '../src/').replace(/^import .*$/gm, '').replace(/^export default .*$/gm, '');
    expect(blocks).toHaveLength(6);
    return `
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { AclConfig, ModelOptions, RapiddUser } from '../src/types';
import { modelMiddleware } from '../src/core/middleware';
import { fieldsExcept } from '../src/core/dmmf';
import { createSystemUser } from '../src/core/user';
import { Model } from '../src/orm/Model';
class Tasks extends Model<'tasks'> { constructor(options?: ModelOptions) { super('tasks', options); } }
export const acl: AclConfig = { model: {
${block('// src/config/acl.ts')} } };
${block('// src/middleware/model.ts')}
export function route(fastify: FastifyInstance) {
${block('// routes/api/v1/tasks.ts')}
${block('// also in routes/api/v1/tasks.ts')} }
${inside(block('// routes/api/v1/stats.ts'))}
export async function models(user: RapiddUser) {
    const tasks = new Tasks({ user });
${block('const { data }')}
    return [data, mine, task, stats];
}
`;
}

beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rapidd-types-')));
    fs.mkdirSync(path.join(dir, 'prisma'));
    fs.mkdirSync(path.join(dir, 'code'));
    for (const link of ['src', 'node_modules']) fs.symlinkSync(path.join(root, link), path.join(dir, link));
    const fixture = (name: string, to: string) => fs.copyFileSync(path.join(__dirname, 'fixtures', name), path.join(dir, to));
    fixture('schema.prisma', 'prisma/schema.prisma');
    for (const file of ['schema-types.ts', 'mistakes.ts', 'correct.ts']) fixture(file, `code/${file}`);
    fs.writeFileSync(path.join(dir, 'code', 'agents.ts'), agentsExamples());
    const { compilerOptions } = JSON.parse(fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { ...compilerOptions, rootDir: '/', noEmit: true, typeRoots: [path.join(root, 'node_modules', '@types')] },
        include: ['code/*.ts', 'src/app.ts', 'src/server.ts', 'src/index.ts'],
    }));
    execFileSync(process.execPath, [bin('prisma', 'build/index.js'), 'generate', '--schema', path.join(dir, 'prisma', 'schema.prisma')],
        { cwd: dir, stdio: 'pipe', env: { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: '1' } });
    const { stdout } = spawnSync(process.execPath, [bin('typescript', 'lib/tsc.js'), '-p', dir, '--pretty', 'false'], { cwd: dir, encoding: 'utf8' });
    errors = [...stdout.matchAll(/^(.+?)\((\d+),\d+\): error (.+)$/gm)].map(([, file, line, message]) => ({ file: path.basename(file), line: Number(line), message }));
}, 120_000);

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test('correct code and the framework itself compile', () => {
    expect(errors.filter((e) => e.file !== 'mistakes.ts')).toEqual([]);
});

test('every mistake is a compile error', () => {
    const lines = fs.readFileSync(path.join(dir, 'code', 'mistakes.ts'), 'utf8').split('\n');
    const wrong = lines.flatMap((text, i) => {
        const what = /\/\/ wrong: (.+)$/.exec(text)?.[1];
        return what ? [`${i + 1} ${what}`] : [];
    });
    const found = new Set(errors.filter((e) => e.file === 'mistakes.ts').map((e) => e.line));
    expect(wrong.length).toBeGreaterThan(20);
    expect(wrong.filter((w) => !found.has(parseInt(w, 10)))).toEqual([]);
    expect([...found].filter((line) => !wrong.some((w) => parseInt(w, 10) === line))).toEqual([]);
});

test('a wrong relation in include names the ones there are', () => {
    const lines = fs.readFileSync(path.join(dir, 'code', 'mistakes.ts'), 'utf8').split('\n');
    const line = lines.findIndex((text) => text.includes("include: 'projct'")) + 1;
    expect(errors.find((e) => e.file === 'mistakes.ts' && e.line === line)?.message).toMatch(/"projct"' is not assignable.*"project".*Did you mean/s);
});
