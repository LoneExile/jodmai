// The theme this device has chosen, put in force before anything is painted. A file of its own,
// loaded in the head, since the page's security policy runs no script written into the page. It
// keeps the choice; the app asks it for another with a `jodmai:theme` event.
{
  const KEY = 'jodmai.theme';
  /** The browser's own bars take the app's background. */
  const BAR = { light: '#ffffff', dark: '#15171c' };

  // Storage that a browser has blocked throws: the system's theme then.
  const kept = () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  };

  const apply = (theme) => {
    const page = document.documentElement;
    const chosen = theme === 'light' || theme === 'dark' ? theme : null;
    if (chosen) page.dataset.theme = chosen;
    else delete page.dataset.theme;
    document.querySelector('meta[name="color-scheme"]').content = chosen ?? 'light dark';
    for (const bar of document.querySelectorAll('meta[name="theme-color"]')) {
      bar.content = BAR[chosen ?? bar.dataset.scheme];
    }
    window.dispatchEvent(new Event('jodmai:themed'));
  };

  apply(kept());

  window.addEventListener('jodmai:theme', ({ detail }) => {
    apply(detail);
    try {
      localStorage.setItem(KEY, detail);
    } catch {
      // Blocked: it holds for this page only.
    }
  });
  // Another tab of the app chose, or everything kept was cleared.
  window.addEventListener('storage', ({ key }) => {
    if (key === KEY || key === null) apply(kept());
  });
}
