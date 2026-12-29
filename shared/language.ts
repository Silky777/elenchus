/** Which language a text is written in, as far as a voice needs to know it. "" when it isn't clear. */

const SCRIPTS: [RegExp, string][] = [
  [/[\u3040-\u30ff]/g, "ja"], [/[\uac00-\ud7af]/g, "ko"], [/[\u4e00-\u9fff]/g, "zh"], [/[іїєґ]/gi, "uk"], [/[\u0400-\u04ff]/g, "ru"], [/[\u0370-\u03ff]/g, "el"],
  [/[\u0600-\u06ff]/g, "ar"], [/[\u0590-\u05ff]/g, "he"], [/[\u0900-\u097f]/g, "hi"], [/[\u0e00-\u0e7f]/g, "th"],
];
const WORDS: Record<string, string> = {
  en: "the and of to is that it you for are with this what why how does when which would", de: "der die das und ist nicht ein eine mit für auf du sich wie was warum wenn welche dass den zu",
  fr: "le la les des et est que pas une pour dans vous qui ce avec pourquoi quand comment sur", es: "el los las que y es una por para con no del como qué cuando porque más está",
  it: "il che di è una per non con del della sono come perché quando gli anche questo", pt: "o que não uma para com os é do da como por quando você mais isso está",
  nl: "de het een en is van dat niet je met voor op wat waarom hoe wanneer zijn deze", sv: "och att det är en som på inte för med vad varför när hur den av", pl: "i nie to jest się że na jak co dlaczego kiedy dla czy przez",
};
const LISTS = Object.entries(WORDS).map(([lang, words]) => [lang, new Set(words.split(" "))] as const);

export function languageOf(text: string): string {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (!letters) return "";
  // A few signs of another script inside a text, such as a formula in Greek letters, don't change its language.
  for (const [is, lang] of SCRIPTS) if ((text.match(is)?.length ?? 0) > letters * (lang === "ja" || lang === "uk" ? 0.08 : 0.4)) return lang;
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const [first, second] = LISTS.map(([lang, list]) => ({ lang, n: words.filter((w) => list.has(w)).length })).sort((a, b) => b.n - a.n);
  return first.n > 1 && first.n > second.n ? first.lang : "";
}

/** What is left of Markdown when it is read out. A formula on its own line can't be spoken, so it is only announced. */
export const spoken = (text: string) => text.replace(/```[\s\S]*?(```|$)/g, "\n").replace(/\$\$[\s\S]*?\$\$/g, " … ").replace(/\$([^$\n]+)\$/g, (_, tex: string) => ` ${tex.replace(/\\(?:left|right|,|;|!|quad)/g, "").replace(/\\([a-zA-Z]+)/g, " $1 ").replace(/[{}]/g, " ")} `)
  .replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^\s*>?\s*\[!\w+\][+-]?/gm, "").replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "").replace(/(\*\*|__|==|~~|`|\*)/g, "").replace(/[ \t]+/g, " ").trim();
