export const panelState = (title = 'Build passed') => ({
    chip: {where: 'notch', dots: ['good', 'run', 'queued'], label: 'Jobs'},
    panel: {title: 'Jobs', items: [
        {type: 'row', id: 'job-1', icon: 'object-select-symbolic', title, subtitle: '2 minutes ago', hint: '2m', tone: 'good'},
        {type: 'row', id: 'job-2', ring: 0.6, title: 'Tests', subtitle: '60%'},
        {type: 'row', ring: 'busy', title: 'Deploy', subtitle: 'Queued', tone: 'dim'},
        {type: 'row', id: 'logs', icon: 'web-browser-symbolic', title: 'Open logs', uri: 'https://ci.example/logs'},
        {type: 'gauges', gauges: [{label: 'CPU', value: 0.42}, {label: 'Disk', value: 0.9, tone: 'low'},
            {label: 'Battery', value: 0.7, tone: 'good', charging: true}]},
        {type: 'separator'},
        {type: 'toggle', id: 'quiet', label: 'Pause jobs', value: true},
        {type: 'slider', id: 'level', label: 'Parallelism', icon: 'system-run-symbolic', value: 0.5},
        {type: 'tiles', tiles: [{id: 'retry', label: 'Retry', icon: 'view-refresh-symbolic'},
            {id: 'stop', label: 'Stop', icon: 'media-playback-stop-symbolic'}]},
        {type: 'text', text: 'Three jobs on main. Next run at 14:00.', tone: 'dim'},
        {type: 'pills', pills: [{id: 'settings', label: 'Settings'}, {id: 'web', label: 'Web',
            uri: 'https://ci.example'}]},
    ]},
    actions: [{id: 'deploy', name: 'Deploy main', keywords: 'ship release', about: 'Test jobs',
        icon: 'send-to-symbolic'}],
});

export async function checkExtensionPanel({desktop, check, wait, clickActor, capture}, jobs, service, opened) {
    service.publish(panelState());
    await wait(400);
    check(jobs.chip.button.reactive && jobs.panel && !jobs.panel.isOpen, 'A chip with a panel is clickable');
    desktop.bell.toggle();
    await wait(300);
    jobs._chipClicked();
    await wait(300);
    check(jobs.panel.isOpen && !desktop.bell.menu.isOpen, 'Opening an extension panel closes the bell’s list');
    jobs.panel.close();
    await wait(300);
    service.calls.length = 0;
    await clickActor(jobs.chip.button);
    await wait(300);
    check(jobs.panel.isOpen && !desktop.expanded && service.called('notchboard.panel').join() === 'true',
        `Clicking the chip opens its panel, keeps the drawer shut and reports it: ${JSON.stringify(service.calls)}`);
    const panel = jobs.panel;
    check(panel.menu.actor.mapped && panel.menu.actor.has_style_class_name('notchboard-bell-menu') &&
        panel._elements.length === 11 && panel._elements.every(element => element.actor.visible),
    'The panel shows every element in the bell’s black card');
    await capture('extension-panel');
    const rows = panel._elements;
    const first = rows[0].actor;
    await clickActor(first);
    check(service.called('job-1').length === 1 && panel.isOpen, 'Clicking a row delivers its id and keeps the panel open');
    check(!rows[2].actor.reactive, 'A row without an id or address is not clickable');
    await clickActor(rows[6].actor);
    check(service.called('quiet').join() === 'false', 'A toggle delivers its new value');
    await clickActor(rows[8].actor.get_children()[1]);
    check(service.called('stop').length === 1, 'A tile delivers its id');
    rows[7].actor.get_first_child().get_first_child().value = 0.8;
    await wait(300);
    check(service.called('level').at(-1) === 0.8, `A slider delivers its value: ${service.called('level')}`);
    service.publish(panelState('Build passed again'));
    await wait(400);
    check(panel._elements[0].actor === first && first.accessible_name.startsWith('Build passed again') && panel.isOpen,
        'A new state with the same shape updates the open panel in place');
    await clickActor(rows[3].actor);
    check(opened.at(-1) === 'https://ci.example/logs' && service.called('logs').length === 1 && !panel.isOpen &&
        service.called('notchboard.panel').join() === 'true,false',
    'A row with an address is opened by Notchboard, closes the panel and still delivers its id');
    await clickActor(jobs.chip.button);
    await wait(200);
    await clickActor(desktop.bell.button);
    await wait(300);
    check(!panel.isOpen, 'Clicking another island control closes an extension panel');
    desktop.bell.menu.close();
    panel.toggle();
    await wait(200);
    desktop.bell.toggle();
    await wait(300);
    check(desktop.bell.menu.isOpen && !panel.isOpen, 'Opening the bell closes an extension panel');
    desktop.bell.menu.close();
    await wait(200);
    await clickActor(jobs.chip.button);
    await wait(200);
    desktop.toggleNotch();
    await wait(400);
    check(!panel.isOpen, 'Hiding the islands closes extension panels');
    desktop.toggleNotch();
    await wait(400);

    // Panel shapes are compared exactly: ids cannot imitate another panel.
    const collide = items => ({chip: {where: 'notch', dots: ['good'], label: 'Jobs'}, panel: {title: 'Collide', items}});
    const two = [{type: 'row', id: 'x', title: 'X'}, {type: 'row', id: 'y', title: 'Y'}];
    const one = [{type: 'row', id: 'x:0|row:y', title: 'XY'}];
    service.publish(collide(two));
    await wait(400);
    const count = () => jobs.panel?._items.get_n_children();
    check(jobs.panel?._elements.length === 2 && count() === 2, 'A two-row panel has two rows');
    service.publish(collide(one));
    await wait(400);
    check(jobs.panel._elements.length === 1 && count() === 1 && jobs.panel._elements[0].actor.accessible_name === 'XY',
        `One row whose id imitates two rows replaces them: ${count()} rows`);
    service.publish(collide(two));
    await wait(400);
    service.calls.length = 0;
    jobs.panel._elements[1]?.actor.emit('clicked', 1);
    await wait(200);
    check(jobs.panel._elements.length === 2 && count() === 2 && service.called('y').length === 1 &&
        !service.called('x:0|row:y').length, `…and two rows replace it again, each with its own id: ${count()} rows`);
    service.publish(collide([{type: 'row', id: 'z', icon: 'no-such-icon-symbolic', title: 'No icon'},
        {type: 'tiles', tiles: [{id: 't', label: 'T', icon: 'no-such-icon-symbolic'}]}]));
    await wait(400);
    const [noIconRow, noIconTiles] = jobs.panel._elements;
    check(!noIconRow.actor.get_child().get_first_child().visible &&
        !noIconTiles.actor.get_first_child()._icon.visible, 'Row and tile icons the theme lacks are left out');
    service.publish(panelState());
    await wait(400);
}
