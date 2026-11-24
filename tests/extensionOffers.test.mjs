import test from 'node:test';
import assert from 'node:assert/strict';
import {LIMITS} from '../notchboard@kanterlabs.dev/extensionState.js';
import {SeenOffers, planOffer} from '../notchboard@kanterlabs.dev/extensionOfferState.js';

test('offers are shown once per id, rate limited, updated in place and withdrawn', () => {
    const base = {seen: new Set(), lastShownAt: -Infinity, now: 100_000, canShow: true};
    const a = {id: 'a'}, b = {id: 'b'};
    assert.deepEqual(planOffer({...base, offer: null, current: null}), {action: 'none'});
    assert.deepEqual(planOffer({...base, offer: null, current: a}), {action: 'withdraw'});
    assert.deepEqual(planOffer({...base, offer: a, current: null}), {action: 'show', replace: false});
    assert.deepEqual(planOffer({...base, offer: a, current: a}), {action: 'update'});
    assert.deepEqual(planOffer({...base, offer: b, current: a}), {action: 'show', replace: true});
    assert.deepEqual(planOffer({...base, offer: a, current: null, seen: new Set(['a'])}), {action: 'none'});
    assert.deepEqual(planOffer({...base, offer: a, current: b, seen: new Set(['a'])}), {action: 'withdraw'});
    assert.deepEqual(planOffer({...base, offer: a, current: null, canShow: false}), {action: 'suppress', withdraw: false});
    assert.deepEqual(planOffer({...base, offer: b, current: a, lastShownAt: base.now - 9_000}),
        {action: 'suppress', withdraw: true});
    assert.deepEqual(planOffer({...base, offer: b, current: null, lastShownAt: base.now - 10_000}),
        {action: 'show', replace: false});
    assert.deepEqual(planOffer({...base, offer: a, current: null, initial: true}), {action: 'skip', withdraw: false});
});

test('the gap between offers allows half a second for delivery', () => {
    const base = {seen: new SeenOffers(), current: null, offer: {id: 'b'}, now: 100_000, canShow: true};
    assert.equal(planOffer({...base, lastShownAt: base.now - LIMITS.offerGapMs}).action, 'show');
    assert.equal(planOffer({...base, lastShownAt: base.now - 9_600}).action, 'show');
    assert.equal(planOffer({...base, lastShownAt: base.now - 9_500}).action, 'show');
    assert.equal(planOffer({...base, lastShownAt: base.now - 9_499}).action, 'suppress');
    assert.equal(planOffer({...base, lastShownAt: base.now - 2_000}).action, 'suppress');
});

test('seen offer ids expire by time and are never evicted into eligibility', () => {
    const day = LIMITS.seenMs;
    const seen = new SeenOffers({cap: 3});
    assert.ok(seen.add('a', 0) && seen.add('b', 10) && seen.add('c', 20));
    assert.ok(seen.full(30));
    // At the cap a new id cannot be remembered, and every id old or new is refused.
    assert.equal(seen.add('d', 30), false);
    assert.ok(seen.has('a', 30) && !seen.has('d', 30));
    const plan = planOffer({offer: {id: 'd'}, current: null, seen, lastShownAt: -Infinity, now: 30, canShow: true});
    assert.deepEqual(plan, {action: 'suppress', withdraw: false, overflow: true});
    assert.equal(planOffer({offer: {id: 'a'}, current: null, seen, lastShownAt: -Infinity, now: 30, canShow: true})
        .action, 'none');
    // The oldest ages out after a day, making room; it is then eligible again.
    assert.ok(seen.has('a', day - 1));
    assert.ok(!seen.has('a', day) && seen.has('b', day) && !seen.full(day));
    assert.ok(seen.add('d', day) && seen.full(day));
    assert.ok(!seen.has('b', day + 10) && !seen.has('c', day + 20) && seen.has('d', day + 20));
    // The defaults: a day, 4096 ids, keyed as given.
    const defaults = new SeenOffers({key: id => `#${id}`});
    for (let i = 0; i < LIMITS.seenIds; i++)
        assert.ok(defaults.add(`id-${i}`, i));
    assert.ok(defaults.full(LIMITS.seenIds) && !defaults.add('late', LIMITS.seenIds) && defaults.has('id-0', 1));
    assert.equal(defaults.size, LIMITS.seenIds);
});
