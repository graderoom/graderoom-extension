import {SCHOOLS, LOGIN_SCRIPTS} from './scraper.js';

let version = chrome.runtime.getManifest().version;

chrome.runtime.onMessageExternal.addListener(handleMessages);
chrome.runtime.onMessage.addListener(handleGrantResult);
chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === grant?.tabId) finishGrant(false);
});

chrome.runtime.onInstalled.addListener(async () => {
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

    await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: rules.map(r => r.id),
        addRules: rules,
    });
});

let creating; // A global promise to avoid concurrency issues
async function setupOffscreenDocument(path, reasons, justification) {
    // Check all windows controlled by the service worker to see if one
    // of them is the offscreen document with the given path
    const offscreenUrl = chrome.runtime.getURL(path);
    const existingContexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl]
    });

    if (existingContexts.length > 0) {
        console.log('Already created');
        return;
    }

    // create offscreen document
    if (creating) {
        await creating;
    } else {
        creating = chrome.offscreen.createDocument({
            url: path,
            reasons: reasons,
            justification: justification,
        });
        await creating;
        creating = null;
    }
}

async function schoolAccess() {
    let entries = await Promise.all(Object.entries(SCHOOLS).map(async ([school, origin]) =>
        [school, await chrome.permissions.contains({origins: [`${origin}/*`]})]));
    return Object.fromEntries(entries);
}

let loginScripts = Promise.resolve();

function syncLoginScripts() {
    loginScripts = loginScripts.then(async () => {
        let access = await schoolAccess();
        let wanted = Object.entries(LOGIN_SCRIPTS).filter(([school]) => access[school]).flatMap(([school, scripts]) =>
            scripts.map(({path, js, runAt}) => ({id: `${school}-${js}`, matches: [`${SCHOOLS[school]}${path}`], js: [js], runAt: runAt ?? 'document_idle'})));
        let registered = (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id);
        let stale = registered.filter((id) => !wanted.some((w) => w.id === id));
        if (stale.length) await chrome.scripting.unregisterContentScripts({ids: stale});
        let missing = wanted.filter((w) => !registered.includes(w.id));
        if (missing.length) await chrome.scripting.registerContentScripts(missing);
    }).catch((e) => console.error(e));
}

syncLoginScripts();
chrome.permissions.onAdded.addListener(syncLoginScripts);
chrome.permissions.onRemoved.addListener(syncLoginScripts);

// The page can't call permissions.request, so it opens an extension page whose button does
let grant = null;

function finishGrant(granted) {
    if (grant?.opener) {
        chrome.tabs.update(grant.opener.id, {active: true}).catch(() => {});
        chrome.windows.update(grant.opener.windowId, {focused: true}).catch(() => {});
    }
    grant?.respond({granted});
    grant = null;
}

function handleGrantResult(message, sender) {
    if (message.type !== 'access-result' || sender.tab?.id !== grant?.tabId) return false;
    finishGrant(message.granted);
    return false;
}

function handleMessages(message, sender, sendResponse) {
    if (message.type === 'get-version') {
        // The page sends get-version before every other call
        // Hold the reply until offscreen has loaded
        ready.then(schoolAccess).then((access) => sendResponse({version, access}));
        return true;
    }

    if (message.type === 'request-access' && message.school in SCHOOLS) {
        finishGrant(false);
        chrome.tabs.create({url: chrome.runtime.getURL(`grant.html?school=${message.school}&theme=${encodeURIComponent(JSON.stringify(message.theme ?? {}))}`), openerTabId: sender.tab?.id}).then((tab) => {
            grant = {tabId: tab.id, opener: sender.tab, respond: sendResponse};
        });
        return true;
    }

    return false;
}

const ready = (async () => {
    await setupOffscreenDocument('offscreen.html', ['DOM_PARSER'], 'Needed to parse PowerSchool data in the background');
    await chrome.runtime.sendMessage({type: 'set-version', version: version});
})().catch(() => {
    // never leave get-version unanswered
});
