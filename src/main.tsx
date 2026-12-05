import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "@/App";
import { applyIfIdle, applyWaitingIfIdle, markUpdateReady } from "@/lib/swUpdate";
import "@/index.css";

// A deploy deletes the old hashed chunks, so a tab still running the old build fails to load a lazy route
// ("Failed to load …/assets/X.js"). Recover once per tab session: drop the stale service worker and its caches, then reload into the new build.
window.addEventListener("vite:preloadError", (e) => {
  e.preventDefault();
  if (sessionStorage.getItem("helix-chunk-reload")) return;
  sessionStorage.setItem("helix-chunk-reload", "1");
  void Promise.all([
    navigator.serviceWorker?.getRegistrations().then((rs) => Promise.all(rs.map((r) => r.unregister()))),
    caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))),
  ])
    .catch(() => {})
    .finally(() => location.reload());
});

// registerType "prompt": new SW waits; we activate + reload it ourselves, only when the user
// has been idle (no input for IDLE_MS) and the outbox is empty. Browser only re-checks sw.js on
// navigation, so also poll; an always-open page never hides, so idle is tracked from input, not visibility.
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh: markUpdateReady,
  onRegisteredSW(_url, reg) {
    if (!reg) return;
    const apply = () => void updateSW(true);
    let lastActive = Date.now();
    // Per-client 0-2 min extra idle so a deploy doesn't make every idle device reload + re-fetch at once.
    const spread = Math.random() * 2 * 60 * 1000;
    const idle = () => Date.now() - lastActive - spread;
    for (const e of ["pointerdown", "keydown", "scroll", "touchstart"])
      window.addEventListener(e, () => (lastActive = Date.now()), { passive: true, capture: true });
    void applyIfIdle(reg, Infinity, apply); // cold start
    setInterval(() => void reg.update().catch(() => {}), 5 * 60 * 1000);
    setInterval(() => void applyWaitingIfIdle(reg, idle(), apply), 60 * 1000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void applyIfIdle(reg, idle(), apply);
    });
  },
});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Offline-first: keep serving the last known data instead of erroring.
      staleTime: 30_000,
      gcTime: 24 * 60 * 60 * 1000,
      retry: 1,
      networkMode: "offlineFirst",
    },
    mutations: { networkMode: "offlineFirst" },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
