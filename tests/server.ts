import express from 'express';
import yargs from 'yargs';
import cors from 'cors';
import { resolve } from 'node:path';
import serveIndex from 'serve-index';
import { createRequire } from 'node:module';
import type { Server } from 'node:http';
import { once } from 'node:events';

const proxy = createRequire(import.meta.url)('./proxy.cjs');
const tests = import.meta.dirname;

export const createTestApp = (configure?: (app: express.Express) => void): express.Express => {
    const app = express();
    configure?.(app);
    app.use('/tests', serveIndex(tests, { icons: true }), express.static(tests));
    app.use('/assets', express.static(resolve(tests, 'assets')));
    for (const dir of ['dist', 'build', 'demo']) {
        app.use('/' + dir, express.static(resolve(tests, '..', dir)));
    }
    app.get('/', (_req, res) => res.redirect('/tests/reftests/'));
    return app;
};

export const corsApp = express();
corsApp.use('/proxy', proxy());
corsApp.use('/cors/tests/assets', cors(), express.static(resolve(tests, 'assets')));
corsApp.use('/assets', express.static(resolve(tests, 'assets')));
corsApp.get('/redirect-image', (_req, res) => res.redirect('https://yorickshan.github.io/html2canvas-pro/logo.png'));

export const listen = async (app: express.Express, port: number): Promise<Server> => {
    const server = app.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return server;
};

if (import.meta.main) {
    const args = yargs(process.argv.slice(2)).number(['port', 'cors']).argv as { port?: number; cors?: number };
    if (args.port) {
        const app = createTestApp();
        app.get('/redirect-image', (_req, res) =>
            res.redirect('https://yorickshan.github.io/html2canvas-pro/logo.png')
        );
        await listen(app, args.port);
    }
    if (args.cors) await listen(corsApp, args.cors);
}
