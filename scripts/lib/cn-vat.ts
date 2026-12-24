/**
 * China import VAT by 8-digit code, DERIVED: no official per-code list was found.
 *
 * The standard rate is 13%. The 9% goods are described in words in MOF/STA
 * Announcement 2026 No. 9, annex 1; GACC Announcement 2026 No. 15 lists the
 * codes where only part of the code is 9%. A code gets a rate only where that
 * wording is clear for the whole code. Anything mixed, exempt, special or
 * uncertain returns null, which the site shows as "n/a".
 */
export const PARTIAL_9 = new Set(
  `04109090 05119990 09109910 15121100 15121900 15149900 15159090 15179010 15179090 18010000 19021100 19021900 31051000
   38089210 38089290 38089400 39201090 39202090 39204300 39204900 45011000 53050020 53050091 53050092 53050099 84082010
   84082090 84089091 84089092 84089093 84135010 84135020 84135031 84135039 84135090 84136021 84136022 84136029 84136031
   84136032 84136039 84136040 84136050 84136060 84136090 84137010 84137091 84137099 84138100 84295211 84295212 84295219
   85232990 87013000 87019110 87019210 87019310 87019410 87019510`.split(/\s+/)
);

/** Found in review: codes that mix goods at different rates, inside otherwise clear headings. */
const MIXED =
  "04014000 04015000 " + // cream is excluded from the 9% milk rule
  "0306 040790 " + // may be cooked in the shell
  "15119020 " + // palm stearin, not clearly an edible oil
  "28369940 " + // includes ammonium bicarbonate, a fertiliser
  "29053990 29125000 " + // medicine ingredients; snail killer
  "41012011 41015011 41019011 41022110 41022910 41039011 41039021 " + // hides that were part tanned
  "4902 " + // 9% needs a domestic serial number
  "84451900 84678900"; // cotton gins; garden and farm hand tools

const starts = (code: string, prefixes: string) => prefixes.split(" ").some((p) => code.startsWith(p));

// Whole headings (or subheadings) that the 9% note clearly covers.
const NINE =
  "01 02 0301 0302 0303 0304 0306 0307 0308 0401 0407 0409 06 07 0801 0802 0803 0804 0805 0806 0807 0808 0809 0810 0813 " +
  "090111 090112 1001 1002 1003 1004 1005 1006 1007 1008 1101 1102 1103 1104 1201 1202 1203 1204 1205 1206 1207 " +
  "1507 1508 1509 1511 151550 2304 2305 2306 27111100 271112 271113 271121 310210 310221 3103 3104 310520 310530 310540 " +
  "400110 400121 400122 4101 4102 4103 4902 5001 5201";

// Mixed, exempt, specially treated or simply not clear enough to state.
const UNCLEAR =
  "0305 0309 0408 0410 05 0811 0812 0814 0901 0902 0903 0904 0905 0906 0907 0908 0909 0910 1105 1106 1107 1108 1109 " +
  "1208 1209 1210 1211 1212 1213 1214 13 14 15 1601 1602 1603 1604 1605 1702 1801 1802 1902 1904 2001 2002 2003 2004 2005 2006 2007 2008 " +
  "2201 2209 23 2401 2501 2510 2530 2621 270120 270220 2703 2705 2711 2716 2814 2834 2835 29 3002 3003 3004 31 3507 3808 382499 " +
  "4001 4301 4401 4402 4403 4404 4501 4601 4602 4707 4901 4903 4904 4905 4906 4907 4911 5002 5003 5101 5102 5103 5202 5203 " +
  "5301 5302 5303 5305 6701 7101 7102 7106 7108 7110 7112 7118 8201 8407 8408 8413 8414 8419 8421 8424 8428 8429 8430 " +
  "8432 8433 8434 8435 8436 8437 8438 8479 8523 8701 8716 88 8902 8906 8907 8908 9018 9021 97 98";

// Industrial organic chemicals with no pesticide, fuel or special-medicine question over them.
const PLAIN_ORGANICS = "2901 2902 2905 2907 2912 2914 2915 2917 2936 2940";

export function chinaVat(code: string, nameZh = ""): 9 | 13 | null {
  if (!/^\d{8}$/.test(code)) return null;
  if (PARTIAL_9.has(code)) return null;
  // Smoked or cooked food, spraying gear, fertiliser and feed grades sit inside otherwise plain headings.
  if (/肥|农药|农用|农业|饲料|熏|熟|鱼翅|燕窝|金币|货币/.test(nameZh)) return null;
  if (starts(code, MIXED)) return null;
  if (starts(code, NINE)) return 9;
  if (starts(code, PLAIN_ORGANICS)) return 13;
  if (starts(code, UNCLEAR)) return null;
  return 13;
}
