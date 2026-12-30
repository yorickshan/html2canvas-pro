const express = require('express');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

// Exercise the library's proxy protocol using only repository image fixtures.
// Never forward an arbitrary URL supplied by a page.
module.exports = () => {
    const app = express.Router();
    const limiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false });
    app.get('/', cors(), limiter, async (req, res) => {
        if (typeof req.query.url !== 'string' || !URL.canParse(req.query.url)) return res.sendStatus(400);
        const target = new URL(req.query.url);
        const image = /^\/(?:cors\/tests\/)?assets\/([\w-]+\.(?:jpg|png|svg))$/.exec(target.pathname);
        if (target.origin !== 'http://localhost:8081' || !image) return res.sendStatus(403);

        const file = path.join(__dirname, 'assets', image[1]);
        if (req.query.responseType === 'blob') return res.sendFile(file);
        const bytes = await readFile(file);
        const type = { '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)];
        res.type('text/plain').send(`data:${type};base64,${bytes.toString('base64')}`);
    });
    return app;
};
