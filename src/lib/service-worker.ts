/**
 * Register the app's service worker (reminders + offline copy of the app).
 *
 * While developing ("npm run dev") the offline copy is switched off, because
 * the dev server's files change all the time and an old copy would get in the way.
 */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration> {
  const url = process.env.NODE_ENV === "production" ? "/sw.js" : "/sw.js?cache=off";
  return navigator.serviceWorker.register(url);
}

/** Pages kept on the phone so the app opens without signal. */
export const OFFLINE_PAGES = ["/", "/exercises"];
