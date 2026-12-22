import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

/** What a new project gets to read: every link and every file it names is there */
const root = path.join(__dirname, '..');
const template = path.join(root, 'template');
const docs = path.join(template, 'docs', 'rapidd');
const files = ['AGENTS.md', ...fs.readdirSync(docs).map((file) => `docs/rapidd/${file}`)];
const read = (file: string) => fs.readFileSync(path.join(template, file), 'utf-8');

/** GitHub's anchor of a heading */
const anchor = (heading: string) => heading.trim().toLowerCase().replace(/`/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchors = (file: string) => read(file).replace(/```.*?```/gs, '').split('\n').filter((line) => /^#{1,6} /.test(line)).map((line) => anchor(line.replace(/^#+ /, '')));

test.each(files)('links in %s lead somewhere', (file) => {
    const broken: string[] = [];
    for (const [, target] of read(file).replace(/```.*?```/gs, '').matchAll(/\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g)) {
        if (/^[a-z]+:/i.test(target)) continue;
        const [name, section] = target.split('#');
        const linked = name ? path.join(path.dirname(file), name) : file;
        if (!fs.existsSync(path.join(template, linked))) broken.push(target);
        else if (section && !anchors(linked).includes(section)) broken.push(target);
    }
    expect(broken).toEqual([]);
});

test('AGENTS.md names files, folders and commands that a project has', () => {
    const text = read('AGENTS.md');
    const paths = [...text.matchAll(/`((?:src|routes|prisma|config|locales|test|docs)\/[\w./-]*)`/g)].map(([, name]) => name);
    // Written by the build, by Prisma or by the setup page
    const generated = ['prisma/client/', 'prisma/migrations', 'src/models/schema-types.ts', 'src/config/acl.ts', 'config/rls.json'];
    const missing = [...new Set(paths)].filter((name) => !generated.includes(name) && ![root, template].some((at) => fs.existsSync(path.join(at, name)) || fs.existsSync(path.join(at, `${name}.ts`))));
    expect(missing).toEqual([]);
    const cli = fs.readFileSync(path.join(root, 'bin', 'cli.js'), 'utf-8');
    const commands = [...text.matchAll(/npm run ([\w:-]+)/g)].map(([, name]) => name);
    expect(commands.filter((name) => !new RegExp(`^\\s+'?${name}'?: '`, 'm').test(cli))).toEqual([]);
});

// wiki/ is a repository of its own: not there in CI
(fs.existsSync(path.join(root, 'wiki')) ? test : test.skip)('the documentation is the wiki\'s', () => {
    const { status, stderr } = spawnSync(process.execPath, [path.join(root, 'scripts', 'docs.mjs'), '--check'], { encoding: 'utf-8' });
    expect(stderr).toBe('');
    expect(status).toBe(0);
});
