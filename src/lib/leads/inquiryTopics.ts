/**
 * Сонирхогчийн асуултыг сэдвээр ангилах (үл хөдлөх / авто зарын бизнес).
 *
 * WHY RULES, NOT THE LLM: энэ нь мессеж бүр дээр ажиллана. Дүрэм нь үнэгүй,
 * шууд, тайлбарлагдана — мөн хуучин `chat_history`-г нэг ч токен зарцуулалгүй
 * буцааж ангилж чадна (тайлан эхний өдрөөсөө өгөгдөлтэй гарна).
 *
 * КИРИЛЛ + ЛАТИН: Монгол хэрэглэгчдийн багагүй хэсэг латинаар галиглаж бичдэг
 * ("une hed ve", "zeeleer avch boloh uu"). Зөвхөн кирилл таньдаг ангилагч
 * тэднийг бүгдийг "бусад" руу хийнэ, тиймээс сэдэв бүр хоёр хэлбэртэй.
 *
 * Энэ файл цэвэр функцүүд — DB, сүлжээ байхгүй. Бичих тал нь `inquiryLog.ts`.
 */

export const INQUIRY_TOPICS = [
    'price',
    'mortgage',
    'payment_terms',
    'location',
    'layout',
    'viewing',
    'availability',
    'handover',
    'documents',
    'amenities',
    'details',
    'contact',
    'other',
] as const;

export type InquiryTopic = (typeof INQUIRY_TOPICS)[number];

export const INQUIRY_TOPIC_LABELS: Record<InquiryTopic, string> = {
    price: 'Үнэ',
    mortgage: 'Зээл / ипотек',
    payment_terms: 'Төлбөрийн нөхцөл',
    location: 'Байршил',
    layout: 'Талбай / өрөө / давхар',
    viewing: 'Үзлэг / уулзалт',
    availability: 'Байгаа эсэх',
    handover: 'Ашиглалтад орох хугацаа',
    documents: 'Гэрээ / бичиг баримт',
    amenities: 'Тохижилт / дэд бүтэц',
    details: 'Дэлгэрэнгүй мэдээлэл',
    contact: 'Холбоо барих',
    other: 'Бусад',
};

export function isInquiryTopic(value: unknown): value is InquiryTopic {
    return typeof value === 'string' && (INQUIRY_TOPICS as readonly string[]).includes(value);
}

/**
 * Жагсаалтын ДАРААЛАЛ чухал: мессеж хэд хэдэн сэдэвт таарвал эхэнд байгаа нь
 * "гол сэдэв" болно. Тусгай сэдэв ерөнхийгөөсөө өмнө — "зээлээр авбал үнэ хэд
 * вэ" нь үнийн асуулт биш, зээлийн асуулт.
 *
 * Латин хэв загварууд үгийн хил (`\b`) шаардана — эс бол "une" нь "tune"-д,
 * "hed" нь "shed"-д таарна. Кирилл дээр JS-ийн `\b` ажилладаггүй тул кирилл
 * хэв загварууд язгуураар (хил шаардалгүй) таарна; монгол хэл залгаварт тул
 * энэ нь "зээлээр", "зээлийн" бүгдийг барих давуу талтай.
 */
const TOPIC_PATTERNS: Array<{ topic: Exclude<InquiryTopic, 'other'>; patterns: RegExp[] }> = [
    {
        topic: 'mortgage',
        patterns: [
            /ипотек/i,
            /зээл/i,
            /лизинг/i,
            /\d\s*%-?\s*(ийн|ын)?\s*(хүү|зээл)/i,
            /жилийн хүү|сарын хүү|хүүтэй/i,
            /банк(аар|ны|тай)/i,
            /\b(ipotek|ipotyek|zeel\w*|lizing|leasing|mortgage|loan)\b/i,
            /\bbank(aar|nii|tai)\b/i,
        ],
    },
    {
        topic: 'payment_terms',
        patterns: [
            /урьдчилгаа/i,
            /хуваа(ж|н)\s*төл/i,
            /хэсэгчл/i,
            /төлбөрийн\s*(нөхцөл|хуваарь|хэлбэр)/i,
            /бартер/i,
            /хямдр|хөнгөл/i,
            /бэлнээр/i,
            /\b(uridchilgaa|urdchilgaa|huvaaj\s*tul\w*|huwaaj\s*tul\w*|barter|hyamdral\w*|hungulult\w*|belneer)\b/i,
        ],
    },
    {
        topic: 'handover',
        patterns: [
            /ашиглалт(а|ан)д\s*ор/i,
            /хүлээлгэ(ж|н)\s*өг/i,
            /хэзээ\s*(бар|дуус|ор|хүлээлг)/i,
            /баригдаж\s*(байгаа|дуус)/i,
            /түлхүүр\s*гардуул/i,
            /\b(ashiglaltad\s*or\w*|ashiglaltand\s*or\w*|huleelgej\s*ug\w*|hezee\s*(or|duus|bari)\w*)\b/i,
        ],
    },
    {
        topic: 'viewing',
        patterns: [
            /үз(эх|мээр|ье|ж\s*бол|үүл)/i,
            /үзлэг/i,
            /очи(ж|х|ё|мор)/i,
            /загварын\s*байр/i,
            /уулз(ах|ъя|маар)/i,
            /\b(uzeh|uzmeer|uzye|uzej\s*bol\w*|uzleg|ochij|ochih|ochiy\w*|uulzah|uulzay\w*|zagvariin\s*bair)\b/i,
        ],
    },
    {
        topic: 'documents',
        patterns: [
            /гэрчилгээ/i,
            /гэрээ/i,
            /бичиг\s*баримт/i,
            /өмчл(өл|өх)/i,
            /нотариат/i,
            /барьцаа/i,
            /\b(gerchilgee|geree\w*|bichig\s*barimt|umchlul|notariat|baritsaa)\b/i,
        ],
    },
    {
        topic: 'location',
        patterns: [
            /хаана/i,
            /байршил|байрлал/i,
            /хаяг/i,
            /дүүрэг|хороо(нд|ны|лол)?/i,
            /аль\s*(хавь|орчим|талд)/i,
            /ойрхон|ойр\s*(уу|юу|байдаг)/i,
            /\b(haana|hayag|bairshil|bairlal|duureg|horoo\w*|ali\s*havi\w*|oirhon)\b/i,
        ],
    },
    {
        topic: 'layout',
        patterns: [
            /\d+\s*(өрөө|м2|мкв|м²|m2|mkv)/i,
            /хэдэн\s*(өрөө|давхар|мкв|м2)/i,
            /өрөөтэй/i,
            /талбай/i,
            /давхар(т|ын|тай)?/i,
            /зохион\s*байгуулалт|план|зураг\s*төсөл/i,
            /\b(uruu\w*|oroo\w*|talbai|davhar\w*|plan\w*|zohion\s*baiguulalt)\b/i,
        ],
    },
    {
        topic: 'amenities',
        patterns: [
            /зогсоол|гараж/i,
            /лифт|цахилгаан\s*шат/i,
            /цэцэрлэг|сургууль/i,
            /тавилга/i,
            /засвар(тай|гүй)?/i,
            /халаалт|дулаан/i,
            /сөх/i,
            /тагт|цонх|харагдац/i,
            /тоглоомын\s*талбай|ногоон\s*байгууламж/i,
            /\b(zogsool|garaj|garage|lift|tsetserleg|surguuli|tavilga\w*|zasvar\w*|halaalt|soh)\b/i,
        ],
    },
    {
        topic: 'availability',
        patterns: [
            /байгаа\s*(юу|юм\s*уу)/i,
            /бий\s*юу/i,
            /зарагд(сан|аа|чих)/i,
            /сул\s*(байр|өрөө|байгаа)/i,
            /үлдсэн/i,
            /захиал(га|ах|сан)/i,
            /\b(baigaa\s*yu+|baigaa\s*uu|bii\s*yu+|zaragdsan|zaragdaa\w*|uldsen|zahialga\w*)\b/i,
        ],
    },
    {
        topic: 'price',
        patterns: [
            // "үнэхээр", "үнэн", "үнэнч" нь үнэ биш.
            /(^|[^а-яөүё])үн(э(?!хээр|н(?![а-яөүё])|нч|мш)|ийг|ийн|ээр)/i,
            /хэд(ээр|\s*вэ|\s*юм|\s*бэ|\s*байна)/i,
            /хэдэн\s*(төгрөг|сая|тэрбум)/i,
            /хэчнээн/i,
            // "200 саяын дотор" гэх мэт төсвийн МЭДЭГДЭЛ энд орохгүй — тэр нь
            // асуулт биш, сонирхогчийн шаардлага (customers.lead_profile).
            /\b(une|unetei|uniig|hed\s*(ve|we|yum|be|bn|baina)|heden\s*(tugrug|togrog|saya)|price)\b/i,
        ],
    },
    {
        // Тодорхой зүйл асуугаагүй ч сонирхсон дохио: "дэлгэрэнгүй мэдээлэл
        // авъя", зарын "Дэлгэрэнгүй" товч.
        topic: 'details',
        patterns: [
            /дэлгэрэнгүй/i,
            /мэдээлэл\s*(авъя|авья|авмаар|өгөөч|өгнө|өгөх|хэрэгтэй|явуул)/i,
            /танилцуул/i,
            /сонирхож\s*байна/i,
            /\b(delgerengui|medeelel\s*(avya|avmaar|ugnu|ugooch|uguuch)|taniltsuul\w*|sonirhoj\s*(baina|bn))\b/i,
        ],
    },
    {
        topic: 'contact',
        patterns: [
            // "утас" → "утсаа", "утсыг": эгшиг гээгддэг тул хоёр язгуур.
            /утас|утс(аа|ыг|аар|ан)/i,
            /дугаар(аа|\s*өг)/i,
            /холбогд/i,
            /менежер|ажилтан|оператор/i,
            /залга/i,
            /\b(utas\w*|dugaar\w*|holbogd\w*|menejer|manager|zalga\w*)\b/i,
        ],
    },
];

/** Асуултын шинж: асуултын тэмдэг эсвэл монгол асуух сул үг / үг. */
const QUESTION_HINTS = [
    /\?/,
    /(^|\s)(уу|үү|юу|юү|вэ|бэ)(\s|[.!?]|$)/i,
    /(^|\s)(яаж|яах|ямар|хэзээ|хэн|хаана|хэд|хэдэн|хэчнээн|яагаад|аль)(\s|$)/i,
    /\b(uu|yu+|ve|we|yaj|yamar|hezee|haana|hed|heden|yagaad)\b/i,
    /\b(how|what|when|where|which)\b/i,
];

export interface InquiryClassification {
    /** Гол сэдэв — `topics[0]`. */
    topic: InquiryTopic;
    /** Мессежид таарсан бүх сэдэв, чухлын дарааллаар. */
    topics: InquiryTopic[];
}

/** Мессежийн эхний мэндчилгээ — "Сайн байна уу" дахь "уу" нь асуулт биш. */
const LEADING_GREETING =
    /^(сайн\s*байна\s*уу|сайн\s*уу|байна\s*уу|sain\s*baina\s*uu|sain\s*bn\s*uu|sain\s*uu|sn\s*bn\s*uu|snu|bnu|hi|hello|hey)[\s,.!?👋🙏]*/i;

/** 8 оронтой монгол дугаар (зай / зураастай бичсэнийг ч). */
const PHONE_LIKE = /(?:\d[\s-]?){8}/;

function looksLikeQuestion(text: string): boolean {
    return QUESTION_HINTS.some((re) => re.test(text));
}

/**
 * Мессежийг ангилна. Асуулт ч биш, ямар нэг сэдэв ч хөндөөгүй мессежид
 * (мэндчилгээ, "баярлалаа", ганц утасны дугаар) `null` буцаана — эдгээрийг
 * бүртгэвэл "Бусад" сэдэв тайланг бүхэлд нь дарна.
 */
export function classifyInquiry(message: string | null | undefined): InquiryClassification | null {
    const raw = (message ?? '').normalize('NFKC').trim();
    // 1000-аас урт нь асуулт биш, хуулж тавьсан текст.
    if (raw.length > 1000) return null;
    const text = raw.replace(LEADING_GREETING, '').trim();
    if (text.length < 2) return null;

    const topics: InquiryTopic[] = [];
    for (const { topic, patterns } of TOPIC_PATTERNS) {
        if (patterns.some((re) => re.test(text))) topics.push(topic);
    }

    if (topics.length === 0) {
        // Сэдэв танигдаагүй ч асуулт мөн бол алдахгүй — тайлангийн "Бусад" хэсэг
        // нь дүрэмд дараа нь юу нэмэхийг харуулдаг газар.
        if (!looksLikeQuestion(text)) return null;
        // Хэт богино асуулт ("юу?", "за юу") бол дуу чимээ.
        if (text.replace(/[^\p{L}\p{N}]+/gu, '').length < 6) return null;
        return { topic: 'other', topics: ['other'] };
    }

    // "Миний утас 99112233" бол асуулт биш, хариулт — бүртгэхгүй.
    if (topics.length === 1 && topics[0] === 'contact' && PHONE_LIKE.test(text) && !looksLikeQuestion(text)) {
        return null;
    }

    // "Холбоо барих" жагсаалтын хамгийн сүүлд байгаа тул өөр сэдэвтэй хамт
    // таарвал ("утсаа үлдээе, урьдчилгаа хэд вэ") хэзээ ч гол сэдэв болохгүй.
    return { topic: topics[0], topics };
}

// ── Аль зарын тухай асуусан бэ ──────────────────────────────────────────────

const normalizeForMatch = (text: string) =>
    text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export interface ListingRef {
    id?: string;
    name: string;
}

/**
 * Мессежид нэр нь бүтнээрээ дурдагдсан зарыг олно. Хэд хэдэн зар таарвал
 * хамгийн урт нэртэйг авна ("Ривер Гарден" ба "Ривер Гарден 2 өрөө" хоёулаа
 * таарвал тодорхой нь зөв). 4-өөс богино нэр ("А", "2 ө") санамсаргүй таарна
 * гэж тооцож алгасна.
 */
export function matchListing(message: string | null | undefined, listings: ListingRef[]): string | null {
    if (!message || listings.length === 0) return null;
    const text = ` ${normalizeForMatch(message)} `;
    let best: { id: string; len: number } | null = null;
    for (const l of listings) {
        if (!l.id) continue;
        const name = normalizeForMatch(l.name);
        if (name.length < 4) continue;
        if (text.includes(` ${name} `) && (!best || name.length > best.len)) {
            best = { id: l.id, len: name.length };
        }
    }
    return best?.id ?? null;
}

// ── AI хариулж чадсан уу ────────────────────────────────────────────────────

/**
 * AI мэдээлэлгүйгээс хариултыг менежерт түлхсэн хэллэгүүд. "Менежер тантай
 * холбогдоно" (утас авсны дараах хэвийн дамжуулалт) ЭНД ОРОХГҮЙ — тэр бол
 * амжилттай урсгал, мэдлэгийн цоорхой биш.
 */
const DEFERRAL_PATTERNS = [
    /тодруул(ж|аад|на|ъя)/i,
    /лавла(ж|ад|на|аад)/i,
    /(мэдээлэл|мэдээ)\s*(надад\s*)?(алга|байхгүй)/i,
    /(яг|нарийн)\s*(хэлж|мэдэхгүй|хариулж)/i,
    /хариулж\s*чадахгүй/i,
    /мэдэхгүй\s*байна/i,
    /менежер(ээс|т)\s*(асуу|шалга)/i,
    /жагсаалтад\s*(алга|байхгүй)/i,
];

/** Эдгээр сэдвийг менежерт шилжүүлэх нь хэвийн — "хариулж чадаагүй" гэж тоолохгүй. */
const HANDOFF_IS_NORMAL: ReadonlySet<InquiryTopic> = new Set(['contact', 'viewing']);

export function wasAnswered(topic: InquiryTopic, response: string | null | undefined): boolean {
    if (HANDOFF_IS_NORMAL.has(topic)) return true;
    const text = (response ?? '').trim();
    // Хариу хоосон = AI унтарсан / лимит хүрсэн. Мэдлэгийн цоорхой биш.
    if (!text) return true;
    return !DEFERRAL_PATTERNS.some((re) => re.test(text));
}

/** Тайланд гаргах асуултын текст: нэг мөр, 500 тэмдэгт. */
export function cleanQuestionText(message: string): string {
    return message
        .replace(/^\[Story-д хариулсан\]\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 500);
}
