"use client";
import { useEffect, useState } from "react";

export function OfflineSupport() {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    let active = true;
    let cleanup = () => {};
    void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then(registration => {
      if (!active) return;
      const check = () => { if (active) setWaiting(Boolean(registration.waiting && navigator.serviceWorker.controller)); };
      const watch = () => registration.installing?.addEventListener("statechange", check);
      registration.addEventListener("updatefound", watch);
      watch();
      check();
      cleanup = () => registration.removeEventListener("updatefound", watch);
    }).catch(() => {});
    return () => { active = false; cleanup(); };
  }, []);
  if (!waiting) return null;
  return <aside role="status" className="p-3 text-center">
    A new Feyo version is ready. Finish any payment review or signing, then close all Feyo tabs and reopen the app to update safely.
  </aside>;
}
