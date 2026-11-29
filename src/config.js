import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

export const CURATED_TAGS = [
  { id: "startups", label: "Startups" },
  { id: "football", label: "Football" },
  { id: "anime", label: "Anime" },
  { id: "coffee-nerd", label: "Coffee Nerd" },
  { id: "new-in-town", label: "New in Town" },
  { id: "design", label: "Design" },
  { id: "ai-tech", label: "AI & Tech" },
  { id: "books", label: "Books" },
  { id: "running", label: "Running" },
  { id: "indie-games", label: "Indie Games" },
  { id: "photography", label: "Photography" },
  { id: "music", label: "Music" },
  { id: "cooking", label: "Cooking" },
  { id: "cinema", label: "Cinema" },
  { id: "travel", label: "Travel" },
  { id: "podcasts", label: "Podcasts" },
  { id: "cycling", label: "Cycling" },
  { id: "board-games", label: "Board Games" },
  { id: "writing", label: "Writing" },
  { id: "remote-work", label: "Remote Work" },
  { id: "languages", label: "Languages" },
  { id: "fitness", label: "Fitness" },
  { id: "cats-dogs", label: "Cats & Dogs" },
  { id: "sustainability", label: "Sustainability" }
];

export const CURATED_TAG_MAP = new Map(CURATED_TAGS.map((t) => [t.id, t.label]));

export const SESSION_TTL_MS = 90 * 60 * 1000; // 90 minutes
export const SESSION_EXTEND_MS = 60 * 60 * 1000; // +60 minutes
export const MAX_GEMINI_CALLS_PER_SESSION = 3;
export const COOKIE_NAME = "tablespark_session";

export function loadSampleCafes() {
  const raw = readFileSync(join(ROOT_DIR, "sample_data", "cafes.json"), "utf8");
  return JSON.parse(raw);
}

export function loadDemoGuests() {
  const raw = readFileSync(join(ROOT_DIR, "sample_data", "demo_guests.json"), "utf8");
  return JSON.parse(raw);
}

export function loadConfig(env = process.env, argv = process.argv) {
  const isCloudRun = Boolean(env.K_SERVICE);
  const seedDemo = argv.includes("--seed-demo") || env.SEED_SAMPLE_GUESTS === "true";
  const projectId = env.GOOGLE_CLOUD_PROJECT || "cultivated-age-516204-m5";
  const geminiLocation = env.GOOGLE_CLOUD_LOCATION || "global";
  const geminiModel = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const useFirestore = env.USE_FIRESTORE === "true" || isCloudRun;
  const sessionSecret = env.SESSION_SECRET || (isCloudRun ? "" : "local-dev-only-secret-change-in-prod");

  if (!sessionSecret) {
    throw new Error("SESSION_SECRET environment variable must be configured in production.");
  }

  return {
    port: Number(env.PORT || 8080),
    isProduction: env.NODE_ENV === "production" || isCloudRun,
    isCloudRun,
    seedDemo: !isCloudRun && seedDemo,
    projectId,
    geminiLocation,
    geminiModel,
    useFirestore,
    sessionSecret
  };
}
