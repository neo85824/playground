/** Importing a CSV file into a deck when something goes wrong half way. */
const fs = require('fs');
const { api, db, newDeck, clear } = require('../../../../server/tests/support/flashcard-api');
const { expectError } = require('../../../../server/tests/support/characterization');

/** The file is removed in the background, so it may outlive the answer by a moment. */
async function expectRemoved(file) {
  for (let i = 0; i < 100 && fs.existsSync(file); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(fs.existsSync(file)).toBe(false);
}

beforeEach(clear);
afterEach(() => jest.restoreAllMocks());

test('a deck deleted while its file is being read is a 404, not a crash', async () => {
  const deck = await newDeck();
  const read = fs.createReadStream;
  let scratch; // other test files upload into the same folder, so follow this one file
  // The deck disappears after the request was accepted and before the last line is in.
  jest.spyOn(fs, 'createReadStream').mockImplementationOnce((...args) => {
    db.prepare('DELETE FROM decks WHERE id = ?').run(deck.id);
    [scratch] = args;
    return read.apply(fs, args);
  });

  expectError(await api.post(`/api/decks/${deck.id}/import`).attach('file', Buffer.from('word,translation\na,b\n'), 'a.csv'), 404);
  await expectRemoved(scratch);
});

test('any other failure while saving is an error answer, and the scratch file is removed', async () => {
  const deck = await newDeck();
  let scratch;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const read = fs.createReadStream;
  jest.spyOn(fs, 'createReadStream').mockImplementationOnce((...args) => {
    jest.spyOn(db, 'transaction').mockImplementationOnce(() => () => { throw new Error('disk is full'); });
    [scratch] = args;
    return read.apply(fs, args);
  });

  expectError(await api.post(`/api/decks/${deck.id}/import`).attach('file', Buffer.from('word,translation\na,b\n'), 'a.csv'), 500);
  await expectRemoved(scratch);
});
