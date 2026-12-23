/**
 * Today every "are you sure?" and every failure message is a native browser dialog. These helpers are the
 * only place that knows it.
 */

/** Does something that asks for confirmation, and answers it. */
async function answering(page, accept, action) {
  const asked = page.waitForEvent('dialog').then((dialog) => (accept ? dialog.accept() : dialog.dismiss()));
  await action();
  await asked;
}

const confirming = (page, action) => answering(page, true, action);
const backingOut = (page, action) => answering(page, false, action);

module.exports = { confirming, backingOut };
