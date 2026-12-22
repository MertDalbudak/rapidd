import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

describe('create-project', () => {
    let dir: string;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidd-cli-')); });
    afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

    const create = (): string[] => {
        execFileSync(process.execPath, [CLI, 'create-project'], { cwd: dir, stdio: 'pipe' });
        return fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8').split('\n');
    };
    const ignored = (file: string): boolean => {
        try { execFileSync('git', ['check-ignore', '-q', '--no-index', file], { cwd: dir, stdio: 'pipe' }); return true; } catch { return false; }
    };

    it('keeps secrets, dependencies and generated output out of git, and the project\'s code in', () => {
        create();
        execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'pipe' });
        for (const file of ['.env', '.env.bak', '.env.production', 'node_modules/x/index.js', 'dist/main.js', 'logs/a.log', 'prisma/client/index.js']) {
            expect([file, ignored(file)]).toEqual([file, true]);
        }
        for (const file of ['.env.example', 'src/config/acl.ts', 'src/models/Posts.ts', 'routes/api/v1/posts.ts', 'prisma/schema.prisma', 'config/app.json']) {
            expect([file, ignored(file)]).toEqual([file, false]);
        }
    });

    it('keeps an existing .gitignore and adds only the missing lines', () => {
        fs.writeFileSync(path.join(dir, '.gitignore'), 'my-notes/\n.env');
        const lines = create();
        expect(lines.slice(0, 2)).toEqual(['my-notes/', '.env']);
        expect(lines.filter((line) => line === '.env')).toHaveLength(1);
        expect(lines).toContain('node_modules/');
    });

    it('.env.example stays in git when the existing file only had the exception', () => {
        fs.writeFileSync(path.join(dir, '.gitignore'), '!.env.example\n');
        create();
        execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'pipe' });
        expect([ignored('.env.example'), ignored('.env.local')]).toEqual([false, true]);
    });

    it('brings tests, AGENTS.md and the documentation along — a file that is there already is kept', () => {
        fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'mine');
        create();
        expect(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf-8')).toBe('mine');
        expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf-8')).toContain('@AGENTS.md');
        for (const file of ['test/api.test.ts', 'test/helper.ts', 'test/tsconfig.json', 'docs/rapidd/Query-API.md']) expect([file, fs.existsSync(path.join(dir, file))]).toEqual([file, true]);
        const { scripts } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
        expect(Object.keys(scripts)).toEqual(['start', 'dev', 'setup', 'create-user', 'build', 'typecheck', 'test', 'test:db']);
    });
});
