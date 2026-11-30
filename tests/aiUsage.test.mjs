import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
const source = await readFile(new URL('../notchboard@kanterlabs.dev/aiUsage.js', import.meta.url), 'utf8');
const ai = await import(`data:text/javascript,${encodeURIComponent(source)}`);

const NOW = Date.parse('2026-11-29T12:00:00Z');
const iso = hours => new Date(NOW + hours * 3600e3).toISOString();

test('Claude limits list: session and weekly are primary, per-model weekly is not', () => {
    const usage = ai.parseClaude({limits: [
        {kind: 'session', percent: 19, resets_at: iso(2)},
        {kind: 'weekly_all', percent: 36, resets_at: iso(80)},
        {kind: 'weekly_model', percent: 28, resets_at: iso(80), scope: {model: {display_name: 'Opus'}}},
        {kind: 'weekly_all', percent: 101, severity: 'exceeded'},
    ]}, {claudeAiOauth: {subscriptionType: 'max'}});
    assert.equal(usage.plan, 'Max');
    assert.deepEqual(usage.limits.map(l => [l.label, l.primary, l.windowSeconds]), [
        ['Session · 5h', true, 5 * 3600],
        ['Weekly', true, 7 * 86400],
        ['Weekly · Opus', false, 7 * 86400],
        ['Weekly', true, 7 * 86400],
    ]);
    assert.equal(usage.limits[0].resetsAt, NOW + 2 * 3600e3);
    assert.equal(usage.limits[3].percent, 100);
    assert.equal(usage.limits[3].reached, true);
});

test('older Claude responses with utilization windows still parse', () => {
    const usage = ai.parseClaude({five_hour: {utilization: 40, resets_at: iso(1)},
        seven_day: {utilization: 10, resets_at: null}, seven_day_opus: {utilization: 5}});
    assert.equal(usage.plan, null);
    assert.deepEqual(usage.limits.map(l => [l.label, l.percent, l.primary]),
        [['Session · 5h', 40, true], ['Weekly', 10, true], ['Weekly · Opus', 5, false]]);
    assert.equal(usage.limits[1].resetsAt, null);
});

test('Codex windows take their labels and lengths from the response', () => {
    const usage = ai.parseCodex({plan_type: 'pro',
        rate_limit: {limit_reached: false,
            primary_window: {used_percent: 37, limit_window_seconds: 18000, reset_at: NOW / 1000 + 600},
            secondary_window: {used_percent: 12, limit_window_seconds: 604800, reset_at: NOW / 1000 + 86400 * 3}},
        additional_rate_limits: [{limit_name: 'GPT-5 Codex', rate_limit: {limit_reached: true,
            primary_window: {used_percent: 100, limit_window_seconds: 7200}}}]});
    assert.equal(usage.plan, 'Pro');
    assert.deepEqual(usage.limits.map(l => [l.label, l.percent, l.primary, l.reached]), [
        ['Session · 5h', 37, true, false],
        ['Weekly', 12, true, false],
        ['2-hour · GPT-5 Codex', 100, false, true],
    ]);
    assert.equal(usage.limits[0].resetsAt, NOW + 600e3);
});

test('requests are built only from a sign-in that holds a token', () => {
    assert.equal(ai.usageRequest('claude', {}), null);
    assert.equal(ai.usageRequest('codex', {tokens: {}}), null);
    const claude = ai.usageRequest('claude', {claudeAiOauth: {accessToken: 'a'}});
    assert.equal(claude.headers.Authorization, 'Bearer a');
    const codex = ai.usageRequest('codex', {tokens: {access_token: 'b', account_id: 'c'}});
    assert.equal(codex.headers['ChatGPT-Account-Id'], 'c');
    assert.equal(ai.usageRequest('codex', {access_token: 'd'}).headers.Authorization, 'Bearer d');
});

test('the headline is the most used main window, and a reached one wins', () => {
    const limits = [
        {label: 'a', percent: 30, primary: true},
        {label: 'b', percent: 60, primary: true},
        {label: 'c', percent: 95, primary: false},
    ];
    assert.equal(ai.headline({limits}).label, 'b');
    assert.equal(ai.headline({limits: [limits[2]]}).label, 'c');
    assert.equal(ai.headline({limits: []}), null);
    assert.equal(ai.headline(null), null);
});

test('levels turn amber at 25% left and red at 10% or once reached', () => {
    assert.equal(ai.level({percent: 74}), 'normal');
    assert.equal(ai.level({percent: 75}), 'high');
    assert.equal(ai.level({percent: 90}), 'critical');
    assert.equal(ai.level({percent: 20, reached: true}), 'critical');
});

test('pace is the share of the window still to run', () => {
    const limit = {resetsAt: NOW + 3600e3, windowSeconds: 4 * 3600};
    assert.equal(ai.paceLeft(limit, NOW), 25);
    assert.equal(ai.paceLeft({...limit, resetsAt: NOW - 1}, NOW), 0);
    assert.equal(ai.paceLeft({...limit, windowSeconds: 1800}, NOW), 100);
    assert.equal(ai.paceLeft({resetsAt: null, windowSeconds: 1}, NOW), null);
    assert.equal(ai.paceLeft({resetsAt: NOW, windowSeconds: null}, NOW), null);
});

test('resets read as a countdown within a day and as a day past that', () => {
    const day = () => 'Thu 9:00';
    assert.equal(ai.resetLabel(null, NOW, day), '');
    assert.equal(ai.resetLabel(NOW - 1, NOW, day), 'Resetting');
    assert.equal(ai.resetLabel(NOW + 20e3, NOW, day), '<1m');
    assert.equal(ai.resetLabel(NOW + 48 * 60e3, NOW, day), '48m');
    assert.equal(ai.resetLabel(NOW + (2 * 60 + 14) * 60e3, NOW, day), '2h 14m');
    assert.equal(ai.resetLabel(NOW + 30 * 3600e3, NOW, day), 'Thu 9:00');
});

test('the notch shows what is left, adds the reset once low, and never invents a number', () => {
    const state = (percent, extra = {}) => ({usage: {limits: [{percent, primary: true,
        resetsAt: NOW + 48 * 60e3, ...extra}]}, error: null});
    assert.deepEqual(ai.compact(state(19), NOW).text, '81%');
    assert.equal(ai.compact(state(19), NOW).detail, '');
    assert.equal(ai.compact(state(19), NOW).fraction, 0.81);
    const low = ai.compact(state(78), NOW);
    assert.deepEqual([low.text, low.detail, low.level], ['22%', '48m', 'high']);
    const reached = ai.compact(state(100, {reached: true}), NOW);
    assert.deepEqual([reached.text, reached.fraction, reached.level], ['Limit', 0, 'critical']);
    assert.deepEqual(ai.compact({usage: null, authRequired: true}, NOW).text, 'Sign in');
    const loading = ai.compact({usage: null}, NOW);
    assert.deepEqual([loading.text, loading.fraction], ['–', null]);
    assert.equal(ai.compact({...state(10), error: 'Offline'}, NOW).stale, true);
});

test('retry hints accept seconds or a date and never go below the floor', () => {
    assert.equal(ai.retryAfterSeconds(null, NOW, 15), 300);
    assert.equal(ai.retryAfterSeconds('0', NOW, 15), 15);
    assert.equal(ai.retryAfterSeconds('120', NOW, 15), 120);
    assert.equal(ai.retryAfterSeconds(new Date(NOW + 90e3).toUTCString(), NOW, 15), 90);
    assert.equal(ai.retryAfterSeconds('soon', NOW, 15), 300);
});
