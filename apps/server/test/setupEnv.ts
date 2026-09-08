// Runs once per test worker, before any test file's imports are evaluated,
// so src/lib/env.ts sees a valid, isolated configuration.
process.env.NODE_ENV = "test";
process.env.DATABASE_URL ??= "file:./test.db";
process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-prod";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-prod";
process.env.JWT_ACCESS_TTL = "15m";
process.env.JWT_REFRESH_TTL = "30d";
process.env.CORS_ORIGIN = "http://localhost:5173";
process.env.PORT = "4099";
