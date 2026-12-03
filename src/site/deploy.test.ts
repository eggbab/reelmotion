import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const root = new URL('../../', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), 'utf8')
const lines = (path: string) =>
  read(path)
    .split('\n')
    .map((line) => line.trim())

/** 운영 설정(deploy/)이 지켜야 하는 것 — 2026-12-03 보안 점검에서 정했다(docs/operations.md 「띄우기」). */
describe('비밀값이 든 설정 파일(deploy/.env)', () => {
  it('저장소에 올라가지 않는다(.gitignore) — 견본만 올라간다', () => {
    const ignore = lines('.gitignore')
    expect(ignore).toContain('.env')
    expect(ignore).toContain('.env.*')
    expect(ignore).toContain('!.env.example')
    // 내려받은 백업(가입자·작업이 들어 있다)
    expect(ignore).toContain('*.db')
  })

  it('이미지를 만드는 재료에 들어가지 않는다(.dockerignore) — 시험용 설정(e2e)과 저장소 파일도', () => {
    const ignore = lines('.dockerignore')
    for (const entry of ['.env', '**/.env', '**/.env.*', 'e2e', '**/*.db', 'data']) expect(ignore, entry).toContain(entry)
  })

  it('견본(deploy/.env.example)에 compose 가 읽는 변수가 모두 있고, 비밀값은 비어 있다', () => {
    const example = Object.fromEntries(
      lines('deploy/.env.example')
        .filter((line) => /^[A-Z_]+=/.test(line))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    )
    const used = new Set([...`${read('deploy/compose.yml')}\n${read('deploy/compose.gpu.yml')}`.matchAll(/\$\{([A-Z_]+)/g)].map((match) => match[1]))
    expect(used.size).toBeGreaterThan(10)
    for (const name of used) expect(Object.keys(example), `견본에 ${name} 줄이 없다`).toContain(name)
    for (const secret of ['GOOGLE_CLIENT_SECRET', 'SMTP_PASS', 'SMTP_USER', 'GOOGLE_CLIENT_ID']) expect(example[secret], secret).toBe('')
    // 시험용 가짜 로그인은 견본에 켜는 줄이 없다
    expect(Object.keys(example)).not.toContain('AUTH_DEV')
  })

  it('운영 설정(compose.yml)은 시험용 가짜 로그인을 켜지 않는다', () => {
    expect(read('deploy/compose.yml')).not.toMatch(/AUTH_DEV/)
    expect(read('deploy/compose.gpu.yml')).not.toMatch(/AUTH_DEV/)
  })
})

/** compose 파일에서 서비스마다 그 서비스의 줄들을 뽑는다(들여쓰기 두 칸의 이름 줄로 나눈다 — YAML 을 다 읽지는 않는다). */
function services(path: string): Record<string, string> {
  const text = read(path)
  const body = text.slice(text.indexOf('\nservices:\n') + '\nservices:\n'.length).split(/\n(?=\S)/)[0]
  const found: Record<string, string> = {}
  for (const block of body.split(/\n(?= {2}[a-z][a-z0-9-]*:\s*(?:#.*)?$)/m)) {
    const name = block.match(/^ {2}([a-z][a-z0-9-]*):/m)
    if (name) found[name[1]] = block
  }
  return found
}

describe('컨테이너(deploy/compose.yml)', () => {
  const base = services('deploy/compose.yml')
  const gpu = services('deploy/compose.gpu.yml')

  it('서비스 넷을 읽었다', () => {
    expect(Object.keys(base).sort()).toEqual(['app', 'asr', 'assist', 'web'])
    expect(Object.keys(gpu).sort()).toEqual(['asr', 'assist'])
  })

  it('모두 리눅스 특권을 내려놓고(cap_drop ALL) 실행 중에 새 권한을 얻지 못한다(no-new-privileges)', () => {
    for (const [name, block] of Object.entries(base)) {
      expect(block, `${name}: cap_drop`).toMatch(/^ {4}cap_drop: \[ALL\]$/m)
      expect(block, `${name}: no-new-privileges`).toMatch(/^ {4}security_opt: \["no-new-privileges:true"\]$/m)
      expect(block, `${name}: privileged`).not.toMatch(/privileged:\s*true/)
    }
    // 80 포트를 여는 웹 서버만 그 권한 하나를 돌려받는다. 나머지는 아무것도 더하지 않는다.
    expect(base.web).toMatch(/^ {4}cap_add: \[NET_BIND_SERVICE\]$/m)
    for (const name of ['app', 'asr', 'assist']) expect(base[name], name).not.toMatch(/cap_add/)
    for (const block of Object.values(gpu)) expect(block).not.toMatch(/cap_add|cap_drop: \[\]|security_opt/)
  })

  it('바깥에서 받아 오는 이미지는 내용 지문(@sha256)으로 고정한다 — 이름표만 적으면 다음에 받을 때 다른 프로그램이 올 수 있다', () => {
    const images = [...Object.values(base), ...Object.values(gpu)].flatMap((block) => [...block.matchAll(/^ {4}image: (\S+)$/gm)].map((match) => match[1]))
    const pulled = images.filter((image) => image.includes('/'))
    expect(pulled.length).toBe(2)
    for (const image of pulled) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/)
    // 우리가 만드는 이미지는 build 가 있다
    for (const name of ['web', 'app', 'asr']) expect(base[name], name).toMatch(/^ {4}build:/m)
  })

  it('말로 고치기 AI 의 모델 파일은 판(커밋)을 고정한 주소로 받는다 — 두 설정이 같은 파일을 가리킨다', () => {
    const url = (block: string) => block.match(/"--model-url", "([^"]+)"/)?.[1]
    expect(url(base.assist)).toMatch(/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w.-]+\.gguf$/)
    expect(url(gpu.assist)).toBe(url(base.assist))
    for (const block of [base.assist, gpu.assist]) expect(block).not.toMatch(/--hf-repo|--hf-file|resolve\/main/)
  })

  it('메모리 한도가 서비스마다 있다(하나가 넘쳐도 다른 서비스를 밀어내지 않게)', () => {
    for (const name of ['app', 'asr', 'assist']) expect(base[name], name).toMatch(/^ {4}mem_limit: \d+[mg]$/m)
  })
})

describe('받아쓰기 서버(server/asr)가 스스로 지키는 것', () => {
  const base = services('deploy/compose.yml')

  it('우리 사이트 주소(SITE_ORIGIN)를 받는다 — 다른 사이트가 연 요청을 가르는 데 쓴다. 한 방문자의 몫도 적혀 있다', () => {
    expect(base.asr).toMatch(/^ {6}SITE_ORIGIN: \$\{SITE_ORIGIN:-\}$/m)
    expect(base.asr).toMatch(/^ {6}ASR_PER_VISITOR: "\d+"$/m)
    // 앞의 웹 서버가 방문자 주소를 넘긴다(그 값으로 한 방문자의 몫을 센다)
    expect(read('deploy/Caddyfile')).toMatch(/handle \/api\/asr\/\* \{[\s\S]*?reverse_proxy [^\n]*\{\s*import visitor/)
  })

  it('모델은 판(커밋)을 못박아 받는다 — 이름만으로 받으면 올린 쪽이 바꾼 파일이 온다', () => {
    const engine = read('server/asr/reelmotion_asr/engine.py')
    const app = read('server/asr/reelmotion_asr/app.py')
    const defaults = [...app.matchAll(/os\.environ\.get\("ASR_(?:MODEL|ALIGNER)", "([^"]+)"\)/g)].map((match) => match[1])
    expect(defaults.sort()).toEqual(['Qwen/Qwen3-ASR-0.6B', 'Qwen/Qwen3-ForcedAligner-0.6B'])
    for (const model of defaults) expect(engine, model).toMatch(new RegExp(`"${model}": "[0-9a-f]{40}"`))
    // 설정 파일이 다른 모델을 고르면 그 모델의 판도 함께 적어야 한다(지금은 고르지 않는다)
    for (const path of ['deploy/compose.yml', 'deploy/compose.gpu.yml']) expect(read(path), path).not.toMatch(/ASR_MODEL:|ASR_ALIGNER:/)
  })

  it('개발 서버(vite)가 받아쓰기 서버로 넘길 때 Host 를 바꾸지 않는다 — 바꾸면 우리 화면의 요청이 「다른 사이트」로 보여 막힌다', () => {
    expect(read('vite.config.ts')).not.toMatch(/changeOrigin/)
  })
})
