// Entry point. The only file that imports firebase-functions.
import { defineInt, defineSecret, defineString } from 'firebase-functions/params';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { realDeps, type Deps } from './deps.ts';
import { dispatch } from './ops.ts';

// Defaults live here: a functions/.env would never be committed (.gitignore).
const region = defineString('REGION', { default: 'us-central1' });
const maxInstances = defineInt('MAX_INSTANCES', { default: 2 });
// Read from Secret Manager by Cloud Run at each cold start; in the emulator from functions/.secret.local.
// RL_UID_KEY is bound here once P1.3 uses it.
const RL_KEK = defineSecret('RL_KEK');

let deps: Deps | undefined;

export const rl = onCall(
  {
    region,
    maxInstances,
    cpu: 1,
    concurrency: 8,
    memory: '256MiB',
    timeoutSeconds: 60,
    // Made by infra/main.tf. It has only the roles the function needs; the default compute account has many more.
    // 'name@' is expanded by the Firebase CLI to name@<project-id>.iam.gserviceaccount.com.
    serviceAccount: 'rl-api@',
    secrets: [RL_KEK],
  },
  async (request) => {
    deps ??= realDeps({ log: (line) => logger.info('request', line), kek: () => RL_KEK.value() });
    const out = await dispatch(deps, {
      data: request.data,
      auth: request.auth ? { uid: request.auth.uid, provider: request.auth.token.firebase?.sign_in_provider ?? '' } : undefined,
    });
    if (!out.ok) throw new HttpsError(out.error.rpc, out.error.code, out.error.details());
    return out.body;
  },
);
