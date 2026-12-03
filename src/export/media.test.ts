import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { precacheList } from '../pwa/routes'

const root = new URL('../../', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), 'utf8')

/** src 아래의 코드 파일(시험 파일 제외) — 저장소 뿌리에서 본 길 */
function sources(dir = 'src'): string[] {
  const found: string[] = []
  for (const entry of readdirSync(new URL(`${dir}/`, root), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) found.push(...sources(path))
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push(path)
  }
  return found
}

/**
 * 영상 처리 라이브러리(Mediabunny, 약 0.5MB)는 편집기를 여는 데 끼지 않고, 영상이 들어온 뒤 한 파일(media)로 따로 받는다.
 * 이 묶음이 깨지면 조용히 느려진다: 라이브러리가 편집기 스크립트에 들어가거나(2026-11-19 전), 따로 받는 곳이 둘이 되어
 * 라이브러리가 제 파일로 떨어져 나가고 첫 화면의 파일까지 쪼개진다(2026-12-03 빌드에서 확인).
 */
describe('영상 처리 라이브러리를 따로 받는 묶음(src/export/media.ts)', () => {
  const files = sources()

  it('라이브러리를 바로 쓰는 곳은 내보내기·소리 흘려 읽기·얼굴 찾기 워커뿐', () => {
    const users = files.filter((path) => /from 'mediabunny'|import\('mediabunny'\)/.test(read(path))).sort()
    expect(users).toEqual(['src/export/exportVideo.ts', 'src/faces/faces.worker.ts', 'src/speech/stream.ts'])
  })

  it('내보내기와 소리 흘려 읽기는 들머리(media.ts)로만 들여온다', () => {
    const direct = files.filter((path) => path !== 'src/export/media.ts' && /from '[./\w-]*\/(exportVideo|stream)'/.test(read(path)))
    expect(direct).toEqual([])
    const media = read('src/export/media.ts')
    expect(media).toContain("export * from './exportVideo'")
    expect(media).toContain("export { streamToMono16k } from '../speech/stream'")
  })

  it('들머리는 쓸 때 받는다(import()) — 편집기와 소리 꺼내기 두 곳에서 같은 파일을', () => {
    const lazy = files.filter((path) => /import\('[./\w-]*\/media'\)/.test(read(path))).sort()
    expect(lazy).toEqual(['src/editor/EditorPage.tsx', 'src/speech/audio.ts'])
    // 한 곳이라도 바로(import … from) 들여오면 라이브러리가 편집기 스크립트에 들어간다
    expect(files.filter((path) => /from '[./\w-]*\/media'/.test(read(path)))).toEqual([])
  })

  it('인터넷 없이도 내보내고 받아쓰게, 미리 받아 두는 목록에 이 묶음이 들어 있다', () => {
    expect(precacheList(['index-aaaaaaaa.js', 'EditorPage-bbbbbbbb.js', 'media-cccccccc.js', 'AdminPage-dddddddd.js'])).toContain('/assets/media-cccccccc.js')
  })
})
