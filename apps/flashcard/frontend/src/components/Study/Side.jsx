import { langOf } from '@shared/js/text.js';
import { splitReading } from '../../lib/reading';

const WIDE = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/u;

/** How large a text can be shown: by its width, a Latin letter counting for about half a kanji. */
export function sizeOf(text) {
  const width = [...text].reduce((sum, c) => sum + (WIDE.test(c) ? 1 : 0.55), 0);
  return width <= 4.5 ? 'xl' : width <= 6.5 ? 'l' : width <= 9 ? 'm' : width <= 24 ? 's' : 'xs';
}

/** One side of a card, its reading (if it is written as 私（わたし）) small above the word. */
export default function Side({ text, japanese, plain }) {
  const { base, reading } = splitReading(text);
  return (
    <span className="side">
      {reading && <span className="reading" lang="ja">{reading}</span>}
      <span className={plain ? undefined : `word ${sizeOf(base)}`} lang={langOf(base, japanese || Boolean(reading))}>{base}</span>
    </span>
  );
}
