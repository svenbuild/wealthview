// `npm run links`: asks every page the app sends the user to (shared/src/links.ts) and names the dead ones. Reads only,
// signs in nowhere. A page that wants a login or a browser (401, 403, 429) is there; whether it still shows what the app
// says, somebody has to look at and then change its `checked` day.
import { LINKS } from '../shared/src/links.ts';

const TIMEOUT_MS = 20_000;
const LOOK_AGAIN_DAYS = 180;

async function answerOf(url) {
  try {
    const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'Mozilla/5.0 (link check)', 'accept-language': 'en' } });
    await response.body?.cancel();
    return { status: response.status, end: response.url };
  } catch (error) {
    return { status: 0, end: String(error.cause?.code ?? error.name) };
  }
}

const addresses = Object.entries(LINKS).flatMap(([name, link]) => [
  { name, url: link.url, checked: link.checked },
  ...(link.source ? [{ name: `${name} (help)`, url: link.source, checked: link.checked }] : []),
]);
const answers = await Promise.all(addresses.map(async (link) => ({ ...link, ...(await answerOf(link.url)) })));
let dead = 0;
for (const { name, url, checked, status, end } of answers) {
  const isDead = status === 0 || status === 404 || status === 410;
  const isOld = Date.now() - Date.parse(checked) > LOOK_AGAIN_DAYS * 86_400_000;
  if (isDead) dead++;
  const word = isDead ? 'DEAD' : status >= 500 ? 'down' : status >= 400 ? 'asks for a browser' : 'ok';
  const moved = status > 0 && new URL(end).href !== new URL(url).href.replace(/#.*$/, '') ? ` -> ${end.slice(0, 100)}` : '';
  console.log(`${word.padEnd(19)}${String(status).padEnd(5)}${name.padEnd(28)}${url}${status === 0 ? ` (${end})` : moved}${isOld ? `, looked at last on ${checked}` : ''}`);
}
console.log(dead === 0 ? 'No dead link.' : `${dead} dead.`);
process.exitCode = dead === 0 ? 0 : 1;
