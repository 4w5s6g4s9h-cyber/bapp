/* ============================================================
   theme.js — vroege, lokale thema-initialisatie zonder flits
   ============================================================ */

const THEME_STORAGE_KEY = 'vermogen_theme_v1';
const THEME_OPTIONS = new Set(['system', 'light', 'dark']);
const themeMediaQuery = typeof matchMedia === 'function'
  ? matchMedia('(prefers-color-scheme: dark)')
  : null;

function normalizeThemePreference(value) {
  return THEME_OPTIONS.has(value) ? value : 'system';
}

function getThemePreference() {
  try {
    return normalizeThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
  } catch (error) {
    return 'system';
  }
}

function resolveTheme(preference = getThemePreference()) {
  const normalized = normalizeThemePreference(preference);
  if (normalized !== 'system') return normalized;
  return themeMediaQuery?.matches ? 'dark' : 'light';
}

function getResolvedTheme() {
  return document.documentElement.dataset.theme || resolveTheme();
}

function updateThemeChrome(theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'dark' ? '#0a0c14' : '#f4f6fb';
}

function applyThemePreference(preference, { persist = false, notify = true } = {}) {
  const normalized = normalizeThemePreference(preference);
  if (persist) {
    try { localStorage.setItem(THEME_STORAGE_KEY, normalized); } catch (error) { /* voorkeur blijft voor deze sessie actief */ }
  }
  const theme = resolveTheme(normalized);
  document.documentElement.dataset.themePreference = normalized;
  updateThemeChrome(theme);
  if (notify && typeof CustomEvent === 'function') {
    document.dispatchEvent(new CustomEvent('vermogen-theme-change', {
      detail: { preference: normalized, theme },
    }));
  }
  return { preference: normalized, theme };
}

function setThemePreference(preference) {
  return applyThemePreference(preference, { persist: true });
}

applyThemePreference(getThemePreference(), { notify: false });

const handleSystemThemeChange = () => {
  if (getThemePreference() === 'system') applyThemePreference('system');
};
if (themeMediaQuery?.addEventListener) themeMediaQuery.addEventListener('change', handleSystemThemeChange);
else if (themeMediaQuery?.addListener) themeMediaQuery.addListener(handleSystemThemeChange);
