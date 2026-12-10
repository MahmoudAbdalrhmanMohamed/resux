import { trimTrailingDots } from "../../core/text.js";
// Bundled list of known gambling, adult and scam domains. The keyword rules
// catch domains that name what they are (api.casino, betting-gateway), but a
// link to a known service whose name carries no keyword (bet365.com,
// xvideos.com) passes them. A URL to one of these services is the same
// content as naming it, so a hit maps to the matching content category and
// its default action, and policy category overrides apply the same way.
//
// Matching is exact host or any subdomain of a listed entry, never a bare
// suffix: notbet365.com does not match bet365.com, and bet365.com.evil.example
// does not either.
//
// The scam section can only carry notorious, documented operations: phishing
// and fraud domains are ephemeral, so that work stays with the keyword
// pattern rules.

export type BlockedDomainCategory = "gambling" | "adultContent" | "security";

const GAMBLING_DOMAINS = [
  "bet365.com",
  "1xbet.com",
  "bwin.com",
  "betway.com",
  "unibet.com",
  "williamhill.com",
  "ladbrokes.com",
  "paddypower.com",
  "betfair.com",
  "coral.co.uk",
  "skybet.com",
  "betfred.com",
  "betvictor.com",
  "boylesports.com",
  "sportingbet.com",
  "betsson.com",
  "pinnacle.com",
  "sbobet.com",
  "dafabet.com",
  "188bet.com",
  "22bet.com",
  "20bet.com",
  "melbet.com",
  "mostbet.com",
  "parimatch.com",
  "stake.com",
  "roobet.com",
  "cloudbet.com",
  "sportsbet.io",
  "bitcasino.io",
  "bc.game",
  "rollbit.com",
  "gamdom.com",
  "duelbits.com",
  "thunderpick.com",
  "fortunejack.com",
  "draftkings.com",
  "fanduel.com",
  "betmgm.com",
  "pokerstars.com",
  "ggpoker.com",
  "partypoker.com",
  "888.com",
  "888casino.com",
  "888poker.com",
  "888sport.com",
  "betonline.ag",
  "bovada.lv",
  "leovegas.com",
  "casumo.com",
  "mrgreen.com",
  "rizk.com",
  "videoslots.com",
  "bet-at-home.com",
  "tipico.com",
  "marathonbet.com",
  "10bet.com",
  "betwinner.com",
  "spinpalace.com",
  "jackpotcity.com",
  "royalvegas.com",
  "thelotter.com",
];

const ADULT_DOMAINS = [
  "pornhub.com",
  "xvideos.com",
  "xnxx.com",
  "xhamster.com",
  "redtube.com",
  "youporn.com",
  "tube8.com",
  "spankbang.com",
  "eporner.com",
  "tnaflix.com",
  "drtuber.com",
  "porn.com",
  "sex.com",
  "onlyfans.com",
  "fansly.com",
  "manyvids.com",
  "clips4sale.com",
  "chaturbate.com",
  "stripchat.com",
  "livejasmin.com",
  "cam4.com",
  "myfreecams.com",
  "bongacams.com",
  "camsoda.com",
  "flirt4free.com",
  "streamate.com",
  "imlive.com",
  "brazzers.com",
  "realitykings.com",
  "bangbros.com",
  "naughtyamerica.com",
  "mofos.com",
  "twistys.com",
  "digitalplayground.com",
  "adultfriendfinder.com",
  "ashleymadison.com",
  "xhamsterlive.com",
  "nhentai.net",
  "hanime.tv",
  "rule34.xxx",
  "e-hentai.org",
];

const SCAM_DOMAINS = ["bitconnect.com", "onecoin.eu"];

export const BLOCKED_DOMAINS: ReadonlyMap<string, BlockedDomainCategory> = new Map([
  ...GAMBLING_DOMAINS.map((domain): [string, BlockedDomainCategory] => [domain, "gambling"]),
  ...ADULT_DOMAINS.map((domain): [string, BlockedDomainCategory] => [domain, "adultContent"]),
  ...SCAM_DOMAINS.map((domain): [string, BlockedDomainCategory] => [domain, "security"]),
]);

export interface BlockedDomainMatch {
  domain: string;
  category: BlockedDomainCategory;
}

export function normalizeHost(rawHost: string): string {
  return trimTrailingDots(rawHost
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, ""));
}

export function matchBlockedDomain(rawHost: string): BlockedDomainMatch | null {
  const host = normalizeHost(rawHost);
  if (!host) {
    return null;
  }
  for (const [domain, category] of BLOCKED_DOMAINS) {
    if (host === domain || host.endsWith("." + domain)) {
      return { domain, category };
    }
  }
  return null;
}
