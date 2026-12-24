/** Importing a CSV file into a deck when something goes wrong half way. */
const fs = require('fs');
const { api, db, newDeck, clear } = require('../../../../server/tests/support/flashcard-api');
const { expectError } = require('../../../../server/tests/support/characterization');

const uploads = `${__dirname}/../uploads`;
const scratchFiles = () => (fs.existsSync(uploads) ? fs.readdirSync(uploads) : []);
/** The file is removed in the background, so it may outlive the answer by a moment. */
async function expectScratchFiles(expected) {
  for (let i = 0; i < 100 && scratchFiles().length > expected.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(scratchFiles()).toEqual(expected);
}

beforeEach(clear);
afterEach(() => jest.restoreAllMocks());

test('a deck deleted while its file is being read is a 404, not a crash', async () => {
  const deck = await newDeck();
  const before = scratchFiles();
  const read = fs.createReadStream;
  // The deck disappears after the request was accepted and before the last line is in.
  jest.spyOn(fs, 'createReadStream').mockImplementationOnce((...args) => {
    db.prepare('DELETE FROM decks WHERE id = ?').run(deck.id);
    return read.apply(fs, args);
  });

  expectError(await api.post(`/api/decks/${deck.id}/import`).attach('file', Buffer.from('word,translation\na,b\n'), 'a.csv'), 404);
  await expectScratchFiles(before);
});

test('any other failure while saving is an error answer, and the scratch file is removed', async () => {
  const deck = await newDeck();
  const before = scratchFiles();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const read = fs.createReadStream;
  jest.spyOn(fs, 'createReadStream').mockImplementationOnce((...args) => {
    jest.spyOn(db, 'transaction').mockImplementationOnce(() => () => { throw new Error('disk is full'); });
    return read.apply(fs, args);
  });

  expectError(await api.post(`/api/decks/${deck.id}/import`).attach('file', Buffer.from('word,translation\na,b\n'), 'a.csv'), 500);
  await expectScratchFiles(before);
});
