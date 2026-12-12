// The Google OAuth clients the function accepts (D38 §2.2). Client ids are public identifiers, not secrets.
// A fork with its own clients sets WEB_CLIENT_ID and ANDROID_CLIENT_IDS in functions/.env.<project-id>.
export const DEFAULT_WEB_CLIENT_ID = '1046308833980-3bcmce6cvb7322m509mbrbkn0k2b7skq.apps.googleusercontent.com';
/** The release client, then the debug client of the Recipe Ledger app. */
export const DEFAULT_ANDROID_CLIENT_IDS =
  '1046308833980-rjpmg1ud92p57slvdunc1a00lgc661cg.apps.googleusercontent.com,1046308833980-4u6fc6i8rsk7nkokmqlgrh0mlt8cjtqo.apps.googleusercontent.com';

export const MAX_ANDROID_CLIENTS = 5;
const CLIENT_ID = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;

export interface Clients {
  web: string;
  android: string[];
}

/** The two parameters as text, or undefined when either is missing or not shaped like client ids. */
export function parseClients(web: string | undefined, android: string | undefined): Clients | undefined {
  const w = web?.trim();
  if (!w || !CLIENT_ID.test(w)) return undefined;
  const ids = (android ?? '').split(',').map((s) => s.trim());
  if (ids.length < 1 || ids.length > MAX_ANDROID_CLIENTS || !ids.every((id) => CLIENT_ID.test(id))) return undefined;
  return { web: w, android: ids };
}
