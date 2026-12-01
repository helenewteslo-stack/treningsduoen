// Sender morsomme påminnelser når det har gått 3 eller 7 dager siden forrige økt.
// Kjøres daglig av GitHub Actions (.github/workflows/paminnelser.yml).
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
if (!sa.project_id) {
  console.error('Mangler hemmeligheten FIREBASE_SERVICE_ACCOUNT.');
  process.exit(1);
}
initializeApp({ credential: cert(sa) });
const db = getFirestore();
const messaging = getMessaging();
const TEST = process.env.TEST === '1';
const APP_URL = process.env.APP_URL || undefined;

const MESSAGES = {
  3: [
    'Vektene har begynt å lure på om de har gjort noe galt. Tre dager uten deg, {navn}!',
    'Tre dager siden sist. Sofaen sender sin hilsen, og den virker litt for fornøyd.',
    'Pling! Musklene dine har meldt seg savnet. Sist sett for tre dager siden.',
    'Knebøyen savner deg, {navn}. Den sier det ikke høyt, men vi ser det i blikket.',
    'Tre dager uten trening. Treningsskoene har begynt å se på andre føtter.',
  ],
  7: [
    'En hel uke, {navn}! Treningsklærne har startet en støttegruppe.',
    'Sju dager uten økt. Manualene vurderer å flytte inn hos naboen.',
    'Det har gått en uke. Selv handleposene har fått mer løft enn deg i det siste. Én økt i dag?',
    'Ukealarm! Treningssenteret har hengt opp et bilde av deg med teksten «Savnet».',
    'Sju dager, {navn}. Ukevinneren er snart avgjort, og det ser ikke ut til å bli deg. Ennå.',
  ],
};
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// Dagens dato i Norge som YYYY-MM-DD
const osloDate = (d) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const dayNum = (ymd) => {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 864e5;
};

const [profilesSnap, sessionsSnap, tokensSnap] = await Promise.all([
  db.collection('profiles').get(),
  db.collection('sessions').get(),
  db.collection('tokens').get(),
]);

const lastByPid = {};
for (const d of sessionsSnap.docs) {
  const s = d.data();
  if (!s.pid || !s.date) continue;
  if (!lastByPid[s.pid] || s.date > lastByPid[s.pid]) lastByPid[s.pid] = s.date;
}
const tokensByPid = {};
for (const d of tokensSnap.docs) {
  const pid = d.data().pid;
  if (!pid) continue;
  (tokensByPid[pid] ||= []).push(d.id);
}

const today = dayNum(osloDate(new Date()));
let sent = 0;

for (const p of profilesSnap.docs) {
  const prof = p.data();
  const tokens = tokensByPid[p.id] || [];
  const last = lastByPid[p.id] || (prof.created ? osloDate(new Date(prof.created)) : null);
  const days = last ? today - dayNum(last) : null;
  const navn = prof.name || 'du';

  let body = null;
  if (TEST) body = `Testvarsel: påminnelsene virker, ${navn}! ${days === null ? '' : `Det er ${days} dager siden forrige økt.`}`.trim();
  else if (days === 3 || days === 7) body = pick(MESSAGES[days]).replaceAll('{navn}', navn);

  console.log(`${navn}: ${days ?? '–'} dager siden siste økt, ${tokens.length} telefon(er)${body ? ', sender' : ''}`);
  if (!body || !tokens.length) continue;

  const res = await messaging.sendEachForMulticast({
    tokens,
    notification: { title: 'Treningsduoen', body },
    webpush: APP_URL ? { fcmOptions: { link: APP_URL } } : undefined,
  });
  sent += res.successCount;

  // Rydd bort telefoner som ikke lenger tar imot varsler
  await Promise.all(
    res.responses.map((r, i) => {
      const code = r.error?.code || '';
      if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token')) {
        return db.collection('tokens').doc(tokens[i]).delete();
      }
      return null;
    })
  );
}

console.log(`Ferdig. Sendte ${sent} varsel(er).`);
