// Kept independent of Shell so manifests and state documents can be tested
// directly. Everything an extension sends is checked here; the renderer only
// ever sees normalised documents.

export const IFACE = 'dev.kanterlabs.Notchboard.Extension1';
export const SURFACES = ['chip', 'panel', 'offer', 'actions'];
export const TONES = ['normal', 'dim', 'good', 'low'];
export const DOTS = ['run', 'queued', 'low', 'good'];
export const LIMITS = {
    stateBytes: 16 * 1024,
    renderMs: 250,
    offerGapMs: 10_000,
    // Slack on the gap above for bus delivery jitter.
    offerGapSlackMs: 500,
    // Offer ids already decided are remembered this long, up to this many.
    seenMs: 24 * 60 * 60 * 1000,
    seenIds: 4096,
    uri: 2048,
    chipText: 12,
    badge: 99,
    dots: 8,
    panelItems: 12,
    tiles: 4,
    gauges: 3,
    pills: 3,
    offerActions: 2,
    offerSeconds: [3, 30],
    offerDefaultSeconds: 8,
    actions: 8,
};

class Invalid extends Error {}
const fail = message => { throw new Invalid(message); };
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

function string(value, where, {optional = false} = {}) {
    if (value === undefined && optional)
        return undefined;
    if (typeof value !== 'string' || !value.trim())
        fail(`${where} must be a non-empty string`);
    return value;
}

function optionalString(value, where) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string')
        fail(`${where} must be a string`);
    return value || undefined;
}

// Element ids come back through Activate; notchboard.* is reserved for
// Notchboard's own lifecycle events.
function id(value, where, {optional = false} = {}) {
    if (value === undefined && optional)
        return undefined;
    string(value, where);
    if (value.startsWith('notchboard.'))
        fail(`${where} uses the reserved prefix "notchboard."`);
    return value;
}

function fraction(value, where, {busy = false} = {}) {
    if (busy && value === 'busy')
        return 'busy';
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
        fail(`${where} must be a number from 0 to 1${busy ? ' or "busy"' : ''}`);
    return value;
}

function boolean(value, where) {
    if (typeof value !== 'boolean')
        fail(`${where} must be true or false`);
    return value;
}

function oneOf(value, choices, where, fallback) {
    if (value === undefined && fallback !== undefined)
        return fallback;
    if (!choices.includes(value))
        fail(`${where} must be one of ${choices.join(', ')}`);
    return value;
}

const tone = (value, where) => oneOf(value, TONES, where, 'normal');

// Themed symbolic icons only: no files, no colour images.
function icon(value, where, {optional = true} = {}) {
    if (value === undefined && optional)
        return undefined;
    if (typeof value !== 'string' || !/^[A-Za-z0-9_.+-]+-symbolic$/.test(value))
        fail(`${where} must be a themed symbolic icon name ending in -symbolic`);
    return value;
}

// Notchboard opens web links itself; nothing else is launched. A host is a
// DNS name, an IPv4 address or a bracketed IPv6 address, with an optional
// port; no user info, whitespace or control characters anywhere.
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|\[[0-9A-Fa-f:.]{2,45}\])(?::[0-9]{1,5})?$/;
export function isWebUri(value) {
    if (typeof value !== 'string' || value.length > LIMITS.uri || /[\s\x00-\x1f\x7f]/.test(value))
        return false;
    const match = /^https?:\/\/([^/?#]*)(?:[/?#].*)?$/is.exec(value);
    if (!match || !HOST.test(match[1]))
        return false;
    const port = /:([0-9]+)$/.exec(match[1].replace(/^\[.*\]/, ''));
    return !port || Number(port[1]) <= 65535;
}

function uri(value, where) {
    if (value === undefined)
        return undefined;
    if (!isWebUri(value))
        fail(`${where} must be an http or https address`);
    return value;
}

function list(value, where, min, max) {
    if (!Array.isArray(value) || value.length < min || value.length > max)
        fail(`${where} must be a list of ${min === max ? max : `${min} to ${max}`} entries`);
    return value;
}

function entry(value, where) {
    if (!isObject(value))
        fail(`${where} must be an object`);
    return value;
}

// An icon or a ring, never both.
function artwork(value, where) {
    if (value.icon !== undefined && value.ring !== undefined)
        fail(`${where} has both icon and ring`);
    return {icon: icon(value.icon, `${where}.icon`),
        ring: value.ring === undefined ? undefined : fraction(value.ring, `${where}.ring`, {busy: true})};
}

// Chip text: at most 12 code points, the twelfth an ellipsis when cut. A
// code point is at most two UTF-16 units, so only a short prefix is split.
export function chipText(text) {
    if (text === undefined || text.length <= LIMITS.chipText)
        return text;
    if (text.length <= LIMITS.chipText * 2 && [...text].length <= LIMITS.chipText)
        return text;
    return `${[...text.slice(0, LIMITS.chipText * 2)].slice(0, LIMITS.chipText - 1).join('')}…`;
}

export function chip(value, where = 'chip', {label: fallbackLabel} = {}) {
    entry(value, where);
    const result = {
        where: oneOf(value.where, ['notch', 'corner'], `${where}.where`),
        label: value.label === undefined && fallbackLabel ? fallbackLabel : string(value.label, `${where}.label`),
        tone: tone(value.tone, `${where}.tone`),
        icon: icon(value.icon, `${where}.icon`),
        text: chipText(optionalString(value.text, `${where}.text`)),
        ring: value.ring === undefined ? undefined : fraction(value.ring, `${where}.ring`, {busy: true}),
        dots: undefined,
        badge: undefined,
    };
    if (value.dots !== undefined) {
        result.dots = list(value.dots, `${where}.dots`, 1, LIMITS.dots)
            .map((dot, index) => oneOf(dot, DOTS, `${where}.dots[${index}]`));
    }
    if (value.badge !== undefined) {
        if (!Number.isInteger(value.badge) || value.badge < 0 || value.badge > LIMITS.badge)
            fail(`${where}.badge must be a whole number from 0 to ${LIMITS.badge}`);
        result.badge = value.badge;
    }
    // A chip with dots shows only the dots.
    if (result.dots)
        result.icon = result.text = result.ring = undefined;
    else if (result.icon === undefined && result.text === undefined && result.ring === undefined)
        fail(`${where} needs an icon, text, ring or dots`);
    return result;
}

const ITEMS = {
    row(item, where) {
        return {id: id(item.id, `${where}.id`, {optional: true}), ...artwork(item, where),
            title: string(item.title, `${where}.title`),
            subtitle: optionalString(item.subtitle, `${where}.subtitle`),
            hint: optionalString(item.hint, `${where}.hint`),
            tone: tone(item.tone, `${where}.tone`), uri: uri(item.uri, `${where}.uri`)};
    },
    toggle(item, where) {
        return {id: id(item.id, `${where}.id`), label: string(item.label, `${where}.label`),
            value: boolean(item.value, `${where}.value`)};
    },
    slider(item, where) {
        return {id: id(item.id, `${where}.id`), label: string(item.label, `${where}.label`),
            icon: icon(item.icon, `${where}.icon`), value: fraction(item.value, `${where}.value`)};
    },
    tiles(item, where) {
        return {tiles: list(item.tiles, `${where}.tiles`, 1, LIMITS.tiles).map((tile, index) => {
            const at = `${where}.tiles[${index}]`;
            entry(tile, at);
            return {id: id(tile.id, `${at}.id`), label: string(tile.label, `${at}.label`),
                icon: icon(tile.icon, `${at}.icon`, {optional: false}), uri: uri(tile.uri, `${at}.uri`)};
        })};
    },
    gauges(item, where) {
        return {gauges: list(item.gauges, `${where}.gauges`, 1, LIMITS.gauges).map((gauge, index) => {
            const at = `${where}.gauges[${index}]`;
            entry(gauge, at);
            return {label: string(gauge.label, `${at}.label`), value: fraction(gauge.value, `${at}.value`),
                tone: tone(gauge.tone, `${at}.tone`),
                charging: gauge.charging === undefined ? false : boolean(gauge.charging, `${at}.charging`)};
        })};
    },
    pills(item, where) {
        return {pills: list(item.pills, `${where}.pills`, 1, LIMITS.pills).map((pill, index) => {
            const at = `${where}.pills[${index}]`;
            entry(pill, at);
            return {id: id(pill.id, `${at}.id`), label: string(pill.label, `${at}.label`),
                uri: uri(pill.uri, `${at}.uri`)};
        })};
    },
    text(item, where) {
        return {text: string(item.text, `${where}.text`), tone: tone(item.tone, `${where}.tone`)};
    },
    separator() {
        return {};
    },
};

export function panel(value, where = 'panel') {
    entry(value, where);
    const items = list(value.items, `${where}.items`, 0, LIMITS.panelItems).map((item, index) => {
        const at = `${where}.items[${index}]`;
        entry(item, at);
        const build = typeof item.type === 'string' && Object.hasOwn(ITEMS, item.type) ? ITEMS[item.type] : null;
        if (!build)
            fail(`${at}.type must be one of ${Object.keys(ITEMS).join(', ')}`);
        return {type: item.type, ...build(item, at)};
    });
    return {title: string(value.title, `${where}.title`), items};
}

export function offer(value, where = 'offer') {
    entry(value, where);
    const [low, high] = LIMITS.offerSeconds;
    if (value.seconds !== undefined && (typeof value.seconds !== 'number' || !Number.isFinite(value.seconds) ||
        value.seconds < low || value.seconds > high))
        fail(`${where}.seconds must be a number from ${low} to ${high}`);
    const actions = value.actions === undefined ? [] : list(value.actions, `${where}.actions`, 0, LIMITS.offerActions)
        .map((action, index) => {
            const at = `${where}.actions[${index}]`;
            entry(action, at);
            return {id: id(action.id, `${at}.id`), label: string(action.label, `${at}.label`),
                uri: uri(action.uri, `${at}.uri`)};
        });
    return {
        id: id(value.id, `${where}.id`), ...artwork(value, where),
        title: string(value.title, `${where}.title`), text: optionalString(value.text, `${where}.text`),
        progress: value.progress === undefined ? undefined : fraction(value.progress, `${where}.progress`, {busy: true}),
        seconds: value.seconds ?? LIMITS.offerDefaultSeconds,
        tone: tone(value.tone, `${where}.tone`), uri: uri(value.uri, `${where}.uri`), actions,
    };
}

export function actions(value, where = 'actions') {
    const seen = new Set();
    return list(value, where, 0, LIMITS.actions).map((action, index) => {
        const at = `${where}[${index}]`;
        entry(action, at);
        const result = {id: id(action.id, `${at}.id`), name: string(action.name, `${at}.name`),
            keywords: optionalString(action.keywords, `${at}.keywords`) ?? '',
            about: optionalString(action.about, `${at}.about`),
            icon: icon(action.icon, `${at}.icon`), uri: uri(action.uri, `${at}.uri`)};
        if (seen.has(result.id))
            fail(`${at}.id repeats "${result.id}"`);
        seen.add(result.id);
        return result;
    });
}

const PARSERS = {chip, panel, offer, actions};

// A state document is accepted or dropped whole. Keys for surfaces the
// manifest does not list are ignored, as are keys Notchboard doesn't know.
// Never throws: anything unexpected is reported as a dropped document too.
export function parseState(text, surfaces = SURFACES) {
    try {
        if (typeof text !== 'string')
            fail('State must be a string');
        // UTF-8 is never shorter than UTF-16, so a long string is rejected
        // before it is encoded.
        if (text.length > LIMITS.stateBytes || utf8Length(text) > LIMITS.stateBytes)
            fail(`State is larger than ${LIMITS.stateBytes} bytes`);
        let document;
        try {
            document = text.trim() ? JSON.parse(text) : {};
        } catch (error) {
            fail(`State is not JSON: ${error.message}`);
        }
        if (!isObject(document))
            fail('State must be a JSON object');
        const state = {chip: null, panel: null, offer: null, actions: []};
        for (const surface of SURFACES) {
            if (surfaces.includes(surface) && document[surface] !== undefined && document[surface] !== null)
                state[surface] = PARSERS[surface](document[surface]);
        }
        return {ok: true, state};
    } catch (error) {
        if (error instanceof Invalid)
            return {ok: false, error: error.message};
        return {ok: false, error: `State could not be read: ${error?.name ?? 'error'}`};
    }
}

function utf8Length(text) {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length &&
            (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
            bytes += 4;
            i++;
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

const BUS_NAME = /^(?=.{1,255}$)[A-Za-z_-][A-Za-z0-9_-]*(?:\.[A-Za-z_-][A-Za-z0-9_-]*)+$/;
const OBJECT_PATH = /^\/(?:[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*)?$/;
export const isBusName = value => typeof value === 'string' && BUS_NAME.test(value);
export const isObjectPath = value => typeof value === 'string' && OBJECT_PATH.test(value);
export const isExtensionId = value => typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(value);

// <data dir>/notchboard/extensions/<id>.json. `expectedId` is the file name's id.
export function parseManifest(text, expectedId) {
    try {
        let value;
        try {
            value = JSON.parse(text);
        } catch (error) {
            fail(`not JSON: ${error.message}`);
        }
        entry(value, 'manifest');
        if (!isExtensionId(value.id))
            fail('id must be letters, digits, dots, dashes and underscores');
        if (expectedId !== undefined && value.id !== expectedId)
            fail(`id "${value.id}" does not match its file name "${expectedId}.json"`);
        if (!isBusName(value['bus-name']))
            fail('bus-name must be a well-known D-Bus name');
        if (!isObjectPath(value['object-path']))
            fail('object-path must be a D-Bus object path');
        const surfaces = list(value.surfaces, 'surfaces', 0, SURFACES.length)
            .map((surface, index) => oneOf(surface, SURFACES, `surfaces[${index}]`));
        const name = string(value.name, 'name');
        const appId = optionalString(value['app-id'], 'app-id');
        if (value.exec !== undefined && (!Array.isArray(value.exec) || !value.exec.length ||
            !value.exec.every(arg => typeof arg === 'string')))
            fail('exec must be a list of strings');
        const idle = value['idle-chip'] === undefined ? null : chip(value['idle-chip'], 'idle-chip', {label: name});
        return {ok: true, manifest: {id: value.id, name, busName: value['bus-name'],
            objectPath: value['object-path'], surfaces: [...new Set(surfaces)], appId, idleChip: idle}};
    } catch (error) {
        if (error instanceof Invalid)
            return {ok: false, error: error.message};
        throw error;
    }
}
