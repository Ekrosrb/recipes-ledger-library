// The callable `rl` through the Functions emulator, with the Firebase JS SDK: the same path the app takes
// (SDK attaches the ID token, errors come back as code + details).
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInAnonymously, signInWithCustomToken } from 'firebase/auth';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { after } from 'node:test';

const AUTH = process.env['FIREBASE_AUTH_EMULATOR_HOST']!;
const [FN_HOST, FN_PORT] = (process.env['RL_FUNCTIONS_EMULATOR'] ?? '127.0.0.1:5001').split(':') as [string, string];
export const FUNCTIONS_URL = `http://${FN_HOST}:${FN_PORT}/demo-rl/us-central1`;

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

/** The Auth emulator takes an unsigned custom token and answers with a real emulator ID token. */
function customToken(uid: string): string {
  const iat = Math.floor(Date.now() / 1000);
  return [
    b64({ alg: 'none', typ: 'JWT' }),
    b64({
      iss: 'firebase-auth-emulator@example.com', sub: 'firebase-auth-emulator@example.com',
      aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit', uid, iat, exp: iat + 3600,
    }),
    '',
  ].join('.');
}

export type Answer = { ok: true; data: any } | { ok: false; code: string; details: any };

export interface Client {
  /** call the callable (default `rl`) with {op, ...data} */
  call(op: string, data?: object, fn?: string): Promise<Answer>;
  /** the ID token the SDK would send */
  idToken(): Promise<string>;
}

const apps: FirebaseApp[] = [];
let n = 0;

/** `as`: a uid to sign in with a custom token, 'anonymous', {token: a custom token the function made}, or null for no sign-in. */
export async function client(as: string | { token: string } | null): Promise<Client> {
  const app = initializeApp({ projectId: 'demo-rl', apiKey: 'fake-api-key' }, `t${n++}`);
  apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH}`, { disableWarnings: true });
  if (as === 'anonymous') await signInAnonymously(auth);
  else if (typeof as === 'object' && as !== null) await signInWithCustomToken(auth, as.token);
  else if (as !== null) await signInWithCustomToken(auth, customToken(as));
  const fns = getFunctions(app, 'us-central1');
  connectFunctionsEmulator(fns, FN_HOST, Number(FN_PORT));
  return {
    async call(op, data = {}, fn = 'rl') {
      try {
        const r = await httpsCallable(fns, fn, { timeout: 60_000 })({ op, ...data });
        return { ok: true, data: r.data };
      } catch (e) {
        const x = e as { code?: string; details?: unknown };
        return { ok: false, code: String(x.code).replace(/^functions\//, ''), details: x.details };
      }
    },
    idToken: async () => (await auth.currentUser!.getIdToken()),
  };
}

after(async () => {
  await Promise.all(apps.splice(0).map((a) => deleteApp(a)));
});
