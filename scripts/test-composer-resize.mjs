// Run against a throwaway PiChamber seeded with `scripts/screenshots.mjs --seed`.
// Register demo/demo-model in its private models.json with a dummy loopback
// endpoint; this lets Send become available without a real provider.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { CdpClient, createPageTarget, evaluateValue, launchChrome, reservePort, resolveChrome, wait } from './perf/cdp.mjs';

const base = new URL(process.env.BASE_URL ?? 'http://127.0.0.1:5180');
assert.equal(base.hostname, '127.0.0.1', 'Use a disposable loopback PiChamber');
assert.ok(process.env.TMPDIR, 'Use a private TMPDIR');
const profileDir = await mkdtemp(join(process.env.TMPDIR, 'composer-chrome-'));
const port = await reservePort();
const chrome = launchChrome({ chrome: resolveChrome(process.env.CHROME), profileDir, port, headless: true,
    extraArgs: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
let client;
try {
    const target = await createPageTarget(port);
    client = new CdpClient(target.webSocketDebuggerUrl);
    await client.connect();
    const cmd = (...args) => client.send(...args);
    const evaluate = (expression) => evaluateValue(client, expression);
    const eventually = async (fn, label) => {
        for (let i = 0; i < 100; i++) {
            const result = await fn();
            if (result) return result;
            await wait(50);
        }
        assert.fail(label);
    };
    const resize = (width, height, mobile) => cmd('Emulation.setDeviceMetricsOverride', {
        width, height, mobile, deviceScaleFactor: mobile ? 2 : 1,
    });
    const handle = '[role="separator"][aria-label="Resize message editor"]';
    const content = '[data-testid="chat-input"] .cm-content';
    const footer = '[data-composer-card] [data-chat-input-footer]';
    const state = () => evaluate(`(() => {
        const divider = document.querySelector(${JSON.stringify(handle)});
        const text = document.querySelector(${JSON.stringify(content)});
        const footer = document.querySelector(${JSON.stringify(footer)});
        if (!divider || !text || !footer) return null;
        const rect = divider.getBoundingClientRect();
        const bar = footer.getBoundingClientRect();
        const area = document.getElementById(divider.getAttribute('aria-controls'));
        return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2),
            height: area.offsetHeight, min: Number(divider.getAttribute('aria-valuemin')),
            max: Number(divider.getAttribute('aria-valuemax')), auto: !area.style.height,
            text: text.innerText, selection: getSelection()?.toString(), focused: text === document.activeElement,
            footerBottom: bar.bottom, mobile: Boolean(footer.closest('.oc-mobile-composer')),
            frameBottom: visualViewport.offsetTop + visualViewport.height,
            toolbar: Array.from(footer.querySelectorAll('button'), b => b.getAttribute('aria-label')),
            dividerTouch: getComputedStyle(divider).touchAction, editorTouch: getComputedStyle(text).touchAction };
    })()`);
    const key = async (key, windowsVirtualKeyCode, modifiers = 0) => {
        for (const type of ['rawKeyDown', 'keyUp']) await cmd('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode, modifiers });
    };
    const mouse = (type, x, y) => cmd('Input.dispatchMouseEvent', { type, x, y,
        button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, pointerType: 'mouse',
        ...(type === 'mouseMoved' ? {} : { clickCount: 1 }) });
    const drag = async (by) => {
        const { x, y } = await state();
        await mouse('mousePressed', x, y);
        await mouse('mouseMoved', x, y + by);
        await mouse('mouseReleased', x, y + by);
    };
    const touch = (type, x, y) => cmd('Input.dispatchTouchEvent', { type,
        touchPoints: type === 'touchStart' || type === 'touchMove' ? [{ x, y, id: 1 }] : [] });

    await resize(1280, 900, false);
    await cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cmd('Page.navigate', { url: new URL('/?session=0193f6a0-5b1e-7c2d-9e3f-4a5b6c7d8e9f', base).href });
    // Don't start a gesture on the temporary composer during startup hydration.
    await eventually(() => evaluate(`document.body?.innerText.includes('autosave default changed to true')
        && Boolean(document.querySelector('button[aria-label="Sub-agents"]'))`), 'Seed transcript and plugin did not load');
    const initial = await eventually(state, 'Seeded chat did not show the divider');
    assert.ok(initial.auto);
    assert.equal(initial.dividerTouch, 'none');
    assert.notEqual(initial.editorTouch, 'none');
    await evaluate(`document.querySelector(${JSON.stringify(content)}).focus()`);
    await cmd('Input.insertText', { text: 'F1 draft, not a prompt' });
    await key('ArrowLeft', 37, 8); // Shift+Left selects one character.
    const drafted = await eventually(async () => { const now = await state(); return now.text.includes('F1 draft, not a prompt') && now; }, 'Missing editor draft');
    await drag(-145);
    const expanded = await eventually(async () => { const now = await state(); return now.height > initial.height + 100 && now; }, 'Upward drag did not enlarge');
    assert.ok(expanded.focused);
    assert.equal(expanded.text, 'F1 draft, not a prompt');
    assert.equal(drafted.selection, 't');
    assert.equal(expanded.selection, drafted.selection);
    assert.deepEqual(expanded.toolbar, drafted.toolbar);
    await drag(85);
    await eventually(async () => (await state()).height < expanded.height - 60, 'Downward drag did not shrink');

    await evaluate(`document.querySelector(${JSON.stringify(handle)}).focus()`);
    await key('Home', 36);
    await eventually(async () => { const now = await state(); return now.height === now.min; }, 'Home did not set minimum');
    await key('ArrowUp', 38);
    await eventually(async () => { const now = await state(); return now.height === now.min + 24; }, 'Arrow Up did not resize');
    await key('End', 35);
    const largest = await eventually(async () => { const now = await state(); return now.height === now.max && now; }, 'End did not set maximum');
    await resize(1280, 450, false);
    await eventually(async () => { const now = await state(); return now.height < largest.height && now.height === now.max && now.footerBottom <= now.frameBottom; }, 'Short viewport did not clamp');
    await resize(1280, 900, false);
    await eventually(async () => (await state()).height === largest.height, 'Preferred height did not return');
    await key('Enter', 13);
    await eventually(async () => (await state()).auto, 'Enter did not reset to auto');
    assert.equal((await state()).text, 'F1 draft, not a prompt');
    console.log('Desktop: mouse drag, focus and draft preservation, keyboard bounds/reset, viewport shrink and recovery');

    // Enter as a phone instead of exercising the desktop/mobile layout swap.
    await cmd('Page.navigate', { url: 'about:blank' });
    await resize(390, 720, true);
    await cmd('Emulation.setTouchEmulationEnabled', { enabled: true });
    await cmd('Page.navigate', { url: new URL('/?session=0193f6a0-5b1e-7c2d-9e3f-4a5b6c7d8e9f', base).href });
    await eventually(() => evaluate(`document.body?.innerText.includes('autosave default changed to true')`), 'Mobile seed transcript did not load');
    const start = await eventually(async () => { const now = await state(); return now?.mobile && now; }, 'Mobile composer did not mount');
    await evaluate(`document.querySelector(${JSON.stringify(content)}).focus()`);
    await key('a', 65, 2); // Ctrl+A selects any draft restored from the desktop fixture.
    await cmd('Input.insertText', { text: 'F1 phone draft' });
    await eventually(async () => (await state()).text === 'F1 phone draft', 'Phone draft was not entered');
    await touch('touchStart', start.x, start.y);
    await touch('touchMove', start.x, start.y - 100);
    await eventually(async () => (await state()).height > start.height + 50, 'Touch drag did not preview');
    await touch('touchCancel');
    await eventually(async () => { const now = await state(); return now.auto && now.height === start.height; }, 'Canceled touch did not restore auto height');
    await touch('touchStart', start.x, start.y);
    await touch('touchMove', start.x, start.y - 100);
    await touch('touchEnd');
    await eventually(async () => { const now = await state(); return !now.auto && now.height > start.height + 50 && now.footerBottom <= now.frameBottom; }, 'Second touch did not commit');
    const phone = await state();
    await resize(390, 315, true);
    await eventually(async () => { const now = await state(); return now.height < phone.height && now.footerBottom <= now.frameBottom; }, 'Short phone viewport did not clamp');
    await resize(390, 720, true);
    await eventually(async () => (await state()).height === phone.height, 'Phone height did not restore');
    assert.equal((await state()).text, 'F1 phone draft');
    console.log('Touch emulation: preview, cancel, second drag/commit, viewport clamp, footer reachable and draft intact');

    const sends = [];
    client.on('Fetch.requestPaused', ({ requestId, request }) => {
        sends.push(JSON.parse(request.postData ?? '{}'));
        // Check the actual UI dispatch without forwarding any prompt to Pi.
        void cmd('Fetch.fulfillRequest', { requestId, responseCode: 400,
            responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
            body: Buffer.from('{"error":{"code":"FIXTURE_REJECTED","message":"Recorded by browser fixture"}}').toString('base64') });
    });
    await cmd('Fetch.enable', { patterns: [{ urlPattern: `${base.origin}/api/pi/sessions/*/prompt*`, requestStage: 'Request' }] });
    assert.ok(await evaluate(`(() => { const send = document.querySelector('button[aria-label="Send message"]');
        if (!send || send.disabled) return false; send.click(); return true; })()`), 'Send button must be available after resizing');
    await eventually(() => sends.length, 'Send did not dispatch the draft');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].text, 'F1 phone draft');
    console.log('Send: exact draft reached the intercepted prompt request once, with no backend delivery');
} finally {
    client?.close();
    const stopped = new Promise(resolve => chrome.once('exit', resolve));
    if (chrome.exitCode === null && chrome.signalCode === null) {
        chrome.kill();
        await Promise.race([stopped, wait(2000)]);
    }
    await rm(profileDir, { recursive: true, force: true });
}
