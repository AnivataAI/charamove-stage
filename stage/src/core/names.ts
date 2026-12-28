// Which of the stage's names a line says: whole ones, the longest first, so "Nana 2" is not Nana, nor 小林同学 小林. A
// name that begins or ends in a Latin letter or a digit is a word of its own there ("Al" isn't in "Also"); in Chinese and
// Japanese, which put no space between words, a name stands anywhere. Test: test/airiMulti.test.ts.
const LETTER = '[\\p{Script=Latin}\\p{N}]', letter = new RegExp(`^${LETTER}$`, 'u')
const whole = (name: string) => (letter.test(name[0]) ? `(?<!${LETTER})` : '') + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (letter.test(name.at(-1)!) ? `(?!${LETTER})` : '')

/** the names said in `text` */
export function namedIn(text: string, names: readonly string[]): Set<string> {
  const all = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length)
  return new Set(all.length ? Array.from(text.matchAll(new RegExp(all.map(whole).join('|'), 'gu')), ([name]) => name) : [])
}
