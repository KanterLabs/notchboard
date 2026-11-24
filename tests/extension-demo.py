#!/usr/bin/env python3
"""A tiny Notchboard extension: a row of job dots in the notch, a panel that
lists the jobs, and a live card each time a job finishes.

It is an ordinary session D-Bus service (docs/EXTENSIONS.md). To try it,
use a development Shell, never your own session, for example the isolated
one `make test-shell` starts (tests/shell.sh shows how it is set up):

    # inside that Shell's session bus and XDG_DATA_HOME:
    python3 tests/extension-demo.py --manifest \
        > "$XDG_DATA_HOME/notchboard/extensions/dev.kanterlabs.NotchboardDemo.json"
    gsettings --schemadir <notchboard>/schemas set org.gnome.shell.extensions.notchboard \
        extensions "['dev.kanterlabs.NotchboardDemo']"
    python3 tests/extension-demo.py

The integration suite runs it the same way. Stop it with Ctrl+C; its chip
disappears with it.
"""
import json
import sys

from gi.repository import Gio, GLib

NAME = 'dev.kanterlabs.NotchboardDemo'
PATH = '/dev/kanterlabs/NotchboardDemo'
IFACE = 'dev.kanterlabs.Notchboard.Extension1'
XML = f'''<node><interface name="{IFACE}">
  <property name="State" type="s" access="read"/>
  <method name="Activate"><arg type="s" name="id" direction="in"/><arg type="s" name="value" direction="in"/></method>
</interface></node>'''
MANIFEST = {'id': NAME, 'name': 'Job dots demo', 'bus-name': NAME, 'object-path': PATH,
            'surfaces': ['chip', 'panel', 'offer', 'actions'],
            'exec': ['python3', 'tests/extension-demo.py']}

jobs = [{'name': 'Build', 'progress': 0.0}, {'name': 'Tests', 'progress': 0.0},
        {'name': 'Deploy', 'progress': 0.0}]
paused = False
card = None
finished = 0
connection = None


def kind(job, index):
    if job['progress'] >= 1:
        return 'good'
    running = next((i for i, j in enumerate(jobs) if j['progress'] < 1), None)
    return 'run' if index == running else 'queued'


def state():
    document = {
        'chip': {'where': 'notch', 'dots': [kind(job, i) for i, job in enumerate(jobs)],
                 'label': f'Jobs: {sum(job["progress"] >= 1 for job in jobs)} of {len(jobs)} done'},
        'panel': {'title': 'Jobs', 'items': [
            *({'type': 'row', 'id': f'job-{i}', 'ring': min(job['progress'], 1.0), 'title': job['name'],
               'subtitle': 'Done' if job['progress'] >= 1 else f'{round(job["progress"] * 100)}%',
               'tone': 'good' if job['progress'] >= 1 else 'normal'} for i, job in enumerate(jobs)),
            {'type': 'separator'},
            {'type': 'toggle', 'id': 'pause', 'label': 'Pause jobs', 'value': paused},
            {'type': 'pills', 'pills': [{'id': 'restart', 'label': 'Restart all'},
                                        {'id': 'docs', 'label': 'Docs',
                                         'uri': 'https://github.com/KanterLabs/notchboard'}]},
        ]},
        'actions': [{'id': 'restart', 'name': 'Restart jobs', 'keywords': 'demo build', 'about': 'Job dots demo',
                     'icon': 'view-refresh-symbolic'}],
    }
    if card:
        document['offer'] = card
    return json.dumps(document)


def publish():
    if connection:
        connection.emit_signal(None, PATH, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
                               GLib.Variant('(sa{sv}as)', (IFACE, {'State': GLib.Variant('s', state())}, [])))


def tick():
    global card, finished
    if not paused:
        for job in jobs:
            if job['progress'] < 1:
                job['progress'] = round(min(1.0, job['progress'] + 0.05), 2)
                if job['progress'] >= 1:
                    finished += 1
                    card = {'id': f'done-{finished}', 'icon': 'object-select-symbolic', 'tone': 'good',
                            'title': f'{job["name"]} finished', 'text': 'Job dots demo', 'seconds': 6,
                            'progress': sum(j['progress'] >= 1 for j in jobs) / len(jobs)}
                break
        else:
            for job in jobs:
                job['progress'] = 0.0
    publish()
    return True


def on_call(_connection, _sender, _path, _iface, method, parameters, invocation):
    global paused, card
    item, value = parameters.unpack()
    print(f'Activate {item} {value}', flush=True)
    if item == 'pause':
        paused = json.loads(value)
    elif item == 'restart':
        for job in jobs:
            job['progress'] = 0.0
    elif item == 'notchboard.offer' and json.loads(value)['result'] != 'shown':
        card = None
    invocation.return_value(None)
    publish()


def on_bus(bus, _name):
    global connection
    connection = bus
    info = Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0]
    register = getattr(bus, 'register_object_with_closures2', bus.register_object)
    register(PATH, info, on_call, lambda *_: GLib.Variant('s', state()), None)


def main():
    if '--manifest' in sys.argv:
        print(json.dumps(MANIFEST, indent=2))
        return
    Gio.bus_own_name(Gio.BusType.SESSION, NAME, Gio.BusNameOwnerFlags.NONE, on_bus, None, None)
    GLib.timeout_add(500, tick)
    try:
        GLib.MainLoop().run()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
