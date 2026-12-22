import fs from 'fs';
import path from 'path';
import { runPrisma } from './actions';
import type { Values } from './catalog';

/** Migrations the wizard writes itself: SQL Prisma has no schema syntax for, or that it must not hold back */

/** The project keeps its schema changes in prisma/migrations (else `prisma db push`) */
export function usesMigrations(root: string): boolean {
    return fs.existsSync(path.join(root, 'prisma', 'migrations'));
}

/** A migration of this SQL in prisma/migrations, named as Prisma names them — its name */
export function writeMigration(root: string, label: string, sql: string): string {
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    for (let n = 1; ; n++) {
        // Another one this second gets a number
        const name = `${stamp}_${label}${n > 1 ? `_${n}` : ''}`;
        const dir = path.join(root, 'prisma', 'migrations', name);
        try {
            fs.mkdirSync(dir);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
            throw err;
        }
        fs.writeFileSync(path.join(dir, 'migration.sql'), `${sql.trimEnd()}\n`);
        return name;
    }
}

/** After a failed deploy: a migration left recorded as failed would block every later one (P3009) — Prisma's output */
export async function undoMigration(root: string, values: Values, name: string): Promise<string> {
    const { output } = await runPrisma(['migrate', 'resolve', '--rolled-back', name], { ...values, DATABASE_URL: values.DATABASE_URL_ADMIN || values.DATABASE_URL }, root);
    fs.rmSync(path.join(root, 'prisma', 'migrations', name), { recursive: true, force: true });
    return `$ prisma migrate resolve --rolled-back ${name}\n${output.trim()}`;
}
