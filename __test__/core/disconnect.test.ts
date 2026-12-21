/** disconnectAll(): a script calls it at its end, and the process calls it again when it exits */
import path from 'path';

it('closes every pool once, however often it is called', async () => {
    const pools: { end: jest.Mock }[] = [];
    let mod: typeof import('../../src/core/prisma') | undefined;
    jest.isolateModules(() => {
        jest.doMock('../../src/core/adapter', () => ({
            createAdapter: () => {
                const pool = { end: jest.fn(async () => undefined) };
                pools.push(pool);
                return { adapter: {}, pool, provider: 'postgresql' };
            },
        }));
        jest.doMock('../../src/core/dmmf', () => ({ loadDMMF: jest.fn(async () => ({})) }));
        jest.doMock(path.join(process.cwd(), 'prisma', 'client'), () => ({
            PrismaClient: class { $extends() { return this; } async $disconnect() { /* nothing to close */ } },
            Prisma: {},
        }), { virtual: true }); // generated — not there in a fresh checkout
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        mod = require('../../src/core/prisma');
    });

    await Promise.all([mod!.disconnectAll(), mod!.disconnectAll()]);
    await mod!.disconnectAll();
    expect(pools).toHaveLength(2);
    for (const pool of pools) expect(pool.end).toHaveBeenCalledTimes(1);
});
