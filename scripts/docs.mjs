#!/usr/bin/env node
/**
 * `npm run docs`: the documentation a new project gets (template/docs/rapidd/), from the wiki pages
 * in wiki/. That folder is a checkout of its own, not part of this repository: edit the pages there,
 * then run this. `--check` only says whether both are in step.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const from = path.join(root, 'wiki');
const to = path.join(root, 'template', 'docs', 'rapidd');

/** Pages whose name in the published wiki, which links use, is not their file's */
const PUBLISHED = {
    'Home': 'README',
    'Access-Control-(ACL)': 'Access-Control',
    'Deployment-&-Production': 'Deployment',
    'Internationalization-(i18n)': 'Internationalization',
    'Row\u2010Level-Security-(RLS)': 'Row-Level-Security',
};

const pages = fs.readdirSync(from).filter((file) => file.endsWith('.md') && !file.startsWith('_')).map((file) => file.slice(0, -3)).sort();

/** `[text](Page-Name#section)` → `[text](Page-File.md#section)`; names may contain parentheses */
function relativeLinks(text, page) {
    return text.replace(/\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (link, target) => {
        if (/^(#|[a-z]+:)/i.test(target)) return link;
        const [name, section] = target.split('#');
        const file = PUBLISHED[name] ?? name;
        if (file !== 'README' && !pages.includes(file)) throw new Error(`${page}.md links to ${target}, which is no page`);
        return `](${file}.md${section ? `#${section}` : ''})`;
    });
}

const outdated = [];
const wanted = new Map(pages.map((page) => [`${PUBLISHED[page] ?? page}.md`, relativeLinks(fs.readFileSync(path.join(from, `${page}.md`), 'utf-8'), page)]));
fs.mkdirSync(to, { recursive: true });
for (const [file, text] of wanted) {
    const target = path.join(to, file);
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf-8') === text) continue;
    outdated.push(file);
    if (!process.argv.includes('--check')) fs.writeFileSync(target, text);
}
for (const file of fs.readdirSync(to)) {
    if (wanted.has(file)) continue;
    outdated.push(file);
    if (!process.argv.includes('--check')) fs.rmSync(path.join(to, file));
}
if (process.argv.includes('--check') && outdated.length) {
    console.error(`template/docs/rapidd is not in step with wiki/ — run \`npm run docs\`: ${outdated.join(', ')}`);
    process.exit(1);
}
console.log(outdated.length ? `Written: ${outdated.join(', ')}` : 'Up to date');
