// Entry point. The only file that imports firebase-functions.
import { defineInt, defineSecret, defineString, projectID } from 'firebase-functions/params';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { realDeps, type Deps } from './deps.ts';
import { dispatch } from './ops.ts';
import { DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID } from './session/clients.ts';

// Defaults live here: a functions/.env would never be committed (.gitignore).
const region = defineString('REGION', { default: 'us-central1' });
const maxInstances = defineInt('MAX_INSTANCES', { default: 2 });
// The full email of the account made by infra/main.tf; setup.sh writes it to functions/.env.<project-id>. The CLI
// needs the full address when it grants the function access to its secret. The default only serves the emulator.
const serviceAccount = defineString('SERVICE_ACCOUNT', { default: 'rl-api@demo-rl.iam.gserviceaccount.com' });
// The Google OAuth clients of the Recipe Ledger app that may sign in (D38). Public identifiers.
const webClientId = defineString('WEB_CLIENT_ID', { default: DEFAULT_WEB_CLIENT_ID });
const androidClientIds = defineString('ANDROID_CLIENT_IDS', { default: DEFAULT_ANDROID_CLIENT_IDS });
// Read from Secret Manager by Cloud Run at each cold start; in the emulator from functions/.secret.local.
const RL_KEK = defineSecret('RL_KEK');
const RL_UID_KEY = defineSecret('RL_UID_KEY');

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
    serviceAccount,
    secrets: [RL_KEK, RL_UID_KEY],
  },
  async (request) => {
    deps ??= realDeps({
      log: (line) => logger.info('request', line),
      kek: () => RL_KEK.value(),
      uidKeyText: () => RL_UID_KEY.value(),
      projectId: projectID.value(),
      webClientId: () => webClientId.value(),
      androidClientIds: () => androidClientIds.value(),
    });
    const out = await dispatch(deps, {
      data: request.data,
      auth: request.auth ? { uid: request.auth.uid, provider: request.auth.token.firebase?.sign_in_provider ?? '' } : undefined,
    });
    if (!out.ok) throw new HttpsError(out.error.rpc, out.error.code, out.error.details());
    return out.body;
  },
);
