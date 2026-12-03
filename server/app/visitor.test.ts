import { describe, expect, it } from 'vitest'
import { createVisitorWatch, visitorKey } from './visitor'

describe('방문자를 가르는 열쇠', () => {
  it('IPv4 는 주소 그대로', () => {
    expect(visitorKey('203.0.113.9')).toBe('203.0.113.9')
    expect(visitorKey(' 8.8.8.8 ')).toBe('8.8.8.8')
    expect(visitorKey('::ffff:203.0.113.9')).toBe('203.0.113.9')
    expect(visitorKey('::FFFF:CB00:7109')).toBe('203.0.113.9')
    // 172.16~31, 100.64~127 만 사설이다
    expect(visitorKey('172.32.0.1')).toBe('172.32.0.1')
    expect(visitorKey('100.128.0.1')).toBe('100.128.0.1')
  })

  it('IPv6 는 앞 64비트까지만 — 한 사람이 그 안에서 주소를 바꿔도 같은 열쇠', () => {
    expect(visitorKey('2001:DB8::1')).toBe('2001:db8:0:0::/64')
    expect(visitorKey('2001:db8:0:0:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:0:0::/64')
    expect(visitorKey('2001:db8:12:3456:1:2:3:4')).toBe(visitorKey('2001:db8:12:3456:ffff:ffff:ffff:ffff'))
    expect(visitorKey('2001:db8:12:3456::1')).not.toBe(visitorKey('2001:db8:12:3457::1'))
    expect(visitorKey('2a00:1450:4001:81b::200e')).toBe('2a00:1450:4001:81b::/64')
    expect(visitorKey('64:ff9b::203.0.113.9')).toBe('64:ff9b:0:0::/64')
  })

  it('사설·내 컴퓨터 주소, 빈 값, 주소가 아닌 글은 null(앞단이 방문자 주소를 넘겨주지 않는 것)', () => {
    const values = ['10.0.0.2', '172.18.0.1', '172.31.255.255', '192.168.0.10', '127.0.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fc00::1', 'fe80::1', 'fe80::1%eth0', '::ffff:10.0.0.1', '', undefined, null, 'unknown', '999.1.1.1', '1.2.3', 'a'.repeat(100), '203.0.113.9, 10.0.0.1', '2001:db8:::1', 'gggg::1', '1:2:3:4:5:6:7:8:9']
    for (const value of values) expect(visitorKey(value), String(value)).toBeNull()
  })

  it('주소가 넘어오는지: 진짜 주소가 하나라도 오면 ok, 20번 넘게 하나도 없으면 missing, 하루마다 새로 센다', () => {
    let now = 0
    const watch = createVisitorWatch(() => now)
    expect(watch.state()).toBe('unknown')
    // 웹 서버를 거치지 않은 요청(서버 안의 상태 확인)은 세지 않는다
    for (let i = 0; i < 50; i++) watch.note(undefined)
    expect(watch.state()).toBe('unknown')
    for (let i = 0; i < 19; i++) watch.note('172.18.0.1')
    expect(watch.state()).toBe('unknown')
    watch.note('172.18.0.1')
    expect(watch.state()).toBe('missing')
    watch.note('203.0.113.9')
    expect(watch.state()).toBe('ok')
    now += 25 * 60 * 60 * 1000
    watch.note('172.18.0.1')
    expect(watch.state()).toBe('unknown')
  })
})
