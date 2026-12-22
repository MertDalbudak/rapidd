import 'dotenv/config'
import { defineConfig, env } from 'prisma/config'

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Tables belong to the admin connection when the API has a role of its own (row-level security)
    url: process.env.DATABASE_URL_ADMIN || env('DATABASE_URL'),
  },
})
