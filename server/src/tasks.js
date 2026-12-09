// Разбор заявки из сообщения в теме Telegram.
// Понимает строки «Ключ: значение» (RU/RO) и свободный текст: дату, время, вредителей, телефон, адрес.

const TZ = process.env.TZ_DISPLAY || 'Europe/Chisinau';

const KEYS = {
  company: ['клиент', 'юрлицо', 'юр.лицо', 'компания', 'заказчик', 'фирма', 'организация', 'client', 'beneficiar', 'denumire', 'firma'],
  address: ['адрес', 'адресс', 'объект', 'adresa', 'adresă', 'obiect', 'locatie', 'locație'],
  date: ['дата', 'день', 'data', 'ziua'],
  time: ['время', 'час', 'ora', 'timp'],
  procedure: ['обработка', 'услуга', 'тип', 'процедура', 'вид работ', 'serviciu', 'tratament', 'lucrare'],
  pests: ['вредител', 'насеком', 'грызун', 'daunator', 'dăunător', 'daunatori', 'dăunători'],
  phone: ['телефон', 'тел', 'контакт', 'telefon', 'tel', 'contact'],
  comment: ['коммент', 'примеч', 'заметк', 'инфо', 'comentariu', 'nota', 'notă', 'info'],
  area: ['площадь', 'м2', 'м²', 'suprafata', 'suprafață', 'm2'],
};

// Категории как в журнале компании: plosniță, roșcat, negru, zburătoare, rozătoare, purici, furnici, viespe.
// Порядок важен: сначала уточнённые тараканы, потом общее «тараканы».
const PEST_RULES = [
  ['Клопы', /клоп|plo[sș]ni[tț]/],
  ['Рыжие тараканы', /рыж|прусак|ro[sș]ca[tț]/],
  ['Чёрные тараканы', /ч[её]рн\S*\s+тарак|тарак\S*\s+ч[её]рн|(^|[^\p{L}])negr[uie]([^\p{L}]|$)/u],
  ['Тараканы', /тарак|g[aâi]nd[aă]c/],
  ['Летающие насекомые', /летающ|zbur[aă]t/],
  ['Муравьи', /мурав|furnic/],
  ['Блохи', /блох|pure[cț]|purici/],
  ['Осы', /(^|[^\p{L}])ос(а|ы|иное|иные|иного)([^\p{L}]|$)|шерш|viesp/u],
  ['Мухи', /(^|[^\p{L}])мух|mu[sș]t|musc/u],
  ['Моль / кожееды', /моль|кожеед|molii|molie/],
  ['Комары', /комар|[tț][aâ]n[tț]ar/],
  ['Клещи', /клещ|c[aă]pu[sș]/],
  ['Грызуны', /грызун|roz[aă]to/],
  ['Мыши', /мыш|[sș]oarec/],
  ['Крысы', /крыс|[sș]obolan/],
];

const RODENTS = new Set(['Мыши', 'Крысы', 'Грызуны']);

function detectProcedure(text, pests) {
  const t = text.toLowerCase();
  if (/дезинф|dezinf/.test(t)) return 'Дезинфекция';
  if (/дератиз|deratiz/.test(t)) return 'Дератизация';
  if (/дезинс|dezins/.test(t)) return 'Дезинсекция';
  if (pests.length && pests.every((p) => RODENTS.has(p))) return 'Дератизация';
  if (pests.length) return 'Дезинсекция';
  return '';
}

function detectPests(text) {
  const t = text.toLowerCase();
  const found = PEST_RULES.filter(([, re]) => re.test(t)).map(([name]) => name);
  // уточнённый вид вытесняет общее «тараканы»
  return found.includes('Рыжие тараканы') || found.includes('Чёрные тараканы') ? found.filter((p) => p !== 'Тараканы') : found;
}

// район / страна в адресе: «rl. Ialoveni», «r-l Ialoveni», «raionul Orhei», «р-н …»; «Republica Moldova» — лишнее, убираем
const REGION_LINE = /^(r-?l\.?|r-nul|raion(ul)?|р-н|район|mun\.|municipiul|jud\.?)\s*\p{L}/iu;
const COUNTRY_RE = /[,\s]*\b(Republica\s+Moldova|Rep\.?\s*Moldova|Moldova|RM)\b[,\s]*/giu;
// «13.00-14.00 -» / «13:00–14:00» — окно времени; берём начало
const TIME_RANGE = /(^|[\s,])([01]?\d|2[0-3])[.:]([0-5]\d)\s*[-–—]\s*([01]?\d|2[0-3])[.:]([0-5]\d)(?=[\s,\-–—]|$)\s*[-–—]?/;
// название фирмы в кавычках: «„GUSTELIER GRUP”», «SRL "Beta"», «ООО «Альфа»»
const QUOTED_COMPANY = /((?:S\.?R\.?L\.?|Î\.?I\.?|I\.?I\.?|Î\.?M\.?|S\.?A\.?|ООО|ОАО|ЗАО|ИП)\s*)?[„"«“]([^"»”“„]{2,80})[”"»“]/u;
const ADDRESS_MARK = /(^|[\s,(])(r-?l\.?|raionul|р-н|ул\.?|улица|пр-т|просп|бул\.?|бульвар|пер\.?|г\.|город|с\.|село|дом|кв\.?|квартира|подъезд|этаж|str\.?|strada|stradela|bd\.?|bul\.?|bulevardul|bd-ul|pia[țţt]a|[șşs]oseaua|aleea|calea|or\.|oraș|mun\.|s\.|sat|com\.|ap\.?|apt\.?|bl\.|sc\.|et\.)(\s|$|,)/i;
// «Дачия 23/2», «Ismail 33» — слово и номер дома
const ADDRESS_LIKE = /\p{L}{3,}.*\s\d{1,4}([\/-]\d{1,4})?[a-zа-я]?\b/iu;
const PHONE_RE = /(\+?\d[\d\s()-]{6,}\d)/;

/** Смещение часового пояса (минуты) в указанный момент. */
function tzOffsetMin(date, tz) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(date).reduce((a, x) => ((a[x.type] = x.value), a), {});
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** Местные дата/время (в TZ) → ISO UTC. */
export function zonedIso(y, m, d, hh = 9, mm = 0, tz = TZ) {
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  const off = tzOffsetMin(guess, tz);
  return new Date(guess.getTime() - off * 60000).toISOString();
}

function localToday(now, tz = TZ) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-');
  return { y: +p[0], m: +p[1], d: +p[2] };
}

// Месяцы словами: «13 октября», «13 oct», «13 octombrie»
const MONTHS = [
  [/^(янв|ian)/, 1], [/^(фев|feb)/, 2], [/^(мар|mar(?!ț|ti))/, 3], [/^(апр|apr)/, 4], [/^(мая|май|mai)/, 5], [/^(июн|iun)/, 6],
  [/^(июл|iul)/, 7], [/^(авг|aug)/, 8], [/^(сен|sep)/, 9], [/^(окт|oct)/, 10], [/^(ноя|noi|nov)/, 11], [/^(дек|dec)/, 12],
];
// дни недели → ближайший такой день (сегодня не считается)
const WEEKDAYS = [
  [/^(воскресен|duminic)/, 0], [/^(понедельн|luni)$/, 1], [/^(вторник|mar[țt]i)$/, 2], [/^(сред[уаы]|miercuri)$/, 3],
  [/^(четверг|joi)$/, 4], [/^(пятниц|vineri)/, 5], [/^(суббот|s[âa]mb[ăa]t)/, 6],
];
// «14 октября», «к 10», «ora 11» — вырезаем из адреса/клиента (но не «ул. 31 Августа»)
const DATE_WORDS = /(?<!(?:str|strada|stradela|ул|улица|bd|bul|bulevardul|șos|calea|aleea|пр|просп|пер)\.?\s{0,2})(?<![\d\p{L}])\d{1,2}\s+(?:de\s+)?(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|ian|feb|mart|apr|iun|iul|aug|sep|oct|noi|nov|dec)\p{L}*\.?(?:\s+\d{4})?(?![\p{L}])|(?<![\p{L}])(?:в|la|ora|к)\s+(?:[01]?\d|2[0-3])(?:[:.]\d{2})?(?![\d\p{L}])/giu;
// слово целиком (не часть другого: «magazin» ≠ «azi», «Romaine» ≠ «maine»)
const word = (re) => new RegExp(`(?<![\\p{L}])(?:${re})(?![\\p{L}])`, 'iu');

function parseDate(str, now) {
  const s = str.toLowerCase();
  const today = localToday(now);
  const shift = (days) => {
    const dt = new Date(Date.UTC(today.y, today.m - 1, today.d + days));
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
  };
  const build = (d, mo, yy) => { // eslint-disable-line no-param-reassign
    if (d < 1 || d > 31 || mo < 1 || mo > 12) return null;
    let y = yy ? +yy : today.y;
    if (y < 100) y += 2000;
    // v91: год с опечаткой («19.10.25» в 2026-м) — заявка в прошлом не бывает: берём ближайшую такую дату
    if (yy && Date.UTC(y, mo - 1, d) < Date.UTC(today.y, today.m - 1, today.d) - 60 * 86400000) { y = today.y; yy = undefined; }
    // без года и дата уже прошла больше чем на месяц — значит, следующий год
    if (!yy && Date.UTC(y, mo - 1, d) < Date.UTC(today.y, today.m - 1, today.d) - 30 * 86400000) y += 1;
    return { y, m: mo, d };
  };
  // 1) явная дата цифрами важнее слов «сегодня/завтра»: «13.10», «13.10.2026», «13/10/2026»
  const m = s.match(/(?:^|[^\d/])(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?(?![\d/])/) || s.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/);
  if (m) { const r = build(+m[1], +m[2], m[3]); if (r) return r; }
  // 2) «13 октября», «13 oct.», «13 octombrie 2026»
  //    но не улица «str. 31 August 1989» / «ул. 31 Августа»
  for (const mw of s.matchAll(/(?<![\d])(\d{1,2})\s+(?:de\s+)?(\p{L}{3,})\.?(?:\s+(\d{4}))?/gu)) {
    const mo = MONTHS.find(([re]) => re.test(mw[2]));
    if (!mo) continue;
    if (/(str|strada|stradela|ул|улица|bd|bul|bulevardul|șos|sos|calea|aleea|пр|просп|пер)\.?\s*$/iu.test(s.slice(Math.max(0, mw.index - 14), mw.index))) continue;
    if (mw[3] && Math.abs(+mw[3] - today.y) > 1) continue;
    const r = build(+mw[1], mo[1], mw[3]);
    if (r) return r;
  }
  // «13 число», «на 13-е» → ближайшее 13-е
  const dn = s.match(/(?<![\d.])(\d{1,2})(?:\s*(?:-?е|-?го)?\s+числ|-?е(?![\p{L}]))/u);
  if (dn && +dn[1] >= 1 && +dn[1] <= 31) {
    const d = +dn[1];
    const nm = d >= today.d ? today.m : today.m + 1;
    return build(d, nm > 12 ? 1 : nm, nm > 12 ? today.y + 1 : undefined);
  }
  // 3) относительные слова — только целым словом
  if (word('послезавтра|poim[âa]ine').test(s)) return shift(2);
  if (word('завтра|m[âa]ine').test(s)) return shift(1);
  if (word('сегодня|azi|ast[ăa]zi').test(s)) return shift(0);
  // 4) день недели: «во вторник», «marți» → ближайший такой день
  for (const w of s.match(/\p{L}+/gu) || []) {
    const wd = WEEKDAYS.find(([re]) => re.test(w));
    if (!wd) continue;
    const cur = new Date(Date.UTC(today.y, today.m - 1, today.d)).getUTCDay();
    return shift(((wd[1] - cur + 7) % 7) || 7);
  }
  return null;
}

function parseTime(str, keyed) {
  const m = str.match(/\b([01]?\d|2[0-3])[:](\d{2})\b/) || (keyed ? str.match(/\b([01]?\d|2[0-3])[.\s-]?(\d{2})?\b/) : null)
    || str.match(/(?<![\p{L}])(?:в|la|ora|к)\s+([01]?\d|2[0-3])(?:[:.](\d{2}))?(?![\d\p{L}])/iu);
  if (!m) return null;
  return { hh: +m[1], mm: m[2] ? +m[2] : 0 };
}

/**
 * Возвращает { company, address, planned_at, has_time, procedure, pests, phone, comment, area } или null, если это не похоже на заявку.
 */
// ---------- v96: короткий шаблон офиса «объект адрес город Исполнитель 40 m2 1/2 МЕТОД 1500» ----------
// Метка на месте вырезанного фрагмента (имя сотрудника, площадь, метод): после неё «1/2» — этап, число — цена.
const CUT = ' § ';
// города и районные центры: отдельной частью — это город к адресу, а не название клиента
const CITY_RE = /^(?:(?:or\.?|ora[șs]ul|mun\.?|municipiul|г\.?|город|s\.|sat(?:ul)?|com\.?)\s*)?(chi[șşs]i?n[aă]u|кишин[её]в|b[aă]l[țţt]i|бельцы|orhei|оргеев|tiraspol|тирасполь|bender[y]?|tighina|бендеры|dub[aă]s[aă]ri|дубоссары|r[îiâ]bni[țţt]a|рыбница|cahul|кагул|comrat|комрат|ungheni|унгены|soroca|сороки|h[îi]nce[șşs]ti|ialoveni|яловены|str[aă][șşs]eni|страшены|criuleni|anenii\s+noi|c[aă]u[șşs]eni|кэушень|edine[țţt]|drochia|flore[șşs]ti|s[îi]ngerei|telene[șşs]ti|rezina|[șşs]old[aă]ne[șşs]ti|nisporeni|c[aă]l[aă]ra[șşs]i|cimi[șşs]lia|basarabeasca|leova|cantemir|taraclia|ceadîr[\s-]?lunga|чадыр[\s-]?лунга|vulc[aă]ne[șşs]ti|вулканешты|glodeni|f[aă]le[șşs]ti|r[îi][șşs]cani|briceni|ocni[țţt]a|dondu[șşs]eni|codru|durle[șşs]ti|st[aă]uceni|s[îi]ngera|vadul\s+lui\s+vod[aă]|slobozia|слободзея|grigoriopol|григориополь|camenca|каменка)$/iu;
// метод обработки (пишут капслоком после адреса) — в комментарий отдельной строкой «Метод: …»
const METHOD_RE = /^(pulveriz\p{L}*|pul|intens\p{L}*|gel|gel-?\p{L}*|capcan\p{L}*|pudr\p{L}*|praf|cea[țţt][aă]|fum\p{L}*|nebuliz\p{L}*|barier\p{L}*|exterior|interior|termic\p{L}*|rece|cald[aă]?|sp?ray|гель|ловушк\p{L}*|пудр\p{L}*|туман\p{L}*|опрыск\p{L}*|барьер\p{L}*)$/iu;
// квартира / подъезд / этаж отдельной строкой — часть адреса
const APT_LINE = /^((?:ap|apt|sc|et|bl|etaj|scara|кв|под|подъезд|эт|этаж)\.?\s*\d+\p{L}?[\s,;]*)+$/iu;
// уменьшительные имена сотрудников: «Sania» = Alexandr, «Artem» = Artiom …
const NAME_ALIASES = {
  alexandr: ['alexandru', 'sania', 'sanea', 'sasha', 'sașa', 'sasa', 'alex', 'саша', 'саня', 'александр'],
  alexandru: ['alexandr', 'sania', 'sanea', 'sasha', 'alex', 'саша', 'саня'],
  artiom: ['artem', 'artiom', 'артем', 'артём', 'artyom'],
  artem: ['artiom', 'артем', 'артём'],
  radu: ['раду'], ion: ['ivan', 'иван', 'vanea', 'ваня'], vasile: ['vasea', 'вася', 'василий'],
  dmitrii: ['dima', 'дима', 'dmitri'], dumitru: ['dima', 'дима'], nicolai: ['colea', 'коля', 'nicolae'], nicolae: ['colea', 'коля', 'nicolai'],
  serghei: ['serioja', 'сергей', 'серёжа', 'sergiu'], sergiu: ['serghei', 'сергей'], andrei: ['андрей'], victor: ['виктор', 'vitea', 'витя'],
  vladimir: ['vova', 'вова', 'володя'], mihai: ['misha', 'миша', 'mihail'], mihail: ['misha', 'миша', 'mihai'], igor: ['игорь'], oleg: ['олег'],
};
const norm = (w) => String(w || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[șş]/g, 's').replace(/[țţ]/g, 't');

/** Сотрудники для разбора: [{ id, name }] → [{ id, keys:Set }] (имя, фамилия, уменьшительные). */
export function staffKeys(users) {
  return (users || []).map((u) => {
    const words = String(u.name || '').split(/\s+/).filter((w) => w.length >= 3);
    const keys = new Set();
    for (const w of words) { keys.add(norm(w)); for (const a of NAME_ALIASES[norm(w)] || []) keys.add(norm(a)); }
    return { id: String(u.id ?? u.tg_id), keys };
  }).filter((x) => x.keys.size);
}

/** Вырезает из текста имена сотрудников, площадь и метод обработки. */
function cutShortTemplate(text, staff) {
  const res = { area: '', team: [], methods: [] };
  let t = String(text || '');
  // площадь: «40 m2», «250 м²», «120 mp», «60 кв.м»
  const AREA = /(?<![\d.,/])(\d{1,6}(?:[.,]\d{1,2})?)[ \t]*(?:m2|m²|м2|м²|mp|кв\.?[ \t]?м\.?)(?![\p{L}\d])/iu;
  const lines = t.split(/\r?\n/).map((line0) => {
    // строки «Ключ: значение» не трогаем (там клиент, площадь и т. п. разбираются по ключу)
    if (/^\s*\p{L}[\p{L}\s.²]{1,24}:/u.test(line0)) return line0;
    let line = line0;
    const am = !res.area && line.match(AREA);
    if (am) { res.area = `${am[1].replace(',', '.')} м²`; line = line.replace(am[0], CUT); }
    return line.split(/(\s+)/).map((tok) => {
      if (!tok.trim() || tok === CUT.trim()) return tok;
      const parts = tok.split('+').map((p) => p.replace(/^[(«"„]+|[)»"”.,;:!?]+$/g, ''));
      if (!parts.some((p) => p)) return tok;
      let any = false;
      const kinds = parts.map((p) => {
        if (!p) return 'x';
        const n = norm(p);
        const st = /^\p{Lu}/u.test(p) && staff.find((s) => s.keys.has(n));
        if (st) { if (!res.team.includes(st.id)) res.team.push(st.id); any = true; return 'staff'; }
        if (METHOD_RE.test(p) && (p === p.toUpperCase() || parts.length > 1 || /^(gel|capcan|pudr|pulveriz|intens|nebuliz)/i.test(n))) { res.methods.push(p.toUpperCase()); any = true; return 'method'; }
        if (p.length === 1) return 'x';
        return 'other';
      });
      return any && !kinds.includes('other') ? CUT : tok;
    }).join('');
  });
  return { ...res, text: lines.join('\n') };
}

/**
 * «3 1/2 4300» → комнат 3, этап 1 из 2, цена 4300 (первое число — комнаты, необязательно).
 * Также «этап 1/2», «4300 лей». Возвращает { rooms, stage, price, text } — text без распознанного фрагмента.
 */
export function extractDeal(text) {
  let t = String(text || '');
  const out = { rooms: null, stage: '', price: null, mult: null, sotki: null };
  const m = t.match(/(^|[\s,;])(?:(\d{1,2})\s+)?([1-9])\s*\/\s*([1-9])\s+(\d{3,6})(?:\s*(?:lei|лей|mdl|л))?(?=[\s,;.(]|$)/i);
  // v129: этап пишут и «3/2» (a > b) — берём как написано, лишь бы оба ≤ 6
  if (m && (Number(m[3]) <= Number(m[4]) || Number(m[3]) <= 6)) {
    if (m[2] && Number(m[2]) >= 1 && Number(m[2]) <= 20) out.rooms = Number(m[2]);
    out.stage = `${m[3]}/${m[4]}`;
    out.price = Number(m[5]);
    t = t.replace(m[0], m[1] + ' ');
  } else {
    const st = t.match(/(?:этап|etapa)\s*([1-9])\s*\/\s*([1-9])/i);
    if (st && Number(st[1]) <= Number(st[2])) { out.stage = `${st[1]}/${st[2]}`; t = t.replace(st[0], ' '); }
    const pr = t.match(/(?:цена|стоимость|pre[țt]|suma)?\s*[:\-]?\s*(\d{3,6})\s*(?:lei|лей|mdl)(?=[\s,;.]|$)/i);
    if (pr) { out.price = Number(pr[1]); t = t.replace(pr[0], ' '); }
  }
  // v96: после вырезанного имени/площади/метода — «1 2/2» (комнаты + этап) и цена в конце строки
  if (!out.stage) {
    const st2 = t.match(/(^|§|\n)[\s,]*(?:(\d{1,2})\s+)?([1-9])\s*\/\s*([1-9])(?=[\s,;.]|$)/);
    if (st2 && Number(st2[3]) <= Number(st2[4]) && Number(st2[4]) <= 6) {
      out.stage = `${st2[3]}/${st2[4]}`;
      if (st2[2] && !out.rooms && Number(st2[2]) >= 1 && Number(st2[2]) <= 20) out.rooms = Number(st2[2]);
      t = t.replace(st2[0], `${st2[1]} § `);
    }
  }
  if (out.price == null) {
    const pr2 = t.match(/(^|§|\n)[\s,]*(\d{3,6})(?:\s*(?:lei|лей|mdl|л))?(?=[\s,.;(]|$)/);
    if (pr2 && Number(pr2[2]) >= 100) { out.price = Number(pr2[2]); t = t.replace(pr2[0], `${pr2[1]} `); }
  }
  // участок: «10 соток», «6 сот.»
  const sk = t.match(/(^|[\s,;])(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:сот(?:ок|ки|ка|\.)?|ari|ar)(?=[\s,;.]|$)/i);
  if (sk) { out.sotki = Number(sk[2].replace(',', '.')); t = t.replace(sk[0], sk[1] + ' '); }
  // повышенный коэффициент: «x2», «×2,5», «коэф 2.5», «k1,5»
  const mk = t.match(/(^|[\s,;])(?:[x×х]|k|коэф(?:фициент)?\.?:?)\s*(\d{1,2}(?:[.,]\d{1,2})?)(?=[\s,;.]|$)/i);
  if (mk) {
    const m = Number(mk[2].replace(',', '.'));
    if (m > 1 && m <= 10) { out.mult = m; t = t.replace(mk[0], mk[1] + ' '); }
  }
  out.text = t.replace(/\s*§\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').replace(/ +\n/g, '\n').replace(/\n +/g, '\n');
  return out;
}

// v111: адрес ≠ комментарий. Слова-пометки («suna…», «(3x dispozitive…)», «+deratizare…»), всё после «ap. 63»
// и скобки с текстом уходят из адреса/клиента в комментарий.
const NOTE_WORD = /(^|[\s,(+])(sun[aăi]\S*|telefon\S*|preventiv|interfon|domofon|cod(ul)?|c[aâ]in[ei]?|dispozitiv\S*|ultrasunet|cea[țt]a|deratiz\S*|dezinsec\S*|dezinf\S*|abtipild\S*|chei[ae]?|звон\S*|позвон\S*|домофон\S*|код|предупред\S*|ключ\S*|собак\S*|ждать|ожида\S*)(?=[\s,.:;)!]|$)/iu;
// v113: «Контакт:» — только если слово похоже на имя; иначе это просто комментарий («Macon», «Tractornii»)
const FIRST_NAMES = new Set('ion ivan ioan vasile victor vitalie vlad vladimir valeriu valentina valentin alexandru alexandr alexei aleksei andrei artiom artur anatol anatolie alina ana anna angela adriana aurelia boris constantin cristina cristian corina diana dmitri dumitru denis doina elena eugen eugenia evgheni gheorghe grigore igor irina iurie iulia inna ina lilia liliana ludmila lucia maria marina mihai mihail maxim nadejda natalia nicolae nina oleg olga octavian pavel petru radu roman ruslan sergiu serghei sergei silvia stela svetlana sorin tatiana tudor vera veronica viorica vadim valeria zinaida ольга ирина наталья наталия елена мария анна татьяна светлана людмила галина нина вера надежда марина юлия алина виктория иван сергей андрей александр алексей дмитрий виктор владимир николай михаил игорь олег юрий павел максим роман денис вадим'.split(' '));
const contactLine = (w) => (FIRST_NAMES.has(norm(w)) ? `Контакт: ${w}` : w);
/** v115: пометки в скобках («(suna la 12:00)») не трогаем, когда вырезаем дату/время заявки. */
function keepParens(str, fn) {
  const saved = [];
  const t = String(str).replace(/\([^()]*\p{L}{2,}[^()]*\)/gu, (m) => { saved.push(m); return `\u0001${saved.length - 1}\u0001`; });
  return fn(t).replace(/\u0001(\d+)\u0001/g, (m, i) => saved[Number(i)]);
}
const STREET_MARK = /(^|[\s,(])(ул\.?|улица|пр-т|просп\.?|проспект|бул\.?|бульвар|пер\.?|переулок|str\.?|strada|stradela|bd\.?|bul\.?|bulevardul|bd-ul|pia[țţt]a|[șşs]os\.?|[șşs]oseaua|aleea|calea)(?=[\s.]|\p{Lu})/iu;
const APT_PART = /(?:ap|apt|sc|et|bl|bloc|etaj|scara|corp|кв|под|подъезд|эт|этаж|корп)\.?\s*\d+\p{L}?/giu;
const ADDR_PAREN = /^\s*(bl|sc|et|ap|apt|bloc|corp|кв|под|эт|корп)\.?\s*\d/iu;
export function splitNote(s0) {
  let s = String(s0 || '');
  const notes = [];
  // скобки с текстом (в т.ч. незакрытая до конца строки): «(suna in apartamentul 64)», «( 3x dispozitive cu ultrasunet)»
  s = s.replace(/\(([^()]*)\)|\(([^()]*)$/g, (all, a, b) => {
    const inner = (a ?? b ?? '').trim();
    if (!inner || !/\p{L}{3,}/u.test(inner) || ADDR_PAREN.test(inner) || !NOTE_WORD.test(` ${inner}`)) return all;
    notes.push(inner.replace(/[:\s]+$/, ''));
    return ' ';
  });
  // «… +deratizare interior», «… suna cum termini» — от пометки до конца
  const plus = s.match(/\s*\+\s*(?=\p{L})/u);
  if (plus && plus.index > 0) { notes.push(s.slice(plus.index).replace(/^\s*\+\s*/, '')); s = s.slice(0, plus.index); }
  const kw = s.match(NOTE_WORD);
  if (kw && kw.index > 0 && /\d/.test(s.slice(0, kw.index))) { notes.push(s.slice(kw.index).replace(/^[\s,]+/, '')); s = s.slice(0, kw.index); }
  // после квартиры («ap. 63», «кв. 5») — только город/район, остальное — пометка
  const ap = s.match(/(^|[\s,])(ap|apt|кв)\.?\s*\d+\p{L}?/iu);
  if (ap) {
    const end = ap.index + ap[0].length;
    const after = s.slice(end).replace(/^[\s,;.]+/, '').trim();
    if (after && /\p{L}{3,}/u.test(after) && !CITY_RE.test(after.replace(/[,;.\s]+$/, '')) && !REGION_LINE.test(after)) { notes.push(after); s = s.slice(0, end); }
  }
  // v113: «улица + номер дома», дальше — комментарий (кроме sc./et./ap./bl., города и района)
  // «Columna 170 Tractornii» без «str.» — слова и сразу номер дома в начале тоже улица (но не «nr. 3», «№ 3»)
  const bare = !STREET_MARK.test(s) && s.match(/^\s*\p{L}[\p{L}'’.-]*(?:\s+\p{L}[\p{L}'’.-]*){0,4}\s+(?=\d)/u);
  const street = s.match(STREET_MARK) || (bare && !/(^|\s)(nr|№|n)\.?\s+$/iu.test(bare[0]) ? Object.assign([''], { index: 0 }) : null);
  if (street) {
    const NUM = /(?<![\p{L}\d.])(\d{1,4}\p{L}?(?:\s*[/-]\s*\d{1,4}\p{L}?)?)(?!\d)/gu;
    NUM.lastIndex = street.index + street[0].length;
    let m;
    while ((m = NUM.exec(s))) {
      const end = m.index + m[0].length;
      const rest = s.slice(end);
      // «… Tractornii 1/2» — этап в конце после слова не считается номером дома
      const restNoApt = rest.replace(APT_PART, ' ').replace(/(\p{L}{2,}[\s,]+)(?:\d{1,2}\s+)?([1-9])\s*\/\s*([1-9])\s*$/u, (x, w, a1, b1) => (Number(a1) <= Number(b1) ? w : x));
      if (/\d/.test(restNoApt)) continue; // «str. 31 August 1989 12» — дом дальше
      const parts = rest.split(/,/);
      let keep = '';
      let i = 0;
      for (; i < parts.length; i++) {
        const p = parts[i].trim().replace(/[.;\s]+$/, '');
        if (!p) { keep += i ? ',' : ''; continue; }
        if (APT_LINE.test(p) || CITY_RE.test(p) || REGION_LINE.test(p)) { keep += (i ? ',' : '') + parts[i]; continue; }
        const ah = p.match(new RegExp(`^((?:${APT_PART.source})[\\s,;]*)+`, 'iu'));
        if (ah) { keep += (i ? ',' : '') + ' ' + ah[0]; parts[i] = p.slice(ah[0].length); }
        break;
      }
      const note = parts.slice(i).join(',').replace(/^[\s,;:.-]+/, '').trim();
      if (note && /\p{L}{2,}/u.test(note)) { notes.push(note); s = s.slice(0, end) + keep; }
      break;
    }
  }
  s = s.replace(/\s{2,}/g, ' ').replace(/^[,\s]+|[,\s;:]+$/g, '').trim();
  return { text: s, notes: notes.map((n) => n.replace(/^[,\s;:]+|[,\s;:]+$/g, '').trim()).filter(Boolean) };
}
/** «str. Saharov\n6 (ceata rece) …» — номер дома на следующей строке приклеиваем к улице. */
function joinHouseNumber(text) {
  const L = text.split('\n');
  for (let i = 0; i < L.length - 1; i++) {
    if (!ADDRESS_MARK.test(` ${L[i]}`) || /\d/.test(L[i].replace(/\b\d{1,2}[.:]\d{2}(\.\d{2,4})?\b/g, ''))) continue;
    const m = L[i + 1].match(/^\s*(\d{1,4}\p{L}?(?:\s*\/\s*\d{1,4}\p{L}?)?)(?=[\s,;]|$)/u);
    if (!m) continue;
    const st = m[1].match(/^(\d)\s*\/\s*(\d)$/);
    if (st && Number(st[1]) <= Number(st[2])) continue; // «1/2» — этап, не дом
    if (/^\d{1,2}[.:]\d{2}/.test(L[i + 1].trim())) continue; // время/дата
    // v114: вся строка с номером дома — к улице («str. Columna» ↵ «170 Tractornii 61074117 …»): хвост потом уйдёт в комментарий
    const r = L[i + 1].slice(m[0].length).replace(/^\s+/, '');
    L[i] = `${L[i].replace(/[,\s]+$/, '')} ${m[1].replace(/\s+/g, '')}${r.startsWith(',') ? '' : ' '}${r}`.trim();
    L[i + 1] = '';
  }
  return L.filter((l, i) => l.trim() || i === 0).join('\n');
}

export function parseTask(text, now = new Date(), opts = {}) {
  const cut = cutShortTemplate(joinHouseNumber(String(text || '').trim()), opts.staff || []);
  const deal = extractDeal(cut.text);
  const raw = deal.text.trim();
  if (!raw || raw.startsWith('/')) return null;
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = { company: '', address: '', procedure: '', pests: [], phone: '', comment: '', area: '' };
  let dateStr = '';
  let timeStr = '';
  const free = [];

  let quotedCompany = false;
  for (const line0 of lines) {
    let line = line0;
    // свободная строка: окно времени «13.00-14.00 -» → время начала; фирма в кавычках → клиент
    if (!/^[^:]{2,25}:/.test(line)) {
      const tr = line.match(TIME_RANGE);
      if (tr) {
        if (!timeStr) timeStr = `${tr[2]}:${tr[3]}`;
        line = line.replace(tr[0], tr[1]).replace(/^[\s,\-–—]+/, '').trim();
      }
      const qc = line.match(QUOTED_COMPANY);
      if (qc && !out.company && /\p{L}{2,}/u.test(qc[2])) {
        out.company = `${qc[1] ? `${qc[1].trim()} ` : ''}${qc[2].trim()}`.replace(/\s{2,}/g, ' ');
        quotedCompany = true;
        line = line.replace(qc[0], ' ').replace(/\s{2,}/g, ' ').replace(/^[\s,\-–—]+|[\s,\-–—]+$/g, '').trim();
      }
      line = line.replace(COUNTRY_RE, ' ').replace(/\s{2,}/g, ' ').trim();
      if (!line) continue;
    }
    const m = line.match(/^([^:–—-]{2,25})\s*[:–—-]\s*(.+)$/);
    // «Дата 18.11 14:00» — двоеточие внутри времени, а не после ключа
    const key = m && !/\d/.test(m[1].replace(/[мm][2²]/gi, '')) && Object.entries(KEYS).find(([, words]) => words.some((w) => m[1].toLowerCase().replace(/[^\p{L}\d.²]/gu, ' ').trim().startsWith(w)));
    if (m && key) {
      const [k] = key;
      const v = m[2].trim();
      if (k === 'date') dateStr = v;
      else if (k === 'time') timeStr = v;
      else if (k === 'pests') out.pests = detectPests(v).length ? detectPests(v) : [];
      else if (k === 'procedure') out.procedure = detectProcedure(v, []) || v;
      else if (k === 'comment') out.comment = out.comment ? `${out.comment}\n${v}` : v;
      else out[k] = v;
    } else free.push(line);
  }

  // свободный текст
  const all = raw;
  if (!out.pests.length) out.pests = detectPests(all);
  if (!out.procedure || !['Дезинсекция', 'Дератизация', 'Дезинфекция'].includes(out.procedure)) {
    out.procedure = detectProcedure(all, out.pests) || out.procedure;
  }
  if (!out.phone) {
    for (const line of free) {
      for (const seg of line.split(/[,;]/)) {
        const mm = seg.match(/(?<![\d:.])(\+?\(?\d[\d\s()-]{6,}\d)/);
        if (!mm) continue;
        // отрезаем ведущие короткие группы («кв 45 069…»)
        let cand = mm[1].trim();
        const groups = cand.split(/\s+/);
        // «…12:00) 69981109» — обрывок с «)» без «(» — не часть номера
        while (groups.length > 1 && /\)/.test(groups[0]) && !/\(/.test(groups[0])) { groups.shift(); cand = groups.join(' '); }
        while (groups.length > 1 && cand.replace(/\D/g, '').length > 13) { groups.shift(); cand = groups.join(' '); }
        while (groups.length > 1 && !groups[0].startsWith('+') && !groups[0].startsWith('0') && groups[0].length <= 3 && groups.slice(1).join('').replace(/\D/g, '').length >= 8) {
          groups.shift(); cand = groups.join(' ');
        }
        const digits = cand.replace(/\D/g, '').length;
        if (digits >= 8 && digits <= 13) { out.phone = cand; break; }
      }
      if (out.phone) break;
    }
  }
  // телефон, записанный в строке адреса («str. Lupu 24 Radu 79612345»), выносим из адреса
  if (out.address) {
    const pm = out.address.match(/(\+?\d[\d\s-]{6,}\d)\s*$/) || out.address.match(/(?:^|\s)(\+?\d{8,12})(?=\s|$)/);
    if (pm && pm[1].replace(/\D/g, '').length >= 8 && pm[1].replace(/\D/g, '').length <= 13) {
      out.address = out.address.replace(pm[1], ' ').replace(/\s{2,}/g, ' ').replace(/[,\s]+$/, '').trim();
      if (!out.phone) out.phone = pm[1].trim();
      else out.comment = [out.comment, `Ещё телефон: ${pm[1].trim()}`].filter(Boolean).join('\n');
    }
  }
  const date = parseDate(dateStr || all, now);
  let time = parseTime(timeStr || '', Boolean(timeStr)) || parseTime(free.join(' '), false);
  // «13.10, 11.00» — после даты через точку идёт время через точку
  if (!time && date) {
    const dots = [...all.matchAll(/(?<![\d.\/])(\d{1,2})\.(\d{2})(?![\d.\/])/g)];
    const last = dots.length >= 2 ? dots[dots.length - 1] : null;
    if (last && +last[1] <= 23 && +last[2] <= 59) time = { hh: +last[1], mm: +last[2] };
  }

  // одна строка через запятые → разбиваем на части, адресные части склеиваем обратно
  const splitCommas = (l) => {
    const res = [];
    for (const seg of l.split(',').map((x) => x.trim()).filter(Boolean)) {
      if (ADDRESS_MARK.test(` ${seg}`) && res.length && ADDRESS_MARK.test(` ${res[res.length - 1]}`)) res[res.length - 1] += `, ${seg}`;
      else res.push(seg);
    }
    return res;
  };
  let parts = free;
  if (free.length === 1 && (free[0].match(/,/g) || []).length >= 1) parts = splitCommas(free[0]);
  else if (free.length > 1) {
    // «24.09 16:00 Orhei, strada Lupu 24 …» в первой строке многострочной заявки: город/клиент отдельно от улицы
    parts = free.flatMap((l) => (l.includes(',') && ADDRESS_MARK.test(` ${l}`) && !ADDRESS_MARK.test(` ${l.split(',')[0]}`) ? splitCommas(l) : [l]));
  }
  // слова-вредители и тип обработки вырезаем из строки: «ул. Мира 5 клопы» → адрес «ул. Мира 5»
  const PEST_TOKEN = /^(рыж|ч[её]рн|negr|ro[sș]ca|дезинс|дератиз|дезинф|dezins|deratiz|dezinf)/i;
  const stripPests = (l) => l.split(/\s+/).filter((w) => {
    const bare = w.replace(/[.,;!?()«»"]/g, '');
    return !bare || !(detectPests(bare).length || PEST_TOKEN.test(bare) || /^(и|și|si)$/i.test(bare));
  }).join(' ').replace(/[,\s]+$/, '').trim();
  const onlyKeywords = (l) => (detectPests(l).length > 0 || PEST_TOKEN.test(l)) && !stripPests(l);
  const isDateTime = (l) => /^((\d{1,2}\.\d{1,2}(\.\d{2,4})?|сегодня|завтра|послезавтра|azi|mâine|maine)(\s|$)|(в\s|la\s)?\d{1,2}:\d{2}$)/i.test(l);

  const rest = [];
  const tail = []; // в однострочной заявке всё, что после адреса, — комментарий («…, осы под крышей»)
  const oneLine = free.length === 1 && parts !== free;
  const aptParts = []; // «sc.1», «et.3», «ap.6» отдельными строками — к адресу
  const cities = []; // «Orhei», «Tiraspol» отдельной частью — город к адресу
  for (const line of parts) {
    const clean0 = keepParens(out.phone ? line.replace(out.phone, '') : line, (x) => x
      .replace(/(^|[\s,])\d{1,2}\.\d{1,2}(\.\d{2,4})?(?=[\s,]|$)|\b\d{1,2}:\d{2}\b|(^|[\s,])(в|la)\s*$/g, ' ')
      .replace(DATE_WORDS, ' '))

      .replace(/\s{2,}/g, ' ').replace(/[,\s]+$/, '').replace(/^[,\s]+/, '').trim();
    const withDate = clean0;
    // «str. Ismail 33, завтра» → «str. Ismail 33»
    const noDate = clean0.replace(/(^|[\s,])(сегодня|завтра|послезавтра|azi|m[âa]ine|poim[âa]ine)(?=[\s,]|$)/giu, ' ')
      .replace(/(^|[\s,])(в|la)\s*$/g, ' ').replace(/(\s*,\s*)+/g, ', ').replace(/\s{2,}/g, ' ').replace(/^[,\s]+|[,\s]+$/g, '').trim();
    const clean = detectPests(noDate).length ? stripPests(noDate) : noDate;
    const bare = clean.replace(/[,;.\s]+$/, '').trim();
    if (bare && APT_LINE.test(bare)) { aptParts.push(bare); continue; }
    if (bare && CITY_RE.test(bare)) { cities.push(bare); continue; }
    const phAt = out.phone ? line.search(new RegExp(`(?<!\\d)${out.phone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`)) : -1;
    if (!out.address && ADDRESS_MARK.test(` ${line}`) && out.phone && phAt >= 0) {
      // «str. Lupu 24 Radu 79672212 roscat 1 2/2 1000»: адрес — до имени и телефона, остальное — в комментарий
      let before = keepParens(line.slice(0, phAt), (x) => x
        .replace(/(^|[\s,])\d{1,2}\.\d{1,2}(\.\d{2,4})?(?=[\s,]|$)|\b\d{1,2}:\d{2}\b/g, ' ')).replace(/\s{2,}/g, ' ').trim();
      const after = stripPests(line.slice(phAt + out.phone.length).trim());
      const nm = before.match(/(?<=\d\p{L}?)[\s,]+(\p{Lu}\p{Ll}{2,})$/u);
      if (nm && !ADDRESS_MARK.test(` ${nm[1]} `)) before = before.slice(0, nm.index).trim();
      out.address = stripPests(before).replace(/[,\s]+$/, '') || before;
      if (nm) tail.push(contactLine(nm[1]));
      if (after) tail.push(after);
    } else if (!out.address && ADDRESS_MARK.test(` ${line}`)) out.address = clean || line;
    else if (out.address && REGION_LINE.test(clean || line)) out.address = `${out.address}, ${clean || line}`; // «rl. Ialoveni» отдельной строкой
    else if (clean && !isDateTime(withDate) && !onlyKeywords(clean)) {
      // без слов (цифры, цена, «3 1/2») — это не клиент и не адрес, а комментарий; оставляем строку целиком
      if (!/\p{L}{2,}/u.test(clean)) {
        const dg = clean.replace(/\D/g, '');
        tail.push(dg.length >= 8 && dg.length <= 13 && /^[\d\s+()-]+$/.test(clean) ? `Ещё телефон: ${clean}` : clean0);
      }
      else (oneLine && out.address ? tail : rest).push(clean);
    }
  }
  // адрес без явных «ул./str.»: строка со словом и номером дома
  if (!out.address) {
    const i = rest.findIndex((l) => ADDRESS_LIKE.test(l));
    if (i >= 0) out.address = rest.splice(i, 1)[0];
  }
  // клиент уже взят из кавычек — одиночное имя («Radu») это контактное лицо
  if (quotedCompany) for (let i = 0; i < rest.length; i++) if (/^\p{Lu}\p{Ll}{2,}$/u.test(rest[i])) rest[i] = `Контакт: ${rest[i]}`;
  if (!out.company && rest.length) out.company = rest.shift();
  if (!out.address && rest.length) out.address = rest.shift();
  // «Bulevardul Grigore Vieru 8 Radu» — имя клиента после номера дома уходит в «Контакт»
  const nameTail = out.address.match(/(\d+[\p{L}]?(?:[/-]\d+)?)\s+(\p{Lu}\p{Ll}{2,})$/u);
  if (nameTail && !ADDRESS_MARK.test(` ${nameTail[2]} `) && !/Контакт:/.test(out.comment + tail.join(' '))) {
    out.address = out.address.slice(0, out.address.length - nameTail[2].length).trim();
    tail.unshift(contactLine(nameTail[2]));
  }
  // «DOUBLE BEER PUB Cuza Vodă 18/2», «Strada Columna 105 COMVALANSA» — название капслоком в начале/конце адреса
  if (!out.company && out.address) {
    const capsWord = (w) => /^[(«"„]?[\p{Lu}\d&'.\-]{2,}[)»"”]?$/u.test(w) && /\p{Lu}{2,}/u.test(w) && !ADDRESS_MARK.test(` ${w.toLowerCase()} `);
    const ws = out.address.split(/\s+/);
    let i = 0; while (i < ws.length - 1 && capsWord(ws[i])) i++;
    let j = ws.length; while (j > i + 1 && capsWord(ws[j - 1])) j--;
    const head = ws.slice(0, i); const tailW = ws.slice(j);
    const restAddr = ws.slice(i, j).join(' ');
    if ((head.length || tailW.length) && /\p{L}{3,}/u.test(restAddr)) {
      out.company = [...head, ...tailW].join(' ').replace(/^[(«"„]+|[)»"”,]+$/g, '');
      out.address = restAddr;
    }
  }
  // город в начале адреса: «Tiraspol str. Marx Karl 120» → «str. Marx Karl 120, Tiraspol»
  { const m0 = out.address.match(/^(\p{L}[\p{L}.\s-]{2,30}?)[,\s]+(?=\S)/u);
    if (m0 && CITY_RE.test(m0[1].trim()) && /\d/.test(out.address.slice(m0[0].length))) { cities.push(m0[1].trim()); out.address = out.address.slice(m0[0].length); } }
  // название клиента оказалось городом («Orhei») — это город, а не клиент
  if (out.company && CITY_RE.test(out.company.replace(/[,;.\s]+$/, ''))) { cities.push(out.company); out.company = ''; }
  // «Expeditiile FPF Fabrica nr.3» без улицы — это и есть адрес объекта
  if (!out.address && out.company && /\d/.test(out.company)) { out.address = out.company; out.company = ''; }
  if (aptParts.length) out.address = [out.address, ...aptParts].filter(Boolean).join(', ');
  for (const c of cities) if (!norm(out.address).includes(norm(c).replace(/^(or|mun|г|s|sat|com)\.?\s*/, ''))) out.address = [out.address, c].filter(Boolean).join(', ');
  out.address = out.address.replace(/\s+(r-?l\.?|raionul|р-н)\s/giu, ', $1 ').replace(/,\s*,/g, ',');
  { const a = splitNote(out.address); out.address = a.text; const c = splitNote(out.company); out.company = c.text;
    if (out.company && CITY_RE.test(out.company.replace(/[,;.\s]+$/, ''))) { if (!norm(out.address).includes(norm(out.company).replace(/^(or|mun|г|s|sat|com)\.?\s*/, ''))) out.address = [out.address, out.company].filter(Boolean).join(', '); out.company = ''; }
    tail.unshift(...a.notes, ...c.notes); }
  const methodLine = cut.methods.length ? `Метод: ${[...new Set(cut.methods)].join(' ')}` : '';
  if (rest.length || tail.length || methodLine) out.comment = [methodLine, out.comment, ...rest, ...tail].filter(Boolean).join('\n');
  out.comment = out.comment.replace(/\(\s*\)/g, '').replace(/[ \t]{2,}/g, ' ').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  out.company = out.company.replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').trim();
  out.address = out.address.replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').replace(/^[,\s]+|[,\s]+$/g, '').trim();

  // заявка должна содержать адрес или клиента плюс хоть какую-то деталь — иначе это обычная переписка
  // заявка = адрес, либо имя/название плюс вредитель или тип обработки
  const details = out.pests.length || out.procedure;
  if (!out.address && !(out.company && details)) return null;
  // v112: этап «1/2» без цены остался в клиенте/комментарии («Tractornii 1/2») — это этап, не текст
  if (!deal.stage) {
    for (const k of ['company', 'comment']) {
      const m = out[k].match(/(^|[\s,;])(?:(\d{1,2})\s+)?([1-9])\s*\/\s*([1-9])(?=[\s,;.]|$)/);
      if (m && Number(m[3]) <= 6 && Number(m[4]) <= 6) {
        deal.stage = `${m[3]}/${m[4]}`;
        if (m[2] && deal.rooms == null && Number(m[2]) >= 1 && Number(m[2]) <= 20) deal.rooms = Number(m[2]);
        out[k] = out[k].replace(m[0], m[1]).replace(/[ \t]{2,}/g, ' ').split('\n').map((l) => l.trim()).filter(Boolean).join('\n').trim();
        break;
      }
    }
  }
  // v129: «Eugen coca 15 1 1/2» — комнаты и этап остались в хвосте адреса после номера дома
  if (!deal.stage) {
    const m = out.address.match(/(\d[\w./-]*)\s+(?:(\d{1,2})\s+)?([1-6])\s*\/\s*([1-6])\s*$/);
    if (m && !/\/\s*$/.test(m[1])) {
      deal.stage = `${m[3]}/${m[4]}`;
      if (m[2] && deal.rooms == null && Number(m[2]) >= 1 && Number(m[2]) <= 20) deal.rooms = Number(m[2]);
      out.address = out.address.slice(0, m.index + m[1].length).trim();
    }
  }
  out.rooms = deal.rooms;
  out.stage = deal.stage;
  out.price = deal.price;
  out.mult = deal.mult;
  out.sotki = deal.sotki;
  if (cut.area && !out.area) out.area = cut.area;
  out.team = cut.team;
  // только время без даты: ближайшее такое время (уже прошло сегодня — значит, завтра)
  let day = date;
  if (!day && time) {
    const t0 = localToday(now);
    day = t0;
    if (new Date(zonedIso(t0.y, t0.m, t0.d, time.hh, time.mm)).getTime() <= now.getTime()) {
      const dt = new Date(Date.UTC(t0.y, t0.m - 1, t0.d + 1));
      day = { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
    }
  }
  out.planned_at = day ? zonedIso(day.y, day.m, day.d, time?.hh ?? 9, time?.mm ?? 0) : null;
  out.has_time = Boolean(day && time);
  return out;
}

/** Похоже на попытку написать заявку (есть вредитель, телефон, дата/время или адресное слово), но парсер её не принял. */
export function looksLikeTask(text) {
  const t = String(text || '');
  return detectPests(t).length > 0 || /\d{6,}|\d{2,3}[\s-]\d{2,3}[\s-]\d{2,3}/.test(t) || /\b\d{1,2}[.:]\d{2}\b/.test(t) || ADDRESS_MARK.test(` ${t}`);
}

export const TASK_TEMPLATE = [
  'Клиент: SRL «Название»',
  'Адрес: mun. Chișinău, str. Ismail 33',
  'Дата: 25.09',
  'Время: 10:00',
  'Обработка: дезинсекция',
  'Вредители: рыжие тараканы, клопы',
  'Телефон: +373 69 000 000',
  'Комментарий: вход со двора',
].join('\n');
