import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SMTPServer } from 'smtp-server'
import { LOAD_REFUSALS, createChecks, createSmtpMailer, createWatchdog, smtpTransport } from './watch'
import type { CheckResult, Mailer } from './watch'

const MIN = 60_000
const T0 = Date.UTC(2026, 10, 15, 9) // 18:00 서울

function fakeMailer() {
  const sent: { subject: string; text: string }[] = []
  let failing = false
  const mailer: Mailer = {
    async send(subject, text) {
      if (failing) throw new Error('smtp down')
      sent.push({ subject, text })
    },
  }
  return { mailer, sent, fail: (value: boolean) => (failing = value) }
}

function setup(mailer: Mailer | null = fakeMailer().mailer) {
  let now = T0
  let results: CheckResult[] = []
  const logs: string[] = []
  const watchdog = createWatchdog({ run: async () => results, mailer, now: () => now, log: (line) => logs.push(line), siteOrigin: 'https://reelmotion.test' })
  const tick = async (next: CheckResult[], minutes = 5) => {
    results = next
    now += minutes * MIN
    await watchdog.tick()
  }
  return { watchdog, tick, logs }
}

const ok = (id: CheckResult['id']): CheckResult => ({ id, ok: true, detail: 'ok' })
const bad = (id: CheckResult['id'], detail = 'no answer'): CheckResult => ({ id, ok: false, detail })

describe('장애 알림', () => {
  it('세 번 잇달아(15분) 문제여야 알리고, 여러 문제는 메일 하나로', async () => {
    const mail = fakeMailer()
    const { tick } = setup(mail.mailer)
    await tick([ok('web'), bad('asr'), ok('disk')])
    await tick([ok('web'), bad('asr'), bad('disk', '1.2 GB free')])
    expect(mail.sent).toHaveLength(0)
    await tick([ok('web'), bad('asr'), bad('disk', '1.2 GB free')])
    expect(mail.sent).toHaveLength(1)
    expect(mail.sent[0].subject).toBe('[ReelMotion] 문제가 생겼어요: 받아쓰기 서버')
    expect(mail.sent[0].text).toContain('받아쓰기 서버: no answer (18:05부터)')
    expect(mail.sent[0].text).toContain('https://reelmotion.test/ko/admin')
    // 저장 공간은 두 번째라 아직
    await tick([ok('web'), bad('asr'), bad('disk', '1.2 GB free')])
    expect(mail.sent).toHaveLength(2)
    expect(mail.sent[1].subject).toBe('[ReelMotion] 문제가 생겼어요: 저장 공간')
  })

  it('한두 번 잠깐 문제였다가 돌아오면 알리지 않는다', async () => {
    const mail = fakeMailer()
    const { tick } = setup(mail.mailer)
    await tick([bad('assist')])
    await tick([bad('assist')])
    await tick([ok('assist')])
    await tick([bad('assist')])
    expect(mail.sent).toHaveLength(0)
  })

  it('계속 문제면 6시간마다 다시 알리고, 풀리면 「다시 정상」', async () => {
    const mail = fakeMailer()
    const { tick, watchdog } = setup(mail.mailer)
    for (let i = 0; i < 3; i++) await tick([bad('backup', 'last backup 2026-11-13')])
    expect(mail.sent.map((item) => item.subject)).toEqual(['[ReelMotion] 문제가 생겼어요: 자동 백업'])
    await tick([bad('backup')], 5 * 60)
    expect(mail.sent).toHaveLength(1)
    await tick([bad('backup')], 60)
    expect(mail.sent.map((item) => item.subject).at(-1)).toBe('[ReelMotion] 아직 문제가 있어요: 자동 백업')
    await tick([ok('backup')])
    expect(mail.sent.map((item) => item.subject).at(-1)).toBe('[ReelMotion] 다시 정상이에요: 자동 백업')
    expect(watchdog.status().checks).toEqual([expect.objectContaining({ id: 'backup', ok: true })])
  })

  it('메일을 못 보내면 다음 확인 때 다시 보낸다(서버는 멈추지 않음)', async () => {
    const mail = fakeMailer()
    const { tick, logs } = setup(mail.mailer)
    mail.fail(true)
    for (let i = 0; i < 3; i++) await tick([bad('web')])
    expect(mail.sent).toHaveLength(0)
    expect(logs.some((line) => line.includes('alert mail failed'))).toBe(true)
    mail.fail(false)
    await tick([bad('web')])
    expect(mail.sent.map((item) => item.subject)).toEqual(['[ReelMotion] 문제가 생겼어요: 웹사이트'])
  })

  it('메일 설정이 없으면 기록에만 남긴다(바뀔 때 한 번)', async () => {
    const { tick, logs } = setup(null)
    for (let i = 0; i < 5; i++) await tick([bad('asr')])
    await tick([ok('asr')])
    expect(logs.filter((line) => line.startsWith('ALERT'))).toEqual(['ALERT [ReelMotion] 문제가 생겼어요: 받아쓰기 서버', 'ALERT [ReelMotion] 다시 정상이에요: 받아쓰기 서버'])
  })

  it('상태: 처음 확인 전에는 비어 있고, 확인한 시각과 항목마다 언제부터인지', async () => {
    const { tick, watchdog } = setup()
    expect(watchdog.status()).toEqual({ checkedAt: null, checks: [] })
    await tick([ok('web'), bad('asr', 'loading')])
    expect(watchdog.status()).toEqual({
      checkedAt: T0 + 5 * MIN,
      checks: [
        { id: 'web', ok: true, detail: 'ok', since: T0 + 5 * MIN },
        { id: 'asr', ok: false, detail: 'loading', since: T0 + 5 * MIN },
      ],
    })
  })
})

describe('확인 항목', () => {
  const NOW = Date.UTC(2026, 10, 15, 1) // 2026-11-15 10:00 서울
  const fetchFrom = (answers: Record<string, number | Error>) =>
    (async (url: string | URL) => {
      const answer = answers[String(url)]
      if (answer instanceof Error || answer === undefined) throw answer ?? new Error('ECONNREFUSED')
      return new Response('{}', { status: answer })
    }) as typeof fetch

  it('웹·받아쓰기·AI 는 응답으로, 설정하지 않은 것은 빼고 본다', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'rm-check-'))
    const run = createChecks({
      webUrl: 'http://web',
      asrUrl: 'http://asr:8008',
      assist: { ready: async () => false } as never,
      dataDir,
      backupDays: 0,
      diskMinBytes: 0,
      now: () => NOW,
      fetchImpl: fetchFrom({ 'http://web/': 200, 'http://asr:8008/api/asr/health': 503 }),
    })
    expect(await run()).toEqual([
      { id: 'web', ok: true, detail: 'HTTP 200' },
      { id: 'asr', ok: false, detail: 'HTTP 503 (model loading?)' },
      { id: 'assist', ok: false, detail: 'not ready' },
      { id: 'disk', ok: true, detail: expect.stringMatching(/^\d+(\.\d)? GB free$/) },
    ])
    const none = createChecks({ webUrl: null, asrUrl: null, assist: null, dataDir, backupDays: 0, diskMinBytes: 0, now: () => NOW, fetchImpl: fetchFrom({}) })
    expect((await none()).map((item) => item.id)).toEqual(['disk'])
  })

  it('요청 몰림: 지난 확인 뒤로 자리가 없어 돌려보낸 요청이 많으면 문제', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'rm-watch-'))
    let refused = 0
    const run = createChecks({ webUrl: null, asrUrl: null, assist: null, dataDir, backupDays: 0, diskMinBytes: 0, now: () => NOW, fetchImpl: fetchFrom({}), refused: () => refused })
    const load = async () => (await run()).find((item) => item.id === 'load')
    expect(await load()).toEqual({ id: 'load', ok: true, detail: 'no refused requests' })
    // 한두 개는(브라우저가 탭을 여럿 연 정도) 문제로 보지 않는다
    refused = LOAD_REFUSALS - 1
    expect(await load()).toMatchObject({ ok: true })
    refused = LOAD_REFUSALS
    expect(await load()).toEqual({ id: 'load', ok: false, detail: `${LOAD_REFUSALS} requests refused (too many open at once)` })
    // 세는 곳을 주지 않으면 이 항목은 없다
    const none = createChecks({ webUrl: null, asrUrl: null, assist: null, dataDir, backupDays: 0, diskMinBytes: 0, now: () => NOW, fetchImpl: fetchFrom({}) })
    expect((await none()).some((item) => item.id === 'load')).toBe(false)
  })

  it('저장 공간이 기준보다 적으면 문제', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'rm-check-'))
    const run = createChecks({ webUrl: null, asrUrl: null, assist: null, dataDir, backupDays: 0, diskMinBytes: Number.MAX_SAFE_INTEGER, now: () => NOW, fetchImpl: fetchFrom({}) })
    expect((await run())[0]).toMatchObject({ id: 'disk', ok: false })
  })

  it('자동 백업은 오늘이나 어제(서울) 것이 있어야 정상', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'rm-check-'))
    const run = createChecks({ webUrl: null, asrUrl: null, assist: null, dataDir, backupDays: 7, diskMinBytes: 0, now: () => NOW, fetchImpl: fetchFrom({}) })
    expect((await run())[1]).toEqual({ id: 'backup', ok: false, detail: 'no backup yet' })
    mkdirSync(join(dataDir, 'backups'))
    writeFileSync(join(dataDir, 'backups', 'reelmotion-20261113.db'), 'x')
    expect((await run())[1]).toEqual({ id: 'backup', ok: false, detail: 'last backup 2026-11-13' })
    writeFileSync(join(dataDir, 'backups', 'reelmotion-20261114.db'), 'x')
    expect((await run())[1]).toEqual({ id: 'backup', ok: true, detail: 'last backup 2026-11-14' })
  })
})

describe('메일 보내기(SMTP)', () => {
  it('587 은 STARTTLS 를 꼭 쓰고(비밀번호를 그냥 보내지 않게), 465 는 처음부터 TLS', () => {
    expect(smtpTransport({ host: 'smtp.gmail.com', port: 587, user: 'me@gmail.com', pass: 'app', from: 'me@gmail.com' })).toEqual({
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: 'me@gmail.com', pass: 'app' },
    })
    expect(smtpTransport({ host: 'smtp.example.com', port: 465, user: null, pass: null, from: 'a@example.com' })).toEqual({ host: 'smtp.example.com', port: 465, secure: true, requireTLS: false })
  })

  it('받는 곳으로 제목과 본문을 보낸다', async () => {
    // 아주 작은 가짜 메일 서버: 받은 대화를 그대로 모은다.
    const lines: string[] = []
    const server = createServer((socket) => {
      let data = false
      socket.write('220 test ESMTP\r\n')
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        let at: number
        while ((at = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, at)
          buffer = buffer.slice(at + 2)
          lines.push(line)
          if (data) {
            if (line === '.') {
              data = false
              socket.write('250 queued\r\n')
            }
          } else if (/^(EHLO|HELO)/i.test(line)) socket.write('250 test\r\n')
          else if (/^DATA/i.test(line)) {
            data = true
            socket.write('354 go\r\n')
          } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n')
          else socket.write('250 ok\r\n')
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const mailer = createSmtpMailer({ host: '127.0.0.1', port, secure: false, ignoreTLS: true }, 'alerts@example.com', 'vmelabs@outlook.com')
    await mailer.send('[ReelMotion] 시험 메일', '알림이 잘 옵니다. ASCII-MARKER-7')
    server.close()
    const raw = lines.join('\n')
    expect(raw).toContain('MAIL FROM:<alerts@example.com>')
    expect(raw).toContain('RCPT TO:<vmelabs@outlook.com>')
    // 본문(base64)은 머리글 다음 빈 줄부터 끝 표시(.) 앞까지
    const afterHeaders = raw.slice(raw.indexOf('\n\n') + 2)
    const body = Buffer.from(afterHeaders.slice(0, afterHeaders.indexOf('\n.')).replace(/\s/g, ''), 'base64').toString('utf8')
    expect(body).toContain('알림이 잘 옵니다. ASCII-MARKER-7')
    // 제목은 한글이라 =?UTF-8?B?…?= 나 =?UTF-8?Q?…?= 로 바뀌어 있다(여러 줄일 수 있음).
    const header = /^Subject: (.*(?:\n[ \t].*)*)/m.exec(raw)?.[1] ?? ''
    const words = [...header.matchAll(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi)]
    const decode = ([, kind, text]: RegExpMatchArray) =>
      kind.toUpperCase() === 'B'
        ? Buffer.from(text, 'base64')
        : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1')
    const subject = words.length > 0 ? Buffer.concat(words.map(decode)).toString('utf8') : header
    expect(subject).toBe('[ReelMotion] 시험 메일')
  })
})

/**
 * 운영과 같은 조건의 메일 서버(암호화 연결 + 계정 로그인)로 보내 본다 — 위의 가짜 서버는 암호화 없이 대화만 받는다.
 * 지메일은 587(STARTTLS)·465(처음부터 TLS)에 앱 비밀번호 로그인이다. 시험 서버의 인증서는 스스로 서명한 것이라
 * 이 시험만 인증서 확인을 끈다(tls.rejectUnauthorized) — 끄지 않으면 거절하는 것도 함께 본다.
 */
describe('메일 보내기 — 암호화 연결과 로그인(운영과 같은 조건)', () => {
  const ACCOUNT = { user: 'alerts@example.com', pass: 'app-password-16ch' }

  async function mailServer(options: { secure?: boolean; hideSTARTTLS?: boolean; noSTARTTLS?: boolean } = {}) {
    const logins: { user: string; secure: boolean }[] = []
    const mails: { from: string; to: string[]; raw: string; secure: boolean }[] = []
    const server = new SMTPServer({
      secure: options.secure ?? false,
      // hideSTARTTLS: 암호화를 할 수 있지만 알리지 않는 서버 · noSTARTTLS: 암호화를 아예 못 하는 서버
      hideSTARTTLS: options.hideSTARTTLS ?? false,
      disabledCommands: options.noSTARTTLS ? ['STARTTLS'] : [],
      // 암호화하지 않은 연결의 로그인도 받는 서버로 둔다 — 그래도 우리 쪽이 비밀번호를 보내지 않는지 보려고
      allowInsecureAuth: true,
      authMethods: ['PLAIN', 'LOGIN'],
      logger: false,
      onAuth(auth, session, callback) {
        logins.push({ user: auth.username ?? '', secure: session.secure })
        if (auth.username === ACCOUNT.user && auth.password === ACCOUNT.pass) callback(null, { user: auth.username })
        else callback(new Error('Username and Password not accepted'))
      },
      onData(stream, session, callback) {
        const chunks: Buffer[] = []
        stream.on('data', (chunk: Buffer) => chunks.push(chunk))
        stream.on('end', () => {
          const from = session.envelope.mailFrom ? session.envelope.mailFrom.address : ''
          mails.push({ from, to: session.envelope.rcptTo.map((rcpt) => rcpt.address), raw: Buffer.concat(chunks).toString('utf8'), secure: session.secure })
          callback()
        })
      },
    })
    server.on('error', () => undefined)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.server.address() as AddressInfo
    return { port, logins, mails, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
  }

  /** 운영 설정(config.ts → smtpTransport)에 시험 서버의 인증서만 받아들이게 한 것 */
  const transport = (port: number, pass = ACCOUNT.pass, trustTestCert = true) => ({
    ...smtpTransport({ host: '127.0.0.1', port, user: ACCOUNT.user, pass, from: ACCOUNT.user }),
    ...(trustTestCert ? { tls: { rejectUnauthorized: false } } : {}),
  })

  it('587 꼴: 암호화로 올린 뒤에 로그인하고 보낸다', async () => {
    const server = await mailServer()
    await createSmtpMailer(transport(server.port), ACCOUNT.user, 'vmelabs@outlook.com').send('[ReelMotion] 시험 메일', '암호화 연결로 보냅니다. MARK-TLS-1')
    await server.close()
    expect(server.logins).toEqual([{ user: ACCOUNT.user, secure: true }])
    expect(server.mails).toHaveLength(1)
    expect(server.mails[0]).toMatchObject({ from: ACCOUNT.user, to: ['vmelabs@outlook.com'], secure: true })
    expect(server.mails[0].raw).toContain('To: vmelabs@outlook.com')
    // 본문은 base64 로 간다(한글이 깨지지 않게)
    expect(Buffer.from(server.mails[0].raw.split(/\r?\n\r?\n/)[1].replace(/\s/g, ''), 'base64').toString('utf8')).toContain('MARK-TLS-1')
  })

  it('비밀번호가 틀리면 보내지 않고, 까닭을 알려 준다(비밀번호는 넣지 않고)', async () => {
    const server = await mailServer()
    const failure = await createSmtpMailer(transport(server.port, 'wrong-password'), ACCOUNT.user, 'vmelabs@outlook.com')
      .send('제목', '본문')
      .then(
        () => null,
        (error: Error) => error,
      )
    await server.close()
    expect(failure).toBeInstanceOf(Error)
    expect(failure!.message).toMatch(/Invalid login|not accepted/)
    expect(failure!.message).not.toContain('wrong-password')
    expect(server.mails).toHaveLength(0)
  })

  it('서버가 암호화를 알리지 않아도 암호화를 청해 올린 뒤에 로그인한다', async () => {
    const server = await mailServer({ hideSTARTTLS: true })
    await createSmtpMailer(transport(server.port), ACCOUNT.user, 'vmelabs@outlook.com').send('제목', '본문')
    await server.close()
    expect(server.logins).toEqual([{ user: ACCOUNT.user, secure: true }])
    expect(server.mails).toHaveLength(1)
  })

  it('서버가 암호화를 못 하면 그만둔다 — 비밀번호를 그냥 보내지 않는다', async () => {
    const server = await mailServer({ noSTARTTLS: true })
    const failed = await createSmtpMailer(transport(server.port), ACCOUNT.user, 'vmelabs@outlook.com')
      .send('제목', '본문')
      .then(
        () => false,
        () => true,
      )
    await server.close()
    expect(failed).toBe(true)
    expect(server.logins).toEqual([])
    expect(server.mails).toHaveLength(0)
  })

  it('인증서를 믿을 수 없으면(스스로 서명한 것) 보내지 않는다 — 운영에서는 확인을 끄지 않는다', async () => {
    const server = await mailServer()
    const failure = await createSmtpMailer(transport(server.port, ACCOUNT.pass, false), ACCOUNT.user, 'vmelabs@outlook.com')
      .send('제목', '본문')
      .then(
        () => null,
        (error: Error) => error,
      )
    await server.close()
    expect(failure).toBeInstanceOf(Error)
    expect(server.logins).toEqual([])
    expect(server.mails).toHaveLength(0)
  })

  it('465 꼴: 처음부터 암호화된 연결', async () => {
    const server = await mailServer({ secure: true })
    // smtpTransport 는 465 일 때만 처음부터 TLS 로 잇는다 — 시험 서버는 아무 포트나 쓰므로 그 설정을 그대로 만든다
    const options = { ...smtpTransport({ host: '127.0.0.1', port: 465, user: ACCOUNT.user, pass: ACCOUNT.pass, from: ACCOUNT.user }), port: server.port, tls: { rejectUnauthorized: false } }
    expect(options.secure).toBe(true)
    await createSmtpMailer(options, ACCOUNT.user, 'vmelabs@outlook.com').send('[ReelMotion] 시험 메일', 'MARK-TLS-2')
    await server.close()
    expect(server.logins).toEqual([{ user: ACCOUNT.user, secure: true }])
    expect(server.mails).toHaveLength(1)
  })
})
