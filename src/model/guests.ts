/** Guests as the Life keeps them: e-mails in a text, with the names and photos found for them. */

export type ContactSuggestion = { email: string; name?: string; photo?: string };

export function isGuestEmail(email: string) {
  return /^[^\s@<>,;]+@[^\s@<>,;.]+(?:\.[^\s@<>,;.]+)+$/u.test(email) && email.length <= 254;
}

export const guestEmails = (text: string) => {
  const emails = text.split(/[,;\n]+/).map(email => email.trim()).filter(Boolean);
  const unique = new Map<string, string>();
  for (const email of emails) {
    const key = email.toLowerCase();
    if (!unique.has(key)) unique.set(key, email);
  }
  return [...unique.values()];
};

export function mergeSuggestions(results: ContactSuggestion[]) {
  const contacts = new Map<string, ContactSuggestion>();
  for (const item of results) {
    const id = item.email.toLowerCase();
    const prior = contacts.get(id);
    contacts.set(id, { email: prior?.email ?? item.email, name: prior?.name || item.name, photo: prior?.photo || item.photo });
  }
  return [...contacts.values()];
}

export function isGooglePhoto(url?: string): url is string {
  return typeof url === 'string' && /^https:\/\/([a-z0-9-]+\.)*(googleusercontent\.com|ggpht\.com)\/[^\s]+$/i.test(url);
}

export function matchGuestSuggestions(contacts: ContactSuggestion[], text: string) {
  const query = text.trim().toLowerCase();
  if (query.length < 2) return [];
  const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const terms = normalize(query).split(/\s+/);
  return contacts.map(person => {
    const email = person.email.toLowerCase();
    const searchable = normalize(`${person.name ?? ''} ${email}`);
    const score = email === query ? 3 : email.startsWith(query) ? 2 :
      terms.every(term => searchable.includes(term)) ? 1 : 0;
    return { person, score };
  }).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || Number(!!b.person.photo) - Number(!!a.person.photo))
    .map(item => item.person);
}

export function rememberGuests(guests: string, saved: ContactSuggestion[] = [], fresh: ContactSuggestion[] = []) {
  const emails = new Set(guestEmails(guests).map(email => email.toLowerCase()));
  const contacts = mergeSuggestions([...fresh, ...saved].map(person =>
    ({ ...person, photo: isGooglePhoto(person.photo) ? person.photo : undefined })))
    .filter(person => emails.has(person.email.toLowerCase()) && (person.name || person.photo));
  return contacts.length ? contacts : undefined;
}
