// Importing cards: what is shown before anything is saved, and what Import then does.
const { test, expect } = require('./pages/fixtures');

/** "word,translation\n預算,budget\n發票,invoice\n" in Big5. */
const BIG5 = Buffer.from('776f72642c7472616e736c6174696f6e0ab977bae22c6275646765740ab56fb2bc2c696e766f6963650a', 'hex');
/** "word,translation\n预算,budget\n发票,invoice\n" in GBK, from a Simplified Chinese Excel. It reads as Big5 too, wrongly. */
const GBK = Buffer.from('776f72642c7472616e736c6174696f6e0ad4a4cbe32c6275646765740ab7a2c6b12c696e766f6963650a', 'hex');

/** Requests that could change the deck. */
function writes(page) {
  const seen = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== 'GET' && !pathname.endsWith('/preview')) seen.push(`${request.method()} ${pathname.replace(/\d+/, ':id')}`);
  });
  return seen;
}

test('a file is shown first: counts, first ten rows, rows left out; nothing is saved until Import', async ({ page, deck, api }) => {
  const { id } = await api.addDeck({ cards: [['w1', 't1']] });
  const rows = Array.from({ length: 14 }, (_, i) => `w${i + 1},t${i + 1}`);
  await deck.open(id);
  const sent = writes(page);
  await deck.chooseFile(`word,translation\n${rows.join('\n')}\nlonely,\n`);

  const preview = deck.importPreview();
  await expect(preview).toContainText('14 cards, 1 already there, 1 row left out');
  await expect(preview.locator('tr')).toHaveCount(10);
  await expect(preview.locator('tr').first()).toContainText('duplicate');
  await expect(preview).toContainText('and 4 more');
  await expect(preview).toContainText('Line 16, no translation');
  expect(sent).toEqual([]);
  expect(await api.pairs(id)).toHaveLength(1);

  await preview.getByLabel('Skip duplicates').check();
  await expect(deck.importButton()).toHaveText('Import 13 cards');
  await deck.importButton().click();
  await expect(deck.importResult()).toHaveText('13 added, 2 skipped');
  await deck.expectWords(rows.map((row) => row.split(',')[0]));
  expect(sent).toEqual(['POST /api/decks/:id/import']);
});

test('the same file again is offered without its duplicates', async ({ deck, api }) => {
  const { id } = await api.addDeck();
  await deck.open(id);
  await deck.importCsv('word,translation\n一,one\n二,two\n');
  await deck.chooseFile('word,translation\n一,one\n二,two\n');
  await expect(deck.importPreview()).toContainText('2 cards, 2 already there');
  await deck.importPreview().getByLabel('Skip duplicates').check();
  await expect(deck.importButton()).toBeDisabled();
  await expect(deck.importButton()).toHaveText('Import');
});

test('the encoding is shown, and a wrong guess can be corrected before saving', async ({ deck, api }) => {
  const { id } = await api.addDeck();
  await deck.open(id);
  await deck.chooseFile(BIG5);
  const encoding = deck.importPreview().getByLabel('Read it as');
  await expect(encoding).toHaveValue('big5');
  await expect(deck.importPreview()).toContainText('預算');

  // The file chosen next shows its own preview only, never the one before it while it is being read.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await deck.dialog.page().route('**/import/preview', async (route) => { await gate; await route.continue(); });
  await deck.dialog.locator('input[type="file"]').setInputFiles({ name: 'mainland.csv', mimeType: 'text/csv', buffer: GBK });
  await expect(deck.importPreview()).toContainText('Reading…');
  await expect(deck.importPreview()).not.toContainText('預算');
  await expect(deck.importButton()).toBeDisabled();
  release();

  await expect(deck.importPreview().locator('tr')).toHaveCount(2);
  await expect(encoding).toHaveValue('big5'); // wrong, and visible
  await expect(deck.importPreview()).not.toContainText('预算');
  await encoding.selectOption('gb18030');
  await expect(deck.importPreview()).toContainText('预算');
  await deck.confirmImport();
  expect(await api.pairs(id)).toEqual([['预算', 'budget'], ['发票', 'invoice']]);
});

test('pasted text is previewed as it is typed and added in one request', async ({ page, deck, api }) => {
  const { id } = await api.addDeck();
  await deck.open(id);
  const sent = writes(page);
  await deck.startPaste('駅\t車站');
  await expect(deck.importPreview()).toContainText('1 card');
  await deck.dialog.locator('textarea').fill(Array.from({ length: 30 }, (_, i) => `語${i}\t詞${i}`).join('\n'));
  await expect(deck.importButton()).toHaveText('Import 30 cards');
  await deck.confirmImport();
  expect(await api.pairs(id)).toHaveLength(30);
  expect(sent).toEqual(['POST /api/decks/:id/import']);
});

test('pressing Import twice adds the cards once', async ({ page, deck, api }) => {
  const { id } = await api.addDeck();
  await deck.open(id);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/decks/*/import', async (route) => { await gate; await route.continue(); });
  await deck.startPaste('a\tb');
  await deck.importButton().dblclick();
  await expect(deck.importButton()).toBeDisabled();
  release();
  await expect(deck.importResult()).toHaveText('1 added, 0 skipped');
  expect(await api.pairs(id)).toEqual([['a', 'b']]);
});

test('a preview or import that fails says so and can be tried again', async ({ page, deck, api }) => {
  const { id } = await api.addDeck();
  await deck.open(id);
  await page.route('**/import/preview', (route) => route.abort());
  await deck.startPaste('a\tb');
  await expect(deck.importPreview()).toContainText('Could not reach the server.');
  await expect(deck.importButton()).toBeDisabled();
  await page.unroute('**/import/preview');
  await deck.importPreview().getByRole('button', { name: 'Retry' }).click();

  // The import arrives, but its answer is lost: the new preview shows that the card is there now.
  await page.route('**/api/decks/*/import', async (route) => { await route.fetch(); await route.abort(); });
  await deck.importButton().click();
  await expect(deck.importPreview()).toContainText('Import failed.');
  await expect(deck.importPreview()).toContainText('1 card, 1 already there');
  // So pressing Import again cannot add it a second time.
  await expect(deck.importPreview().getByRole('checkbox', { name: 'Skip duplicates' })).toBeChecked();
  await expect(deck.importButton()).toBeDisabled();
  expect(await api.pairs(id)).toEqual([['a', 'b']]);
});

test('after an import that never arrived, duplicates that were wanted are still imported', async ({ page, deck, api }) => {
  const { id } = await api.addDeck({ cards: [['a', 'b']] });
  await deck.open(id);
  await deck.startPaste('a\tb\nc\td');
  await expect(deck.importPreview()).toContainText('2 cards, 1 already there');
  await page.route('**/api/decks/*/import', (route) => route.abort());
  await deck.importButton().click();
  await expect(deck.importPreview()).toContainText('Import failed.');
  await expect(deck.importButton()).toBeEnabled();
  await expect(deck.importPreview().getByRole('checkbox', { name: 'Skip duplicates' })).not.toBeChecked();
  await page.unroute('**/api/decks/*/import');
  await deck.importButton().click();
  await expect.poll(async () => (await api.pairs(id)).length).toBe(3);
});

test('after an encoding that cannot be read, another one can still be chosen', async ({ page, deck, api }) => {
  const { id } = await api.addDeck();
  await deck.open(id);
  await deck.chooseFile(BIG5);
  await expect(deck.importPreview()).toContainText('預算');
  await page.route('**/import/preview', (route) => route.fulfill({ status: 400, json: { error: 'This is not a text file.' } }));
  const encoding = deck.importPreview().getByLabel('Read it as');
  await encoding.selectOption('utf-16le');
  await expect(deck.importPreview()).toContainText('This is not a text file.');
  await expect(deck.importButton()).toBeDisabled();
  await page.unroute('**/import/preview');
  await encoding.selectOption('big5');
  await expect(deck.importPreview()).toContainText('預算');
});
