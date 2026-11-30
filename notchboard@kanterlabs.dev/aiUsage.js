// AI plan limits: response parsing, severity, pace and wording. No GNOME
// imports, so the unit tests run it under node; aiUsageService.js fetches and
// aiUsageMenu.js draws.

export const HOUR = 3600;
export const DAY = 24 * HOUR;

// Plan limits only update every few minutes, and both services rate limit.
export const PROVIDERS = {
    claude: {name: 'Claude', icon: 'notchboard-claude-symbolic', refreshSeconds: 300, minimumSeconds: 60,
        signIn: 'Run claude to sign in again'},
    codex: {name: 'Codex', icon: 'notchboard-openai-symbolic', refreshSeconds: 60, minimumSeconds: 10,
        signIn: 'Run codex to sign in again'},
};

// A window is "low" at 25% left and "critical" at 10% or once reached.
export const HIGH_USED = 75;
export const CRITICAL_USED = 90;

export function clampPercent(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
}

export function titleCase(text) {
    return String(text ?? '')
        .replace(/[_-]+/g, ' ')
        .trim()
        .replace(/\b\w/g, c => c.toUpperCase());
}

function windowLabel(seconds) {
    if (seconds === 5 * HOUR)
        return 'Session · 5h';
    if (seconds === 7 * DAY)
        return 'Weekly';
    if (seconds && seconds % DAY === 0)
        return `${seconds / DAY}-day`;
    if (seconds && seconds % HOUR === 0)
        return `${seconds / HOUR}-hour`;
    return 'Limit';
}

const time = value => Date.parse(value ?? '') || null;

// Normalized shape: {plan, limits: [{label, percent, resetsAt, windowSeconds,
// reached, primary}]}, where percent is the share used and resetsAt is in ms.
export function parseClaude(data, credentials = null) {
    const limits = [];
    if (Array.isArray(data?.limits) && data.limits.length > 0) {
        for (const limit of data.limits) {
            let label;
            if (limit.kind === 'session')
                label = 'Session · 5h';
            else if (limit.kind === 'weekly_all')
                label = 'Weekly';
            else if (limit.scope?.model?.display_name)
                label = `Weekly · ${limit.scope.model.display_name}`;
            else
                label = titleCase(limit.kind);
            limits.push({
                label,
                percent: clampPercent(limit.percent),
                resetsAt: time(limit.resets_at),
                windowSeconds: limit.kind === 'session' ? 5 * HOUR
                    : String(limit.kind ?? '').startsWith('weekly') ? 7 * DAY : null,
                reached: limit.severity === 'exceeded' || limit.severity === 'critical',
                primary: limit.kind === 'session' || limit.kind === 'weekly_all',
            });
        }
    } else {
        const windows = [
            ['five_hour', 'Session · 5h', 5 * HOUR, true],
            ['seven_day', 'Weekly', 7 * DAY, true],
            ['seven_day_opus', 'Weekly · Opus', 7 * DAY, false],
            ['seven_day_sonnet', 'Weekly · Sonnet', 7 * DAY, false],
        ];
        for (const [key, label, windowSeconds, primary] of windows) {
            const win = data?.[key];
            if (!win)
                continue;
            limits.push({label, percent: clampPercent(win.utilization), resetsAt: time(win.resets_at),
                windowSeconds, reached: false, primary});
        }
    }
    const tier = credentials?.claudeAiOauth?.subscriptionType;
    return {plan: tier ? titleCase(tier) : null, limits};
}

export function parseCodex(data) {
    const limits = [];
    const addWindows = (rateLimit, suffix, primary) => {
        for (const win of [rateLimit?.primary_window, rateLimit?.secondary_window]) {
            if (!win)
                continue;
            const base = windowLabel(win.limit_window_seconds);
            limits.push({
                label: suffix ? `${base} · ${suffix}` : base,
                percent: clampPercent(win.used_percent),
                resetsAt: win.reset_at ? win.reset_at * 1000 : null,
                windowSeconds: Number(win.limit_window_seconds) || null,
                reached: Boolean(rateLimit.limit_reached),
                primary,
            });
        }
    };
    addWindows(data?.rate_limit, null, true);
    for (const extra of data?.additional_rate_limits ?? [])
        addWindows(extra.rate_limit, extra.limit_name ?? extra.metered_feature, false);
    return {plan: data?.plan_type ? titleCase(data.plan_type) : null, limits};
}

// The request for a provider's usage, built from its local sign-in file, or
// null when that file holds no token.
export function usageRequest(key, credentials) {
    if (key === 'claude') {
        const token = credentials?.claudeAiOauth?.accessToken;
        if (!token)
            return null;
        return {
            url: 'https://api.anthropic.com/api/oauth/usage',
            headers: {'Authorization': `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20'},
            parse: data => parseClaude(data, credentials),
        };
    }
    const tokens = credentials?.tokens ?? credentials;
    if (!tokens?.access_token)
        return null;
    const headers = {'Authorization': `Bearer ${tokens.access_token}`, 'User-Agent': 'codex-cli'};
    if (tokens.account_id)
        headers['ChatGPT-Account-Id'] = tokens.account_id;
    return {url: 'https://chatgpt.com/backend-api/wham/usage', headers, parse: parseCodex};
}

export function level(limit) {
    if (limit.reached || limit.percent >= CRITICAL_USED)
        return 'critical';
    if (limit.percent >= HIGH_USED)
        return 'high';
    return 'normal';
}

// The window that runs out first: the most used of the main windows.
export function headline(usage) {
    const limits = usage?.limits ?? [];
    const primary = limits.filter(l => l.primary);
    return (primary.length ? primary : limits)
        .reduce((max, l) => (!max || l.percent > max.percent || (l.reached && !max.reached) ? l : max), null);
}

// What should be left if usage were spread evenly across the window: the share
// of the window still to run. Null when the window's length or reset is unknown.
export function paceLeft(limit, now) {
    if (!limit.resetsAt || !limit.windowSeconds)
        return null;
    const remaining = (limit.resetsAt - now) / 1000;
    return Math.min(100, Math.max(0, remaining / limit.windowSeconds * 100));
}

export function formatDuration(seconds) {
    const mins = Math.round(Math.max(0, seconds) / 60);
    if (mins < 1)
        return '<1m';
    if (mins < 60)
        return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24)
        return `${hrs}h ${mins % 60}m`;
    return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}

// A countdown within a day; past that, formatDay(ms) names the day and time.
export function resetLabel(resetsAt, now, formatDay) {
    if (!resetsAt)
        return '';
    const seconds = (resetsAt - now) / 1000;
    if (seconds <= 0)
        return 'Resetting';
    return seconds < DAY ? formatDuration(seconds) : formatDay(resetsAt);
}

export function retryAfterSeconds(value, now, floor) {
    if (!value)
        return 300;
    const seconds = Number(value);
    const delay = Number.isFinite(seconds) ? seconds : (Date.parse(value) - now) / 1000;
    return Number.isFinite(delay) ? Math.max(floor, Math.ceil(delay)) : 300;
}

export function updatedText(timestamp, now) {
    if (!timestamp)
        return 'No reading yet';
    const age = (now - timestamp) / 1000;
    return age < 60 ? 'Updated just now' : `Updated ${formatDuration(age)} ago`;
}

// What a provider shows in the notch: the share left in its tightest window,
// with the time to its reset once it runs low, "Limit" once reached, and
// "Sign in" without a working sign-in. fraction is null for an empty ring.
export function compact(state, now) {
    const limit = headline(state.usage);
    if (!limit) {
        if (state.authRequired)
            return {text: 'Sign in', detail: '', fraction: null, level: 'dim', limit: null};
        return {text: '–', detail: '', fraction: null, level: 'dim', limit: null};
    }
    const left = Math.round(100 - limit.percent);
    const tone = level(limit);
    const reset = limit.resetsAt && limit.resetsAt > now ? formatDuration((limit.resetsAt - now) / 1000) : '';
    const text = limit.reached ? 'Limit' : `${left}%`;
    const detail = tone !== 'normal' ? reset : '';
    return {text, detail, fraction: limit.reached ? 0 : left / 100, level: tone, limit,
        stale: Boolean(state.error)};
}
