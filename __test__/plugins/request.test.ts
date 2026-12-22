/**
 * Tests for the request plugin (parseListQuery).
 */
import Fastify from 'fastify';
import requestPlugin from '../../src/plugins/request';

describe('Request Plugin', () => {
    async function buildApp() {
        const app = Fastify();
        await app.register(requestPlugin);
        return app;
    }

    describe('parseListQuery()', () => {
        it('should return defaults when no query params', async () => {
            const app = await buildApp();
            app.get('/items', async (req) => {
                return req.parseListQuery();
            });

            const res = await app.inject({ method: 'GET', url: '/items' });
            const body = JSON.parse(res.payload);
            expect(body.include).toBe('');
            // No default sort — null means "let the DB decide"
            expect(body.sortBy).toBeNull();
            expect(body.sortOrder).toBeNull();
            expect(body.fields).toBeNull();
            expect(body.limit).toBe(25);
            expect(body.offset).toBe(0);
            expect(body.totalResults).toBe(false);
        });

        it('should parse provided query params', async () => {
            const app = await buildApp();
            app.get('/items', async (req) => {
                return req.parseListQuery();
            });

            const res = await app.inject({
                method: 'GET',
                url: '/items?include=tags&sort=name:desc&limit=10&offset=20&totalResults=true',
            });
            const body = JSON.parse(res.payload);
            expect(body.include).toBe('tags');
            expect(body.sortBy).toBe('name');
            expect(body.sortOrder).toBe('desc');
            expect(body.limit).toBe(10);
            expect(body.offset).toBe(20);
            expect(body.totalResults).toBe(true);
        });

        it('should default the order to asc when sort has no colon', async () => {
            const app = await buildApp();
            app.get('/items', async (req) => req.parseListQuery());

            const res = await app.inject({ method: 'GET', url: '/items?sort=name' });
            const body = JSON.parse(res.payload);
            expect(body.sortBy).toBe('name');
            expect(body.sortOrder).toBe('asc');
        });

        it('should keep relation paths intact (last colon separates the order)', async () => {
            const app = await buildApp();
            app.get('/items', async (req) => req.parseListQuery());

            const res = await app.inject({ method: 'GET', url: '/items?sort=user.name:desc' });
            const body = JSON.parse(res.payload);
            expect(body.sortBy).toBe('user.name');
            expect(body.sortOrder).toBe('desc');
        });

        it.each([
            ['sortBy=name', 'sortBy'], // the parameter is ?sort=name:desc
            ['limt=2', 'limt'],
            ['include=tags&_=1', '_'],
            ['page=2', 'page'], // only with PAGINATION_MODE=page
        ])('refuses what it would ignore: ?%s', async (query, parameter) => {
            const app = await buildApp();
            app.get('/items', async (req) => req.parseListQuery());

            const res = await app.inject({ method: 'GET', url: `/items?${query}` });
            expect(res.statusCode).toBe(400);
            expect(res.json()).toMatchObject({ message: 'unknown_query_parameter' });
            const error = await new Promise<any>((resolve) => {
                const failing = Fastify();
                failing.setErrorHandler((err, _req, reply) => { resolve(err); return reply.send({}); });
                failing.register(requestPlugin).after(() => { failing.get('/items', async (req) => req.parseListQuery()); });
                void failing.inject({ method: 'GET', url: `/items?${query}` });
            });
            expect(error.data).toEqual({ parameter, expected: 'q, include, fields, sort, totalResults, limit, offset' });
        });

        it('a field as a parameter is a filter in the wrong place — it says where it goes', async () => {
            const app = await buildApp();
            let error: any;
            app.setErrorHandler((err, _req, reply) => { error = err; return reply.code(400).send({}); });
            app.get('/items', async (req) => {
                req.model = { fields: { status: {}, author: {} } } as any;
                return req.parseListQuery();
            });
            await app.inject({ method: 'GET', url: '/items?status=done' });
            expect(error).toMatchObject({ message: 'filter_outside_q', data: { parameter: 'status', example: 'q=status=done' } });
            await app.inject({ method: 'GET', url: '/items?author.name=Anna' });
            expect(error).toMatchObject({ message: 'filter_outside_q', data: { parameter: 'author.name', example: 'q=author.name=Anna' } });
        });

        it('a route names the parameters it reads itself', async () => {
            const app = await buildApp();
            app.get('/items', async (req) => ({ ...req.parseListQuery({ allow: ['format'] }), format: (req.query as any).format }));
            const res = await app.inject({ method: 'GET', url: '/items?format=csv&limit=5' });
            expect(res.json()).toMatchObject({ format: 'csv', limit: 5 });
        });

        it('parseRecordQuery: include and fields, nothing else', async () => {
            const app = await buildApp();
            app.get('/items/:id', async (req) => req.parseRecordQuery());
            expect((await app.inject({ url: '/items/1' })).json()).toEqual({ include: '', fields: null });
            expect((await app.inject({ url: '/items/1?include=a&include=b&fields=id' })).json()).toEqual({ include: 'a,b', fields: 'id' });
            expect((await app.inject({ url: '/items/1?inlcude=a' })).statusCode).toBe(400);
            expect((await app.inject({ url: '/items/1?limit=1' })).statusCode).toBe(400);
        });

        it('should pass an invalid order through for downstream rejection', async () => {
            const app = await buildApp();
            app.get('/items', async (req) => req.parseListQuery());

            const res = await app.inject({ method: 'GET', url: '/items?sort=name:bogus' });
            const body = JSON.parse(res.payload);
            expect(body.sortBy).toBe('name');
            expect(body.sortOrder).toBe('bogus');
        });

        it('should accept ?filter= as a documented alias for ?q=', async () => {
            const app = await buildApp();
            app.get('/items', async (req) => {
                return req.parseListQuery();
            });

            const res = await app.inject({ method: 'GET', url: '/items?filter=name%3DWidget' });
            const body = JSON.parse(res.payload);
            expect(body.q).toBe('name=Widget');
        });

        it('should prefer ?q= over ?filter= when both are given', async () => {
            const app = await buildApp();
            app.get('/items', async (req) => {
                return req.parseListQuery();
            });

            const res = await app.inject({ method: 'GET', url: '/items?q=a%3D1&filter=b%3D2' });
            const body = JSON.parse(res.payload);
            expect(body.q).toBe('a=1');
        });

        it('should include pagination when PAGINATION_MODE=page', async () => {
            const original = process.env.PAGINATION_MODE;
            process.env.PAGINATION_MODE = 'page';

            const app = await buildApp();
            app.get('/items', async (req) => {
                return req.parseListQuery();
            });

            const res = await app.inject({
                method: 'GET',
                url: '/items?page=3&pageSize=50',
            });
            const body = JSON.parse(res.payload);
            expect(body.pagination).toEqual({ page: 3, pageSize: 50 });

            process.env.PAGINATION_MODE = original;
        });

        it('should not include pagination by default', async () => {
            const original = process.env.PAGINATION_MODE;
            delete process.env.PAGINATION_MODE;

            const app = await buildApp();
            app.get('/items', async (req) => {
                return req.parseListQuery();
            });

            const res = await app.inject({ method: 'GET', url: '/items' });
            const body = JSON.parse(res.payload);
            expect(body.pagination).toBeUndefined();

            if (original) process.env.PAGINATION_MODE = original;
        });

        it('should default page=1 and pageSize=25 when PAGINATION_MODE=page', async () => {
            const original = process.env.PAGINATION_MODE;
            process.env.PAGINATION_MODE = 'page';

            const app = await buildApp();
            app.get('/items', async (req) => {
                return req.parseListQuery();
            });

            const res = await app.inject({ method: 'GET', url: '/items' });
            const body = JSON.parse(res.payload);
            expect(body.pagination).toEqual({ page: 1, pageSize: 25 });

            process.env.PAGINATION_MODE = original;
        });
    });
});
