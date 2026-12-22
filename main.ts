import './src/setup/env'; // ENV_FILE / .env into process.env — before anything reads its configuration
import { Logger } from './src/utils/Logger';
import { firstBoot, setupCommand } from './src/setup';

/**
 * Application entry point. While the API cannot start (no database configured, Prisma client
 * missing, ...) the setup wizard is served instead, and the API starts once setup is done
 * (SETUP_WIZARD=off: exit with the error instead; SETUP_WIZARD=on: the wizard at every start).
 * `npm run setup` (main.ts setup) serves only the wizard and ends when it is finished;
 * `npm run create-user` (main.ts create-user) adds an account to the user table and ends.
 *
 * Pass options to customize: startServer({ plugins: [...], errorReporter: (err) => Sentry.captureException(err) })
 */
export async function start(): Promise<void> {
    try {
        const [command, ...args] = process.argv.slice(2);
        if (command === 'setup') {
            await setupCommand();
            process.exit(0);
        }
        if (command === 'create-user') {
            const { createUserCommand } = await import('./src/setup/admin');
            process.exit(await createUserCommand(args));
        }
        await firstBoot();
        // Loaded only now: the API reads its configuration while its modules load, and neither
        // they nor your hooks can load before the Prisma client is generated
        await import('./src/middleware/model');
        const { startServer } = await import('./src/server');
        await startServer();
    } catch (err) {
        Logger.error(err as Error);
        process.exit(1);
    }
}

start();
