import test from 'node:test';
import assert from 'node:assert/strict';
import {SURFACES, parseManifest, isBusName, isObjectPath, isExtensionId} from '../notchboard@kanterlabs.dev/extensionState.js';

test('manifests', () => {
    const base = {id: 'dev.example.Focus', name: 'Focus timer', 'bus-name': 'dev.example.Focus',
        'object-path': '/dev/example/Focus', surfaces: ['chip', 'panel', 'offer', 'actions']};
    const parse = (extra, expected = 'dev.example.Focus') => parseManifest(JSON.stringify({...base, ...extra}), expected);
    const good = parse({'app-id': 'dev.example.Focus.desktop', exec: ['python3', 'focus.py'],
        'idle-chip': {where: 'notch', icon: 'alarm-symbolic'}});
    assert.ok(good.ok, good.error);
    assert.deepEqual(good.manifest, {id: 'dev.example.Focus', name: 'Focus timer', busName: 'dev.example.Focus',
        objectPath: '/dev/example/Focus', surfaces: SURFACES, appId: 'dev.example.Focus.desktop',
        idleChip: {where: 'notch', label: 'Focus timer', tone: 'normal', icon: 'alarm-symbolic', text: undefined,
            ring: undefined, dots: undefined, badge: undefined}});
    assert.equal(parse({'idle-chip': undefined}).manifest.idleChip, null);
    assert.deepEqual(parse({surfaces: ['chip', 'chip']}).manifest.surfaces, ['chip']);
    assert.deepEqual(parse({surfaces: []}).manifest.surfaces, []);
    const bad = (extra, pattern, expected) => {
        const result = parse(extra, expected);
        assert.equal(result.ok, false, JSON.stringify(extra));
        assert.match(result.error, pattern);
    };
    bad({id: 'other.Id'}, /does not match/);
    bad({id: '../x'}, /id must be/, '../x');
    bad({'bus-name': 'nodots'}, /bus-name/);
    bad({'bus-name': ':1.42'}, /bus-name/);
    bad({'object-path': 'dev/example'}, /object-path/);
    bad({'object-path': '/dev//example'}, /object-path/);
    bad({surfaces: ['chip', 'grid']}, /surfaces\[1\]/);
    bad({surfaces: undefined}, /surfaces/);
    bad({name: ''}, /name/);
    bad({exec: 'python3 focus.py'}, /exec/);
    bad({'idle-chip': {where: 'notch'}}, /idle-chip needs/);
    assert.equal(parseManifest('{', 'x').ok, false);
    assert.equal(parseManifest('[]', 'x').ok, false);
    assert.ok(isBusName('dev.example.Focus') && isBusName('a-b.c_d') && !isBusName('a.1b') && !isBusName('a'));
    assert.ok(isObjectPath('/') && isObjectPath('/a/b_c/D1') && !isObjectPath('/a/') && !isObjectPath('/a-b'));
});
