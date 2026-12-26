import '@fontsource/anuphan/400.css';
import '@fontsource/anuphan/500.css';
import '@fontsource/anuphan/600.css';
import '@fontsource/anuphan/700.css';
import './thai-looped.css';
import './theme.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { isReachable, isStale, subscribe, wipe } from './api/kept.ts';

// With no network the questions are still asked: what was kept on the device answers them.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
});

// What was answered from the copy is asked again once the server answers.
subscribe(() => {
  if (isReachable()) void queryClient.invalidateQueries();
});

// Before anything is shown: mail kept here does not outlast two weeks without the server.
if (isStale()) await wipe().catch(() => {});

// The worker keeps the page itself, so that it opens with no network.
if (import.meta.env.PROD) navigator.serviceWorker?.register('/sw.js').catch(() => {});

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
