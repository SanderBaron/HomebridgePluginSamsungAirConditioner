// Run with: node test/pending-commands.test.js
// Checks that a DeviceControl command still waiting for the AC's confirmation fails
// when the session ends cleanly ('end' / 'close' without a socket error), instead of
// hanging forever, and that every callback runs exactly once.
const assert = require('assert');
const { EventEmitter } = require('events');
const tls = require('tls');

// Fake TLS socket: records writes, lets the test emit end / close / error.
class FakeSocket extends EventEmitter {
    constructor() { super(); this.writes = []; this.destroyed = false; }
    write(line) { this.writes.push(line); return true; }
    setKeepAlive() {}
    destroy() { this.destroyed = true; }
}

let lastSocket;
tls.connect = function () { lastSocket = new FakeSocket(); return lastSocket; };

const AirConditionerApi = require('../lib/air-conditioner-api');

const logs = [];
function makeApi() {
    const api = new AirConditionerApi('192.0.2.1', true, 'DUID', 'TOKEN', (...a) => logs.push(a.join(' ')), false, { dead_socket_timeout: 0 });
    api.connect();
    api.authenticated = true; // skip the handshake
    return api;
}

function sendCommand(api) {
    const calls = [];
    api.deviceControl('AC_FUN_POWER', 'On', (err) => calls.push(err));
    return calls;
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test("clean 'end' then 'close' rejects the pending command once, within 1 s", async () => {
    const api = makeApi();
    const calls = sendCommand(api);
    const t0 = Date.now();
    lastSocket.emit('end');
    lastSocket.emit('close', false);
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(calls.length, 1, 'callback must run exactly once');
    assert.ok(calls[0] instanceof Error, 'callback must get an error');
    assert.match(calls[0].message, /Connection ended by the AC/);
    assert.ok(Date.now() - t0 < 1000, 'must fail within 1 s');
    clearTimeout(api._reconnectTimer);
});

test("'close' without 'end' (e.g. destroy) rejects the pending command once", async () => {
    const api = makeApi();
    const calls = sendCommand(api);
    lastSocket.emit('close', false);
    assert.strictEqual(calls.length, 1);
    assert.match(calls[0].message, /Connection closed/);
    clearTimeout(api._reconnectTimer);
});

test("'error' + 'end' + 'close' still calls back only once, with the socket error", async () => {
    const api = makeApi();
    const calls = sendCommand(api);
    const err = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    lastSocket.emit('error', err);
    lastSocket.emit('end');
    lastSocket.emit('close', true);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0], err);
    clearTimeout(api._reconnectTimer);
});

test('a late confirmation after the session ended does not call back again', async () => {
    const api = makeApi();
    const calls = sendCommand(api);
    const id = /CommandID="([^"]+)"/.exec(lastSocket.writes[0])[1];
    lastSocket.emit('end');
    api._readLine('<Response Type="DeviceControl" Status="Okay" CommandID="' + id + '"/>');
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0] instanceof Error);
    lastSocket.emit('close', false);
    clearTimeout(api._reconnectTimer);
});

test('a confirmed command is not failed by a later end/close', async () => {
    const api = makeApi();
    const calls = sendCommand(api);
    const id = /CommandID="([^"]+)"/.exec(lastSocket.writes[0])[1];
    api._readLine('<Response Type="DeviceControl" Status="Okay" CommandID="' + id + '"/>');
    lastSocket.emit('end');
    lastSocket.emit('close', false);
    assert.deepStrictEqual(calls, [null]);
    clearTimeout(api._reconnectTimer);
});

test('reconnect rejects commands left over from the previous socket', async () => {
    const api = makeApi();
    const calls = sendCommand(api);
    api.connect();
    assert.strictEqual(calls.length, 1);
    assert.match(calls[0].message, /Reconnecting/);
    clearTimeout(api._connectTimer);
});

test('commands are not resent after a clean end', async () => {
    const api = makeApi();
    sendCommand(api);
    const first = lastSocket;
    first.emit('end');
    first.emit('close', false);
    assert.strictEqual(first.writes.filter((w) => w.includes('DeviceControl')).length, 1);
    clearTimeout(api._reconnectTimer);
});

(async () => {
    let failed = 0;
    for (const t of tests) {
        try { await t.fn(); console.log('ok   - ' + t.name); }
        catch (e) { failed++; console.log('FAIL - ' + t.name + '\n       ' + e.message); }
    }
    console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
    process.exit(failed ? 1 : 0);
})();
