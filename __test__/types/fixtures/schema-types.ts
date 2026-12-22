// What `rapidd build` generates as src/models/schema-types.ts
import type { Prisma, PrismaClient } from '../prisma/client';

declare module '../src/types' {
    interface SchemaTypes {
        models: Prisma.TypeMap['model'];
        client: PrismaClient;
        userModel: 'users';
    }
}
