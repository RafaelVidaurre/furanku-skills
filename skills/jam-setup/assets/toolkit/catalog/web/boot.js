// Runs before the application's modules, as a classic script, so the page is never left blank:
// it covers a module that fails to load or parse (nothing of the application runs then), a server
// that does not answer, and app.js reports a start or render failure through `catalogStartFailed`.
(() => {
  const SLOW_MS = 15000;
  const root = () => document.getElementById('root');
  const started = () => document.documentElement.dataset.catalog === 'started';
  let failed = false;

  const notice = (role, message, detail) => {
    const box = document.createElement('div');
    box.className = 'boot-notice';
    box.setAttribute('role', role);
    const text = document.createElement('p');
    text.textContent = message;
    box.append(text);
    if (detail) { const more = document.createElement('p'); more.className = 'muted small mono'; more.textContent = detail; box.append(more); }
    const reload = document.createElement('button');
    reload.className = 'btn';
    reload.textContent = 'Reload';
    reload.addEventListener('click', () => location.reload());
    box.append(reload);
    return box;
  };
  const fail = (message, detail) => {
    if (failed || started()) return;
    failed = true;
    const page = document.createElement('div');
    page.className = 'boot';
    page.append(notice('alert', message, detail));
    root()?.replaceChildren(page);
  };
  window.catalogStartFailed = (message, detail) => { document.documentElement.dataset.catalog = 'failed'; failed = false; fail(message, detail); };

  // A module script that cannot be fetched fires `error` on its element (the event does not bubble);
  // one that fails to parse or link raises an uncaught error before anything renders.
  addEventListener('error', (event) => {
    if (started()) return;
    const el = event.target;
    if (el instanceof HTMLScriptElement) fail('The catalog could not load its code. The connection to the catalog server may have dropped.', el.src);
    else if (event instanceof ErrorEvent) fail('The catalog could not load its code.', event.message);
  }, true);

  setTimeout(() => {
    if (started() || failed) return;
    const loading = root()?.querySelector('.boot-notice');
    loading?.append(...notice('status', 'Still loading. The catalog server is slow or not reachable from this device.').childNodes);
  }, SLOW_MS);
})();
