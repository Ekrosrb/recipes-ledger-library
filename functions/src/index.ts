// Entry point. The only file that imports firebase-functions.
import { defineInt, defineString } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { realDeps, type Deps } from './deps.ts';
import { handle } from './http.ts';

// Defaults live here: a functions/.env would never be committed (.gitignore).
const region = defineString('REGION', { default: 'us-central1' });
const maxInstances = defineInt('MAX_INSTANCES', { default: 2 });

let deps: Deps | undefined;

export const rlApi = onRequest(
  {
    region,
    maxInstances,
    cpu: 1,
    concurrency: 8,
    memory: '256MiB',
    timeoutSeconds: 60,
    invoker: 'public',
  },
  async (req, res) => {
    deps ??= realDeps({ log: (line) => logger.info('request', line) });
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v[0] : v;
    const out = await handle(deps, {
      method: req.method,
      path: req.path,
      headers,
      body: req.rawBody ?? (req.body === undefined ? undefined : JSON.stringify(req.body)),
    });
    res.status(out.status).json(out.body);
  },
);
