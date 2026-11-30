// The built-in AI usage rings. The suite points both sign-in directories at
// empty folders, so nothing is ever requested; readings are injected instead.
const HOUR = 3600e3;

function reading(service, key, usage, extra = {}) {
    // A far-off next refresh keeps the service from reading the (absent) sign-in.
    Object.assign(service.state[key], {usage, missing: false, error: null, authRequired: false,
        updatedAt: Date.now(), lastAttemptAt: Date.now(), nextRefreshAt: Date.now() + 3600e3,
        request: null, ...extra});
}

export async function checkAiUsage({desktop, wait, check, capture, clickActor}) {
    const ai = desktop.aiUsage;
    const service = ai.service;
    check(desktop.notch.contains(ai.button), 'AI usage lives in the notch');
    check(!ai.button.visible && service.providers.join() === 'claude,codex',
        `Without any sign-in the AI usage rings stay out of view: visible=${ai.button.visible}`);

    const now = Date.now();
    reading(service, 'claude', {plan: 'Max', limits: [
        {label: 'Session · 5h', percent: 19, resetsAt: now + 2 * HOUR, windowSeconds: 5 * 3600, reached: false, primary: true},
        {label: 'Weekly', percent: 36, resetsAt: now + 80 * HOUR, windowSeconds: 7 * 86400, reached: false, primary: true},
        {label: 'Weekly · Opus', percent: 28, resetsAt: now + 80 * HOUR, windowSeconds: 7 * 86400, reached: false, primary: false},
    ]});
    reading(service, 'codex', {plan: 'Pro', limits: [
        {label: 'Session · 5h', percent: 78, resetsAt: now + 0.8 * HOUR, windowSeconds: 5 * 3600, reached: false, primary: true},
        {label: 'Weekly', percent: 12, resetsAt: now + 100 * HOUR, windowSeconds: 7 * 86400, reached: false, primary: true},
    ]});
    ai._render();
    await wait(100);
    const {claude, codex} = ai._items;
    check(ai.button.visible && claude.item.visible && codex.item.visible,
        'Signed-in providers appear in the notch');
    check(claude.value.text === '64%' && claude.gauge.value > 0.6 && claude.gauge.value < 0.7 && !claude.detail.visible,
        `Claude shows what is left in its tightest main window: ${claude.value.text} ring=${claude.gauge.value}`);
    check(codex.value.text === '22%' && codex.value.has_style_class_name('high') && codex.detail.visible &&
        /^· \d+m$/.test(codex.detail.text),
    `A low window turns amber and counts down to its reset: ${codex.value.text} ${codex.detail.text}`);
    check(ai.button.accessible_name === 'AI usage: Claude 64%, Codex 22%',
        `The button names both readings: ${ai.button.accessible_name}`);
    const [claudeX] = claude.item.get_transformed_position();
    const [clockX] = desktop._clockLabel.get_transformed_position();
    const [bellX] = desktop.bell.button.get_transformed_position();
    check(clockX < claudeX && claudeX < bellX, 'Rings sit between the clock and the bell');

    await clickActor(ai.button);
    await wait(300);
    check(ai.menu.isOpen && !desktop.expanded && ai.button.has_style_pseudo_class('checked'),
        'Clicking the rings drops the usage card with the drawer closed');
    const sections = ai._sections.get_children();
    const rows = section => section.get_children().filter(child => child.has_style_class_name?.('notchboard-ai-row'));
    check(sections.length === 2 && rows(sections[0]).length === 3 && rows(sections[1]).length === 2,
        `The card lists every window per provider: ${sections.map(s => rows(s).length)}`);
    const paceTicks = sections.flatMap(rows).filter(row =>
        row.get_children()[1].get_children().some(child => child.has_style_class_name('notchboard-ai-pace')));
    check(paceTicks.length === 5, `Each window with a known length shows a pace tick: ${paceTicks.length}`);
    check(rows(sections[0])[2].opacity < 255, 'Per-model windows sit back behind the main ones');
    await capture('ai-usage');
    ai.menu.close();
    await wait(300);

    // Reaching a limit glows once, then reads "Limit".
    reading(service, 'claude', {plan: 'Max', limits: [
        {label: 'Session · 5h', percent: 100, resetsAt: now + HOUR, windowSeconds: 5 * 3600, reached: true, primary: true},
    ]});
    ai._render();
    check(claude.value.text === 'Limit' && claude.value.has_style_class_name('critical') &&
        desktop.notch.has_style_class_name('alert'),
    `A reached limit reads Limit in red with the island's alert glow: ${claude.value.text}`);
    await wait(1000);

    // Turning a provider off in settings removes it from the notch.
    const settings = desktop.owner._settings;
    settings.set_strv('ai-usage', ['codex']);
    await wait(100);
    check(!claude.item.visible && codex.item.visible, 'A provider turned off in settings leaves the notch');
    settings.set_strv('ai-usage', []);
    await wait(100);
    check(!ai.button.visible, 'An empty provider list hides AI usage entirely');
    settings.reset('ai-usage');
    for (const key of ['claude', 'codex'])
        Object.assign(service.state[key], {usage: null, missing: true});
    ai._render();
    await wait(100);
    check(!ai.button.visible, 'AI usage hides again once the readings are gone');
}
