"""받아쓰기 서버가 스스로 지키는 것(2026-12-03 보안 점검): 누가 보낸 요청인지, 얼마나 받는지, 언제 그만두는지."""

import asyncio
import threading
import time

from starlette.testclient import TestClient

from reelmotion_asr.app import Settings, create_app, visitor_key

from .test_app import EDITOR, FakeEngine, client, send, wav_bytes


# ── 누가 보낸 요청인가 ──


def test_only_wav_content_types_are_accepted():
    c = client()
    assert send(c, wav_bytes(), **{"content-type": "text/plain"}).status_code == 415
    assert send(c, wav_bytes(), **{"content-type": "text/plain"}).json()["error"] == "bad_type"
    assert send(c, wav_bytes(), **{"content-type": "application/x-www-form-urlencoded"}).status_code == 415
    # 머리글이 없어도 받지 않는다(다른 사이트가 폼으로 보내는 요청이 이 꼴이다)
    assert c.post("/api/asr/transcribe", content=wav_bytes(), headers={"origin": "http://testserver"}).status_code == 415
    for accepted in ("audio/wav", "audio/x-wav", "audio/wave", "Audio/WAV; charset=binary"):
        assert send(c, wav_bytes(), **{"content-type": accepted}).status_code == 200, accepted


def test_requests_opened_by_another_site_are_refused():
    c = client()
    assert send(c, wav_bytes(), origin="https://evil.example").status_code == 403
    assert send(c, wav_bytes(), origin="https://evil.example").json()["error"] == "cross_site"
    assert send(c, wav_bytes(), **{"sec-fetch-site": "cross-site"}).status_code == 403
    assert send(c, wav_bytes(), **{"sec-fetch-site": "same-site"}).status_code == 403
    # 같은 이름이라도 다른 포트는 다른 곳이다
    assert send(c, wav_bytes(), origin="http://testserver:8081").status_code == 403
    assert send(c, wav_bytes(), origin="null").status_code == 403
    assert send(c, wav_bytes()).status_code == 200


def test_site_origin_setting_decides_what_counts_as_our_site():
    c = client(settings=Settings(site_origin="https://reelmotion.example"))
    assert send(c, wav_bytes(), origin="https://reelmotion.example").status_code == 200
    # 앞단이 Host 를 바꿔 넘겨도 SITE_ORIGIN 과 같으면 우리 사이트다
    assert send(c, wav_bytes(), origin="https://reelmotion.example", host="asr:8008").status_code == 200
    assert send(c, wav_bytes(), origin="http://testserver").status_code == 403


def test_tools_without_a_browser_are_not_asked_for_an_origin():
    # 브라우저가 아닌 곳(확인용 명령 등)은 출처 머리글이 없다 — 남의 브라우저를 빌려 쓰는 공격이 아니므로 막지 않는다.
    assert client().post("/api/asr/transcribe", content=wav_bytes(), headers={"content-type": "audio/wav"}).status_code == 200


# ── 한 방문자가 차지할 수 있는 만큼 ──


def test_visitor_key_groups_addresses():
    assert visitor_key("203.0.113.7") == "203.0.113.7"
    # IPv6 는 앞 64비트가 한 집이다
    assert visitor_key("2001:db8:1:2:aaaa:bbbb:cccc:dddd") == visitor_key("2001:db8:1:2::1")
    assert visitor_key("2001:db8:1:2::1") != visitor_key("2001:db8:1:3::1")
    assert visitor_key("::ffff:203.0.113.7") == "203.0.113.7"
    # 안쪽 주소·알 수 없는 값은 방문자를 가를 수 없다(앞단이 주소를 넘기지 않을 때 모두가 한 사람으로 묶이지 않게)
    for unknown in (None, "", "10.0.0.5", "172.18.0.1", "192.168.0.9", "127.0.0.1", "::1", "fe80::1", "not an address", "203.0.113.7, 10.0.0.1"):
        assert visitor_key(unknown) is None, unknown
    # 앱 서버(server/app/visitor.ts)와 같은 규칙: 통신사가 여럿에게 나눠 주는 주소·한 기계 안의 주소·IPv4 를 싼 안쪽 주소도 가르지 못한다
    for unknown in ("100.64.1.2", "169.254.3.4", "0.0.0.0", "::", "fd00::1", "2001:db8::1%eth0", "::ffff:10.0.0.1", "203.0.113.7:443", " "):
        assert visitor_key(unknown) is None, unknown
    assert visitor_key(" 203.0.113.7 ") == "203.0.113.7"
    assert visitor_key("2001:DB8:1:2::9") == visitor_key("2001:db8:1:2::1")


def test_one_visitor_holds_at_most_two_requests_while_others_still_get_in():
    engine = FakeEngine(delay=0.6)
    c = client(engine, Settings(max_waiting=8, per_visitor=2))
    results: list[int] = []
    threads = [threading.Thread(target=lambda: results.append(send(c, wav_bytes(), **{"x-real-ip": "203.0.113.7"}).status_code)) for _ in range(2)]
    for thread in threads:
        thread.start()
    time.sleep(0.2)
    third = send(c, wav_bytes(), **{"x-real-ip": "203.0.113.7"})
    assert third.status_code == 503
    assert third.json()["error"] == "busy"
    # 다른 방문자는 들어온다
    assert send(c, wav_bytes(), **{"x-real-ip": "198.51.100.9"}).status_code == 200
    for thread in threads:
        thread.join()
    assert results == [200, 200]
    # 끝나면 자리가 돌아온다
    assert send(c, wav_bytes(), **{"x-real-ip": "203.0.113.7"}).status_code == 200


def test_requests_without_a_visitor_address_share_only_the_total_limit():
    engine = FakeEngine(delay=0.4)
    c = client(engine, Settings(max_waiting=8, per_visitor=1))
    results: list[int] = []
    threads = [threading.Thread(target=lambda: results.append(send(c, wav_bytes(), **{"x-real-ip": "172.18.0.1"}).status_code)) for _ in range(3)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert results == [200, 200, 200]


# ── 자리가 있는지 먼저 묻기 ──
# 편집기는 소리(10분에 19MB)를 올리기 전에 상태 주소에 자리가 있는지 묻는다 — 자리가 없는데 되풀이해 올리지 않게(src/speech/server.ts).


def test_health_says_whether_there_is_room():
    engine = FakeEngine(delay=0.6)
    c = client(engine, Settings(max_waiting=1))
    assert c.get("/api/asr/health").json()["room"] is True
    first = threading.Thread(target=lambda: send(c, wav_bytes()))
    first.start()
    time.sleep(0.2)
    # 줄이 찼다
    answer = c.get("/api/asr/health")
    assert answer.status_code == 200
    assert answer.json()["room"] is False
    first.join()
    # 끝나면 자리가 돌아온다
    assert c.get("/api/asr/health").json()["room"] is True


def test_room_counts_the_visitors_own_share():
    engine = FakeEngine(delay=0.6)
    c = client(engine, Settings(max_waiting=8, per_visitor=1))
    first = threading.Thread(target=lambda: send(c, wav_bytes(), **{"x-real-ip": "203.0.113.7"}))
    first.start()
    time.sleep(0.2)
    # 제 몫을 다 쓴 방문자에게는 자리가 없고, 다른 방문자에게는 있다
    assert c.get("/api/asr/health", headers={"x-real-ip": "203.0.113.7"}).json()["room"] is False
    assert c.get("/api/asr/health", headers={"x-real-ip": "198.51.100.9"}).json()["room"] is True
    first.join()
    assert c.get("/api/asr/health", headers={"x-real-ip": "203.0.113.7"}).json()["room"] is True


def test_no_room_while_the_model_is_not_ready():
    answer = client(FakeEngine(fail_load=True)).get("/api/asr/health")
    assert answer.status_code == 503
    assert answer.json()["room"] is False


def test_asking_about_room_takes_no_place():
    c = client(settings=Settings(max_waiting=1, per_visitor=1))
    for _ in range(30):
        assert c.get("/api/asr/health", headers={"x-real-ip": "203.0.113.7"}).json()["room"] is True
    assert send(c, wav_bytes(), **{"x-real-ip": "203.0.113.7"}).status_code == 200


# ── 본문을 받기 전에, 받는 동안 ──


def scope(headers: dict[str, str], query: bytes = b"") -> dict:
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/api/asr/transcribe",
        "raw_path": b"/api/asr/transcribe",
        "query_string": query,
        "headers": [(name.lower().encode(), value.encode()) for name, value in {"host": "testserver", **headers}.items()],
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 80),
    }


class Wire:
    """브라우저 쪽 흉내: 본문을 조각으로 주고, 무엇을 얼마나 가져갔는지와 돌아온 답을 적는다."""

    def __init__(self, chunks: list[bytes], pause: float = 0.0, disconnect_after: float | None = None) -> None:
        self.chunks = list(chunks)
        self.pause = pause
        self.disconnect_after = disconnect_after
        self.taken = 0
        self.sent: list[dict] = []

    async def receive(self) -> dict:
        if self.chunks:
            if self.pause:
                await asyncio.sleep(self.pause)
            chunk = self.chunks.pop(0)
            self.taken += 1
            return {"type": "http.request", "body": chunk, "more_body": bool(self.chunks)}
        if self.disconnect_after is None:
            await asyncio.sleep(3600)
        await asyncio.sleep(self.disconnect_after)
        return {"type": "http.disconnect"}

    async def send(self, message: dict) -> None:
        self.sent.append(message)

    @property
    def status(self) -> int:
        return next(message["status"] for message in self.sent if message["type"] == "http.response.start")


def test_a_full_queue_answers_busy_without_reading_the_body():
    engine = FakeEngine(delay=0.5)
    app = create_app(engine, Settings(max_waiting=1), load_in_background=False)

    async def scenario():
        first = Wire([wav_bytes()])
        running = asyncio.create_task(app(scope(EDITOR), first.receive, first.send))
        await asyncio.sleep(0.2)
        late = Wire([b"x" * 1000] * 50)
        await app(scope({**EDITOR, "content-length": "50000"}), late.receive, late.send)
        await running
        return first, late

    first, late = asyncio.run(scenario())
    assert first.status == 200
    assert late.status == 503
    assert late.taken == 0


def test_only_so_many_bodies_are_received_at_once():
    app = create_app(FakeEngine(), Settings(max_waiting=4, max_uploads=2, body_seconds=5), load_in_background=False)

    async def scenario():
        slow = [Wire([b"RIFF", wav_bytes()], pause=0.3) for _ in range(2)]
        tasks = [asyncio.create_task(app(scope(EDITOR), wire.receive, wire.send)) for wire in slow]
        await asyncio.sleep(0.1)
        third = Wire([wav_bytes()])
        await app(scope(EDITOR), third.receive, third.send)
        await asyncio.gather(*tasks)
        return third

    third = asyncio.run(scenario())
    assert third.status == 503
    assert third.taken == 0


def test_a_body_that_grows_past_the_limit_is_cut_off_while_it_arrives():
    settings = Settings(max_seconds=1)  # 약 36KB 까지
    app = create_app(FakeEngine(), settings, load_in_background=False)
    wire = Wire([b"x" * 8192] * 40)  # 길이를 밝히지 않고 320KB 를 보낸다

    asyncio.run(app(scope(EDITOR), wire.receive, wire.send))
    assert wire.status == 413
    assert wire.taken <= settings.max_bytes // 8192 + 2


def test_a_body_that_trickles_in_is_dropped_after_the_deadline():
    app = create_app(FakeEngine(), Settings(body_seconds=0.3), load_in_background=False)
    wire = Wire([b"RIFF"] * 50, pause=0.1)
    started = time.monotonic()
    asyncio.run(app(scope(EDITOR), wire.receive, wire.send))
    assert wire.status == 408
    assert time.monotonic() - started < 1.5


def test_a_lying_content_length_is_refused_from_the_header():
    c = client(settings=Settings(max_seconds=1))
    wire = Wire([wav_bytes(3)])
    app = create_app(FakeEngine(), Settings(max_seconds=1), load_in_background=False)
    asyncio.run(app(scope({**EDITOR, "content-length": "999999999"}), wire.receive, wire.send))
    assert wire.status == 413
    assert wire.taken == 0
    assert send(c, wav_bytes(), **{"content-length": "abc"}).status_code in (400, 200)


# ── 떠난 사람의 일은 하지 않는다 ──


def test_a_sender_who_stays_is_served_even_if_more_request_messages_arrive():
    # 본문이 끝난 뒤에 빈 본문 소식이 한 번 더 오는 서버 프로그램이 있다. 그것을 「떠났다」로 읽으면 안 된다.
    class Chatty(Wire):
        def __init__(self, chunks: list[bytes]) -> None:
            super().__init__(chunks)
            self.extra = 2

        async def receive(self) -> dict:
            if not self.chunks and self.extra:
                self.extra -= 1
                return {"type": "http.request", "body": b"", "more_body": False}
            return await super().receive()

    engine = FakeEngine(delay=0.4)
    app = create_app(engine, Settings(max_waiting=4), load_in_background=False)

    async def scenario():
        first = Wire([wav_bytes(1)])
        running = asyncio.create_task(app(scope(EDITOR), first.receive, first.send))
        await asyncio.sleep(0.1)
        second = Chatty([wav_bytes(2)])
        await app(scope(EDITOR), second.receive, second.send)
        await running
        return second

    second = asyncio.run(scenario())
    assert second.status == 200
    assert [size for size, _ in engine.calls] == [16000, 32000]


def test_work_waiting_in_line_is_dropped_when_its_sender_leaves():
    engine = FakeEngine(delay=0.6)
    app = create_app(engine, Settings(max_waiting=4), load_in_background=False)

    async def scenario():
        first = Wire([wav_bytes(1)])
        running = asyncio.create_task(app(scope(EDITOR), first.receive, first.send))
        await asyncio.sleep(0.15)
        # 둘째는 줄에서 기다리다가 0.1초 뒤 창을 닫는다
        gone = Wire([wav_bytes(2)], disconnect_after=0.1)
        waiting = asyncio.create_task(app(scope(EDITOR), gone.receive, gone.send))
        await asyncio.gather(running, waiting)
        return first

    first = asyncio.run(scenario())
    assert first.status == 200
    # 첫째(1초 = 16000)만 받아 적었다. 떠난 사람의 2초짜리는 모델에 넣지 않았다.
    assert [size for size, _ in engine.calls] == [16000]


def test_slots_come_back_after_refusals_and_failures():
    class Broken(FakeEngine):
        def transcribe(self, samples, language):
            raise RuntimeError("boom")

    c = TestClient(create_app(Broken(), Settings(max_waiting=1, per_visitor=1), load_in_background=False))
    for _ in range(3):
        assert send(c, wav_bytes(), **{"x-real-ip": "203.0.113.7"}).status_code == 500
        assert send(c, b"junk", **{"x-real-ip": "203.0.113.7"}).status_code == 400
        assert send(c, wav_bytes(), **{"x-real-ip": "203.0.113.7", "content-type": "text/plain"}).status_code == 415
