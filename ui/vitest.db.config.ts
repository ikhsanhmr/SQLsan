// Uji yang butuh server database sungguhan, dipisah dari `npm test` biasa
// (vitest.config.ts hanya memuat src/**/*.test.ts).
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { environment: "node", include: ["tests-db/**/*.test.ts"], testTimeout: 30000 },
});
