import { FirestoreStore } from "./firestoreStore.js";
import { MemoryStore } from "./memoryStore.js";

export async function createStore(config) {
  const store = config.useFirestore
    ? new FirestoreStore({ projectId: config.projectId })
    : new MemoryStore({ seedDemo: config.seedDemo });
  await store.init();
  return store;
}
