import { mkdirSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from './app'
import { createLlamaModel } from './assist'
import { restoreDatabase, runAdmin } from './admin'
import { autoBackup, pruneAside } from './backup'
import { readConfig } from './config'
import { openDraftStore } from './connect'
import { openDb, settle } from './db'
import { pruneContacts } from './inbox'
import { createGoogleClient } from './google'
import { sweep } from './sessions'
import { TOMBSTONE_FILE, openTombstones, openTombstonesOrRestart } from './tombstones'
import { createChecks, createSmtpMailer, createWatchdog, smtpTransport } from './watch'

// 앱 서버 시작: 설정 읽기 → 저장소 열기(판 올리기) → 듣기. 접속 기록은 남기지 않는다(개인정보처리방침).
// 관리 명령: node main.js admin <명령> (admin.ts)
const config = readConfig(process.env)
mkdirSync(config.dataDir, { recursive: true })
// 장애 알림 메일(watch.ts): 보내는 계정(SMTP)과 받는 곳(기본 vmelabs@outlook.com)이 다 있을 때만. 없으면 앱 기록에만.
const mailer = config.smtp && config.alertEmail ? createSmtpMailer(smtpTransport(config.smtp), config.smtp.from, config.alertEmail) : null
if (process.argv[2] === 'admin' && process.argv[3] === 'test-alert') {
  if (!mailer) {
    console.log(`mail is not set up: alerts for ${config.alertEmail ?? '(nobody)'} only go to the app log. Set SMTP_HOST, SMTP_USER and SMTP_PASS in deploy/.env`)
    process.exit(1)
  }
  try {
    await mailer.send('[ReelMotion] 시험 메일', 'ReelMotion 장애 알림이 이 주소로 옵니다. 이 메일에는 답하지 않아도 됩니다.')
    console.log(`sent a test mail to ${config.alertEmail}`)
    process.exit(0)
  } catch (error) {
    console.log(`could not send: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
// 되돌리기(admin restore)는 저장소를 열기 전에, 앱 서버가 꺼져 있을 때만 — 켜진 서버는 옮겨 둔 옛 파일에 계속 쓰기 때문.
if (process.argv[2] === 'admin' && process.argv[3] === 'restore') {
  const running = await fetch(`http://127.0.0.1:${config.port}/api/health`, { signal: AbortSignal.timeout(2000) }).then(
    () => true,
    () => false,
  )
  console.log(running ? 'the app server is running: stop it first (docker compose stop app), then restore with docker compose run' : restoreDatabase(config.dataDir, process.argv[4], Date.now()))
  process.exit(running ? 1 : 0)
}
const db = openDb(join(config.dataDir, 'reelmotion.db'))
// 지운 것의 목록(tombstones.ts): 탈퇴한 계정·지운 작업의 번호를 적는 곁 파일.
const listFile = join(config.dataDir, TOMBSTONE_FILE)
if (process.argv[2] === 'admin') {
  const args = process.argv.slice(3)
  // 계정 지우기만 목록을 쓴다. 관리 명령은 켜져 있는 앱 서버 옆에서 도므로, 목록 파일이 이상해도 여기서 새로 시작하지 않는다
  // (돌고 있는 서버가 쥔 파일을 지우게 된다) — 새로 시작하는 것은 서버가 켜질 때만.
  let list = null
  if (args[0] === 'delete-user') {
    try {
      list = openTombstones(listFile)
    } catch {
      console.log(`cannot read the list of deleted accounts (${TOMBSTONE_FILE}): restart the app server, which repairs it (docker compose restart app), then run this again`)
      db.close()
      process.exit(1)
    }
  }
  console.log(runAdmin(db, args, Date.now(), list))
  list?.close()
  db.close()
  process.exit(0)
}
// 파일이 망가졌으면 새로 시작하고 그렇다고 적는다 — 새 목록은 지금부터만 알아서, 그 전의 백업으로 되돌리면 되돌리기 명령이
// 빈틈을 알린다(docs/operations.md 「백업」).
const { store: tombstones, restarted } = openTombstonesOrRestart(listFile, Date.now())
if (restarted) console.error(`the list of deleted accounts (${TOMBSTONE_FILE}) was damaged and has been started again: a backup made before now, if restored, brings back accounts deleted before now`)
// 켜질 때마다: 목록에 있는데 저장소에 살아 있는 것을 지운다. 되돌리기 명령을 쓰지 않고 손으로 파일을 바꿔 넣은 경우에도 걸린다.
{
  const again = tombstones.apply(db)
  if (again.accounts > 0 || again.projects > 0) {
    // 옛 파일을 넣은 것이므로 그 안의 로그인(그 뒤 로그아웃한 것도 살아 있다)도 모두 푼다.
    db.exec('delete from sessions; delete from oauth_states')
    settle(db)
    console.log(`deleted again after a restore: ${again.accounts} accounts, ${again.projects} projects · all logins ended`)
  }
}
// 한 시간마다: 지난 로그인 기록과 3년 지난 문의, 기한이 지난 「지운 것」 표시, 되돌리기가 옆에 둔 30일 지난 옛 저장소를 지우고,
// 기록 파일(-wal)을 비운다. 디스크가 차서 쓰지 못해도 서버는 계속 돈다(다음에 다시 해 본다).
const tidy = () => {
  try {
    sweep(db, Date.now())
    pruneContacts(db, Date.now())
    tombstones.sweep(Date.now())
    const removed = pruneAside(config.dataDir, Date.now())
    if (removed.length > 0) console.log(`removed the database kept from a restore: ${removed.join(', ')}`)
    settle(db)
  } catch (error) {
    console.error('tidy failed:', error instanceof Error ? error.message : error)
  }
}
tidy()
setInterval(tidy, 60 * 60 * 1000).unref()

// 자동 백업: 한 시간마다 확인해 서울 날짜로 하루 하나를 만들고 오래된 것은 지운다(backup.ts). 기록에는 파일 이름만 남긴다.
const backup = () => {
  try {
    const { created, removed } = autoBackup(db, join(config.dataDir, 'backups'), Date.now(), config.backupDays)
    if (created || removed.length > 0) console.log(`backup: ${created ?? 'kept'}${removed.length > 0 ? ` · removed ${removed.join(', ')}` : ''}`)
  } catch (error) {
    console.error('backup failed:', error instanceof Error ? error.message : error)
  }
}
backup()
setInterval(backup, 60 * 60 * 1000).unref()

const assist = config.assistUrl ? createLlamaModel(config.assistUrl) : null
// 장애 확인: 5분마다(WATCH_SECONDS). 세 번 잇달아(15분) 문제면 메일, 풀리면 다시 메일.
// 「요청 몰림」: 자리가 없어 돌려보낸 요청 수(app.ts 가 올리고, 확인할 때마다 읽고 0 으로 되돌린다)
let refused = 0
const takeRefused = () => {
  const count = refused
  refused = 0
  return count
}
const watch = createWatchdog({
  run: createChecks({ webUrl: config.webUrl, asrUrl: config.asrUrl, assist, dataDir: config.dataDir, backupDays: config.backupDays, diskMinBytes: config.diskMinBytes, now: Date.now, refused: takeRefused }),
  mailer,
  now: Date.now,
  log: (line) => console.log(line),
  siteOrigin: config.siteOrigin,
})
const check = () => void watch.tick().catch((error: unknown) => console.error('watch failed:', error instanceof Error ? error.message : error))
check()
setInterval(check, config.watchMs).unref()

const app = createApp({
  db,
  // 커넥터 초안(7일 뒤 지움)은 백업에 들어가지 않게 다른 파일에 둔다.
  drafts: openDraftStore(join(config.dataDir, 'drafts.db')),
  google: config.google ? createGoogleClient(config.google) : null,
  config,
  assist,
  watch,
  // 문의 알림(번호·종류만)도 장애 알림과 같은 곳으로
  mailer,
  // 디스크가 거의 차면 계정 저장을 받지 않는다(app.ts 의 MIN_FREE_BYTES)
  freeBytes: () => {
    try {
      const stats = statfsSync(config.dataDir)
      return stats.bavail * stats.bsize
    } catch {
      return null
    }
  },
  onBusy: () => {
    refused += 1
  },
  tombstones,
  admin: {
    emails: config.adminEmails,
    backupDir: config.backupDays > 0 ? join(config.dataDir, 'backups') : null,
    alerts: {
      email: config.alertEmail,
      mail: mailer !== null,
      test: mailer ? () => mailer.send('[ReelMotion] 시험 메일', '관리자 화면에서 보낸 시험 메일입니다. ReelMotion 장애 알림이 이 주소로 옵니다.') : null,
    },
  },
})
// 요청을 받는 데 쓰는 시간: 머리글 30초, 본문까지 2분(받는 본문은 1MB 까지 — 느린 휴대폰 선으로도 그 안에 온다).
// 본문을 일부러 조금씩 보내며 자리를 붙드는 연결은 여기서 끊긴다(Node 기본은 5분).
serve({ fetch: app.fetch, hostname: config.host, port: config.port, serverOptions: { headersTimeout: 30_000, requestTimeout: 120_000 } }, ({ port }) => {
  console.log(`reelmotion app on :${port} · google login ${config.google ? 'on' : 'off'} · assist ${config.assistUrl ? 'on' : 'off'} · plans ${config.enforcePlans ? 'enforced' : 'beta (free)'} · billing not connected · backups ${config.backupDays > 0 ? `${config.backupDays} days` : 'off'} · alerts → ${config.alertEmail ?? '(nobody)'} (${mailer ? 'mail' : 'log only'}) · admin ${config.adminEmails.join(', ') || '(nobody)'} · connector ${config.connector === false ? 'OFF' : 'on'}${config.devLogin ? ' · DEV LOGIN ON (시험용 — 운영에서 끌 것)' : ''}`)
})

const stop = () => {
  tombstones.close()
  db.close()
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
