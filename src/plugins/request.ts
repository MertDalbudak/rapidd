import { FastifyPluginAsync, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { listParam } from '../orm/values';
import { ErrorResponse } from '../core/errors';

const RECORD_PARAMETERS = ['include', 'fields'];
const LIST_PARAMETERS = ['q', 'filter', 'include', 'fields', 'sort', 'totalResults', 'limit', 'offset'];

/**
 * A misspelled or misplaced parameter is refused, not ignored: `?status=done` (instead of
 * `?q=status=done`) would answer 200 with every record.
 */
function checkParameters(request: FastifyRequest, known: string[]): void {
    for (const [parameter, value] of Object.entries(request.query as Record<string, unknown>)) {
        if (known.includes(parameter)) continue;
        const field = parameter.split('.')[0];
        if (known.includes('q') && request.model?.fields?.[field]) {
            throw new ErrorResponse(400, 'filter_outside_q', { parameter, example: `q=${parameter}=${String(Array.isArray(value) ? value[0] : value).slice(0, 100)}` });
        }
        throw new ErrorResponse(400, 'unknown_query_parameter', { parameter, expected: known.filter((name) => name !== 'filter').join(', ') });
    }
}

/**
 * Request utilities plugin.
 * Decorates request with parseListQuery and parseRecordQuery.
 */
const requestPlugin: FastifyPluginAsync = async (fastify) => {
    fastify.decorateRequest('model', null);

    fastify.decorateRequest('parseListQuery', function (this: FastifyRequest, { allow = [] }: { allow?: string[] } = {}) {
        const query = this.query as Record<string, string>;
        const pages = process.env.PAGINATION_MODE === 'page' ? ['page', 'pageSize'] : [];
        checkParameters(this, [...LIST_PARAMETERS, ...pages, ...allow]);
        const include = listParam(query.include ?? '');
        const fields = listParam(query.fields ?? null);
        // ?q= is canonical; ?filter= is the documented alias
        const q: string | Record<string, any> = query.q ?? query.filter ?? {};

        // ?sort=field:order (e.g. sort=name:desc, sort=user.name) — order defaults to asc.
        // The last colon separates the order so relation paths stay intact.
        // No sort param -> the model orders by its key (Model.getMany).
        let sortBy: string | null = null;
        let sortOrder: string | null = null;
        if (typeof query.sort === 'string' && query.sort.trim() !== '') {
            const sep = query.sort.lastIndexOf(':');
            if (sep === -1) {
                sortBy = query.sort.trim();
                sortOrder = 'asc';
            } else {
                sortBy = query.sort.substring(0, sep).trim();
                // Whatever follows ':' is passed through — sort() rejects invalid orders
                sortOrder = query.sort.substring(sep + 1).trim();
            }
        }

        return {
            q,
            include,
            sortBy,
            sortOrder,
            fields,
            limit: Number(query.limit || '25'),
            offset: Number(query.offset || '0'),
            totalResults: query.totalResults === 'true',
            pagination: process.env.PAGINATION_MODE === 'page'
                ? { page: Number(query.page || '1'), pageSize: Number(query.pageSize || '25') }
                : undefined,
        };
    });

    fastify.decorateRequest('parseRecordQuery', function (this: FastifyRequest, { allow = [] }: { allow?: string[] } = {}) {
        const query = this.query as Record<string, string>;
        checkParameters(this, [...RECORD_PARAMETERS, ...allow]);
        return { include: listParam(query.include ?? '') ?? '', fields: listParam(query.fields ?? null) };
    });
};

export default fp(requestPlugin, { name: 'rapidd-request' });
