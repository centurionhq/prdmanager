import type { FastifyInstance } from 'fastify';

/** `GET /api/health` (SDD-006 §Arquitectura): a liveness check with no dependency on the database, mailer or LLM. */
export function registerHealthRoute(app: FastifyInstance, chatTurnsRunning: () => boolean): void {
  app.get('/api/health', { config: { access: { public: true } } }, async () => ({ status: 'ok' }));
  // For whoever is about to restart the server: whether a chat turn is running, and nothing about it.
  app.get('/api/health/turns', { config: { access: { public: true } } }, async () => ({ busy: chatTurnsRunning() }));
}
