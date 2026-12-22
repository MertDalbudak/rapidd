import { Model } from '../src/orm/Model';
import type { AclConfig, CreateData, GetManyOptions, GetManyResult, ModelOptions, Row } from '../src/types';
import { modelMiddleware } from '../src/core/middleware';
import { fieldsExcept } from '../src/core/dmmf';
import { prisma } from '../src/core/prisma';
import { createSystemUser } from '../src/core/user';
import type { FastifyRequest } from 'fastify';
class Tasks extends Model<'tasks'> {
    constructor(options?: ModelOptions) {
        super('tasks', options);
    }
}
class Users extends Model<'users'> {}

export async function good(request: FastifyRequest, wide: string) {
    const tasks = new Tasks({ user: request.user! });
    const list = await tasks.getMany({ include: 'project.org, comments.author,tags', q: { status: 'todo' }, limit: 5, sortBy: 'project.name' });
    const a: string = list.data[0].title; const b: string = list.data[0].project.org.slug; const n: string = list.data[0].comments[0].author.name;
    const g: number | undefined = list.data[0].tags[0]?.id;
    const t = await tasks.get(1); const c: Date | null = t.due_at;
    const assignee = (await tasks.get('1', 'assignee')).assignee; const e: string | undefined = assignee?.email;
    const some = await tasks.getMany({ q: 'status=todo,project.org.slug=%a%', fields: 'id,title,project.name', sortBy: null });
    const maybe: string | undefined = some.data[0].title;
    const all = await tasks.get(1, 'ALL'); const p: string = all.project.name;
    const w = await tasks.get(1, wide); const title: string = w.title;
    await tasks.getMany(request.parseListQuery());
    await tasks.getMany({ ...request.parseListQuery(), where: { project: { org: { members: { some: { user_id: request.user!.id } } } } } });
    const { include, fields } = request.parseRecordQuery(); await tasks.get('5', include, {}, fields);
    await tasks.create({ title: 'x', project_id: 1, status: 'todo', tags: [{ id: 1 }], due_at: '2026-01-01T00:00:00Z' });
    await tasks.create({ title: 'x', project: { id: 1 }, comments: [{ body: 'x' }] });
    await tasks.update(1, { due_at: new Date(), assignee: null });
    await tasks.update('1', request.body as Record<string, unknown>);
    await tasks.create(request.body as CreateData<'tasks'>); await tasks.create(request.body as any);
    await tasks.upsert({ id: 1, title: 'y' }, 'id'); await tasks.upsertMany([{ id: 1, title: 'y' }], ['id']);
    await tasks.count('status=done'); await tasks.count({ status: 'done' }); const gone = await tasks.delete(1); const gt: string = gone.title;
    await prisma.tasks.findMany({ where: { title: 'x' }, include: { project: true } });
    const users = new Users('users', { user: createSystemUser() }); await users.getMany({ q: `email=${request.user?.email}` });
    const anyModel = new Model(wide); const row = await anyModel.get(1, 'whatever'); row.anything;
    const data: CreateData<'tasks'> = { title: 'x' }; const r: Row<'users'> | null = null;
    return [a, b, c, n, g, e, maybe, p, title, gt, data, r];
}
class MyTasks extends Model<'tasks'> {
    async publish(id: string) { return this.update(id, { status: 'done' }); }
    async create(data: Record<string, any>, options: Record<string, any> = {}): Promise<any> { return super.create({ ...data, title: 'x' }, options); }
    async getMany(opts: GetManyOptions = {}): Promise<GetManyResult> { return super.getMany(opts); }
    async delete(id: string | number, options: Record<string, any> = {}) { return super.delete(id, options); }
}
void MyTasks;
export const ok: AclConfig = { model: {
    tasks: {
        getAccessFilter: (user) => (user.email === 'x' ? true : { project: { org: { members: { some: { user_id: user.id } } } } }),
        getUpdateFilter: (user) => ({ OR: [{ assignee_id: user.id }, { status: 'todo' }] }),
        getDeleteFilter: () => false,
        canCreate: (user, data) => data?.project_id === 5 || !!user.id,
    },
    users: { getOmitFields: () => ['password'], getWritableFields: () => fieldsExcept('users', 'password'), getAccessFilter: (user) => ({ id: user.id }) },
} };
modelMiddleware.use('before', 'create', async (ctx) => { ctx.data = { ...ctx.data, author_id: ctx.user?.id }; return ctx; }, 'comments');
modelMiddleware.use('after', 'getMany', (ctx) => { console.log(ctx.model.name, ctx.result.data.length); });
