"""Developer-only lifecycle check; Python is not shipped or required by users."""
import argparse
import ctypes
import http.cookiejar
import json
import os
from pathlib import Path
import subprocess
import time
import urllib.error
import urllib.request

parser = argparse.ArgumentParser()
parser.add_argument('package', type=Path)
parser.add_argument('data', type=Path)
args = parser.parse_args()
package = args.package.resolve()
data = args.data.resolve()
assert not data.exists(), 'Use a fresh test data directory.'
exe = package / '\u542f\u52a8\u77e5\u8bc6\u56fe\u8c31\u5e73\u53f0.exe'
assert exe.is_file()
assert not (package / 'app' / '.runtime').exists()
environment = os.environ.copy()
environment['PATH'] = str(Path(os.environ['WINDIR']) / 'System32')
environment['GEOKG_DATA_DIR'] = str(data)
# A stale system-wide Node setting must not break the bundled runtime.
environment['NODE_OPTIONS'] = '--not-a-valid-node-option'
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def request(url, body=None, headers=None):
    payload = None if body is None else json.dumps(body).encode()
    fields = {} if payload is None else {'Content-Type': 'application/json'}
    fields.update(headers or {})
    return opener.open(urllib.request.Request(url, data=payload, headers=fields), timeout=5)

def launch():
    process = subprocess.Popen([str(exe), '--no-browser'], env=environment, cwd=os.environ['WINDIR'], creationflags=subprocess.CREATE_NO_WINDOW)
    deadline = time.monotonic() + 40
    while time.monotonic() < deadline:
        assert process.poll() is None, 'Launcher exited during startup.'
        try:
            state = json.loads((data / 'desktop-instance.json').read_text(encoding='utf-8'))
            if state['parentPid'] == process.pid:
                with request(state['url'] + '/__desktop/health', headers={'X-Desktop-Token': state['token']}) as response:
                    assert response.read() == b'geokg-desktop-ready'
                return process, state
        except (OSError, ValueError, urllib.error.URLError):
            pass
        time.sleep(.1)
    process.kill()
    raise AssertionError('Startup timed out; inspect launcher.log in ' + str(data))

def stop(process, state):
    command = subprocess.run([str(exe), '--stop'], env=environment, timeout=10, creationflags=subprocess.CREATE_NO_WINDOW)
    assert command.returncode == 0
    assert process.wait(timeout=20) == 0
    assert not (data / 'desktop-instance.json').exists(), 'Shutdown left a stale instance record.'
    try:
        request(state['url'] + '/__desktop/health', headers={'X-Desktop-Token': state['token']})
    except (OSError, urllib.error.URLError):
        return
    raise AssertionError('Backend remained available after shutdown.')

def login(state):
    with request(state['url'] + '/api/auth/login', {'account': 'admin', 'password': 'GeoDemo!2026'}) as response:
        return json.load(response)['csrf']

process, state = launch()
try:
    with request(state['url'] + '/') as response:
        assert response.status == 200 and b'id="app"' in response.read()
    with request(state['url'] + '/src/styles.css') as response:
        assert b'workspace-typography' in response.read()
    try:
        request(state['url'] + '/__desktop/health')
        raise AssertionError('Control endpoint accepted an unauthenticated request.')
    except urllib.error.HTTPError as error:
        assert error.code == 404
    csrf = login(state)
    with request(state['url'] + '/api/workspace') as response:
        workspace = json.load(response)
        assert workspace['projects'] and workspace['wells']
    with request(state['url'] + '/api/business/rule-edit', {'projectId': 'p1', 'wellId': 'w1', 'threshold': 4.25, 'enabled': True}, {'X-CSRF-Token': csrf}) as response:
        assert json.load(response)['threshold'] == 4.25
    second = subprocess.Popen([str(exe), '--no-browser'], env=environment, creationflags=subprocess.CREATE_NO_WINDOW)
    assert second.wait(timeout=10) == 0
    assert json.loads((data / 'desktop-instance.json').read_text())['pid'] == state['pid']
finally:
    stop(process, state)

process, state = launch()
try:
    login(state)
    with request(state['url'] + '/api/workspace') as response:
        assert json.load(response)['rule']['threshold'] == 4.25, 'Restart lost saved business data.'
finally:
    stop(process, state)

# An unexpected launcher exit must not leave its local service running.
process, state = launch()
process.kill()
process.wait(timeout=10)
deadline = time.monotonic() + 15
while (data / 'desktop-instance.json').exists() and time.monotonic() < deadline:
    time.sleep(.2)
assert not (data / 'desktop-instance.json').exists(), 'Parent monitoring did not clean up.'
print('PASS: bundled runtime without Node on PATH, invalid inherited NODE_OPTIONS ignored, Chinese/space paths, login, business persistence, single instance, graceful stop, parent-exit cleanup.')
