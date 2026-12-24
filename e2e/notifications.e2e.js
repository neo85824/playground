const { test, expect } = require('./pages/fixtures');
const { unique, taipei, inTaipei } = require('./pages/api');

test.afterEach(({ api }) => api.setDiscord('ok'));

test.describe('the list', () => {
  test('shows what is pending, soonest first', async ({ notifications, api }) => {
    const [late, early, repeating] = [unique('late'), unique('early'), unique('repeating')];
    await api.addNotification({ message: late, when: '2027-06-03T10:00' });
    await api.addNotification({ message: early, when: '2027-06-01T10:00' });
    await api.addNotification({ message: repeating, when: '2027-06-02T10:00', repeatMinutes: 1440 });

    await notifications.open();
    const shown = await notifications.pending();
    expect(shown).toEqual((await api.pendingNotifications()).map((n) => n.message));
    expect(shown.filter((m) => [late, early, repeating].includes(m))).toEqual([early, repeating, late]);
  });

  test('leaves out what was sent or cancelled', async ({ notifications, api }) => {
    const statuses = Object.fromEntries((await api.notifications()).map((n) => [n.message, n.status]));
    expect(statuses).toMatchObject({ 'Pick up before the store closes': 'sent', 'Call the dentist': 'cancelled' });

    await notifications.open();
    const shown = await notifications.pending();
    expect(shown).toContain('吃藥');
    expect(shown).not.toContain('Pick up before the store closes');
    expect(shown).not.toContain('Call the dentist');
  });

  for (const timezoneId of ['Asia/Taipei', 'America/Los_Angeles']) {
    test.describe(`on a device set to ${timezoneId}`, () => {
      test.use({ timezoneId });

      test('gives times in Asia/Taipei', async ({ notifications, api }) => {
        const [morning, evening] = [unique('morning'), unique('evening')];
        await api.addNotification({ message: morning, when: '2027-03-02T06:45' }); // still 1 March in UTC
        await api.addNotification({ message: evening, when: '2027-03-02T21:05' });

        await notifications.open();
        expect(await notifications.nextTime(morning)).toEqual({ month: 3, day: 2, time: '06:45' });
        expect(await notifications.nextTime(evening)).toEqual({ month: 3, day: 2, time: '21:05' });
      });
    });
  }

  test('says when a repeating one was last sent, also for rows in the old date format', async ({ notifications, api }) => {
    const message = 'Stretch for two minutes';
    const { last_sent_at: stored } = await api.notification(message);
    await notifications.open();
    expect(await notifications.lastSentTime(message)).toEqual(inTaipei(stored));
  });
});

test.describe('creating', () => {
  test('a one-off', async ({ notifications, api }) => {
    const message = unique('Milk, 牛乳');
    await notifications.open();
    await notifications.create({ message, when: '2027-01-15T09:30' });

    await expect.poll(() => notifications.pending()).toContain(message);
    expect(await notifications.nextTime(message)).toEqual({ month: 1, day: 15, time: '09:30' });
    const saved = await api.notification(message);
    expect(saved).toMatchObject({ title: null, repeat_interval_min: null, priority: 0, status: 'pending', last_sent_at: null });
    expect(new Date(saved.scheduled_at).toISOString()).toBe(taipei('2027-01-15T09:30'));
    expect(new Date(saved.next_fire_at).toISOString()).toBe(taipei('2027-01-15T09:30'));
  });

  test('with title, priority and a preset interval', async ({ page, notifications, api }) => {
    const [message, title] = [unique('water the plants'), unique('Balcony')];
    await notifications.open();
    await notifications.create({ message, title, when: '2027-01-16T18:00', repeatMinutes: 120, priority: 2 });

    await expect(page.getByText(title)).toBeVisible();
    expect(await api.notification(message)).toMatchObject({ title, repeat_interval_min: 120, priority: 2 });
  });

  test('daily, high priority', async ({ notifications, api }) => {
    const message = unique('vitamins');
    await notifications.open();
    await notifications.create({ message, when: '2027-01-16T08:00', repeatMinutes: 1440, priority: 1 });
    expect(await api.notification(message)).toMatchObject({ repeat_interval_min: 1440, priority: 1 });
  });

  test('with a custom interval', async ({ notifications, api }) => {
    const message = unique('look away from the screen');
    await notifications.open();
    await notifications.create({ message, when: '2027-01-16T09:00', repeatMinutes: 45 });
    expect(await api.notification(message)).toMatchObject({ repeat_interval_min: 45 });
  });

  test('needs a message', async ({ notifications, api }) => {
    const before = (await api.notifications()).length;
    await notifications.open();
    await notifications.startNew({ message: '   ', title: 'Only a title' });
    await notifications.submit();
    await notifications.expectFormOpen();
    expect(await api.notifications()).toHaveLength(before);

    const message = unique('now with a message');
    await notifications.fill({ message, when: '2027-01-17T09:00' });
    await notifications.submit();
    await notifications.expectFormClosed();
    expect(await api.notification(message)).toMatchObject({ title: 'Only a title' });
  });

  test('can be abandoned', async ({ notifications, api }) => {
    const message = unique('never mind');
    await notifications.open();
    await notifications.startNew({ message });
    await notifications.closeWithoutSaving();
    expect(await api.notification(message)).toBeUndefined();
  });
});

test.describe('editing', () => {
  test('the text alone keeps time, interval and priority', async ({ notifications, api }) => {
    const [message, changed] = [unique('typo hree'), unique('typo here')];
    const { id } = await api.addNotification({ message, title: 'Weekly', when: '2027-02-01T07:15', repeatMinutes: 10080, priority: 1 });

    await notifications.open();
    await notifications.edit(message, { message: changed });

    await expect.poll(() => notifications.pending()).toContain(changed);
    expect(await notifications.pending()).not.toContain(message);
    const saved = await api.notification(changed);
    expect(saved).toMatchObject({ id, title: 'Weekly', repeat_interval_min: 10080, priority: 1, status: 'pending' });
    expect(new Date(saved.next_fire_at).toISOString()).toBe(taipei('2027-02-01T07:15'));
  });

  test('can change everything else', async ({ notifications, api }) => {
    const message = unique('dentist');
    await api.addNotification({ message, title: 'Old title', when: '2027-02-02T07:15', repeatMinutes: 60 });

    await notifications.open();
    await notifications.edit(message, { title: '', when: '2027-02-03T16:40', repeatMinutes: null, priority: 2 });

    await expect.poll(() => notifications.nextTime(message)).toEqual({ month: 2, day: 3, time: '16:40' });
    const saved = await api.notification(message);
    expect(saved).toMatchObject({ title: null, repeat_interval_min: null, priority: 2 });
    expect(new Date(saved.next_fire_at).toISOString()).toBe(taipei('2027-02-03T16:40'));
  });

  test('can turn a one-off into a repeating one', async ({ notifications, api }) => {
    const message = unique('stand up');
    await api.addNotification({ message, when: '2027-02-04T10:00' });
    await notifications.open();
    await notifications.edit(message, { repeatMinutes: 30 });
    expect(await api.notification(message)).toMatchObject({ repeat_interval_min: 30 });
  });
});

test('cancelling asks first, then removes it from the list', async ({ notifications, api }) => {
  const message = unique('cancel me');
  await api.addNotification({ message, when: '2027-02-05T10:00' });
  await notifications.open();

  await notifications.cancelButBackOut(message);
  expect(await notifications.pending()).toContain(message);
  expect(await api.notification(message)).toMatchObject({ status: 'pending' });

  await notifications.cancel(message);
  await expect.poll(() => notifications.pending()).not.toContain(message);
  expect(await api.notification(message)).toMatchObject({ status: 'cancelled' });
});

test.describe('sending now', () => {
  const sentTo = (api, message) => api.discordMessages().filter((sent) => sent.body.content.includes(message));

  test('delivers to Discord and keeps the schedule', async ({ notifications, api }) => {
    const [plain, titled] = [unique('plain'), unique('titled')];
    await api.addNotification({ message: plain, when: '2027-02-06T10:00' });
    await api.addNotification({ message: titled, title: '標題', when: '2027-02-06T11:00', repeatMinutes: 60 });
    await notifications.open();

    await notifications.sendNow(plain);
    await expect.poll(() => sentTo(api, plain)).toHaveLength(1);
    await notifications.sendNow(titled);
    await expect.poll(() => sentTo(api, titled)).toHaveLength(1);

    expect(sentTo(api, plain)[0]).toMatchObject({ method: 'POST', path: '/api/v10/channels/test-channel/messages', body: { content: plain } });
    expect(sentTo(api, titled)[0].body.content).toBe(`**標題**\n${titled}`);

    await expect.poll(async () => (await api.notification(titled)).last_sent_at).toBeTruthy();
    const saved = await api.notification(titled);
    expect(saved).toMatchObject({ status: 'pending', repeat_interval_min: 60 });
    expect(new Date(saved.next_fire_at).toISOString()).toBe(taipei('2027-02-06T11:00'));
    expect(await notifications.pending()).toEqual(expect.arrayContaining([plain, titled]));
  });

  test('tells the user when Discord refuses it', async ({ notifications, api }) => {
    const message = unique('refused');
    await api.addNotification({ message, when: '2027-02-07T10:00' });
    await notifications.open();

    api.setDiscord('401');
    expect(await notifications.sendNowExpectingError(message)).toBeTruthy();
    expect(await api.notification(message)).toMatchObject({ status: 'pending', last_sent_at: null });

    api.setDiscord('ok');
    await notifications.sendNow(message);
    await expect.poll(async () => (await api.notification(message)).last_sent_at).toBeTruthy();
  });
});

/** Everything stored about one reminder. */
const stored = async (api, message) => ({ ...(await api.notification(message)) });

test.describe('saving the form without changes', () => {
  // What a row can hold after years of different versions. None of it may be "tidied" by looking at it.
  const OLD_ROWS = {
    'a time with seconds': { next_fire_at: '2027-04-01T00:00:45.500Z' },
    'a time without a zone': { next_fire_at: '2027-04-02 01:02:03' },
    'a time with an offset': { next_fire_at: '2027-04-03T10:00:30+08:00' },
    'a time that cannot be read': { next_fire_at: 'next week' },
    'spaces around title and message': { next_fire_at: '2027-04-04T00:00:00Z', title: '  Padded  ', pad: '  ' },
    'a repeat that has moved on': { scheduled_at: '2026-12-01T00:00:00Z', next_fire_at: '2027-04-05T00:00:00Z', repeat_interval_min: 1440 },
    'a repeat nobody could have meant': { next_fire_at: '2027-04-06T00:00:00Z', repeat_interval_min: 0.5 },
    'a priority out of range': { next_fire_at: '2027-04-07T00:00:00Z', priority: 7 },
    'failures so far': { next_fire_at: '2027-04-08T00:00:00Z', attempts: 3, last_error: 'Could not reach Discord', retry_at: '2027-04-08T00:05:00Z' },
  };
  for (const [what, { pad = '', ...row }] of Object.entries(OLD_ROWS)) {
    test(`changes nothing: ${what}`, async ({ page, notifications, api }) => {
      const message = unique(what);
      api.storeNotification({ ...row, message: `${message}${pad}` });
      const before = await stored(api, `${message}${pad}`);
      const writes = [];
      page.on('request', (request) => { if (request.method() !== 'GET') writes.push(request.method()); });

      await notifications.open();
      await notifications.startEdit(message);
      await notifications.submit();
      await notifications.expectFormClosed();

      expect(writes).toEqual([]);
      expect(await stored(api, `${message}${pad}`)).toEqual(before);
    });
  }

  test('changing only the text keeps the time to the second', async ({ notifications, api }) => {
    const [message, changed] = [unique('before'), unique('after')];
    api.storeNotification({ message, next_fire_at: '2027-04-09T00:00:45Z' });
    await notifications.open();
    await notifications.edit(message, { message: changed });
    expect(await api.notification(changed)).toMatchObject({ scheduled_at: '2027-04-09T00:00:45Z', next_fire_at: '2027-04-09T00:00:45Z' });
  });
});

test.describe('on a device in New York', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('the form shows Taipei time and saving it unchanged keeps it', async ({ page, notifications, api }) => {
    const message = unique('unchanged abroad');
    await api.addNotification({ message, when: '2027-05-01T09:00' });
    await notifications.open();
    await notifications.startEdit(message);
    await expect(notifications.whenField()).toHaveValue('2027-05-01T09:00');
    await expect(page.locator('form')).toContainText('Taipei');
    await notifications.submit();
    await notifications.expectFormClosed();
    expect(new Date((await api.notification(message)).next_fire_at).toISOString()).toBe(taipei('2027-05-01T09:00'));
  });

  test('a time typed there is a Taipei time, for new and edited reminders', async ({ notifications, api }) => {
    const message = unique('typed abroad');
    await notifications.open();
    await notifications.create({ message, when: '2027-05-02T09:00' });
    expect(new Date((await api.notification(message)).next_fire_at).toISOString()).toBe(taipei('2027-05-02T09:00'));
    await notifications.edit(message, { when: '2027-05-03T00:30' });
    expect(new Date((await api.notification(message)).next_fire_at).toISOString()).toBe(taipei('2027-05-03T00:30'));
  });
});

test.describe('a reminder that keeps failing', () => {
  test('shows the reason, the number of tries and the next try', async ({ notifications, api }) => {
    const message = unique('failing');
    api.storeNotification({
      message, next_fire_at: '2026-12-01T00:00:00Z', attempts: 6, last_error: 'Discord had a problem (error 503)',
      retry_at: '2027-01-15T02:30:00Z',
    });
    await notifications.open();
    const failure = notifications.failure(message);
    await expect(failure).toContainText('Discord had a problem (error 503)');
    await expect(failure).toContainText('Tries: 6');
    await expect(failure).toContainText('Next try: Jan 15, 10:30');
  });

  test('says when no further try will be made', async ({ notifications, api }) => {
    const message = unique('rejected');
    api.storeNotification({ message, next_fire_at: '2026-12-01T00:00:00Z', attempts: 10, last_error: 'Discord rejected the message' });
    await notifications.open();
    await expect(notifications.failure(message)).toContainText('Tries: 10');
    await expect(notifications.failure(message)).toContainText('Not trying again');
  });

  test('a repeating one that gave up a turn says why and when it tries next', async ({ notifications, api }) => {
    const message = unique('moved on');
    api.storeNotification({ message, repeat_interval_min: 1440, next_fire_at: '2027-01-16T00:00:00Z', last_error: 'Could not reach Discord' });
    await notifications.open();
    await expect(notifications.failure(message)).toContainText('Could not reach Discord');
    await expect(notifications.failure(message)).toContainText('Next try: Jan 16, 08:00');
    await expect(notifications.failure(message)).not.toContainText('Tries');
  });

  test('says nothing on a reminder that is fine', async ({ notifications, api }) => {
    const message = unique('fine');
    await api.addNotification({ message, when: '2027-01-17T09:00' });
    await notifications.open();
    await expect(notifications.failure(message)).toHaveCount(0);
  });
});

test.describe('editing a repeating reminder that has already been sent', () => {
  const DAY = 86_400_000;
  /** Taipei wall time, `days` from today, as the date field writes it. */
  const wall = (days, time) => `${new Date(Date.now() + 8 * 3600_000 + days * DAY).toISOString().slice(0, 10)}T${time}`;
  /** A daily reminder first sent ten days ago, next due tomorrow at 08:00. */
  const daily = (api, message) => api.storeNotification({
    message, repeat_interval_min: 1440, scheduled_at: taipei(wall(-10, '08:00')), next_fire_at: taipei(wall(1, '08:00')),
  });

  test('shows the next time, so that changing only the clock stays in the future', async ({ notifications, api }) => {
    const message = unique('next time');
    daily(api, message);
    await notifications.open();
    await notifications.startEdit(message);
    await expect(notifications.whenField()).toHaveValue(wall(1, '08:00'));

    await notifications.fill({ when: wall(1, '09:30') });
    await expect(notifications.pastNote()).toBeHidden();
    await notifications.submit();
    await notifications.expectFormClosed();
    expect((await api.notification(message)).next_fire_at).toBe(taipei(wall(1, '09:30')));
  });

  test('for a time that has passed, says when the next turn is and saves that', async ({ notifications, api }) => {
    const message = unique('past turn');
    daily(api, message);
    await notifications.open();
    await notifications.startEdit(message);
    await notifications.fill({ when: wall(-1, '07:00') });

    // The next 07:00 in Taipei that is still to come.
    const next = [0, 1].map((days) => taipei(wall(days, '07:00'))).find((at) => Date.parse(at) > Date.now());
    const { day } = inTaipei(next);
    await expect(notifications.pastNote()).toContainText(`${day}, 07:00`);
    await notifications.submit();
    await notifications.expectFormClosed();

    expect((await api.notification(message)).next_fire_at).toBe(next);
    expect(api.discordMessages().filter((m) => m.body.content.includes(message))).toEqual([]);
  });

  test('a time that has passed is announced as sending at once for a one-off', async ({ notifications, api }) => {
    const message = unique('past one-off');
    await api.addNotification({ message, when: wall(1, '10:00') });
    await notifications.open();
    await notifications.startEdit(message);
    await expect(notifications.pastNote()).toBeHidden();
    await notifications.fill({ when: wall(-1, '10:00') });
    await expect(notifications.pastNote()).toContainText('sent at once');
  });

  test('a new repeating one with a time that has passed says it goes now, and when again', async ({ notifications, api }) => {
    const message = unique('new past');
    await notifications.open();
    await notifications.startNew({ message, when: wall(-1, '07:00'), repeatMinutes: 1440 });
    await expect(notifications.pastNote()).toContainText('sent at once');
    await expect(notifications.pastNote()).toContainText('07:00');
  });

  test('a moment that passes while the form is open is announced before anything is saved', async ({ page, notifications, api }) => {
    const message = unique('overtaken');
    daily(api, message);
    await page.clock.install({ time: new Date() });
    await notifications.open();
    await notifications.startEdit(message);
    const soon = new Date(Date.now() + 8 * 3600_000 + 5 * 60_000).toISOString().slice(0, 16);
    await notifications.fill({ when: soon });
    await expect(notifications.pastNote()).toBeHidden();

    await page.clock.setSystemTime(new Date(Date.now() + 10 * 60_000));
    await notifications.submit();
    await expect(notifications.pastNote()).toContainText('next');
    await notifications.expectFormOpen();
    expect((await api.notification(message)).next_fire_at).toBe(taipei(wall(1, '08:00')));

    await notifications.submit(); // now that it has been said
    await notifications.expectFormClosed();
  });
});

test('a long message can be read, and the buttons stay usable', async ({ page, notifications, api, onPhone }) => {
  const message = `${unique('long')} 請記得在下班之前把垃圾拿出去，然後順便去便利商店取貨，最後回家澆花。`;
  await api.addNotification({ message, when: '2027-03-05T09:00' });
  await notifications.open();
  const text = notifications.item(message).locator('p').last();
  await notifications.choose(message);
  const box = await text.boundingBox();
  const edit = await notifications.button(message, 'Edit').boundingBox();
  if (onPhone) {
    expect(box.width).toBeGreaterThan(280); // the whole row, not what the buttons leave over
    expect(edit.y).toBeGreaterThan(box.y + box.height - 1);
    // Three lines at most, and nothing of this one is cut off.
    expect(await text.evaluate((p) => [p.scrollHeight - p.clientHeight, p.clientHeight / parseFloat(getComputedStyle(p).lineHeight)]))
      .toEqual([0, expect.any(Number)]);
    expect(box.height).toBeGreaterThan(30);
  } else {
    expect(edit.x).toBeGreaterThan(box.x + box.width - 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const endless = `${unique('endless')} ${'牛乳を買う。'.repeat(60)} ${'x'.repeat(200)}`;
  await api.addNotification({ message: endless, when: '2027-03-05T10:00' });
  await notifications.open();
  const lines = await notifications.item(endless).locator('p').last()
    .evaluate((p) => Math.round(p.clientHeight / parseFloat(getComputedStyle(p).lineHeight)));
  expect(lines).toBe(onPhone ? 3 : 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('the repeat switch has its knob on the left when off', async ({ notifications }) => {
  await notifications.open();
  await notifications.startNew();
  const knob = async () => {
    const button = await notifications.repeatSwitch().boundingBox();
    const dot = await notifications.repeatSwitch().locator('span').boundingBox();
    return { left: Math.round(dot.x - button.x), right: Math.round(button.x + button.width - dot.x - dot.width) };
  };
  await expect.poll(knob).toEqual({ left: 2, right: 22 });
  await notifications.repeatSwitch().click();
  await expect.poll(knob).toEqual({ left: 20, right: 4 });
});

test('words the repeat rule', async ({ notifications, api }) => {
  const rules = [[undefined, 'Once'], [100, 'Every 1 h 40 min'], [1440, 'Every day at 08:00'], [10080, 'Every Friday at 08:00']];
  const rows = rules.map(([minutes, text]) => ({ message: unique('rule'), minutes, text }));
  for (const { message, minutes } of rows) await api.addNotification({ message, when: '2027-01-15T08:00', repeatMinutes: minutes });
  await notifications.open();
  for (const { message, text } of rows) await expect(notifications.repeatText(message)).toHaveText(text);
});

test('the form promises nothing about quiet hours', async ({ page, notifications }) => {
  await notifications.open();
  await notifications.startNew();
  await expect(page.locator('form')).not.toContainText(/quiet hours|acknowledged/i);
});

test.describe('while something is running, and when it fails', () => {
  /** Holds every request to `url` with this method until release() is called, then answers it with `reply`. */
  async function hold(page, url, method, reply) {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let count = 0;
    await page.route(url, async (route) => {
      if (route.request().method() !== method) return route.fallback();
      count += 1;
      await gate;
      return reply ? route.fulfill(reply) : route.continue();
    });
    return { release, count: () => count };
  }
  const BROKEN = { status: 500, json: { error: 'Something went wrong on the server.' } };
  const told = (page) => page.waitForEvent('dialog').then(async (dialog) => {
    const text = dialog.message();
    await dialog.accept();
    return text;
  });

  test('send now: both buttons of the row wait, others do not', async ({ page, notifications, api }) => {
    const [message, other] = [unique('sending'), unique('other')];
    await api.addNotification({ message, when: '2027-02-08T10:00' });
    await api.addNotification({ message: other, when: '2027-02-08T11:00' });
    await notifications.open();
    const held = await hold(page, '**/api/notifications/*/fire', 'POST');
    await notifications.choose(message);
    await notifications.button(message, /Send now|\.\.\./).first().click();
    await expect(notifications.item(message).locator('button:disabled')).toHaveCount(2);
    await expect(notifications.item(other).locator('button:disabled')).toHaveCount(0);
    held.release();
    await expect(notifications.item(message).locator('button:disabled')).toHaveCount(0);
    expect(held.count()).toBe(1);
  });

  test('cancel: waits, then says why it failed and keeps the reminder', async ({ page, notifications, api }) => {
    const message = unique('stubborn');
    await api.addNotification({ message, when: '2027-02-09T10:00' });
    await notifications.open();
    const held = await hold(page, '**/api/notifications/*', 'DELETE', BROKEN);
    await notifications.cancel(message);
    await expect(notifications.item(message).locator('button:disabled')).toHaveCount(2);
    const text = told(page);
    held.release();
    expect(await text).toContain('Something went wrong on the server.');
    await expect(notifications.item(message).locator('button:disabled')).toHaveCount(0);
  });

  test('save: waits, then shows why it failed and keeps what was typed', async ({ page, notifications }) => {
    const message = unique('unsaved');
    await notifications.open();
    await notifications.startNew({ message, when: '2027-02-10T10:00' });
    const held = await hold(page, '**/api/notifications', 'POST', BROKEN);
    await notifications.submit();
    await expect(notifications.saveButton()).toBeDisabled();
    held.release();
    await expect(page.locator('form')).toContainText('Something went wrong on the server.');
    await expect(notifications.saveButton()).toBeEnabled();
    await expect(page.locator('form textarea')).toHaveValue(message);
  });

  test('the list that does not load says so and can be retried', async ({ page, notifications }) => {
    await page.route('**/api/notifications', (route) => route.fulfill(BROKEN));
    await notifications.open();
    await expect(page.getByText('Could not load the reminders')).toBeVisible();
    await expect(page.getByText('No notifications yet')).toBeHidden();
    await page.unroute('**/api/notifications');
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(notifications.item('吃藥')).toBeVisible();
    await expect(page.getByText('Could not load the reminders')).toBeHidden();
  });
});

test.describe('with nothing scheduled', () => {
  test.use({ emptyData: true });

  test('says so, also when only finished reminders are left', async ({ page, notifications, api }) => {
    await notifications.open();
    await expect(page.getByText('No notifications yet')).toBeVisible();
    const { id } = await api.addNotification({ message: unique('dropped'), when: '2027-02-11T10:00' });
    await api.call('DELETE', `/api/notifications/${id}`);
    await notifications.open();
    await expect(page.getByText('Nothing scheduled')).toBeVisible();
  });
});

test.describe('one line for what and when', () => {
  const nextDay = (time) => taipei(`${new Date(Date.now() + 32 * 3600_000).toISOString().slice(0, 10)}T${time}`);

  for (const [typed, message, time, repeat] of [
    ['drink water tomorrow 9am', 'drink water', '09:00', null],
    ['明天早上九點喝水', '喝水', '09:00', null],
    ['every day tomorrow 21:30 寫日記', '寫日記', '21:30', 1440],
  ]) {
    test(`reads "${typed}", shows it, then saves it`, async ({ page, notifications, api }) => {
      const tag = unique('q');
      await notifications.open();
      await notifications.openNew();
      await notifications.quickField().fill(`${typed} ${tag}`);
      await expect(page.locator('.understood')).toContainText(time);
      await expect(page.getByTestId('row-message')).toContainText(`${message} ${tag}`);
      await expect(page.getByTestId('row-repeat')).toContainText(repeat ? 'Every day' : 'Once');
      await notifications.submit();
      await notifications.expectFormClosed();
      expect(await api.notification(`${message} ${tag}`)).toMatchObject({ scheduled_at: nextDay(time), repeat_interval_min: repeat });
    });
  }

  test('says that a line without a time goes at once, on the button too', async ({ page, notifications, api }) => {
    const message = unique('no time here');
    await notifications.open();
    await notifications.openNew();
    await notifications.quickField().fill(message);
    await expect(page.locator('.understood')).toContainText('goes as soon as you save');
    await page.getByRole('button', { name: 'Save and send now' }).click();
    await notifications.expectFormClosed();
    await expect.poll(async () => (await api.notification(message)) !== undefined).toBe(true);
  });

  test('saves nothing for a time that has gone by, until one is chosen', async ({ page, notifications, api }) => {
    const tag = unique('late');
    await page.clock.setFixedTime(new Date(taipei('2027-03-10T12:00')));
    await notifications.open();
    await notifications.openNew();
    await notifications.quickField().fill(`today 9am ${tag}`);
    await expect(page.locator('.understood')).toContainText('has already passed');
    await notifications.submit();
    await expect(page.locator('form').getByRole('alert')).toContainText('Choose a time');
    await notifications.expectFormOpen();

    await page.getByRole('button', { name: /Tomorrow/ }).last().click();
    await expect(page.locator('.understood')).toContainText('08:00');
    await notifications.submit();
    await notifications.expectFormClosed();
    const saved = (await api.notifications()).find((n) => n.message.includes(tag));
    expect(saved.scheduled_at).toBe(taipei('2027-03-11T08:00'));
  });

  test('what was corrected by hand stays when the line changes', async ({ page, notifications, api }) => {
    const tag = unique('mine');
    await notifications.open();
    await notifications.openNew();
    await notifications.quickField().fill('tomorrow 9am first words');
    await page.getByTestId('row-message').click();
    await page.getByPlaceholder('What should the notification say?').fill(tag);
    await notifications.quickField().fill('tomorrow 10am other words');
    await notifications.submit();
    await notifications.expectFormClosed();
    expect(await api.notification(tag)).toMatchObject({ scheduled_at: nextDay('10:00') });
  });
});
