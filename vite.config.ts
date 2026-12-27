import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    // The page may only load files from its own address, so nothing is packed into data: addresses.
    assetsInlineLimit: 0,
  },
});
