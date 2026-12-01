// Room temperature from an external source instead of the AC's own sensor.
//
// The AC's built-in sensor sits in the indoor unit near the ceiling and reads several degrees too
// high while the unit is off. This module polls a JSON endpoint (by default the local energy
// dashboard's /api/now, which logs the Plugwise zones) once a minute and hands out the latest
// value per key. One poller per URL is shared by all accessories in the process.
//
// Expected response shape: { "values": { "<key>": [<value>, <unix ts in seconds>], ... } }

const EventEmitter = require('events');

const DEFAULT_URL = 'http://127.0.0.1:8080/api/now';
const POLL_INTERVAL_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 10 * 1000;

const sources = new Map(); // url -> RoomTemperatureSource

class RoomTemperatureSource extends EventEmitter {
    constructor(url, log) {
        super();
        this.setMaxListeners(0); // one listener per AC accessory
        this.url = url;
        this.log = log;
        this.values = {};
        this.polled = false;  // true after the first poll attempt finished (success or failure)
        this.failing = false;
        this.timer = null;
    }

    start() {
        if (this.timer) return;
        this.poll();
        this.timer = setInterval(() => this.poll(), POLL_INTERVAL_MS);
        if (this.timer.unref) this.timer.unref();
    }

    async poll() {
        try {
            const response = await fetch(this.url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const body = await response.json();
            this.values = (body && body.values) || {};
            if (this.failing) this.log('Room temperature source reachable again:', this.url);
            this.failing = false;
        } catch (error) {
            // Keep the last values; the max-age check falls back to the AC sensor once they get old.
            if (!this.failing) this.log('Room temperature source unreachable:', this.url, '-', error.message);
            this.failing = true;
        }
        this.polled = true;
        this.emit('update');
    }

    // Latest value for `key`, or null when missing, not a number or older than maxAgeSeconds.
    get(key, maxAgeSeconds) {
        const entry = this.values[key];
        if (!Array.isArray(entry)) return null;
        const [value, ts] = entry;
        if (typeof value !== 'number' || !Number.isFinite(value) || typeof ts !== 'number') return null;
        if (Date.now() / 1000 - ts > maxAgeSeconds) return null;
        return value;
    }
}

module.exports = {
    DEFAULT_URL,
    source(url, log) {
        if (!sources.has(url)) sources.set(url, new RoomTemperatureSource(url, log));
        return sources.get(url);
    },
};
