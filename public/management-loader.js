// The player only needs the small status badge until management is opened.
const launcher = document.querySelector('#managementButton');
const badge = document.querySelector('#managementStatusDot');
let management = null;
let loading = null;
let badgeBusy = false;

async function updateBadge() {
  if (management || loading || badgeBusy || document.hidden || !navigator.onLine) return;
  badgeBusy = true;
  try {
    const response = await fetch('/api/management/status', { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error('Estado no disponible');
    const status = await response.json();
    badge.className = `management-status-dot ${!status.backend?.online || !status.spotify?.connected ? 'is-error' : status.spotify?.warning || Number(status.downloads?.statuses?.error || 0) ? 'is-warning' : 'is-ok'}`;
  } catch { badge.className = 'management-status-dot is-error'; }
  finally { badgeBusy = false; }
}

async function loadManagement() {
  if (!loading) {
    launcher.setAttribute('aria-busy', 'true');
    loading = import('./management.js?v=20261201-smart-search').then(module => {
      management = module;
      clearInterval(badgeTimer);
      return module;
    }).catch(error => {
      loading = null;
      badge.className = 'management-status-dot is-error';
      launcher.title = 'No se pudo cargar la gestión. Pulsa para reintentar.';
      console.warn(error);
      throw error;
    }).finally(() => launcher.removeAttribute('aria-busy'));
  }
  return loading;
}

launcher.addEventListener('click', async () => {
  const wasLoaded = Boolean(management);
  try {
    const module = await loadManagement();
    if (document.querySelector('#managementView').hidden) module.openManagement();
    else if (wasLoaded) module.closeManagement();
  } catch { /* The launcher remains available to retry. */ }
});
function openLinkedManagement() {
  if (location.hash === '#management' || new URLSearchParams(location.search).has('spotify')) loadManagement().catch(() => {});
}
window.addEventListener('hashchange', openLinkedManagement);
document.addEventListener('visibilitychange', updateBadge);
const badgeTimer = setInterval(updateBadge, 60_000);
openLinkedManagement();
updateBadge();
