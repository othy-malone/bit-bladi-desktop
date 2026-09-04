import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
    plugins: [react()],
    envDir: "../../", // read the monorepo's single root .env
    server: {
        port: 5173,
        watch: {
            ignored: ["**/src-tauri/**"],
        },
    },
    build: {
        rollupOptions: {
            output: {
                // Vendor libraries change far less often than app code — splitting
                // them out lets a browser cache this chunk across deploys instead
                // of re-downloading React etc. every time a page changes (§44).
                manualChunks: {
                    vendor: ["react", "react-dom", "react-router-dom"],
                    "vendor-data": ["@tanstack/react-query", "socket.io-client"],
                    "vendor-forms": ["react-hook-form", "@hookform/resolvers", "zod"],
                },
            },
        },
    },
});
