import { Model } from '../src/orm/Model';
import type { AclConfig } from '../src/types';
import { modelMiddleware } from '../src/core/middleware';
import { fieldsExcept } from '../src/core/dmmf';
import { prisma } from '../src/core/prisma';
import type { FastifyRequest } from 'fastify';
class Tasks extends Model<'tasks'> {
    constructor() {
        super('tasks');
    }
}

/** Every line marked `wrong:` has to be a compile error, and no other */
export async function bad(request: FastifyRequest) {
    const tasks = new Tasks();
    const t = await tasks.get(1);
    t.titel; // wrong: field name
    await tasks.create({ title: 'x', titel: 'x' }); // wrong: unknown field on create
    await tasks.create({ title: 'x', project_id: 1, status: 'dnoe' }); // wrong: enum value
    await tasks.update(1, { due_at: 12345n }); // wrong: wrong type
    await tasks.getMany({ include: 'projct' }); // wrong: relation in include
    await tasks.getMany({ q: { statsu: 'todo' } }); // wrong: field in q
    request.user?.emial; // wrong: user field
    await tasks.getMany({ include: 'project.orgg' }); // wrong: nested relation
    await tasks.getMany({ fields: 'id,titel' }); // wrong: fields
    await tasks.getMany({ sortBy: 'titel' }); // wrong: sort
    await tasks.getMany({ where: { projcet: {} } }); // wrong: server-side where
    await tasks.create({ project_id: 1 }); // wrong: required field missing
    await prisma.tasks.findMany({ where: { titel: 'x' } }); // wrong: prisma itself
    (await tasks.get(1, 'project')).project.nmae; // wrong: field of a relation
    fieldsExcept('users', 'pasword'); // wrong: field name in acl.ts
    await tasks.getMany({ inlcude: 'project' }); // wrong: option name
}
export const r8: AclConfig = { model: { taks: { getAccessFilter: () => true } } }; // wrong: model name
export const r9: AclConfig = { model: { tasks: { getAccessFilter: (u) => ({ projcet: { org_id: u.id } }) } } }; // wrong: filter fields
export const r10: AclConfig = { model: { comments: { getOmitFields: () => ['bdoy'] } } }; // wrong: omit field
modelMiddleware.use('before', 'create', async (ctx) => { ctx.data!.authr_id = ctx.user?.id; return ctx; }, 'comments'); // wrong: data field
modelMiddleware.use('before', 'create', async (ctx) => ctx, 'comemnts'); // wrong: model name
modelMiddleware.use('before', 'create', async (ctx) => { ctx.data = { ...ctx.data, authr_id: ctx.user?.id }; return ctx; }, 'comments'); // wrong: spread
