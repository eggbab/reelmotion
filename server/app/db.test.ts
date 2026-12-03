import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { migrate } from './db'

const project = (id: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    id,
    name: '내 영상',
    createdAt: 1000,
    updatedAt: 2000,
    source: { kind: 'file', name: 'talk.mp4', size: 10, type: 'video/mp4', lastModified: 0 },
    hasMedia: false,
    script: '안녕하세요',
    recognized: null,
    graphics: [{ id: 'u101', kind: 'title', start: 0, end: 2, text: '안녕하세요' }],
    theme: 'neon',
    speechLanguage: 'ko',
    duration: 12,
    portrait: false,
    thumbnail: 'data:image/jpeg;base64,AAAA',
    owner: 'u',
    ...over,
  })

describe('저장소 판 올리기', () => {
  it('새 저장소는 마지막 판까지 한 번에 만든다', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db)
    const columns = (db.prepare('pragma table_info(projects)').all() as { name: string }[]).map((row) => row.name)
    expect(columns).toEqual(expect.arrayContaining(['user_id', 'id', 'updated_at', 'data', 'bytes', 'card', 'thumb']))
    // 다시 불러도 그대로다
    migrate(db)
  })

  it('요약 칸이 없던 판(4)에서 올리면, 이미 있던 작업에 요약·그림·크기를 채운다', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, 4)
    db.prepare("insert into users (id, email, created_at) values ('u', 'a@example.com', 1)").run()
    const insert = db.prepare("insert into projects (user_id, id, updated_at, data) values ('u', ?, ?, ?)")
    insert.run('a', 2000, project('a'))
    insert.run('b', 3000, project('b', { name: 'x'.repeat(5000), thumbnail: `data:image/jpeg;base64,${'A'.repeat(200_000)}` }))
    insert.run('c', 4000, 'not json')
    migrate(db)
    expect((db.prepare("select value from meta where key = 'schema'").get() as { value: string }).value).toBe('5')
    const rows = db.prepare('select id, bytes, card, thumb, data from projects order by id').all() as { id: string; bytes: number; card: string; thumb: string | null; data: string }[]
    expect(rows.map((row) => row.bytes)).toEqual(rows.map((row) => Buffer.byteLength(row.data)))
    expect(JSON.parse(rows[0].card)).toEqual({
      id: 'a',
      name: '내 영상',
      updatedAt: 2000,
      createdAt: 1000,
      duration: 12,
      portrait: false,
      source: { kind: 'file', name: 'talk.mp4', size: 10, type: 'video/mp4', lastModified: 0 },
      thumbnail: '/api/projects/a/thumb?v=2000',
    })
    expect(rows[0].thumb).toBe('data:image/jpeg;base64,AAAA')
    // 긴 이름은 목록에서 잘리고, 큰 그림은 쓰지 않는다(작업 내용은 그대로 둔다)
    expect(JSON.parse(rows[1].card).name).toHaveLength(300)
    expect(JSON.parse(rows[1].card).thumbnail).toBeNull()
    expect(rows[1].thumb).toBeNull()
    expect(rows[1].data).toContain('x'.repeat(5000))
    // 작업으로 읽을 수 없는 줄은 목록에 나오지 않는다(지우지는 않는다)
    expect(rows[2]).toMatchObject({ card: '', thumb: null, data: 'not json' })
  })
})
