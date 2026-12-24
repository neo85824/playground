import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signInAgain } from '../js/sign-in.js';

function visit(error) {
  const went = [];
  const at = { pathname: '/flashcard/decks/3', search: '?x=1', assign: (url) => went.push(url) };
  return signInAgain(error, at).then(assert.fail, (thrown) => { assert.equal(thrown, error); return went; });
}

test('a 401 from the owner login goes to the login page, to come back here', async () => {
  assert.deepEqual(await visit({ response: { status: 401, data: { login: '/login' } } }), ['/login?next=%2Fflashcard%2Fdecks%2F3%3Fx%3D1']);
});

test('other failures stay on the page', async () => {
  for (const error of [{}, { response: { status: 401, data: { error: 'wrong password' } } }, { response: { status: 500, data: { login: '/login' } } }]) {
    assert.deepEqual(await visit(error), []);
  }
});
