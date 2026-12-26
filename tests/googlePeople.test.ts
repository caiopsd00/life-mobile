import { afterEach, expect, it, vi } from 'vitest';
import { getMyGooglePhoto, queryGooglePeople, warmGoogleContacts } from '../core/googleCalendar/people';
import { guestEmails, matchGuestSuggestions, rememberGuests } from '../core/model/guests';

afterEach(() => vi.unstubAllGlobals());

it('normaliza e-mails e usa somente nomes, endereços de e-mail e fotos entregues pelo Google', async () => {
  const person = {
    names: [{ displayName: 'Convidada de teste' }],
    emailAddresses: [{ value: 'guest@example.com' }, { value: 'invalid' }],
    photos: [{ url: 'https://example.com/photo.png' }, { url: 'https://lh3.googleusercontent.com/allowed' }],
  };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ results: [] }))
    .mockResolvedValueOnce(Response.json({ results: [{ person }] }))
    .mockResolvedValueOnce(Response.json({ people: [{ ...person, photos: [{ url: person.photos[0].url }] }] }));
  vi.stubGlobal('fetch', fetch);
  await warmGoogleContacts('fixture-token');
  await expect(queryGooglePeople('fixture-token', 'contacts', 'guest')).resolves.toEqual([
    { email: 'guest@example.com', name: 'Convidada de teste', photo: person.photos[1].url },
  ]);
  await expect(queryGooglePeople('directory-token', 'directory', 'guest')).resolves.toMatchObject([
    { email: 'guest@example.com', name: 'Convidada de teste', photo: undefined },
  ]);
  const [warm, contacts, directory] = fetch.mock.calls.map(([url]) => new URL(url));
  expect(warm.searchParams.get('query')).toBe('');
  expect(contacts.searchParams.get('readMask')).toBe('names,emailAddresses,photos');
  expect(directory.pathname).toBe('/v1/people:searchDirectoryPeople');
  expect(directory.searchParams.getAll('sources')).toContain('DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE');
  expect(guestEmails('Guest@example.com; guest@example.com, other@example.com')).toEqual(['Guest@example.com', 'other@example.com']);
});


it('busca apenas a foto do perfil da conta Google autorizada', async () => {
  const photo = 'https://lh3.googleusercontent.com/account-photo';
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ photos: [
    { url: 'https://lh3.googleusercontent.com/default', default: true },
    { url: photo, metadata: { primary: true } },
  ] }));
  vi.stubGlobal('fetch', fetch);
  await expect(getMyGooglePhoto('profile-token')).resolves.toBe(photo);
  const [target, options] = fetch.mock.calls[1];
  expect(new URL(target).pathname).toBe('/v1/people/me');
  expect(new URL(target).searchParams.get('personFields')).toBe('photos');
  expect(options.headers.Authorization).toBe('Bearer profile-token');
});

it('sugere nomes e e-mails e mantém nome e foto apenas para os convidados escolhidos', () => {
  const ana = { name: 'Ana Vitória', email: 'ana@example.com', photo: 'https://lh3.googleusercontent.com/ana' };
  const other = { name: 'Outro', email: 'outro@example.org' };
  expect(matchGuestSuggestions([other, ana], 'ana vitoria')).toEqual([ana]);
  expect(matchGuestSuggestions([other, ana], 'ana@exa')).toEqual([ana]);
  expect(rememberGuests('Ana@example.com', [ana], [other])).toEqual([ana]);
  expect(rememberGuests('outro@example.org', [ana], [other])).toMatchObject([other]);
  expect(rememberGuests('', [ana])).toBeUndefined();
});

it('usa a foto do endpoint de perfil sem chamar a People API quando a imagem está disponível', async () => {
  const picture = 'https://lh3.googleusercontent.com/profile';
  const request = vi.fn().mockResolvedValue(Response.json({ picture }));
  vi.stubGlobal('fetch', request);
  await expect(getMyGooglePhoto('token')).resolves.toBe(picture);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe('https://openidconnect.googleapis.com/v1/userinfo');
});
