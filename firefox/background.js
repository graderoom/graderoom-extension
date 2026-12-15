import {getPresentOrLocked, getHistoryOrLocked, SCHOOLS, LOGIN_SCRIPTS} from './scraper.js';

let version = browser.runtime.getManifest().version;

const ADDON_ID = 'extension@graderoom.me';
const LEGACY_ID = 'extension@graderom.me';
let retired = false;

function retire() {
    retired = true;
    browser.management.uninstallSelf();
}

// The old listing's build removes itself once the new add-on is installed; Graderoom prompts the install
if (browser.runtime.id === LEGACY_ID) {
    browser.runtime.sendMessage(ADDON_ID, {type: 'ping'}).then(retire, () => {});
    browser.runtime.onMessageExternal.addListener((message, sender) => {
        if (sender.id === ADDON_ID && message.type === 'replaced') retire();
    });
} else {
    browser.runtime.onMessageExternal.addListener((message, sender) => {
        if (sender.id === LEGACY_ID && message.type === 'ping') return Promise.resolve(true);
    });
    browser.runtime.onInstalled.addListener(() => {
        browser.runtime.sendMessage(LEGACY_ID, {type: 'replaced'}).catch(() => {});
    });
}

browser.runtime.onMessage.addListener(handleMessages);

const ports = new Set();
// Every syncing tab sees the shared scrape's progress; a closed port is dropped rather than failing the scrape
const _port = {
    postMessage: (message) => ports.forEach((port) => {
        try {
            port.postMessage(message);
        } catch {
            ports.delete(port);
        }
    })
};
let pendingPresent = null;
browser.runtime.onConnect.addListener((port) => {
    ports.add(port);
    port.onDisconnect.addListener(() => {
        ports.delete(port);
    });
});

browser.runtime.onInstalled.addListener(async () => {
    const rules = Object.values(SCHOOLS).map((origin, i) => ({
        id: i + 1,
        action: {
            type: 'modifyHeaders',
            requestHeaders: [
                {header: 'Origin', operation: 'set', value: origin},
                {header: 'Referer', operation: 'set', value: `${origin}/guardian/home.html`},
            ],
        },
        condition: {
            urlFilter: `${origin}/ws/xte/assignment/lookup?_=`
        }
    }));

    await browser.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: rules.map(r => r.id),
        addRules: rules,
    });
});

async function schoolAccess() {
    let entries = await Promise.all(Object.entries(SCHOOLS).map(async ([school, origin]) =>
        [school, await browser.permissions.contains({origins: [`${origin}/*`]})]));
    return Object.fromEntries(entries);
}

let loginScripts = Promise.resolve();

function syncLoginScripts() {
    loginScripts = loginScripts.then(async () => {
        let access = await schoolAccess();
        let wanted = Object.entries(LOGIN_SCRIPTS).filter(([school]) => access[school]).flatMap(([school, scripts]) =>
            scripts.map(({path, js, runAt}) => ({id: `${school}-${js}`, matches: [`${SCHOOLS[school]}${path}`], js: [js], runAt: runAt ?? 'document_idle'})));
        let registered = (await browser.scripting.getRegisteredContentScripts()).map((s) => s.id);
        let stale = registered.filter((id) => !wanted.some((w) => w.id === id));
        if (stale.length) await browser.scripting.unregisterContentScripts({ids: stale});
        let missing = wanted.filter((w) => !registered.includes(w.id));
        if (missing.length) await browser.scripting.registerContentScripts(missing);
    }).catch((e) => console.error(e));
}

syncLoginScripts();
browser.permissions.onAdded.addListener(syncLoginScripts);
browser.permissions.onRemoved.addListener(syncLoginScripts);

// The page can't call permissions.request, so it opens an extension page whose button does
let grant = null;

function finishGrant(granted) {
    if (grant?.opener) {
        browser.tabs.update(grant.opener.id, {active: true}).catch(() => {});
        browser.windows?.update(grant.opener.windowId, {focused: true}).catch(() => {});
    }
    grant?.respond({granted});
    grant = null;
}

browser.tabs.onRemoved.addListener((tabId) => {
    if (tabId === grant?.tabId) finishGrant(false);
});

function handleMessages(message, sender, sendResponse) {
    // Rejecting keeps content.js from relaying an empty reply that would beat the new add-on's
    if (retired) {
        return Promise.reject(new Error('Replaced by the new Graderoom add-on'));
    }

    if (message.type === 'ps-login' && Object.values(SCHOOLS).some((origin) => sender.url?.startsWith(`${origin}/`))) {
        _port.postMessage({type: 'ps-login'});
        return false;
    }

    if (message.type === 'get-version') {
        return schoolAccess().then((access) => ({version: browser.runtime.getManifest().version, id: browser.runtime.id, access}));
    }

    if (message.type === 'access-result') {
        if (sender.tab?.id === grant?.tabId) finishGrant(message.granted);
        return false;
    }

    if (message.type === 'request-access' && message.school in SCHOOLS) {
        finishGrant(false);
        return new Promise((respond) => {
            browser.tabs.create({url: browser.runtime.getURL(`grant.html?school=${message.school}&theme=${encodeURIComponent(JSON.stringify(message.theme ?? {}))}`), openerTabId: sender.tab?.id})
                .then((tab) => grant = {tabId: tab.id, opener: sender.tab, respond});
        });
    }

    if (message.target !== 'offscreen') {
        return false;
    }

    switch (message.type) {
        case 'get-present':
            // Share one scrape between tabs that ask while it's running
            pendingPresent ??= getPresentOrLocked(message.classData || null, message.termData || null, _port, version, message.school).catch((e) => ({success: false, message: e.message})).finally(() => pendingPresent = null);
            pendingPresent.then((data) => sendResponse({
                type: 'get-present-response', data: data
            }));
            return true;
        case 'get-history':
            getHistoryOrLocked(message.classData || null, _port, version, message.school).catch((e) => ({success: false, message: e.message})).then((data) => sendResponse({
                type: 'get-history-response', data: data
            }));
            return true;
        default:
            return false;
    }
}
