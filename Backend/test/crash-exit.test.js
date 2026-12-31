import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { readFileSync, readdirSync } from 'node:fs';
import { logger } from '../src/utils/logger.js';
import { exitAfterCrash } from '../src/utils/exitAfterCrash.js';

const listen = async () => {
    const server = http.createServer((req, res) => res.end('ok'));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return server;
};

test('every logger method used in the code exists', () => {
    const src = new URL('../src/', import.meta.url);
    const used = new Set();
    for (const f of readdirSync(src, { recursive: true })) {
        if (!String(f).endsWith('.js')) continue;
        const code = readFileSync(new URL(String(f).replaceAll('\\', '/'), src), 'utf8');
        for (const m of code.matchAll(/\blogger\.(\w+)\(/g)) used.add(m[1]);
    }
    assert.ok(used.has('debug'));
    for (const name of used) assert.equal(typeof logger[name], 'function', `logger.${name}`);
});

test('a crash exits even while a socket stays open', async () => {
    const server = await listen();
    // A connection in the middle of a request, like a live websocket: close() waits for it.
    const client = net.connect(server.address().port, '127.0.0.1');
    await new Promise((r) => client.once('connect', r));
    client.write('GET / HTTP/1.1\r\nHost: x\r\n');
    await new Promise((r) => setTimeout(r, 50));
    const codes = [];
    await new Promise((resolve) => exitAfterCrash(server, { graceMs: 150, exit: (c) => { codes.push(c); resolve(); } }));
    client.destroy();
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(codes, [1]); // once, not again when close() ends
});

test('a crash without a server exits at once', () => {
    let code;
    exitAfterCrash(null, { exit: (c) => { code = c; } });
    assert.equal(code, 1);
});
