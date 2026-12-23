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
