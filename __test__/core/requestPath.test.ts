/**
 * Rules by path (rate limits, sign-in strategies) must see the path the router matches, however
 * the client writes the request target — over a real socket, since fetch and inject normalize it.
 */
import net from 'net';
import Fastify from 'fastify';
import { requestPath } from '../../src/core/requestPath';
import rateLimit, { clientKey } from '../../src/plugins/rateLimit';

describe('requestPath', () => {
    it.each([
        ['/auth/login', '/auth/login'],
        ['/auth/login?a=1', '/auth/login'],
        ['/auth/login#x', '/auth/login'],
        ['/auth/login#x?a=1', '/auth/login'],
        ['/auth/log%69n', '/auth/login'],
        ['/auth/log%2569n', '/auth/log%69n'],
        ['http://any.host/auth/login', '/auth/login'],
        ['HTTPS://any.host:8443/auth/login?a=1', '/auth/login'],
        ['http://any.host', '/'],
        ['/%zz', '/%zz'],
    ])('%s → %s', (url, path) => {
        expect(requestPath(url)).toBe(path);
    });
});

describe('a strict limit holds for every spelling of its path', () => {
    const send = (port: number, target: string): Promise<number> => new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () =>
            socket.write(`POST ${target} HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`));
        let answer = '';
        socket.on('data', (chunk) => { answer += chunk; });
        socket.on('end', () => resolve(Number(answer.split(' ')[1])));
        socket.on('error', reject);
    });

    it.each(['/auth/login#x', 'http://x/auth/login', '/auth/log%69n', '/auth/login?a=1'])('%s', async (target) => {
        const saved = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        const app = Fastify();
        try {
            app.setErrorHandler((error: any, _request, reply) => reply.code(error.status_code || 500).send({}));
            await app.register(rateLimit, { maxRequests: 100, rateLimits: { '/auth/login': { maxRequests: 2, windowMs: 60000 } } });
            app.post('/auth/login', async () => ({ ok: true }));
            await app.listen({ port: 0, host: '127.0.0.1' });
            const { port } = app.server.address() as net.AddressInfo;
            // The router takes it to the handler — so the limit has to count it
            expect(await send(port, target)).toBe(200);
            expect(await send(port, '/auth/login')).toBe(200);
            expect(await send(port, target)).toBe(429);
        } finally {
            await app.close();
            process.env.NODE_ENV = saved;
        }
    });
});

describe('clientKey — what a client is counted by', () => {
    it('IPv4: the address, also in IPv6 notation', () => {
        expect(clientKey('203.0.113.7')).toBe('203.0.113.7');
        expect(clientKey('::ffff:203.0.113.7')).toBe('::ffff:203.0.113.7');
        expect(clientKey('::ffff:203.0.113.8')).not.toBe(clientKey('::ffff:203.0.113.7'));
    });

    it('IPv6: the /64 network, however the address is written', () => {
        const key = '2001:db8:1:2::/64';
        for (const ip of ['2001:db8:1:2::1', '2001:0db8:0001:0002:ffff:ffff:ffff:ffff', '2001:DB8:1:2:a:b:c:d']) expect(clientKey(ip)).toBe(key);
        expect(clientKey('2001:db8:1:3::1')).not.toBe(key);
        expect(clientKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
        expect(clientKey('::1')).toBe('0:0:0:0::/64');
        expect(clientKey('fe80::1%en0')).toBe('fe80:0:0:0::/64');
    });
});
