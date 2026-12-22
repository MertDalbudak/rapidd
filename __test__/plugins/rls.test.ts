import Fastify from 'fastify';

const query = jest.fn();
jest.mock('../../src/core/prisma', () => ({
    prisma: { $queryRawUnsafe: (...args: unknown[]) => query(...args) },
    requestContext: { run: (_: unknown, fn: () => void) => fn() },
    rlsEnabled: true,
}));
jest.mock('../../src/config/rls', () => ({ __esModule: true, default: () => ({}) }));
import rlsPlugin from '../../src/plugins/rls';
import { Logger } from '../../src/utils/Logger';

/** Policies the API's role skips look like protection and are none: said at every start */
describe('row-level security at startup', () => {
    let warn: jest.SpyInstance;
    const start = async () => {
        const app = Fastify();
        await app.register(rlsPlugin);
        await app.ready();
        await new Promise((resolve) => setImmediate(resolve));
        await app.close();
    };
    beforeEach(() => { warn = jest.spyOn(Logger, 'warn').mockImplementation(() => undefined as any); });
    afterEach(() => warn.mockRestore());

    it('warns with the tables and the role', async () => {
        query.mockResolvedValue([{ role: 'postgres', table: 'orders' }, { role: 'postgres', table: 'invoices' }]);
        await start();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(/does not protect orders, invoices: the API connects as postgres/);
    });

    it('is silent when the policies apply — and when the database cannot be asked', async () => {
        query.mockResolvedValue([]);
        await start();
        query.mockRejectedValue(new Error('no database'));
        await start();
        expect(warn).not.toHaveBeenCalled();
    });
});
