import {LIMITS} from './extensionState.js';

// What a newly rendered state does to the live card. `current` is the offer
// on screen from this extension (or null), `seen` the ids already decided,
// `lastShownAt` when this extension last showed a new id, `canShow` whether
// Notchboard's visibility rules allow an offer right now.
//
// `now` is when the document arrived, not when it is rendered, so the
// render throttle never eats into the gap; LIMITS.offerGapSlackMs absorbs
// bus delivery jitter. An id `seen` cannot remember because the set is full
// is suppressed (`overflow`), never shown.
export function planOffer({offer: next, current, seen, lastShownAt, now, canShow, initial = false}) {
    if (!next)
        return current ? {action: 'withdraw'} : {action: 'none'};
    if (current && current.id === next.id)
        return {action: 'update'};
    if (seen.has(next.id, now))
        return current ? {action: 'withdraw'} : {action: 'none'};
    if (seen.full?.(now))
        return {action: 'suppress', withdraw: !!current, overflow: true};
    // An offer already published when Notchboard starts (or hot reloads) was
    // decided by the previous runtime; it is never replayed.
    if (initial)
        return {action: 'skip', withdraw: !!current};
    if (!canShow || now - lastShownAt < LIMITS.offerGapMs - LIMITS.offerGapSlackMs)
        return {action: 'suppress', withdraw: !!current};
    return {action: 'show', replace: !!current};
}

// The offer ids an extension has had decided (shown, suppressed or skipped).
// Each is remembered for LIMITS.seenMs; at most LIMITS.seenIds are kept. A
// full set never forgets early: until entries age out, every unknown id is
// treated as refused, so no id can become eligible again by being pushed
// out. `key` maps an id to what is stored (Notchboard stores a digest, so
// long ids cost no more than short ones).
export class SeenOffers {
    constructor({cap = LIMITS.seenIds, ttlMs = LIMITS.seenMs, key = id => id} = {}) {
        this._cap = cap;
        this._ttl = ttlMs;
        this._key = key;
        this._at = new Map();
    }

    _expire(now) {
        // Insertion order is time order, so expired entries are at the front.
        for (const [key, at] of this._at) {
            if (now - at < this._ttl)
                break;
            this._at.delete(key);
        }
    }

    has(id, now) {
        this._expire(now);
        return this._at.has(this._key(id));
    }

    full(now) {
        this._expire(now);
        return this._at.size >= this._cap;
    }

    // False when the set is full and the id could not be remembered.
    add(id, now) {
        this._expire(now);
        const key = this._key(id);
        if (this._at.has(key))
            return true;
        if (this._at.size >= this._cap)
            return false;
        this._at.set(key, now);
        return true;
    }

    get size() {
        return this._at.size;
    }
}
