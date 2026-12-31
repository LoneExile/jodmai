/**
 * The theme chosen on this device. `theme-boot.js` puts it in force before anything is painted
 * and keeps it; the app asks it for another and reads what is in force off the page.
 */
import { useSyncExternalStore } from 'react';

export const THEMES = {
  system: { name: 'System', says: 'As this device is set' },
  light: { name: 'Light', says: 'Always light' },
  dark: { name: 'Dark', says: 'Always dark' },
} as const;

export type Theme = keyof typeof THEMES;

export const chooseTheme = (theme: Theme): void => {
  window.dispatchEvent(new CustomEvent('jodmai:theme', { detail: theme }));
};

const darkSystem = () => window.matchMedia('(prefers-color-scheme: dark)');

function subscribe(told: () => void): () => void {
  const system = darkSystem();
  window.addEventListener('jodmai:themed', told);
  system.addEventListener('change', told);
  return () => {
    window.removeEventListener('jodmai:themed', told);
    system.removeEventListener('change', told);
  };
}

const chosen = () => (document.documentElement.dataset.theme ?? 'system') as Theme;

export const useTheme = (): Theme => useSyncExternalStore(subscribe, chosen);

/** Whether the app is dark now, by the choice or by the system. */
export const useDark = (): boolean =>
  useSyncExternalStore(subscribe, () => {
    const theme = chosen();
    return theme === 'system' ? darkSystem().matches : theme === 'dark';
  });
