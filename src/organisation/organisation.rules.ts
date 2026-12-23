/**
 * Rules for the organisation profile (docs/organisation-plan.md): Indian
 * states with their GST codes, GSTIN (format, state and check digit), PIN
 * code and the document prefix.
 */

/** GST state codes, as the first two digits of a GSTIN. Kerala (32) is the default. */
export const INDIAN_STATES: Readonly<Record<string, string>> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
};

export const DEFAULT_STATE_CODE = '32';

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** 2-digit state, 10-character PAN, entity number, Z, check character. */
const GSTIN_SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** The GSTIN check character for its first 14 characters (the GSTN's mod-36 scheme). */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

/** Why a GSTIN is wrong for this state, or null when it's right. Expects it upper-cased. */
export function gstinProblem(gstin: string, stateCode: string): string | null {
  if (!GSTIN_SHAPE.test(gstin)) {
    return 'A GSTIN is 15 characters, like 32ABCDE1234F1Z5.';
  }
  if (gstin.slice(0, 2) !== stateCode) {
    const state = INDIAN_STATES[stateCode] ?? 'this state';
    return `A GSTIN for ${state} starts with ${stateCode}.`;
  }
  if (gstinCheckChar(gstin.slice(0, 14)) !== gstin[14]) {
    return 'That GSTIN’s last character doesn’t match. Check it for a typo.';
  }
  return null;
}

export const PIN_CODE = /^[1-9][0-9]{5}$/;

/** 2–6 capital letters or digits; numbers read PREFIX-0001. */
export const PREFIX_SHAPE = /^[A-Z0-9]{2,6}$/;

/** Why a document prefix can't be used, or null when it can. Expects it upper-cased, without the hyphen. */
export function prefixProblem(prefix: string): string | null {
  if (!PREFIX_SHAPE.test(prefix)) return 'Use 2–6 letters or numbers, like INF.';
  if (!/[A-Z]/.test(prefix)) return 'Start the prefix with letters, like INF.';
  return null;
}

/**
 * Why an SVG logo is refused, or null when it's plain artwork: no scripts,
 * event handlers, embedded pages, entity tricks or links to other sites.
 */
export function svgProblem(text: string): string | null {
  if (!/<svg[\s/>]/i.test(text)) return 'That file isn’t an SVG image.';
  const risky = [
    /<script/i,
    /<foreignObject/i,
    /<(iframe|embed|object)\b/i,
    /<!(DOCTYPE|ENTITY)/i,
    /\son[a-z]+\s*=/i,
    /javascript:/i,
    /(href|src)\s*=\s*["']?\s*(https?:|\/\/)/i,
    /url\(\s*["']?\s*(https?:|\/\/)/i,
    /@import/i,
  ];
  return risky.some((pattern) => pattern.test(text))
    ? 'This SVG has scripts or links to other sites. Export it again as plain artwork, or upload a PNG.'
    : null;
}
