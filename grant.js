import {SCHOOLS} from './scraper.js';

const api = globalThis.browser ?? chrome;
const params = new URLSearchParams(location.search);
const origin = SCHOOLS[params.get('school')];

// The page sends its Graderoom theme colors; anything that isn't a color is ignored
const THEME_VARS = {bg: '--bg', surface: '--surface', 'surface-alt': '--chip', text: '--text', 'text-2': '--text-2', border: '--border', btn: '--btn', 'btn-text': '--btn-text'};
try {
    for (let [key, value] of Object.entries(JSON.parse(params.get('theme') || '{}'))) {
        if (THEME_VARS[key] && typeof value === 'string' && CSS.supports('color', value)) {
            document.documentElement.style.setProperty(THEME_VARS[key], value);
        }
    }
} catch {
}

document.getElementById('host').textContent = origin ? new URL(origin).host : 'PowerSchool';

document.getElementById('allow').addEventListener('click', async () => {
    if (!origin) return window.close();
    let granted = await api.permissions.request({origins: [`${origin}/*`]}).catch(() => false);
    document.getElementById('denied').hidden = granted;
    if (!granted) return;
    await api.runtime.sendMessage({type: 'access-result', granted: true});
    window.close();
});
