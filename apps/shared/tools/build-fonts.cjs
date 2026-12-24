/**
 * Writes fonts.css and fonts-cjk.css from the installed @fontsource packages, pointing at the files the
 * server offers under /shared/fonts. Run again after updating a font package: npm run fonts
 *
 * Every rule keeps its unicode-range, so a browser downloads a file only when a page has a character in it.
 */
const fs = require('fs');
const path = require('path');

const modules = path.join(__dirname, '../../../node_modules');
const read = (file) => fs.readFileSync(path.join(modules, file), 'utf8');

/** The @font-face rules of one package stylesheet: [{ file, family, weight, range }]. */
function faces(css) {
  return [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map(([, body]) => {
    const value = (name) => new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1].trim();
    return {
      file: /url\(\.\/files\/([^)]+\.woff2)\)/.exec(body)[1],
      family: value('font-family').replace(/['"]/g, '').replace(/ Variable$/, ''),
      weight: value('font-weight'),
      range: value('unicode-range'),
    };
  });
}

const rule = (served) => ({ file, family, weight, range }) => `@font-face{font-family:"${family}";font-style:normal;`
  + `font-weight:${weight};font-display:swap;src:url(/shared/fonts/${served}/${file}) format("woff2")`
  + `${range ? `;unicode-range:${range.replace(/\s+/g, '')}` : ''}}`;

const latin = [['barlow', [400, 500, 600, 700]], ['barlow-condensed', [500, 600]]].flatMap(([name, weights]) => weights
  .flatMap((weight) => faces(read(`@fontsource/${name}/${weight}.css`))
    .filter(({ file }) => !file.includes('vietnamese'))
    .map(rule(name))));
const cjk = ['noto-sans-jp', 'noto-sans-tc'].flatMap((name) => faces(read(`@fontsource-variable/${name}/wght.css`))
  .map(rule(name)));

const NOTE = '/* Made by tools/build-fonts.cjs. Do not edit. */\n';
const out = { 'fonts.css': latin, 'fonts-cjk.css': cjk };

if (require.main === module) {
  for (const [file, rules] of Object.entries(out)) {
    fs.writeFileSync(path.join(__dirname, '..', file), `${NOTE}${rules.join('\n')}\n`);
  }
}

module.exports = { out, NOTE };
