"use strict";

const {explicitKnownCityLexicalMatchV2}=require("./stylist_event_locality_v2");

const occasionTextV2 = (value) => String(value || "").normalize("NFD").replace(/\p{M}/gu, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const OUTFIT = /\b(?:outfit\w*|oblie\w*|co si (?:mam )?dat|co (?:mam )?na seba|vyber mi|co si mam vziat)\b/u;
const SPORT = /\b(?:na (?:futbal\w*|hokej\w*|basketbal\w*|rugby)|zapas\w*|stadion\w*)\b/u;
const NEUTRAL = /\b(?:nikomu|neutraln\w*|len divak|bez klubov\w*|nefandim|je mi to jedno|neviem)\b/u;
const EXPLICIT_NEUTRAL_TEAM = /\b(?:nikomu|neutraln\w*|len divak|bez klubov\w*|nefandim|je mi to jedno)\b/u;
const UNKNOWN_EVENT_LOGISTICS = /\bneviem\s+(?:o kolkej|kedy|presn\w* cas|kde presne|cas zaciatku)\b/u;
const TEAM = /\b(?:fandim\w*|drzim palce|som fanusik\w*|chelsea|manchester united|man united|man utd|manutd|liverpool\w*|arsenal\w*|barcelon\w*|real madrid|bayern\w*|dortmund\w*|spart\w*|slovan\w*|inter milan|maju hrat|newcastle\w*)\b/u;
const PAIR = /\b(?:proti|vs|versus)\b/u;
const DRESS = /\b(?:dress (?:cod\w*|kod\w*)|dresscode|oblecenie ma byt|black tie|white tie|smart casual|business casual|business formal|formaln\w*|neformaln\w*|bez pravidiel|bez dress|elegantn\w*|na pozvank\w*|vsetci (?:mame|maju)|musime|musi byt)\b/u;
const COLORS = Object.freeze([
  {key: "beige", label: "béžová", test: /\b(?:bezov\w*|beige)\b/u},
  {key: "black", label: "čierna", test: /\b(?:ciern\w*|black)\b/u},
  {key: "white", label: "biela", test: /\b(?:biel\w*|white)\b/u},
  {key: "red", label: "červená", test: /\b(?:cerven\w*|red)\b/u},
  {key: "blue", label: "modrá", test: /\b(?:modr\w*|blue)\b/u},
  {key: "green", label: "zelená", test: /\b(?:zelen\w*|green)\b/u},
]);

function occasionKindV2(input) {
  const x = occasionTextV2(input);
  if (!OUTFIT.test(x)) return null;
  if (SPORT.test(x) && !/\b(?:hrat|hram|trening\w*)\b/u.test(x)) return "team";
  if (/\b(?:svadb\w*|wedding)\b/u.test(x)) return "dress";
  if (/\b(?:pohovor\w*|(?:pracovn\w+|firemn\w+|sluzobn\w+|spolocnostn\w+) (?:vecer\w*|vecier\w*|oslav\w*|recepci\w*)|(?:corporate|work|business) dinner)\b/u.test(x)) return "formality";
  if (/\b(?:gala|galavecer\w*|vecier\w*)\b/u.test(x) && /\b(?:black|white) tie\b/u.test(x)) return "dress";
  if (/\b(?:tematick\w+ (?:party|vecier\w*|oslava|koncert)|kostymov\w*)\b/u.test(x)) return "theme";
  if (/\b(?:festival\w*|open air|zahradn\w+ slavnost)\b/u.test(x) &&
      /\b(?:vonku|outdoor|open air|na trave|na asfalte|na dlazbe|na vydlazden\w*)\b/u.test(x) &&
      /\b(?:dnes|zajtra|pozajtra|sobot\w*|nedel\w*|piatok|pondel\w*|utorok|stred\w*|stvrtok)\b/u.test(x) &&
      /\b(?:rano|vecer|popoludni|poobede|o \d{1,2})\b/u.test(x) &&
      /\b(?:v|vo|do|pri)\s+\p{Lu}/u.test(String(input))) return "surface";
  return null;
}
function explicitClubDirectionV2(input) {
  const x = occasionTextV2(input);
  if (NEUTRAL.test(x)) return false;
  if (/\b(?:fandim\w*|drzim palce|som fanusik\w*)\b/u.test(x)) return true;
  if (PAIR.test(x)) return false;
  return TEAM.test(x) || /\bmanchest(?:er|r)\w*\b/u.test(x) && /\bna united\b/u.test(x) ||
    /\b(?:na|zapas)\s+(?:manchester city|real|juventus|milan)\b/u.test(x);
}

const QUESTIONS = Object.freeze({
  team: "Komu fandíš, alebo chceš radšej neutrálny outfit bez klubových znakov?",
  dress: "Je na pozvánke dress code alebo určená farba?",
  formality: "Bude to skôr formálne, alebo stačí upravené neformálne oblečenie?",
  theme: "Aká je téma večierka? Môžem ju decentne naznačiť aj bez kostýmu.",
  surface: "Budeš hlavne na tráve, alebo na spevnenom povrchu?",
});
const WHYS = Object.freeze({
  team: "Aby som ti omylom nevybral farby alebo logo iného klubu. Môžeme ísť aj úplne neutrálne.",
  dress: "Nechcem prehliadnuť pokyny z pozvánky. Ak žiadne nie sú, vyberiem primerane slávnostný outfit.",
  formality: "Iný outfit sa hodí do formálneho prostredia a iný do uvoľneného. Ak nevieš, zvolím strednú cestu.",
  theme: "Aby som vedel, či má outfit ladiť s konkrétnou témou alebo môže zostať bežný.",
  surface: "Po daždi môže byť na tráve mäkko a mokro aj vtedy, keď už neprší. Pri asfalte to riešim inak.",
});
function occasionQuestionV2(kind, input) {
  if (!kind || !QUESTIONS[kind]) return null;
  const x = occasionTextV2(input);
  if (kind === "team" ? explicitClubDirectionV2(x) || NEUTRAL.test(x) :
    kind === "dress" ? DRESS.test(x) || NEUTRAL.test(x) :
      kind === "formality" ? DRESS.test(x) || /\b(?:v banke|v dielni|v kancelarii|startup\w*|korporat\w*|do obleku)\b/u.test(x) :
        kind === "theme" ? /\b(?:tema je|v style|ako kostym|bez kostym\w*|dress code|retro|osemdesiat\w*|80 roky)\b/u.test(x) :
          /\b(?:na trave|travnat\w*|asfalt\w*|dlazb\w*|vydlazd\w*|spevnen\w*|beton\w*|v hale|vnutri|neviem aky je povrch)\b/u.test(x)) return null;
  return QUESTIONS[kind];
}
// A team answer can contain a separate time/venue clause. Preserve the whole
// reply so the follow-up does not lose logistical detail. Resolve abbreviated
// Manchester names only when the prior user explicitly named that city.
function mixedTeamAnswerV2(raw, priorInput) {
  const match = /^([^,;\n]+?)(?:[,;\n]|[.!]\s+)\s*(.+)$/u.exec(raw);
  const head = (match?.[1] || raw).trim().replace(/[.!]+$/u, "");
  const tail = match?.[2]?.trim() || "";
  const x = occasionTextV2(head), prior = occasionTextV2(priorInput);
  if (!head || head.includes("?") || NEUTRAL.test(x) || /^(?:nie|ziadnemu|ani jednemu)$/u.test(x) || PAIR.test(x) || !/^[\p{L}\p{M}][\p{L}\p{M}0-9 .''-]{0,62}$/u.test(head) || x.split(" ").length > 6) return null;
  if (tail && (!/\b(?:zapas\w*|zacina\w*|o \d{1,2}|dnes|zajtra|pozajtra|vecer|rano|v hale|vonku|stadion\w*|v meste|v krajine)\b/u.test(occasionTextV2(tail)) && !UNKNOWN_EVENT_LOGISTICS.test(occasionTextV2(tail)) ||
      /\b(?:ale|vlastne|namiesto|mozno|nefandim|proti|vs|versus)\b/u.test(occasionTextV2(tail)) || /\bneviem\b/u.test(occasionTextV2(tail)) && !UNKNOWN_EVENT_LOGISTICS.test(occasionTextV2(tail)))) return null;
  if (/^(?:united|city|man u|man utd|man city)$/u.test(x)) {
    if (!explicitKnownCityLexicalMatchV2(priorInput,"Manchester")) {
      return {ambiguous:true};
    }
    const name = /city/u.test(x) ? "Manchester City" : "Manchester United";
    return {detail: `Fandím tímu ${name}. ${tail}`.trim()};
  }
  if (!tail || /\b(?:zajtra|dnes|vecer|rano|idem|hodinu|divak|zapas|stadion)\b/u.test(x)) return null;
  return {detail: `Fandím tímu ${head}. ${tail}`};
}
function occasionAnswerV2(kind, input, priorInput = null) {
  const raw = String(input || "").replace(/\s+/g, " ").trim().slice(0, 360);
  const x = occasionTextV2(raw);
  if (!x || /^(?:dakujem|dik|ok|aha|rozumiem|super|jasne)$/u.test(x)) return {kind: "hold"};
  if (/^(?:a )?(?:preco|naco|je to dolezite|co to meni)/u.test(x)) return {kind: "explain", reply: WHYS[kind]};
  if (occasionKindV2(raw) || /^(?:zmen plan|nakoniec idem|uz to neries|nechaj tak|zabudni|novy outfit)/u.test(x)) return {kind: "new"};
  if (kind === "team") {
    if (/^(?:ako divak|som divak|na futbal|na hokej|na basketbal|len pozeram|idem sa pozriet)\b/u.test(x)) {
      return {kind: "nonanswer", detail: raw, lead: "Rozumiem, ideš ako divák."};
    }
    const neutralDetail = () => ({kind:"answer", detail:"Chcem neutrálny outfit bez klubových znakov, nefandím nikomu." +
      (/\b(?:zapas\w*|zacina\w*|o \d{1,2}|dnes|zajtra|pozajtra|vecer|rano|v hale|vonku)\b/u.test(x) ? " " + raw : "")});
    if (EXPLICIT_NEUTRAL_TEAM.test(x) || /^(?:nie|ani jednemu|ziadnemu|len sa idem pozriet)$/u.test(x)) return neutralDetail();
    const boundedName = /^[\p{L}\p{M}][\p{L}\p{M}0-9 .'’-]{0,62}[.!]?$/u.test(raw) &&
      x.split(" ").length <= 6 && !/\b(?:zajtra|dnes|vecer|rano|idem|hodinu|v anglicku)\b/u.test(x);
    if (explicitClubDirectionV2(x) || UNKNOWN_EVENT_LOGISTICS.test(x) && TEAM.test(x) && !PAIR.test(x)) return {kind: "answer", detail: raw};
    const mixed = mixedTeamAnswerV2(raw, priorInput);
    if (mixed?.detail) return {kind: "answer", detail: mixed.detail};
    if (mixed?.ambiguous) return {kind:"nonanswer", detail:raw, lead:"Takúto skratku používa viac klubov."};
    if (NEUTRAL.test(x)) return neutralDetail();
    if (boundedName && !PAIR.test(x) && !raw.includes("?")) {
      return {kind: "answer", detail: "Fandím tímu " + raw.replace(/[.!]+$/u, "") + "."};
    }
    return {kind: "nonanswer", detail: raw};
  }
  if (kind === "surface" && /^neviem\b/u.test(x)) return {kind: "answer", detail: "Neviem, aký je povrch. Nehádaj ho."};
  if (kind === "dress" && /\b(?:som host|ako host|idem ako host|som svedok)\b/u.test(x) && !DRESS.test(x)) {
    return {kind: "nonanswer", detail: raw, lead: /\bsvedok\b/u.test(x) ? "Rozumiem, ideš ako svedok." : "Rozumiem, ideš ako hosť."};
  }
  if (kind === "dress" && /\b(?:paci sa mi|mam rad|preferujem|najradsej|idealne|ak sa da)\b/u.test(x) && !DRESS.test(x)) {
    return {kind: "nonanswer", detail: raw, lead: "Farbu beriem ako tvoju preferenciu."};
  }
  if (kind === "dress" && /^(?:neviem|nie|nic|bez kodu|ziadny)\b/u.test(x)) return {kind: "answer", detail: "Na pozvánke nemám známy dress code ani predpísanú farbu."};
  if (kind === "formality" && /^neviem\b/u.test(x)) return {kind: "answer", detail: "Formálnosť neviem, zvoľ upravený stred."};
  if (kind === "theme" && /^(?:neviem|nie|bez kostymu)\b/u.test(x)) return {kind: "answer", detail: "Bez kostýmu, tému nepoznám."};
  if (kind === "surface" && /\b(?:trav\w*|asfalt\w*|dlazb\w*|beton\w*|spevnen\w*|vnutri|hala)\b/u.test(x) &&
      !/\b(?:na|vonku|v hale|vnutri)\b/u.test(x)) return {kind: "answer", detail: "Povrch je " + raw + "."};
  return {kind: "answer", detail: raw};
}
function mandatoryEventColorV2(input) {
  const x = occasionTextV2(input);
  if (!/\b(?:svadb\w*|wedding|vecier\w*|dress code|dresscode|oslava)\b/u.test(x) ||
      !/\b(?:vsetci (?:mame|maju)|musim\w*|musi\w*|povinn\w*|urcen\w+ farb\w*|dress code(?: je| ma byt)?)\b/u.test(x) ||
      /\b(?:bez dress|neznam\w* dress|dress code neviem|dress code nie je|nie je povinn\w*)\b/u.test(x)) return null;
  const clauses = String(input).split(/[.!?;]+/u).map(occasionTextV2)
    .map((clause) => clause.replace(/\b(?:black|white) tie\b/gu, ""))
    .filter((clause) => /\b(?:vsetci (?:mame|maju)|musim\w*|musi\w*|povinn\w*|urcen\w+ farb\w*|dress code)\b/u.test(clause));
  const matching = COLORS.filter((color) => clauses.some((clause) => color.test.test(clause) &&
    !/\b(?:nesmie\w*|nechcem|bez)\b/u.test(clause)));
  if (matching.length !== 1) return null;
  const colorClause = clauses.find((clause) => matching[0].test.test(clause)) || "";
  const slot = /\b(?:vrch\w*|trick\w*|kosel\w*|bluz\w*|top)\b/u.test(colorClause) ? "upper_body" :
    /\b(?:spodok|nohavic\w*|sukn\w*)\b/u.test(colorClause) ? "lower_body" :
      /\b(?:topank\w*|obuv)\b/u.test(colorClause) ? "feet" : null;
  return {...matching[0], slot};
}
function itemMatchesEventColorV2(item, color) {
  const label = occasionTextV2([item?.name, ...(item?.colors || [])].join(" "));
  return color.test.test(label);
}
function strictFormalDressV2(input, wardrobe) {
  const x = occasionTextV2(input);
  if (!(OUTFIT.test(x) || /\b(?:svadb\w*|wedding|dress (?:cod\w*|kod\w*)|dresscode|vecier\w*|gala)\b/u.test(x)) ||
      /\b(?:nie je|nie black|nie white|bez dress|nechcem black|nechcem white|black tie optional|white tie optional)\b/u.test(x) || /\b(?:(?:black|white) tie (?:alebo|or)|(?:alebo|or) (?:black|white) tie)\b/u.test(x)) return null;
  const whiteTie = /\bwhite tie\b/u.test(x);
  if (!whiteTie && !/\bblack tie\b/u.test(x)) return null;
  const label = whiteTie ? "white tie" : "black tie";
  const family = whiteTie ? /\b(?:frak\w*|tailcoat\w*)\b/u : /\b(?:tuxedo\w*|smoking\w*|dinner jacket)\b/u;
  const required = wardrobe.find((item) => family.test(occasionTextV2([
    item.id, item.name, item.canonicalType, item.stylingVisualEvidence,
  ].slice(1).join(" "))));
  return {label, piece: whiteTie ? "frak" : "smoking", required};
}
module.exports = {
  occasionKindV2, occasionQuestionV2, occasionAnswerV2, mandatoryEventColorV2, itemMatchesEventColorV2, strictFormalDressV2,
};
