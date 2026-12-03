import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from './db'

/**
 * 자동 백업: 앱 서버가 한 시간마다 불러, 서울 날짜로 하루에 하나(`backups/reelmotion-YYYYMMDD.db`)를 만들고
 * keepDays 일이 지난 것(오늘을 포함해 keepDays 날보다 오래된 것)은 지운다. 0 이면 끔(BACKUP_DAYS — config.ts).
 * 개인정보처리방침의 「백업은 30일이 지나면 지운다」 안에 들도록 기본은 7일. 지우는 것은 이 이름 꼴의 파일뿐이다.
 * 같은 PC 안의 백업이라 디스크가 망가지면 함께 잃는다 — 가끔 하나를 꺼내 다른 곳에 둔다(docs/operations.md 「백업」).
 */
const NAME = /^reelmotion-(\d{8})\.db$/
const DAY = 86_400_000
const SEOUL = 9 * 60 * 60 * 1000

function seoulDay(now: number): string {
  const date = new Date(now + SEOUL)
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`
}

export function autoBackup(db: Db, dir: string, now: number, keepDays: number): { created: string | null; removed: string[] } {
  if (keepDays <= 0) return { created: null, removed: [] }
  mkdirSync(dir, { recursive: true })
  const today = `reelmotion-${seoulDay(now)}.db`
  let created: string | null = null
  if (!existsSync(join(dir, today))) {
    // 다른 이름으로 다 쓴 뒤 바꾼다 — 쓰다 멈춘 파일이 오늘 백업으로 남지 않게.
    const partial = join(dir, `${today}.partial`)
    rmSync(partial, { force: true })
    db.prepare('VACUUM INTO ?').run(partial)
    renameSync(partial, join(dir, today))
    created = today
  }
  const oldest = seoulDay(now - (keepDays - 1) * DAY)
  const removed = readdirSync(dir)
    .filter((name) => {
      const day = NAME.exec(name)?.[1]
      return day !== undefined && day < oldest
    })
    .sort()
  for (const name of removed) rmSync(join(dir, name))
  return { created, removed }
}

/**
 * 되돌리기(admin restore)가 옆에 옮겨 둔 옛 저장소(`reelmotion.db.before-restore-<때>` 와 그 -wal·-shm)를 keepDays 일 뒤 지운다.
 * 그 파일에는 그 뒤 탈퇴한 사람의 정보도 들어 있을 수 있어, 백업과 같은 기한(방침의 30일)을 넘겨 두지 않는다.
 * 때는 파일 이름에서 읽는다(UTC) — 고친 시각(mtime)은 되돌리기 전의 마지막 쓰기라 더 이르다. 지운 파일 이름을 돌려준다.
 */
const ASIDE = /^reelmotion\.db\.before-restore-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:-wal|-shm)?$/
/** 옆에 옮겨 둔 옛 저장소를 두는 날 수. 방침의 「백업은 30일」과 같게 — 바꾸면 방침(privacy.ts 의 백업 줄)도 */
export const ASIDE_DAYS = 30

export function pruneAside(dataDir: string, now: number, keepDays = ASIDE_DAYS): string[] {
  let names: string[]
  try {
    names = readdirSync(dataDir)
  } catch {
    return []
  }
  const removed = names
    .filter((name) => {
      const at = ASIDE.exec(name)
      if (!at) return false
      const [year, month, day, hour, minute, second] = at.slice(1).map(Number)
      return Date.UTC(year, month - 1, day, hour, minute, second) + keepDays * DAY < now
    })
    .sort()
  for (const name of removed) rmSync(join(dataDir, name), { force: true })
  return removed
}
