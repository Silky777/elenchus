/** Learning a whole book: which of its sections are chapters, whether a plan leaves one out, and whether a wish points at a book instead of naming a subject. */

export interface Section { anchor: string; heading: string; depth: number; /** The part of a book it stands in. */ part?: number; /** For a page of a PDF where a chapter begins: how deep that chapter stands in the contents, 1 for the top. */ rank?: number }
/** `from` and `to` are places in the outline. */
export interface Chapter { anchor: string; title: string; from: number; to: number }
/** What a unit teaches of a book. */
export interface Covers { source: number; sections: string[] }

/** What every book has around its chapters. */
const MATTER = new RegExp(`^(?:${[
  "(?:front |back )?cover", "(?:half[- ]?)?title(?: page)?", "copyright.*", "imprint", "impressum", "(?:brief |detailed |table of )?contents(?: at a glance)?", "inhalt(?:sverzeichnis)?", "sommaire", "table des matières", "[íi]ndice.*", "inhoud(?:sopgave)?",
  "dedication", "widmung", "epigraph", "(?:preface|foreword)\\b.*", "vorwort.*", "préface.*", "prefacio.*", "prefazione.*", "voorwoord.*", "acknowledge?ments?", "danksagung", "about the (?:author|editor|publisher|book|cover)s?.*", "also by .*", "praise for .*", "other books .*",
  "(?:(?:subject|author|name|general) )?index", "register", "(?:stich|sach)wortverzeichnis", "bibliograph(?:y|ie)", "(?:selected )?references", "literatur(?:verzeichnis)?", "further reading", "colophon", "credits", "permissions",
  "list of .*", "(?:end)?notes", "glossary", "glossar", "(?:answers|solutions|hints|lösungen)\\b.*", "start", "newsletter.*", "advertisements?",
].join("|")})$`, "i");
/** How chapters are named or numbered, in the languages the books are likely to be in. */
const NUMBERED = /^(?:(?:chapter|kapitel|chapitre|cap[ií]tulo|capitolo|hoofdstuk|lesson|lektion|leçon|lecci[oó]n|lecture|week)\b|\d{1,2}(?:[.:)]?\s|[.:)]?$)|[IVXL]{1,6}[.:]\s)/i;

const PAGE = /^Page \d+(?:: )?/;
/** Pages without a chapter of their own belong to the one before them. */
const NOWHERE = 99;
const levelOf = (s: Section) => s.rank ?? (/^Page \d+$/.test(s.heading) ? NOWHERE : s.depth);
export const titleOf = (s: Section) => s.heading.replace(PAGE, "").trim();

/** Where the text of a section ends: before the next one that isn't below it. */
function endOf(outline: Section[], from: number, level: number): number {
  for (let i = from + 1; i < outline.length; i++) if (levelOf(outline[i]) <= level) return i - 1;
  return outline.length - 1;
}

/**
 * The chapters of a book. Books put them at different depths, below parts or beside them,
 * so this takes the highest level that is numbered like chapters, or else the highest that has several.
 * Empty when the outline doesn't show any, as in a PDF without bookmarks.
 */
export function chaptersOf(outline: Section[]): Chapter[] {
  const rows = outline.map((s, i) => ({ i, level: levelOf(s), title: titleOf(s) })).filter((r) => r.level < NOWHERE && r.title && !MATTER.test(r.title));
  const levels = [...new Set(rows.map((r) => r.level))].sort((a, b) => a - b), at = (level: number) => rows.filter((r) => r.level === level);
  const level = levels.find((l) => at(l).filter((r) => NUMBERED.test(r.title)).length >= 3) ?? levels.find((l) => at(l).length >= 3) ?? levels.find((l) => at(l).length === 2);
  if (level === undefined) return [];
  return rows.filter((r) => {
    if (r.level > level) return false;
    if (r.level === level) return true;
    // A part of the book isn't a chapter, but an introduction beside the parts is.
    const end = endOf(outline, r.i, r.level);
    return !rows.some((x) => x.i > r.i && x.i <= end && x.level <= level);
  }).map((r) => ({ anchor: outline[r.i].anchor, title: r.title, from: r.i, to: endOf(outline, r.i, level) }));
}

/** The chapters that none of these sections touches. A part stands for its chapters, and a section for the chapter it is in. */
export function missingChapters(outline: Section[], chapters: Chapter[], sections: Iterable<string>): Chapter[] {
  const ranges = [...sections].flatMap((a) => { const i = outline.findIndex((s) => s.anchor === a); return i < 0 ? [] : [{ from: i, to: endOf(outline, i, levelOf(outline[i])) }]; });
  return chapters.filter((c) => !ranges.some((r) => r.from <= c.to && r.to >= c.from));
}

// ── What a wish points at ─────────────────────────────────────────────────

const THING = "(?:text ?|hand|work|course|lehr|sach|fach|schul)?books?|(?:lehr|hand|arbeits|fach|sach)?b(?:uch|ücher)|papers?|articles?|pdfs?|epubs?|files?|documents?|texts?|chapters?|manuals?|guides?|notes?|slides?|script|skript|aufsatz|artikel|datei|dokument|livres?|manuel|articles?|fichier|libros?|art[ií]culos?|archivos?|libr[oi]|manuale|articol[oi]|livros?|artigos?|boek(?:en)?|artikelen|bestand";
const THIS = "this|these|the|my|that|diese?[srnm]?|das|den|dem|mein(?:e[sn]?)?|ce(?:t|tte|s)?|le|la|les|mon|mes|est[eao]s?|el|los|mis?|quest[oaie]|il|gli|mio|miei|deste|desta|o|os|meus?|dit|deze|het|mijn";
/** "this textbook", "the attached PDF", "dieses Lehrbuch". */
const POINTS = new RegExp(`(?:^|[^\\p{L}])(?:(?:${THIS})\\s+(?:(?:attached|enclosed|following|whole|entire|ganze[sn]?|angehängte[sn]?|two|three)\\s+)?(?:${THING}))(?![\\p{L}])`, "iu");
const HERE = /(?:^|[^\p{L}])(?:this|these|it|attached|enclosed|here|dies(?:es|e|en)?|hier|anbei|ceci|ça|ci-joint|esto|aqu[ií]|adjunto|questo|qui|allegato|isto|anexo|dit|deze|bijgevoegd)(?![\p{L}])/iu;
/** Words that say what to do with it and not what it is about. */
const EMPTY = new Set(("teach me us learn study read understand master know explain work go take walk through with from by using on about of in at to and or for the a an i we want would like need please help all everything whole entire cover is what " +
  "lehre lehr bring bringe mir mich lerne lernen lies lesen verstehen erkläre durcharbeiten bei aus mit ich möchte will bitte alles ganze ganz in von und zu das den dem der die " +
  "apprends apprends-moi apprendre enseigne-moi explique-moi enseigne moi lire comprendre explique je veux voudrais avec tout ce le la les de et " +
  "enséñame enseñame aprender leer entender explica quiero con todo el la los de y insegnami imparare leggere capire voglio con tutto il la di e " +
  "ensina-me ensine-me aprender ler entender quero com tudo o a de e leer leren mij begrijpen lezen ik wil met alles het de van en").split(/\s+/));
const THINGS = new RegExp(`^(?:${THING})$`, "iu"), THESE = new RegExp(`^(?:${THIS})$`, "iu");

/**
 * "Teach me this textbook": the wish points at a text and doesn't name a subject.
 * "it" says nothing else, so the text has to be there. "more" goes on after it, as in "this textbook about sails".
 * `material`: something is attached, so a wish without any subject means that.
 * With a subject before it ("French with this book") the subject is the topic, and the book only helps.
 */
export function pointsAt(wish: string, material = false): "" | "it" | "more" {
  const line = wish.trim().split("\n")[0], wordsIn = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}-]+/gu) ?? [], says = (w: string) => !EMPTY.has(w) && !THINGS.test(w) && !THESE.test(w) && !HERE.test(w);
  const words = wordsIn(line), at = POINTS.exec(line);
  if (at && wordsIn(line.slice(0, at.index)).some(says)) return "";
  if (!words.some(says)) return material || HERE.test(line) || words.some((w) => THINGS.test(w)) ? "it" : "";
  return at ? "more" : "";
}

/** Addresses inside a wish, and what is left of it without them. */
export function addressesIn(wish: string): { links: string[]; rest: string } {
  const links = [...wish.matchAll(/https?:\/\/[^\s<>()[\]"']+/g)].map((m) => m[0].replace(/[.,;:!?]+$/, ""));
  return { links: [...new Set(links)], rest: links.reduce((t, l) => t.replaceAll(l, ""), wish).replace(/[ \t]{2,}/g, " ").trim() };
}
