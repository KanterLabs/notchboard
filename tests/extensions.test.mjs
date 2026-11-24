import test from 'node:test';
import assert from 'node:assert/strict';
import {LIMITS, SURFACES, chipText, parseState, isWebUri, isBusName,
    isObjectPath} from '../notchboard@kanterlabs.dev/extensionState.js';

const state = document => parseState(JSON.stringify(document));
const ok = document => {
    const result = state(document);
    assert.ok(result.ok, result.error);
    return result.state;
};
const rejected = (document, pattern) => {
    const result = typeof document === 'string' ? parseState(document) : state(document);
    assert.equal(result.ok, false, `accepted ${JSON.stringify(document)}`);
    if (pattern)
        assert.match(result.error, pattern);
};
const chip = extra => ({chip: {where: 'notch', label: 'Focus', icon: 'alarm-symbolic', ...extra}});
const panel = (...items) => ({panel: {title: 'Focus', items}});
const offer = extra => ({offer: {id: 'a', title: 'Done', ...extra}});

test('an empty or blank document shows nothing', () => {
    for (const text of ['', '  ', '{}', '{"chip": null, "panel": null}']) {
        const result = parseState(text);
        assert.ok(result.ok);
        assert.deepEqual(result.state, {chip: null, panel: null, offer: null, actions: []});
    }
});

test('documents that are not a JSON object, or too large, are dropped whole', () => {
    rejected('{', /not JSON/);
    rejected('[]', /object/);
    rejected('"chip"', /object/);
    rejected('null', /object/);
    assert.equal(parseState(null).ok, false);
    const big = JSON.stringify({chip: {where: 'notch', label: 'x'.repeat(LIMITS.stateBytes), icon: 'a-symbolic'}});
    rejected(big, /larger than 16384 bytes/);
    // The limit counts bytes, not characters.
    const wide = JSON.stringify({x: '€'.repeat(5500)});
    assert.ok(wide.length < LIMITS.stateBytes);
    rejected(wide, /larger/);
    assert.ok(parseState(JSON.stringify({x: 'a'.repeat(LIMITS.stateBytes - 20)})).ok);
});

test('surfaces the manifest does not list, and unknown keys, are ignored', () => {
    const document = {...chip(), ...panel(), ...offer(), actions: [{id: 'go', name: 'Go'}], attention: true};
    const result = parseState(JSON.stringify(document), ['chip']);
    assert.ok(result.ok);
    assert.equal(result.state.chip.label, 'Focus');
    assert.equal(result.state.panel, null);
    assert.equal(result.state.offer, null);
    assert.deepEqual(result.state.actions, []);
    // Even an invalid section is ignored when its surface was not granted.
    assert.ok(parseState(JSON.stringify({chip: {where: 'nowhere'}}), ['panel']).ok);
    assert.ok(state({chip: {...chip().chip, future: 1}}).ok);
});

test('chips: where, label, icon, text, ring, badge and tone', () => {
    const shown = ok(chip({text: '18:42', ring: 0.25, badge: 3, tone: 'good'})).chip;
    assert.deepEqual(shown, {where: 'notch', label: 'Focus', tone: 'good', icon: 'alarm-symbolic',
        text: '18:42', ring: 0.25, dots: undefined, badge: 3});
    assert.equal(ok(chip({tone: undefined})).chip.tone, 'normal');
    assert.equal(ok(chip({ring: 'busy'})).chip.ring, 'busy');
    assert.equal(ok({chip: {where: 'corner', label: 'Up', text: 'up'}}).chip.where, 'corner');
    assert.equal(ok({chip: {where: 'notch', label: 'R', ring: 0}}).chip.ring, 0);
    assert.equal(ok(chip({text: '123456789012'})).chip.text, '123456789012');
    assert.equal(ok(chip({text: '🍅🍅🍅🍅🍅🍅🍅🍅🍅🍅🍅🍅'})).chip.text.length, 24);
    assert.equal(ok(chip({badge: 0})).chip.badge, 0);
    assert.equal(ok(chip({badge: 99})).chip.badge, 99);
    rejected(chip({where: 'top'}), /chip.where/);
    rejected({chip: {label: 'x', icon: 'a-symbolic'}}, /chip.where/);
    rejected({chip: {where: 'notch', icon: 'a-symbolic'}}, /chip.label/);
    rejected(chip({label: '  '}), /chip.label/);
    rejected(chip({text: 5}), /chip.text/);
    rejected(chip({ring: 1.5}), /chip.ring/);
    rejected(chip({ring: -0.1}), /chip.ring/);
    rejected(chip({ring: 'spin'}), /chip.ring/);
    rejected(chip({badge: 100}), /badge/);
    rejected(chip({badge: 1.5}), /badge/);
    rejected(chip({badge: -1}), /badge/);
    rejected(chip({tone: 'red'}), /chip.tone/);
    rejected(chip({icon: 'alarm'}), /symbolic/);
    rejected(chip({icon: '/home/me/icon.png-symbolic'}), /symbolic/);
    rejected({chip: {where: 'notch', label: 'Nothing'}}, /needs an icon, text, ring or dots/);
    rejected({chip: 'notch'}, /chip must be an object/);
});

test('chip text longer than 12 code points is cut to 11 and an ellipsis', () => {
    assert.equal(ok(chip({text: '1234567890123'})).chip.text, '12345678901…');
    assert.equal(ok(chip({text: 'x'.repeat(5000)})).chip.text, `${'x'.repeat(11)}…`);
    assert.equal(ok(chip({text: '🍅'.repeat(13)})).chip.text, `${'🍅'.repeat(11)}…`);
    assert.equal(ok(chip({text: `${'🍅'.repeat(12)}a`})).chip.text, `${'🍅'.repeat(11)}…`);
    assert.equal(ok(chip({text: '🍅'.repeat(12)})).chip.text, '🍅'.repeat(12));
    for (const text of ['a'.repeat(13), '€'.repeat(40), '🍅'.repeat(30), `${'é'.repeat(12)}🍅`])
        assert.equal([...chipText(text)].length, 12, text);
    assert.equal(chipText(undefined), undefined);
    assert.equal(chipText(''), '');
});

test('a chip with dots shows only the dots', () => {
    const shown = ok(chip({text: 'hi', ring: 0.5, dots: ['run', 'queued', 'low', 'good'], badge: 2})).chip;
    assert.deepEqual(shown.dots, ['run', 'queued', 'low', 'good']);
    assert.equal(shown.icon, undefined);
    assert.equal(shown.text, undefined);
    assert.equal(shown.ring, undefined);
    assert.equal(shown.badge, 2);
    assert.equal(ok({chip: {where: 'notch', label: 'Jobs', dots: Array(8).fill('run')}}).chip.dots.length, 8);
    rejected(chip({dots: []}), /dots/);
    rejected(chip({dots: Array(9).fill('run')}), /dots/);
    rejected(chip({dots: ['run', 'busy']}), /dots\[1\]/);
    rejected(chip({dots: 'run'}), /dots/);
});

test('panel: every element type with its fields and defaults', () => {
    const {panel: shown} = ok(panel(
        {type: 'row', id: 'r', icon: 'go-next-symbolic', title: 'Row', subtitle: 'Sub', hint: '2m', tone: 'low',
            uri: 'https://example.com/r'},
        {type: 'row', ring: 'busy', title: 'Busy row'},
        {type: 'row', ring: 0.3, title: 'Ring row'},
        {type: 'toggle', id: 't', label: 'Quiet', value: true},
        {type: 'slider', id: 's', label: 'Level', icon: 'audio-volume-high-symbolic', value: 0.4},
        {type: 'tiles', tiles: [{id: 'p', label: 'Pause', icon: 'media-playback-pause-symbolic'},
            {id: 'w', label: 'Web', icon: 'web-browser-symbolic', uri: 'http://example.com'}]},
        {type: 'gauges', gauges: [{label: 'L', value: 0.8, charging: true}, {label: 'R', value: 0.1, tone: 'low'}]},
        {type: 'pills', pills: [{id: 'settings', label: 'Settings'}, {id: 'web', label: 'Web', uri: 'https://a.b/'}]},
        {type: 'text', text: 'Hello', tone: 'dim'},
        {type: 'separator'},
    ));
    assert.equal(shown.title, 'Focus');
    assert.deepEqual(shown.items.map(item => item.type),
        ['row', 'row', 'row', 'toggle', 'slider', 'tiles', 'gauges', 'pills', 'text', 'separator']);
    assert.deepEqual(shown.items[0], {type: 'row', id: 'r', icon: 'go-next-symbolic', ring: undefined, title: 'Row',
        subtitle: 'Sub', hint: '2m', tone: 'low', uri: 'https://example.com/r'});
    assert.equal(shown.items[1].ring, 'busy');
    assert.equal(shown.items[1].tone, 'normal');
    assert.equal(shown.items[1].id, undefined);
    assert.deepEqual(shown.items[6].gauges, [{label: 'L', value: 0.8, tone: 'normal', charging: true},
        {label: 'R', value: 0.1, tone: 'low', charging: false}]);
    assert.equal(shown.items[8].tone, 'dim');
    assert.ok(ok(panel()).panel.items.length === 0);
    assert.equal(ok(panel(...Array(12).fill({type: 'separator'}))).panel.items.length, 12);
});

test('panel: rejected elements and limits', () => {
    rejected({panel: {items: []}}, /panel.title/);
    rejected({panel: {title: 'x'}}, /panel.items/);
    rejected(panel(...Array(13).fill({type: 'separator'})), /panel.items/);
    rejected(panel({type: 'image'}), /items\[0\].type/);
    rejected(panel({type: 'constructor'}), /items\[0\].type/);
    rejected(panel({type: ['row'], title: 'x'}), /items\[0\].type/);
    rejected(panel({type: 1}), /items\[0\].type/);
    rejected(panel({type: null}), /items\[0\].type/);
    rejected(panel({type: {toString: null, valueOf: null}}), /items\[0\].type/);
    rejected(panel('row'), /items\[0\] must be an object/);
    rejected(panel({type: 'row'}), /title/);
    rejected(panel({type: 'row', title: 'x', icon: 'a-symbolic', ring: 0.5}), /both icon and ring/);
    rejected(panel({type: 'row', title: 'x', uri: 'file:///etc/passwd'}), /http or https/);
    rejected(panel({type: 'row', title: 'x', id: 'notchboard.panel'}), /reserved/);
    rejected(panel({type: 'toggle', label: 'x', value: true}), /\.id/);
    rejected(panel({type: 'toggle', id: 't', label: 'x', value: 1}), /true or false/);
    rejected(panel({type: 'slider', id: 's', label: 'x', value: 2}), /value/);
    rejected(panel({type: 'slider', id: 's', label: 'x'}), /value/);
    rejected(panel({type: 'tiles', tiles: []}), /tiles/);
    rejected(panel({type: 'tiles', tiles: Array(5).fill({id: 'a', label: 'a', icon: 'a-symbolic'})}), /tiles/);
    rejected(panel({type: 'tiles', tiles: [{id: 'a', label: 'a'}]}), /icon/);
    rejected(panel({type: 'gauges', gauges: Array(4).fill({label: 'a', value: 1})}), /gauges/);
    rejected(panel({type: 'gauges', gauges: [{label: 'a', value: 1, charging: 'yes'}]}), /charging/);
    rejected(panel({type: 'pills', pills: Array(4).fill({id: 'a', label: 'a'})}), /pills/);
    rejected(panel({type: 'pills', pills: [{label: 'a'}]}), /\.id/);
    rejected(panel({type: 'text'}), /text/);
    rejected(panel({type: 'text', text: 'a', tone: 'loud'}), /tone/);
});

test('offer: fields, defaults, actions and limits', () => {
    const shown = ok(offer({icon: 'emblem-ok-symbolic', text: 'Build passed', progress: 0.5, seconds: 12, tone: 'good',
        uri: 'https://ci.example/1', actions: [{id: 'open', label: 'Open'}, {id: 'web', label: 'Web', uri: 'https://x.y'}]})).offer;
    assert.deepEqual(shown, {id: 'a', icon: 'emblem-ok-symbolic', ring: undefined, title: 'Done', text: 'Build passed',
        progress: 0.5, seconds: 12, tone: 'good', uri: 'https://ci.example/1',
        actions: [{id: 'open', label: 'Open', uri: undefined}, {id: 'web', label: 'Web', uri: 'https://x.y'}]});
    const plain = ok(offer()).offer;
    assert.equal(plain.seconds, 8);
    assert.deepEqual(plain.actions, []);
    assert.equal(plain.tone, 'normal');
    assert.equal(ok(offer({progress: 'busy', ring: 'busy'})).offer.progress, 'busy');
    assert.equal(ok(offer({seconds: 3})).offer.seconds, 3);
    assert.equal(ok(offer({seconds: 30})).offer.seconds, 30);
    rejected(offer({seconds: 2}), /seconds/);
    rejected(offer({seconds: 31}), /seconds/);
    rejected(offer({seconds: '8'}), /seconds/);
    rejected(offer({id: undefined}), /offer.id/);
    rejected(offer({id: 'notchboard.offer'}), /reserved/);
    rejected(offer({id: 'notchboard.x'}), /reserved/);
    rejected(offer({id: 5}), /offer.id/);
    rejected(offer({title: ''}), /offer.title/);
    rejected(offer({progress: 2}), /progress/);
    rejected(offer({icon: 'a-symbolic', ring: 0.1}), /both icon and ring/);
    rejected(offer({actions: [{id: 'a', label: 'a'}, {id: 'b', label: 'b'}, {id: 'c', label: 'c'}]}), /actions/);
    rejected(offer({actions: [{id: 'a'}]}), /label/);
    rejected(offer({uri: 'javascript:alert(1)'}), /http or https/);
});

test('search actions', () => {
    const [action] = ok({actions: [{id: 'start', name: 'Start focus', keywords: 'pomodoro', about: '25 minutes',
        icon: 'alarm-symbolic', uri: 'https://example.com'}]}).actions;
    assert.deepEqual(action, {id: 'start', name: 'Start focus', keywords: 'pomodoro', about: '25 minutes',
        icon: 'alarm-symbolic', uri: 'https://example.com'});
    assert.equal(ok({actions: [{id: 'a', name: 'A'}]}).actions[0].keywords, '');
    assert.equal(ok({actions: []}).actions.length, 0);
    const many = n => Array.from({length: n}, (_, i) => ({id: `a${i}`, name: `Action ${i}`}));
    assert.equal(ok({actions: many(8)}).actions.length, 8);
    rejected({actions: many(9)}, /actions/);
    rejected({actions: [{id: 'a', name: 'A'}, {id: 'a', name: 'B'}]}, /repeats/);
    rejected({actions: [{name: 'A'}]}, /\.id/);
    rejected({actions: {id: 'a'}}, /actions/);
});

test('only web addresses can be opened', () => {
    for (const uri of ['https://example.com', 'http://localhost:8080/x?y=1#z', 'HTTPS://EXAMPLE.COM'])
        assert.ok(isWebUri(uri), uri);
    for (const uri of ['http://[::1]:8080/', 'https://example.com.', 'https://a-b.example/x y'.replace(' ', '%20'),
        'https://example.com/path?q=a@b', `https://a.b/${'x'.repeat(2036)}`])
        assert.ok(isWebUri(uri), uri);
    for (const uri of ['ftp://example.com', 'file:///etc', 'https://', 'https:// space', 'mailto:a@b.c',
        'https://user@host', `https://a.b/${'x'.repeat(2048)}`, 'example.com', 42,
        'https://:', 'https://[', 'https://:80', 'https://a..b', 'https://-a.b', 'https://a.b:99999',
        'https://a.b/\u0000', 'https://a.b/x\u0007y', 'https://a.b/\u007f', 'https://a.b\u0000.c', 'https://a.b/\tx',
        'https://evil.com\\@good.com', 'https://a.b#\u001b[31m', 'https:///path', 'http:/a.b'])
        assert.ok(!isWebUri(uri), JSON.stringify(uri));
});

test('parseState never throws, whatever JSON it is given', () => {
    const hostile = [
        {panel: {title: 'x', items: [{type: {toString: null, valueOf: null}}]}},
        {panel: {title: 'x', items: [{type: 'row', title: 'x', id: {toString: null}}]}},
        {panel: {title: {toString: null}, items: []}},
        {panel: {title: 'x', items: [{type: 'tiles', tiles: [{id: [], label: 'a', icon: {}}]}]}},
        {chip: {where: {toString: null}, label: 'x', icon: 'a-symbolic'}},
        {chip: {where: 'notch', label: 'x', dots: [{toString: null}]}},
        {chip: {where: 'notch', label: 'x', text: {toString: null}}},
        {chip: {where: 'notch', label: 'x', icon: 'a-symbolic', tone: ['good']}},
        {chip: {where: 'notch', label: 'x', icon: 'a-symbolic', badge: {valueOf: null}}},
        {offer: {id: 'a', title: 'x', seconds: {valueOf: null}}},
        {offer: {id: 'a', title: 'x', uri: {toString: null}}},
        {actions: [{id: 'a', name: 'A', keywords: {toString: null}}]},
        {actions: [{id: {toString: null}, name: 'A'}]},
        {chip: [], panel: 7, offer: 'x', actions: {}},
        {panel: {title: 'x', items: [{type: '__proto__'}, {type: 'hasOwnProperty'}, {type: 'toString'}]}},
    ];
    for (const document of hostile) {
        let result;
        assert.doesNotThrow(() => { result = parseState(JSON.stringify(document)); }, JSON.stringify(document));
        assert.equal(result.ok, false, JSON.stringify(document));
    }
    for (const text of ['{"__proto__": {"chip": 1}}', '{"chip": {"__proto__": {"where": "notch"}}}',
        `${'['.repeat(5000)}${']'.repeat(5000)}`, `{"a":${'['.repeat(8000)}${']'.repeat(8000)}}`, '\u0000', '{"a":"\ud800"}'])
        assert.doesNotThrow(() => parseState(text), text.slice(0, 40));
    // Any other kind of input, too.
    for (const input of [undefined, 42, {}, [], Symbol('x')])
        assert.equal(parseState(input).ok, false);
});

test('the size limit is checked on the string before any encoding', () => {
    const encoder = globalThis.TextEncoder;
    let encoded = 0;
    globalThis.TextEncoder = class extends encoder {
        encode(text) {
            encoded++;
            return super.encode(text);
        }
    };
    try {
        assert.match(parseState('x'.repeat(LIMITS.stateBytes + 1)).error, /larger/);
        assert.match(parseState(' '.repeat(10 * 1024 * 1024)).error, /larger/);
        assert.equal(encoded, 0);
    } finally {
        globalThis.TextEncoder = encoder;
    }
    // Bytes, counted exactly: 2-, 3- and 4-byte characters at the edge.
    const fill = (char, bytes) => JSON.stringify({x: char.repeat(Math.floor((LIMITS.stateBytes - 8) / bytes))});
    for (const [char, bytes] of [['é', 2], ['€', 3], ['🍅', 4]]) {
        const text = fill(char, bytes);
        assert.ok(new TextEncoder().encode(text).length <= LIMITS.stateBytes);
        assert.ok(parseState(text).ok, char);
        assert.equal(parseState(text.replace('{', `{"p":"${char.repeat(3)}",`)).ok,
            new TextEncoder().encode(text).length + 6 + 3 * bytes <= LIMITS.stateBytes, char);
    }
});
