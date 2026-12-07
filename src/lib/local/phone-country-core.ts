// Countries and their international dialing codes, for the country picker in
// front of every phone field on sign-up (Guest and Host), Google "Complete your
// account", and the host application.
//
// The picker is a convenience on top of phone-core, not a second rule: what the
// field hands its form is still one string — `+<dial> <national number>` — and
// `normalizePhone` decides whether that string is a phone number and how it is
// stored. An Egyptian number picked here as `+20` + `10 1234 5678` therefore
// lands as `01012345678`, exactly as if it had been typed in full.
//
// Names are not stored here: the component asks `Intl.DisplayNames` for them in
// the page's language, so the list reads and searches in Arabic, English, French
// or Spanish without four hand-kept tables. The English name is searched too, so
// "Egypt" finds مصر on the Arabic site.
//
// No runtime imports, so `node --test` can import this file directly — see
// README → Testing.
//
// KEEP IN SYNC — quickin-backend holds a byte-identical copy: the /ops API reads
// a masked phone's country with `countryForPhone` and sends it beside the mask.
// quickin-backend/scripts/check-phone-country-core-parity.mjs fails on drift.

export interface DialCountry {
  /** ISO 3166-1 alpha-2, e.g. "EG". */
  iso: string
  /** Dialing code without the `+`, e.g. "20". NANP members carry their area
   *  code ("1268" for Antigua) so a typed `+1 268…` resolves to the right flag. */
  dial: string
}

/** Pinned to the top of the list and selected on an empty field. */
export const DEFAULT_COUNTRY = 'EG'

// prettier-ignore
export const DIAL_COUNTRIES: readonly DialCountry[] = [
  { iso: 'AF', dial: '93' }, { iso: 'AX', dial: '358' }, { iso: 'AL', dial: '355' },
  { iso: 'DZ', dial: '213' }, { iso: 'AS', dial: '1684' }, { iso: 'AD', dial: '376' },
  { iso: 'AO', dial: '244' }, { iso: 'AI', dial: '1264' }, { iso: 'AG', dial: '1268' },
  { iso: 'AR', dial: '54' }, { iso: 'AM', dial: '374' }, { iso: 'AW', dial: '297' },
  { iso: 'AU', dial: '61' }, { iso: 'AT', dial: '43' }, { iso: 'AZ', dial: '994' },
  { iso: 'BS', dial: '1242' }, { iso: 'BH', dial: '973' }, { iso: 'BD', dial: '880' },
  { iso: 'BB', dial: '1246' }, { iso: 'BY', dial: '375' }, { iso: 'BE', dial: '32' },
  { iso: 'BZ', dial: '501' }, { iso: 'BJ', dial: '229' }, { iso: 'BM', dial: '1441' },
  { iso: 'BT', dial: '975' }, { iso: 'BO', dial: '591' }, { iso: 'BQ', dial: '599' },
  { iso: 'BA', dial: '387' }, { iso: 'BW', dial: '267' }, { iso: 'BR', dial: '55' },
  { iso: 'IO', dial: '246' }, { iso: 'VG', dial: '1284' }, { iso: 'BN', dial: '673' },
  { iso: 'BG', dial: '359' }, { iso: 'BF', dial: '226' }, { iso: 'BI', dial: '257' },
  { iso: 'KH', dial: '855' }, { iso: 'CM', dial: '237' }, { iso: 'CA', dial: '1' },
  { iso: 'CV', dial: '238' }, { iso: 'KY', dial: '1345' }, { iso: 'CF', dial: '236' },
  { iso: 'TD', dial: '235' }, { iso: 'CL', dial: '56' }, { iso: 'CN', dial: '86' },
  { iso: 'CX', dial: '61' }, { iso: 'CC', dial: '61' }, { iso: 'CO', dial: '57' },
  { iso: 'KM', dial: '269' }, { iso: 'CG', dial: '242' }, { iso: 'CD', dial: '243' },
  { iso: 'CK', dial: '682' }, { iso: 'CR', dial: '506' }, { iso: 'CI', dial: '225' },
  { iso: 'HR', dial: '385' }, { iso: 'CU', dial: '53' }, { iso: 'CW', dial: '599' },
  { iso: 'CY', dial: '357' }, { iso: 'CZ', dial: '420' }, { iso: 'DK', dial: '45' },
  { iso: 'DJ', dial: '253' }, { iso: 'DM', dial: '1767' }, { iso: 'DO', dial: '1809' },
  { iso: 'EC', dial: '593' }, { iso: 'EG', dial: '20' }, { iso: 'SV', dial: '503' },
  { iso: 'GQ', dial: '240' }, { iso: 'ER', dial: '291' }, { iso: 'EE', dial: '372' },
  { iso: 'SZ', dial: '268' }, { iso: 'ET', dial: '251' }, { iso: 'FK', dial: '500' },
  { iso: 'FO', dial: '298' }, { iso: 'FJ', dial: '679' }, { iso: 'FI', dial: '358' },
  { iso: 'FR', dial: '33' }, { iso: 'GF', dial: '594' }, { iso: 'PF', dial: '689' },
  { iso: 'GA', dial: '241' }, { iso: 'GM', dial: '220' }, { iso: 'GE', dial: '995' },
  { iso: 'DE', dial: '49' }, { iso: 'GH', dial: '233' }, { iso: 'GI', dial: '350' },
  { iso: 'GR', dial: '30' }, { iso: 'GL', dial: '299' }, { iso: 'GD', dial: '1473' },
  { iso: 'GP', dial: '590' }, { iso: 'GU', dial: '1671' }, { iso: 'GT', dial: '502' },
  { iso: 'GG', dial: '44' }, { iso: 'GN', dial: '224' }, { iso: 'GW', dial: '245' },
  { iso: 'GY', dial: '592' }, { iso: 'HT', dial: '509' }, { iso: 'VA', dial: '39' },
  { iso: 'HN', dial: '504' }, { iso: 'HK', dial: '852' }, { iso: 'HU', dial: '36' },
  { iso: 'IS', dial: '354' }, { iso: 'IN', dial: '91' }, { iso: 'ID', dial: '62' },
  { iso: 'IR', dial: '98' }, { iso: 'IQ', dial: '964' }, { iso: 'IE', dial: '353' },
  { iso: 'IM', dial: '44' }, { iso: 'IL', dial: '972' }, { iso: 'IT', dial: '39' },
  { iso: 'JM', dial: '1876' }, { iso: 'JP', dial: '81' }, { iso: 'JE', dial: '44' },
  { iso: 'JO', dial: '962' }, { iso: 'KZ', dial: '7' }, { iso: 'KE', dial: '254' },
  { iso: 'KI', dial: '686' }, { iso: 'XK', dial: '383' }, { iso: 'KW', dial: '965' },
  { iso: 'KG', dial: '996' }, { iso: 'LA', dial: '856' }, { iso: 'LV', dial: '371' },
  { iso: 'LB', dial: '961' }, { iso: 'LS', dial: '266' }, { iso: 'LR', dial: '231' },
  { iso: 'LY', dial: '218' }, { iso: 'LI', dial: '423' }, { iso: 'LT', dial: '370' },
  { iso: 'LU', dial: '352' }, { iso: 'MO', dial: '853' }, { iso: 'MG', dial: '261' },
  { iso: 'MW', dial: '265' }, { iso: 'MY', dial: '60' }, { iso: 'MV', dial: '960' },
  { iso: 'ML', dial: '223' }, { iso: 'MT', dial: '356' }, { iso: 'MH', dial: '692' },
  { iso: 'MQ', dial: '596' }, { iso: 'MR', dial: '222' }, { iso: 'MU', dial: '230' },
  { iso: 'YT', dial: '262' }, { iso: 'MX', dial: '52' }, { iso: 'FM', dial: '691' },
  { iso: 'MD', dial: '373' }, { iso: 'MC', dial: '377' }, { iso: 'MN', dial: '976' },
  { iso: 'ME', dial: '382' }, { iso: 'MS', dial: '1664' }, { iso: 'MA', dial: '212' },
  { iso: 'MZ', dial: '258' }, { iso: 'MM', dial: '95' }, { iso: 'NA', dial: '264' },
  { iso: 'NR', dial: '674' }, { iso: 'NP', dial: '977' }, { iso: 'NL', dial: '31' },
  { iso: 'NC', dial: '687' }, { iso: 'NZ', dial: '64' }, { iso: 'NI', dial: '505' },
  { iso: 'NE', dial: '227' }, { iso: 'NG', dial: '234' }, { iso: 'NU', dial: '683' },
  { iso: 'NF', dial: '672' }, { iso: 'KP', dial: '850' }, { iso: 'MK', dial: '389' },
  { iso: 'MP', dial: '1670' }, { iso: 'NO', dial: '47' }, { iso: 'OM', dial: '968' },
  { iso: 'PK', dial: '92' }, { iso: 'PW', dial: '680' }, { iso: 'PS', dial: '970' },
  { iso: 'PA', dial: '507' }, { iso: 'PG', dial: '675' }, { iso: 'PY', dial: '595' },
  { iso: 'PE', dial: '51' }, { iso: 'PH', dial: '63' }, { iso: 'PL', dial: '48' },
  { iso: 'PT', dial: '351' }, { iso: 'PR', dial: '1787' }, { iso: 'QA', dial: '974' },
  { iso: 'RE', dial: '262' }, { iso: 'RO', dial: '40' }, { iso: 'RU', dial: '7' },
  { iso: 'RW', dial: '250' }, { iso: 'BL', dial: '590' }, { iso: 'SH', dial: '290' },
  { iso: 'KN', dial: '1869' }, { iso: 'LC', dial: '1758' }, { iso: 'MF', dial: '590' },
  { iso: 'PM', dial: '508' }, { iso: 'VC', dial: '1784' }, { iso: 'WS', dial: '685' },
  { iso: 'SM', dial: '378' }, { iso: 'ST', dial: '239' }, { iso: 'SA', dial: '966' },
  { iso: 'SN', dial: '221' }, { iso: 'RS', dial: '381' }, { iso: 'SC', dial: '248' },
  { iso: 'SL', dial: '232' }, { iso: 'SG', dial: '65' }, { iso: 'SX', dial: '1721' },
  { iso: 'SK', dial: '421' }, { iso: 'SI', dial: '386' }, { iso: 'SB', dial: '677' },
  { iso: 'SO', dial: '252' }, { iso: 'ZA', dial: '27' }, { iso: 'KR', dial: '82' },
  { iso: 'SS', dial: '211' }, { iso: 'ES', dial: '34' }, { iso: 'LK', dial: '94' },
  { iso: 'SD', dial: '249' }, { iso: 'SR', dial: '597' }, { iso: 'SJ', dial: '47' },
  { iso: 'SE', dial: '46' }, { iso: 'CH', dial: '41' }, { iso: 'SY', dial: '963' },
  { iso: 'TW', dial: '886' }, { iso: 'TJ', dial: '992' }, { iso: 'TZ', dial: '255' },
  { iso: 'TH', dial: '66' }, { iso: 'TL', dial: '670' }, { iso: 'TG', dial: '228' },
  { iso: 'TK', dial: '690' }, { iso: 'TO', dial: '676' }, { iso: 'TT', dial: '1868' },
  { iso: 'TN', dial: '216' }, { iso: 'TR', dial: '90' }, { iso: 'TM', dial: '993' },
  { iso: 'TC', dial: '1649' }, { iso: 'TV', dial: '688' }, { iso: 'VI', dial: '1340' },
  { iso: 'UG', dial: '256' }, { iso: 'UA', dial: '380' }, { iso: 'AE', dial: '971' },
  { iso: 'GB', dial: '44' }, { iso: 'US', dial: '1' }, { iso: 'UY', dial: '598' },
  { iso: 'UZ', dial: '998' }, { iso: 'VU', dial: '678' }, { iso: 'VE', dial: '58' },
  { iso: 'VN', dial: '84' }, { iso: 'WF', dial: '681' }, { iso: 'EH', dial: '212' },
  { iso: 'YE', dial: '967' }, { iso: 'ZM', dial: '260' }, { iso: 'ZW', dial: '263' },
]

/**
 * Which country a shared code means when the number alone can't tell — `+1` is
 * read as the US, `+44` as the UK. Only consulted when the country already
 * selected in the picker doesn't own the code itself.
 */
const PRIMARY_FOR_DIAL: Record<string, string> = {
  '1': 'US', '7': 'RU', '39': 'IT', '44': 'GB', '47': 'NO', '61': 'AU',
  '212': 'MA', '262': 'RE', '358': 'FI', '590': 'GP', '599': 'CW',
}

/**
 * Countries whose national numbers keep their leading 0 after the country code
 * (Italy's landlines, Côte d'Ivoire's and Congo's ten-digit plan). Everywhere
 * else a leading 0 is the trunk prefix dialled at home and dropped abroad, so a
 * host who types `010…` after `+20` still means `+20 10…`.
 */
const KEEPS_LEADING_ZERO = new Set(['IT', 'SM', 'VA', 'CI', 'CG'])

const BY_ISO = new Map(DIAL_COUNTRIES.map((c) => [c.iso, c]))

export function countryByIso(iso: string | null | undefined): DialCountry | undefined {
  return iso ? BY_ISO.get(iso.toUpperCase()) : undefined
}

/** The flag emoji for an ISO code: two regional-indicator letters. */
export function flagEmoji(iso: string): string {
  return iso
    .toUpperCase()
    .replace(/[A-Z]/g, (ch) => String.fromCodePoint(0x1f1e6 + ch.charCodeAt(0) - 65))
}

function digitsOf(s: string): string {
  return s.replace(/[٠-٩۰-۹]/g, (d) => String((d.codePointAt(0) as number) & 0xf)).replace(/\D/g, '')
}

/**
 * The country a full international digit string starts with, by longest code.
 * `prefer` wins a tie, so a Canadian who picked Canada stays on Canada.
 */
export function matchDialPrefix(
  digits: string,
  prefer?: string
): { country: DialCountry; rest: string } | null {
  for (let len = Math.min(4, digits.length); len >= 1; len--) {
    const head = digits.slice(0, len)
    const owners = DIAL_COUNTRIES.filter((c) => c.dial === head)
    if (!owners.length) continue
    const country =
      owners.find((c) => c.iso === prefer) ??
      owners.find((c) => c.iso === PRIMARY_FOR_DIAL[head]) ??
      owners[0]
    return { country, rest: digits.slice(len) }
  }
  return null
}

/**
 * Split a stored or typed phone value into the picker's two halves.
 *
 * - `+…` / `00…`  → matched against the dialing codes.
 * - `0…`          → a local number; read as Egyptian (what `normalizePhone`
 *                   stores for Egypt), keeping the trunk 0 the user sees.
 * - anything else → the national part of `fallback`'s country.
 */
export function splitPhone(
  value: string | null | undefined,
  fallback: string = DEFAULT_COUNTRY
): { iso: string; national: string } {
  const raw = String(value ?? '').trim()
  const fb = countryByIso(fallback) ? fallback.toUpperCase() : DEFAULT_COUNTRY
  if (!raw) return { iso: fb, national: '' }

  const intl = raw.startsWith('+') || raw.startsWith('00')
  const digits = digitsOf(raw)
  if (intl) {
    const m = matchDialPrefix(raw.startsWith('00') ? digits.slice(2) : digits, fb)
    if (m) return { iso: m.country.iso, national: m.rest }
    return { iso: fb, national: digits }
  }
  if (digits.startsWith('0')) return { iso: DEFAULT_COUNTRY, national: digits }
  return { iso: fb, national: digits }
}

/**
 * The single string the form submits: `+<dial> <national>`, or `''` when no
 * number has been typed (so "required" still means required).
 */
export function joinPhone(iso: string, national: string): string {
  const country = countryByIso(iso)
  let digits = digitsOf(national)
  if (!digits) return ''
  if (!country) return digits
  if (!KEEPS_LEADING_ZERO.has(country.iso)) digits = digits.replace(/^0/, '')
  return `+${country.dial} ${digits}`
}

/**
 * The country a phone number we SHOW belongs to — the flag and name printed
 * beside a guest's number on a host's booking, a host's number on a paid one,
 * the user's own profile and the /ops console. Read from the dialing code only;
 * nothing is looked up and nothing is stored.
 *
 * - `+…` / `00…`  → the longest dialing code it starts with. A shared code is
 *                   read as its primary country (`+1` → US unless the area code
 *                   names a Caribbean member, `+44` → UK, `+7` → Russia): the
 *                   number alone cannot say more, so neither do we.
 * - `0…`          → Egypt. `normalizePhone` stores every Egyptian number in the
 *                   local `01…` / `02…` form and every other one as `+<digits>`,
 *                   so a stored leading 0 is Egyptian by construction.
 * - anything else → `null`: bare digits with no code, a masked `••••5678`, or
 *                   garbage. The caller then shows the number alone — a wrong
 *                   flag is worse than no flag.
 */
export function countryForPhone(value: string | null | undefined): DialCountry | null {
  const raw = String(value ?? '')
    .trim()
    .replace(/[٠-٩۰-۹]/g, (d) => String((d.codePointAt(0) as number) & 0xf))
  // Every character must be a digit or a separator: a masked "+•••••••5678"
  // has lost its code, and reading "5678" as Chile's +56 would be a lie.
  if (!raw || /[^\d\s().+-]/.test(raw)) return null
  const digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+') || raw.startsWith('00')) {
    const intl = raw.startsWith('00') ? digits.slice(2) : digits
    // A code alone ("+20") is not a number yet.
    if (intl.length < 4) return null
    return matchDialPrefix(intl)?.country ?? null
  }
  if (/^0[1-9]/.test(digits)) return countryByIso(DEFAULT_COUNTRY) ?? null
  return null
}

/** Lower-case, accent-free, so "cote" finds "Côte d'Ivoire". */
export function foldForSearch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ًͯ-ٰٟ]/g, '') // Latin accents, Arabic harakat
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase()
    .trim()
}

export interface SearchableCountry extends DialCountry {
  /** Name in the page's language. */
  name: string
  /** English name, searched as well. */
  englishName: string
}

/**
 * Countries matching `query` by name (either language), ISO code or dialing
 * code, best matches first: a name that starts with the query before one that
 * merely contains it. An empty query returns the list unchanged.
 */
export function searchCountries<T extends SearchableCountry>(list: readonly T[], query: string): T[] {
  const q = foldForSearch(query)
  if (!q) return [...list]
  const qDigits = q.replace(/^\+|^00/, '')
  const dialQuery = /^\d+$/.test(qDigits)

  const scored: Array<{ c: T; score: number; i: number }> = []
  list.forEach((c, i) => {
    let score = -1
    if (dialQuery) {
      if (c.dial === qDigits) score = 0
      else if (c.dial.startsWith(qDigits)) score = 1
    } else {
      const names = [foldForSearch(c.name), foldForSearch(c.englishName)]
      if (c.iso.toLowerCase() === q) score = 0
      else if (names.some((n) => n.startsWith(q))) score = 1
      else if (names.some((n) => n.split(/[\s\-'’(),.]+/).some((w) => w.startsWith(q)))) score = 2
      else if (names.some((n) => n.includes(q))) score = 3
    }
    if (score >= 0) scored.push({ c, score, i })
  })
  return scored.sort((a, b) => a.score - b.score || a.i - b.i).map((s) => s.c)
}
