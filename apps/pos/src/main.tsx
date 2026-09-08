import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import "./index.css";

// This app only ever talks to its own embedded server on 127.0.0.1 (see
// src-tauri/src/lib.rs) — it never needs real internet access. TanStack
// Query's default networkMode ("online") pauses every query/mutation
// whenever the browser's navigator.onLine is false, which happens
// whenever there's no active network adapter (e.g. Wi-Fi off), even
// though that has no bearing on whether loopback requests would succeed.
// "always" makes every request fire regardless of that OS-level signal.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { networkMode: "always" },
    mutations: { networkMode: "always" },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>
);
