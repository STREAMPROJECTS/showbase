import {defineConfig} from "vitest/config";
// The tests start real HTTP servers and SQLite files. On a busy Windows machine some took over the
// default 5 s (2026-12-10, a Host build running alongside); a hang still fails after 20 s.
export default defineConfig({test:{include:["tests/**/*.test.ts"],testTimeout:20000}});
