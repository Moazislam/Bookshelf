export function countArabicLetters(text: string): number {
  return text.match(/(?=\p{L})\p{Script=Arabic}/gu)?.length ?? 0;
}
