/**
 * SDD-176 phase 5: with `PRDM_GATEWAY_AUTH=1` the gateway answers `/api/auth/*` as better-auth 1.7.32 behind this
 * server does: status, headers, cookies and body. Without the flag these paths are forwarded.
 */
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { computeTotpCode } from '../helpers/totp.js';
import { cookiesOf, PASSWORD, side, smtpSink, unknownEmail, type Side, type SmtpSink } from '../helpers/auth-parity.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';

// better-auth skips its origin checks when it loads with NODE_ENV=test.
vi.hoisted(() => {
  process.env.NODE_ENV = 'development';
  delete process.env.TEST;
});

const PUBLIC = 'https://app.example.test';
const OTHER = 'https://other.example.test';
const NEW_PASSWORD = 'another-long-passphrase';

describe.skipIf(!GATEWAY_BIN)('gateway parity: authentication', () => {
  let parity: GatewayParity;
  let sink: SmtpSink;
  beforeAll(async () => {
    sink = await smtpSink();
    parity = await openGatewayParity({
      serverEnv: { trustProxy: true, trustedOrigins: [PUBLIC, OTHER] },
      vars: {
        PRDM_GATEWAY_AUTH: '1',
        PRDM_GATEWAY_TRUST_PROXY: '1',
        PRDM_TRUSTED_ORIGINS: `${PUBLIC},${OTHER}`,
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(sink.port),
        SMTP_FROM: 'prdm <no-reply@example.test>',
      },
    });
  });
  afterAll(async () => {
    await parity?.close();
    sink?.close();
  });

  const sql = async (text: string, values: unknown[] = []) => (await parity.pg.ownerPool.query(text, values)).rows;
  const sessions = async (userId: string) => (await sql(`SELECT * FROM "session" WHERE "userId" = $1`, [userId])).length;

  let scenarios = 0;
  const sides = (): [Side, Side] => {
    scenarios += 1;
    return [side(parity, 'node', scenarios), side(parity, 'rust', scenarios)];
  };

  /** The same requests against both, and the two transcripts are one. */
  async function same(scenario: (s: Side) => Promise<void>): Promise<void> {
    const [node, rust] = sides();
    await scenario(node);
    await scenario(rust);
    expect(rust.transcript).toEqual(node.transcript);
  }

  const signIn = async (s: Side, email: string, extra: Record<string, unknown> = {}, label = 'sign-in') => {
    const answer = await s.send(label, '/sign-in/email', { json: { email, password: PASSWORD, ...extra } });
    return cookiesOf(answer);
  };
  const signedHeaders = (cookie: string) => ({ cookie, headers: { origin: PUBLIC } });

  test('WO-1353: the guards before any route', async () => {
    await same(async (s) => {
      await s.send('other host', '/sign-out', { json: {}, headers: { host: 'evil.test' } });
      await s.send('forwarded host', '/sign-out', { json: {}, headers: { host: 'evil.test', 'x-forwarded-host': 'app.example.test' } });
      await s.send('not listed', '/sign-up/email', { json: {} });
      await s.send('wrong method', '/sign-in/email', { method: 'GET' });
      await s.send('put', '/sign-out', { method: 'PUT', json: {} });
      await s.send('post list', '/list-sessions', { json: {} });
      await s.send('trailing slash', '/get-session/', { method: 'GET' });
      await s.send('not json', '/sign-out', { raw: '{', headers: { 'content-type': 'application/json' } });
      await s.send('empty json', '/sign-out', { headers: { 'content-type': 'application/json' } });
      await s.send('form', '/sign-out', { raw: 'a=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
      await s.send('no content type', '/sign-out', { raw: '{}' });
      await s.send('nothing at all', '/sign-out');
      await s.send('text', '/sign-out', { raw: 'a', headers: { 'content-type': 'text/plain' } });
      await s.send('text sign-in', '/sign-in/email', { raw: 'a', headers: { 'content-type': 'text/plain' } });
      await s.send('charset', '/sign-out', { raw: '{}', headers: { 'content-type': 'application/json; charset=utf-8' } });
      await s.send('post get-session', '/get-session', { json: {} });
    });
  });

  test('WO-1353: sign-in, its validation and its refusals', async () => {
    await same(async (s) => {
      const { id, email } = await s.user();
      const bad = [{}, null, [], 'a', { email: 1, password: true, rememberMe: 'x', callbackURL: 3 }, { email: 'x', password: 'y' }, { email, password: 'x'.repeat(129) }];
      for (const [at, json] of bad.entries()) await s.send(`body ${at}`, '/sign-in/email', { json });
      await s.send('wrong password', '/sign-in/email', { json: { email, password: 'nope-nope-nope' } });
      await s.send('nobody', '/sign-in/email', { json: { email: unknownEmail(), password: PASSWORD } });
      const cookie = await signIn(s, email.toUpperCase(), {}, 'remembered');
      await signIn(s, email, { rememberMe: false, callbackURL: '/after' }, 'for this browser');
      await signIn(s, email, { callbackURL: '' }, 'empty callback');
      const rows = await sql(`SELECT "ipAddress", "userAgent", "expiresAt" - now() > interval '2 days' AS long FROM "session" WHERE "userId" = $1 ORDER BY "createdAt"`, [id]);
      expect(rows.map((row) => [row.userAgent, row.long])).toEqual([['parity', true], ['parity', false], ['parity', true]]);
      // A browser that had the mark loses it.
      await s.send('remember after not', '/sign-in/email', { json: { email, password: PASSWORD }, headers: { origin: PUBLIC }, cookie: `${cookie}; __Secure-better-auth.dont_remember=true.AtLt6V5oLchgTeClHUMRJEDLLr1LCa%2BT%2BMQ9B1kq%2FVg%3D` });
    });
  });

  test('WO-1353: who may post, and where it may redirect', async () => {
    await same(async (s) => {
      const { email } = await s.user();
      const json = { email: unknownEmail(), password: PASSWORD };
      const from = async (label: string, headers: Record<string, string>, cookie?: string, path = '/sign-in/email', body: unknown = json) => s.send(label, path, { json: body, headers, ...(cookie ? { cookie } : {}) });
      await from('evil origin', { origin: 'https://evil.test' });
      await from('cross navigation', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' });
      await from('metadata without origin', { 'sec-fetch-site': 'same-origin' });
      await from('cookie without origin', {}, 'a=1', '/sign-out', {});
      await from('null origin', { origin: 'null' }, 'a=1', '/sign-out', {});
      await from('null origin of ours', { origin: 'null', 'sec-fetch-site': 'same-origin' }, 'a=1', '/sign-out', {});
      await from('referer', { referer: `${PUBLIC}/x` }, 'a=1', '/sign-out', {});
      await from('second origin', { origin: OTHER }, 'a=1', '/sign-out', {});
      await from('evil origin with cookie', { origin: 'https://evil.test' }, 'a=1', '/sign-out', {});
      await from('no cookie, evil sign-out', { origin: 'https://evil.test' }, undefined, '/sign-out', {});
      for (const callbackURL of ['https://evil.test', '//evil.test', '/\\evil.test', 5, `${OTHER}/x`]) {
        await from(`callback ${callbackURL}`, {}, undefined, '/sign-in/email', { email, password: PASSWORD, callbackURL });
      }
      await from('redirect to evil', {}, undefined, '/request-password-reset', { email, redirectTo: 'https://evil.test' });
    });
  });

  test('WO-1353: get-session and its renewal, sign-out', async () => {
    await same(async (s) => {
      const { id, email } = await s.user();
      const get = (label: string, cookie?: string, query = '') => s.send(label, `/get-session${query}`, { method: 'GET', ...(cookie ? { cookie } : {}) });
      const age = (seconds: number) => sql(`UPDATE "session" SET "expiresAt" = now() + make_interval(secs => $2) WHERE "userId" = $1`, [id, seconds]);
      await get('nobody');
      await get('forged', '__Secure-better-auth.session_token=zzz');
      const cookie = await signIn(s, email);
      await get('fresh', cookie);
      await age(5 * 86_400);
      await get('not to be refreshed', cookie, '?disableRefresh=true');
      await get('renewed', cookie);
      expect((await sql(`SELECT "expiresAt" - now() > interval '6 days' AS long FROM "session" WHERE "userId" = $1`, [id]))[0]!.long).toBe(true);
      await age(-1);
      await get('expired', cookie);
      expect(await sessions(id)).toBe(0);
      const short = await signIn(s, email, { rememberMe: false });
      await age(3600);
      await get('not remembered', short);
      await s.send('sign-out', '/sign-out', { json: {}, ...signedHeaders(short) });
      expect(await sessions(id)).toBe(0);
      await get('gone', short);
    });
  });

  test('WO-1353: listing and revoking sessions', async () => {
    await same(async (s) => {
      const { id, email } = await s.user();
      const other = await s.user();
      const list = (label: string, cookie?: string) => s.send(label, '/list-sessions', { method: 'GET', ...(cookie ? { cookie } : {}) });
      const theirs = await signIn(s, other.email);
      const mine = await signIn(s, email);
      const second = await signIn(s, email);
      const token = (cookie: string) => /session_token=([A-Za-z0-9]{32})/.exec(cookie)![1]!;
      await list('anonymous');
      const listed = await list('mine', mine);
      expect(listed.body).toHaveLength(2);
      await s.send('revoke nothing', '/revoke-session', { json: {}, ...signedHeaders(mine) });
      await s.send('revoke anonymous', '/revoke-session', { json: { token: 'x' } });
      await s.send('revoke unknown', '/revoke-session', { json: { token: 'x' }, ...signedHeaders(mine) });
      await s.send('revoke theirs', '/revoke-session', { json: { token: token(theirs) }, ...signedHeaders(mine) });
      expect(await sessions(other.id)).toBe(1);
      await s.send('revoke second', '/revoke-session', { json: { token: token(second) }, ...signedHeaders(mine) });
      expect(await sessions(id)).toBe(1);
      await s.send('revoked one', '/revoke-session', { json: { token: 'x' }, ...signedHeaders(second) });
      await sql(`UPDATE "session" SET "createdAt" = now() - interval '25 hours' WHERE "userId" = $1`, [id]);
      await list('not fresh', mine);
      await s.send('revoke all', '/revoke-sessions', { json: {}, ...signedHeaders(mine) });
      expect(await sessions(id)).toBe(0);
      await s.send('revoke all again', '/revoke-sessions', { json: {}, ...signedHeaders(mine) });
    });
  });

  test('WO-1353: changing the password', async () => {
    await same(async (s) => {
      const { id, email } = await s.user();
      const stale = await signIn(s, email);
      const mine = await signIn(s, email);
      const change = (label: string, json: unknown, cookie = mine) => s.send(label, '/change-password', { json, ...signedHeaders(cookie) });
      await s.send('anonymous', '/change-password', { json: { newPassword: NEW_PASSWORD, currentPassword: PASSWORD } });
      await change('empty', {});
      await change('wrong', { newPassword: NEW_PASSWORD, currentPassword: 'nope' });
      await change('short', { newPassword: 'short', currentPassword: PASSWORD });
      await change('long', { newPassword: 'x'.repeat(129), currentPassword: PASSWORD });
      const done = await change('changed', { newPassword: NEW_PASSWORD, currentPassword: PASSWORD, revokeOtherSessions: false });
      expect(await sessions(id)).toBe(1);
      await s.send('old session', '/get-session', { method: 'GET', cookie: stale });
      await s.send('new session', '/get-session', { method: 'GET', cookie: cookiesOf(done) });
      await s.send('new password', '/sign-in/email', { json: { email, password: NEW_PASSWORD } });
    });
  });

  // Node counts these attempts by the whole `Cookie` header; here they are counted by user.
  test('WO-1353: password changes are limited by user, whatever the cookie says', async () => {
    const [, rust] = sides();
    const { email } = await rust.user();
    const cookie = await signIn(rust, email);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const json = { newPassword: NEW_PASSWORD, currentPassword: 'nope' };
      statuses.push((await rust.send('try', '/change-password', { json, cookie: `${cookie}; n=${attempt}`, headers: { origin: PUBLIC } })).status);
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
  });

  test('WO-1353: resetting a forgotten password, and the mail', async () => {
    const links: Record<string, { to: string; subject: string; text: string }> = {};
    await same(async (s) => {
      const { id, email } = await s.user();
      const before = s.name === 'node' ? parity.mailer.messages.length : sink.mails.length;
      const request = (label: string, json: unknown) => s.send(label, '/request-password-reset', { json });
      await request('bad email', { email: 'no' });
      await request('nobody', { email: unknownEmail() });
      await signIn(s, email);
      await request('asked', { email: email.toUpperCase(), redirectTo: `${PUBLIC}/reset-password?a=1 2` });
      const mail = await vi.waitFor(() => {
        const found = (s.name === 'node' ? parity.mailer.messages : sink.mails)[before];
        expect(found).toBeDefined();
        return found!;
      });
      links[s.name] = { to: mail.to.replace(email, '<email>'), subject: mail.subject, text: mail.text.replace(/reset-password\/[A-Za-z0-9]{24}\?/, 'reset-password/<token>?') };
      const token = /reset-password\/([A-Za-z0-9]{24})\?/.exec(mail.text)![1]!;
      const follow = async (label: string, path: string) => {
        const answer = await s.send(label, path, { method: 'GET' });
        // The token is this side's own.
        s.transcript.pop();
        s.transcript.push({ label, status: answer.status, location: answer.headers.location?.replace(token, '<token>'), type: answer.headers['content-type'], body: answer.body });
      };
      await follow('link', `/reset-password/${token}?callbackURL=${encodeURIComponent(`${PUBLIC}/reset-password?a=1`)}`);
      await follow('relative', `/reset-password/${token}?callbackURL=%2Fr%23x`);
      await follow('dead link', `/reset-password/zzz?callbackURL=%2Fr`);
      await follow('evil link', `/reset-password/${token}?callbackURL=https%3A%2F%2Fevil.test`);
      await follow('no callback', `/reset-password/${token}`);
      await follow('empty callback', `/reset-password/${token}?callbackURL=`);
      const reset = (label: string, json: unknown, query = '') => s.send(label, `/reset-password${query}`, { json });
      await reset('no token', { newPassword: NEW_PASSWORD });
      await reset('nothing', {});
      await reset('short', { newPassword: 'short', token });
      await reset('wrong token', { newPassword: NEW_PASSWORD, token: 'zzz' });
      await reset('done', { newPassword: NEW_PASSWORD }, `?token=${token}`);
      expect(await sessions(id)).toBe(0);
      await reset('twice', { newPassword: NEW_PASSWORD, token });
      await s.send('new password', '/sign-in/email', { json: { email, password: NEW_PASSWORD } });
    });
    expect(links.rust).toEqual(links.node);
  });

  test('WO-1353: the attempt limits', async () => {
    await same(async (s) => {
      const email = unknownEmail();
      for (let attempt = 0; attempt < 6; attempt += 1) await s.send(`sign-in ${attempt}`, '/sign-in/email', { json: { email, password: 'x' } });
      for (let attempt = 0; attempt < 6; attempt += 1) await s.send(`reset ${attempt}`, '/request-password-reset', { json: { email } });
    });
  });

  test('WO-1353: a session made here works there, and the other way round', async () => {
    const [node, rust] = sides();
    const { email } = await node.user();
    for (const [maker, reader] of [[node, rust], [rust, node]] as const) {
      const cookie = await signIn(maker, email);
      const seen = await reader.send('seen', '/get-session', { method: 'GET', cookie });
      expect(seen.body.user.email).toBe(email);
    }
  });

  /** A signed-in user with two-factor on, or only asked for. */
  const enrolled = async (s: Side, confirm = true) => {
    const user = await s.user();
    let cookie = await signIn(s, user.email);
    const enable = await s.send('enable', '/two-factor/enable', { json: { password: PASSWORD }, ...signedHeaders(cookie) });
    const uri = enable.body.totpURI as string;
    const codes = enable.body.backupCodes as string[];
    const code = () => computeTotpCode(uri);
    /** A code none of the three periods around now gives. */
    const wrong = () => ['000000', '111111', '222222', '333333'].find((guess) => [-30, 0, 30].every((shift) => computeTotpCode(uri, () => new Date(Date.now() + shift * 1000)) !== guess))!;
    if (confirm) cookie = cookiesOf(await s.send('confirm', '/two-factor/verify-totp', { json: { code: code(), trustDevice: true }, ...signedHeaders(cookie) }));
    return { ...user, cookie, uri, codes, code, wrong };
  };
  /** The password step of a user with two-factor. */
  const challenge = async (s: Side, email: string, extra: Record<string, unknown> = {}) => signIn(s, email, extra, 'password step');
  const verify = (s: Side, label: string, cookie: string, code: string, path = '/two-factor/verify-totp') =>
    s.send(label, path, { json: { code }, cookie, headers: { origin: PUBLIC }, direct: path === '/two-factor/verify-backup-code' });

  test('WO-1354: enabling, confirming and reading the URI', async () => {
    await same(async (s) => {
      const user = await s.user();
      const cookie = await signIn(s, user.email);
      const post = (label: string, path: string, json: unknown, with_ = cookie) => s.send(label, `/two-factor/${path}`, { json, ...signedHeaders(with_) });
      await s.send('anonymous', '/two-factor/enable', { json: { password: PASSWORD } });
      await post('empty', 'enable', {});
      await post('wrong password', 'enable', { password: 'nope' });
      await post('otp', 'enable', { password: PASSWORD, method: 'otp' });
      await post('bad method', 'enable', { password: PASSWORD, method: 'x' });
      // Five attempts per user in each quarter of an hour, shared with get-totp-uri and disable.
      const second = await s.user();
      const other = await signIn(s, second.email);
      await post('no uri yet', 'get-totp-uri', { password: PASSWORD }, other);
      await s.send('no code anonymous', '/two-factor/verify-totp', { json: { code: '000000' } });
      await s.send('no code', '/two-factor/verify-totp', { json: {} });
      await post('nothing to verify', 'verify-totp', { code: '000000' }, other);
      const first = await post('enable', 'enable', { password: PASSWORD, issuer: 'An Issuer' }, other);
      const again = await post('enable again', 'enable', { password: PASSWORD }, other);
      expect(again.body.totpURI).not.toBe(first.body.totpURI);
      await post('uri', 'get-totp-uri', { password: PASSWORD }, other);
      await post('uri wrong password', 'get-totp-uri', { password: 'nope' }, other);
      await post('limited', 'disable', { password: PASSWORD }, other);
    });
  });

  test('WO-1354: a confirmed enrollment, its second sign-in step and turning it off', async () => {
    await same(async (s) => {
      const user = await enrolled(s);
      await s.send('confirmed session', '/get-session', { method: 'GET', cookie: user.cookie });
      expect(await sessions(user.id)).toBe(1);
      await s.send('enable twice', '/two-factor/enable', { json: { password: PASSWORD }, ...signedHeaders(user.cookie) });
      const pending = await challenge(s, user.email);
      expect(await sessions(user.id)).toBe(1);
      await verify(s, 'no cookie', 'a=1', user.code());
      await verify(s, 'wrong code', pending, user.wrong());
      await verify(s, 'right code', pending, user.code());
      await verify(s, 'spent challenge', pending, user.code());
      const short = await challenge(s, user.email, { rememberMe: false, callbackURL: '/after' });
      await verify(s, 'for this browser', short, user.code());
      await s.send('disable', '/two-factor/disable', { json: { password: PASSWORD }, ...signedHeaders(user.cookie) });
      expect(await sql(`SELECT 1 FROM "twoFactor" WHERE "userId" = $1`, [user.id])).toHaveLength(0);
      await signIn(s, user.email, {}, 'without second step');
    });
  });

  test('WO-1354: five tries per sign-in and ten in a row per account, for codes of either kind', async () => {
    for (const path of ['/two-factor/verify-totp', '/two-factor/verify-backup-code']) {
      await same(async (s) => {
        const user = await enrolled(s);
        const bad = () => (path.endsWith('totp') ? user.wrong() : 'aaaaa-bbbbb');
        const good = (at: number) => (path.endsWith('totp') ? user.code() : user.codes[at]!);
        const first = await challenge(s, user.email);
        for (let attempt = 0; attempt < 6; attempt += 1) await verify(s, `first ${attempt}`, first, bad(), path);
        await verify(s, 'gone', first, good(0), path);
        const second = await challenge(s, user.email);
        for (let attempt = 0; attempt < 5; attempt += 1) await verify(s, `second ${attempt}`, second, bad(), path);
        // Ten wrong ones: locked, even with the right code.
        const third = await challenge(s, user.email);
        await verify(s, 'locked', third, good(0), path);
        await sql(`UPDATE "twoFactor" SET "lockedUntil" = now() - interval '1 second' WHERE "userId" = $1`, [user.id]);
        await verify(s, 'lock over', third, good(0), path);
      });
    }
  });

  test('WO-1354: a backup code is spent once', async () => {
    await same(async (s) => {
      const user = await enrolled(s);
      const path = '/two-factor/verify-backup-code';
      const redeem = async (label: string, code: string) => verify(s, label, await challenge(s, user.email), code, path);
      await redeem('first use', user.codes[0]!);
      await redeem('second use', user.codes[0]!);
      await redeem('another', user.codes[1]!);
      await verify(s, 'signed in', user.cookie, user.codes[2]!, path);
      await verify(s, 'no cookie', 'a=1', user.codes[3]!, path);
      const none = await s.user();
      await verify(s, 'not enabled', await signIn(s, none.email), user.codes[3]!, path);
    });
  });

  test('WO-1354: one code cannot be redeemed by two requests at once', async () => {
    const [, rust] = sides();
    const user = await enrolled(rust);
    const [one, two] = [await challenge(rust, user.email), await challenge(rust, user.email)];
    const path = '/two-factor/verify-backup-code';
    const answers = await Promise.all([one, two].map((cookie) => verify(rust, 'at once', cookie, user.codes[0]!, path)));
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
    expect(await sessions(user.id)).toBe(2);
  });

  test('WO-1354: what one side enrolls, the other verifies', async () => {
    const [node, rust] = sides();
    for (const [maker, reader] of [[node, rust], [rust, node]] as const) {
      const user = await enrolled(maker);
      const pending = await challenge(maker, user.email);
      expect((await verify(reader, 'code of the other', pending, user.code())).status).toBe(200);
      const again = await challenge(reader, user.email);
      expect((await verify(maker, 'backup code of the other', again, user.codes[0]!, '/two-factor/verify-backup-code')).status).toBe(200);
    }
  });
});
