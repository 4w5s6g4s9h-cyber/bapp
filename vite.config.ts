import vinext from "vinext";
import { defineConfig } from "vite";
import { sites } from "./build/sites-vite-plugin";
import hosting from "./.openai/hosting.json";

const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const portfolioDatabaseBinding = typeof hosting.d1 === "string" ? hosting.d1 : null;
// De echte UUID komt in CI uit de account en wordt voor deployment nogmaals
// gecontroleerd. Dit neutrale lokale ID houdt builds en de lokale Worker
// onafhankelijk van een persoonlijk Cloudflare-account.
const localDatabaseId = "00000000-0000-0000-0000-000000000000";

export default defineConfig(async () => {
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: {
          main: "./worker/index.ts",
          compatibility_flags: ["nodejs_compat"],
          d1_databases: portfolioDatabaseBinding ? [{
            binding: portfolioDatabaseBinding,
            database_name: "bapp-portfolio",
            database_id: process.env.BAPP_PORTFOLIO_D1_DATABASE_ID || localDatabaseId,
            migrations_dir: "migrations",
          }] : [],
          assets: {
            binding: "ASSETS",
            html_handling: "none",
            run_worker_first: true,
          },
        },
      }),
    ],
  };
});
