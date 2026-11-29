import { loadConfig } from "./config.js";
import { createStore } from "./store/index.js";
import { GeminiService } from "./services/geminiService.js";
import { createApp } from "./app.js";

async function main() {
  const config = loadConfig();
  const store = await createStore(config);
  const gemini = new GeminiService(config);
  const app = createApp({ config, store, gemini });

  // Cloud Run requires listening on 0.0.0.0 and process.env.PORT (default 8080)
  const server = app.listen(config.port, "0.0.0.0", () => {
    console.log(
      JSON.stringify({
        severity: "INFO",
        message: "tablespark_server_started",
        port: config.port,
        store: config.useFirestore ? "firestore" : "memory",
        seed_demo: config.seedDemo,
        gemini_model: config.geminiModel,
        gemini_location: config.geminiLocation
      })
    );
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(JSON.stringify({ severity: "ERROR", message: "startup_failed", error: err.message }));
  process.exit(1);
});
