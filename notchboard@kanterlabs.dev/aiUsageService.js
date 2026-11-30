import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

import {PROVIDERS, retryAfterSeconds, usageRequest} from './aiUsage.js';

const REQUEST_TIMEOUT_SECONDS = 10;
const RETRY_SECONDS = 15;
const TICK_SECONDS = 10;

const decoder = new TextDecoder('utf-8');

// The local sign-in each CLI keeps. Read only, never stored or written.
export function credentialPath(key) {
    const dir = key === 'claude'
        ? GLib.getenv('CLAUDE_CONFIG_DIR') || GLib.build_filenamev([GLib.get_home_dir(), '.claude'])
        : GLib.getenv('CODEX_HOME') || GLib.build_filenamev([GLib.get_home_dir(), '.codex']);
    return GLib.build_filenamev([dir, key === 'claude' ? '.credentials.json' : 'auth.json']);
}

// Polls each enabled provider's usage endpoint with its existing local sign-in,
// backing off on errors and rate limits, and calls onChange after each change.
// A provider without a sign-in file is "missing" and never requested.
export class AiUsageService {
    constructor(onChange) {
        this._onChange = onChange;
        this._session = new Soup.Session({timeout: REQUEST_TIMEOUT_SECONDS});
        this._keys = [];
        this.state = Object.fromEntries(Object.keys(PROVIDERS).map(key => [key, {
            request: null, usage: null, updatedAt: 0, lastAttemptAt: 0, nextRefreshAt: 0,
            retryAt: 0, failures: 0, error: null, rateLimited: false, authRequired: false,
            missing: !GLib.file_test(credentialPath(key), GLib.FileTest.EXISTS),
        }]));
        this._changeTimers = {};
        this._monitors = [];
        for (const key of Object.keys(PROVIDERS))
            this._watch(key);
        this._network = Gio.NetworkMonitor.get_default();
        this._networkId = this._network.connect('network-changed', (_monitor, available) => {
            if (available)
                this._recover();
        });
        this._resumeId = Gio.DBus.system.signal_subscribe('org.freedesktop.login1',
            'org.freedesktop.login1.Manager', 'PrepareForSleep', '/org/freedesktop/login1', null,
            Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _n, parameters) => {
                if (!parameters.deep_unpack()[0])
                    this._recover();
            });
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, TICK_SECONDS, () => {
            this.refresh();
            this._onChange();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // The providers to poll, in display order.
    setProviders(keys) {
        this._keys = keys.filter(key => key in PROVIDERS);
        for (const key of Object.keys(PROVIDERS)) {
            if (!this._keys.includes(key))
                this._cancel(key);
        }
        this.refresh();
    }

    get providers() {
        return this._keys;
    }

    // A changed sign-in file recovers a failed sign-in at once, though never
    // past a service's rate-limit cooldown.
    _watch(key) {
        try {
            const monitor = Gio.File.new_for_path(credentialPath(key)).monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
            monitor.connect('changed', () => {
                if (this._changeTimers[key])
                    GLib.source_remove(this._changeTimers[key]);
                this._changeTimers[key] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                    delete this._changeTimers[key];
                    if (this._destroyed)
                        return GLib.SOURCE_REMOVE;
                    const state = this.state[key];
                    state.missing = !GLib.file_test(credentialPath(key), GLib.FileTest.EXISTS);
                    this._cancel(key);
                    if (!state.rateLimited)
                        Object.assign(state, {nextRefreshAt: 0, retryAt: 0, lastAttemptAt: 0});
                    this.refresh({key});
                    this._onChange();
                    return GLib.SOURCE_REMOVE;
                });
            });
            this._monitors.push(monitor);
        } catch {
            // Polling still recovers if file monitoring is unavailable.
        }
    }

    _recover() {
        if (this._destroyed)
            return;
        for (const state of Object.values(this.state)) {
            if (state.error && !state.rateLimited)
                Object.assign(state, {retryAt: 0, nextRefreshAt: 0, lastAttemptAt: 0});
        }
        this.refresh();
    }

    refresh({force = false, key = null} = {}) {
        if (this._destroyed)
            return;
        const now = Date.now();
        let started = false;
        for (const providerKey of key ? [key] : this._keys) {
            const state = this.state[providerKey];
            const provider = PROVIDERS[providerKey];
            if (!this._keys.includes(providerKey) || state.missing || state.request || now < state.retryAt)
                continue;
            if (!state.error && state.lastAttemptAt && now - state.lastAttemptAt < provider.minimumSeconds * 1000)
                continue;
            if (!force && now < state.nextRefreshAt)
                continue;
            const attempt = {cancellable: new Gio.Cancellable(), timeoutId: 0};
            state.request = attempt;
            state.lastAttemptAt = now;
            started = true;
            // Soup's socket timeout misses some stages (DNS); this deadline
            // covers reading the sign-in and the whole request.
            attempt.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REQUEST_TIMEOUT_SECONDS * 1000, () => {
                attempt.timeoutId = 0;
                if (this._isCurrent(providerKey, attempt)) {
                    this._complete(providerKey, attempt);
                    attempt.cancellable.cancel();
                    this._fail(providerKey, 'Connection timed out');
                }
                return GLib.SOURCE_REMOVE;
            });
            this._load(providerKey, attempt);
        }
        if (started)
            this._onChange();
    }

    _isCurrent(key, attempt) {
        return !this._destroyed && this.state[key].request === attempt;
    }

    _complete(key, attempt) {
        if (attempt.timeoutId)
            GLib.source_remove(attempt.timeoutId);
        attempt.timeoutId = 0;
        this.state[key].request = null;
    }

    _cancel(key) {
        const attempt = this.state[key].request;
        if (attempt) {
            this._complete(key, attempt);
            attempt.cancellable.cancel();
        }
    }

    _load(key, attempt) {
        Gio.File.new_for_path(credentialPath(key)).load_contents_async(attempt.cancellable, (file, result) => {
            let request = null;
            try {
                const [, contents] = file.load_contents_finish(result);
                if (!this._isCurrent(key, attempt))
                    return;
                request = usageRequest(key, JSON.parse(decoder.decode(contents)));
            } catch (error) {
                if (!this._isCurrent(key, attempt))
                    return;
                if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                    this._complete(key, attempt);
                    this.state[key].missing = true;
                    this._onChange();
                    return;
                }
            }
            if (!request) {
                this._complete(key, attempt);
                this._fail(key, 'Not signed in', {authRequired: true});
                return;
            }
            this._fetch(key, request, attempt);
        });
    }

    _fetch(key, {url, headers, parse}, attempt) {
        const message = Soup.Message.new('GET', url);
        for (const [name, value] of Object.entries(headers))
            message.request_headers.append(name, value);
        this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, attempt.cancellable, (session, result) => {
            try {
                const bytes = session.send_and_read_finish(result);
                if (!this._isCurrent(key, attempt))
                    return;
                // Soup.Status omits 429, so read the numeric code.
                const status = message.status_code;
                this._complete(key, attempt);
                if (status === 429) {
                    // Back off on repeated 429s even when told to retry at once.
                    const backoff = Math.min(900, 60 * 2 ** Math.min(this.state[key].failures, 4));
                    const delay = Math.max(backoff,
                        retryAfterSeconds(message.response_headers.get_one('Retry-After'), Date.now(), RETRY_SECONDS));
                    this._fail(key, 'Rate limited by the usage service', {rateLimited: true, retryAfter: delay});
                } else if (status === 401 || status === 403) {
                    this._fail(key, PROVIDERS[key].signIn, {authRequired: true});
                } else if (status !== 200) {
                    this._fail(key, `Usage service returned HTTP ${status}`);
                } else {
                    this._succeed(key, parse(JSON.parse(decoder.decode(bytes.get_data()))));
                }
            } catch (error) {
                if (!this._isCurrent(key, attempt))
                    return;
                this._complete(key, attempt);
                console.warn(`[Notchboard] AI usage: ${key} refresh failed: ${error.message}`);
                this._fail(key, 'Offline or unreachable');
            }
        });
    }

    _succeed(key, usage) {
        Object.assign(this.state[key], {usage, updatedAt: Date.now(), error: null, rateLimited: false,
            authRequired: false, retryAt: 0, failures: 0,
            nextRefreshAt: Date.now() + PROVIDERS[key].refreshSeconds * 1000});
        this._onChange();
    }

    _fail(key, error, {rateLimited = false, retryAfter = null, authRequired = false} = {}) {
        const state = this.state[key];
        state.failures++;
        const delay = retryAfter ??
            (authRequired ? 300 : Math.min(300, RETRY_SECONDS * 2 ** Math.min(state.failures - 1, 5)));
        Object.assign(state, {error, rateLimited, authRequired,
            retryAt: Date.now() + delay * 1000, nextRefreshAt: Date.now() + delay * 1000});
        this._onChange();
    }

    destroy() {
        this._destroyed = true;
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        for (const timer of Object.values(this._changeTimers))
            GLib.source_remove(timer);
        for (const monitor of this._monitors)
            monitor.cancel();
        this._network.disconnect(this._networkId);
        Gio.DBus.system.signal_unsubscribe(this._resumeId);
        for (const key of Object.keys(this.state))
            this._cancel(key);
        this._session.abort();
        this._session = null;
    }
}
