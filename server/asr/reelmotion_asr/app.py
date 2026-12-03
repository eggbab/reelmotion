"""HTTP 입구. 브라우저는 영상이 아니라 소리(WAV)만 보낸다. 받은 소리는 메모리에서 받아 적은 뒤 버린다.

서버가 스스로 지키는 것(2026-12-03 보안 점검 — 전에는 줄이 찼는지 보기 전에 본문을 다 받고 풀어서, 거절할 요청에도 메모리와 계산을 썼다):
 - 우리 사이트가 보낸 요청만: 소리 꼴(audio/wav)만 받고, 브라우저가 붙인 출처가 다른 사이트면 거절한다. 다른 사이트가 자기 방문자의
   브라우저를 시켜 이 서버에 일을 밀어 넣지 못한다.
 - 본문을 받기 전에 줄부터 본다. 줄이 찼으면 본문을 읽지 않고 「바쁨」.
 - 한 방문자는 한꺼번에 per_visitor 개까지(웹 서버가 넘긴 주소 X-Real-IP — 요청이 열려 있는 동안만 쥐고, 끝나면 잊는다. 저장·기록 없음).
 - 본문은 조각으로 받으며 크기를 센다: 한도를 넘으면 거기서 끊고, body_seconds 안에 다 오지 않으면 끊는다. 받는 중인 요청 수도 묶는다.
 - 줄에서 기다리다 보낸 사람이 떠난 일은 모델에 넣지 않는다(이미 받아 적기 시작한 일은 끝까지 한다).
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import threading
from dataclasses import asdict, dataclass
from typing import Callable, Optional
from urllib.parse import urlsplit

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .audio import SAMPLE_RATE, AudioError, is_silent, parse_wav
from .engine import LANGUAGE_NAMES, Engine

log = logging.getLogger("reelmotion_asr")

#: 편집기는 audio/wav 로 보낸다(src/speech/server.ts). 같은 것을 가리키는 옛 이름도 받는다.
WAV_TYPES = {"audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"}
#: 안쪽 주소(server/app/visitor.ts 의 localV4 와 같게): 앞단이 방문자 주소를 넘겨주지 않으면 모든 방문자가 이런 주소로 보인다.
_LOCAL_V4 = [ipaddress.ip_network(block) for block in ("0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16")]
_LOCAL_V6 = [ipaddress.ip_network(block) for block in ("::/127", "fc00::/7", "fe80::/10")]


@dataclass(frozen=True)
class Settings:
    #: 한 번에 받는 소리의 최대 길이(초). 16kHz 16비트면 10분이 약 19MB.
    max_seconds: float = 600.0
    #: 받아 적는 중인 것까지 쳐서 줄에 설 수 있는 요청 수. 넘으면 바로 「바쁨」을 돌려준다.
    max_waiting: int = 4
    #: 한 방문자(주소)가 한꺼번에 열어 둘 수 있는 요청 수. 편집기는 조각을 하나씩 보내므로 2 는 창 둘이다.
    per_visitor: int = 2
    #: 본문을 받는 중인 요청 수의 한도(받는 동안 그 소리가 메모리에 있다). 0 이면 줄의 두 배.
    max_uploads: int = 0
    #: 본문이 다 오기까지 기다리는 시간(초). 10분짜리 소리(19MB)를 느린 휴대폰 선으로 올릴 때를 생각해 넉넉히 둔다.
    body_seconds: float = 600.0
    #: 우리 사이트의 주소(https://도메인 — deploy/.env 의 SITE_ORIGIN). 비면 요청의 Host 와 견준다(앱 서버와 같은 규칙).
    site_origin: str = ""

    @property
    def max_bytes(self) -> int:
        return int(self.max_seconds * SAMPLE_RATE * 2) + 4096

    @property
    def upload_slots(self) -> int:
        return self.max_uploads or self.max_waiting * 2


def visitor_key(value: Optional[str]) -> Optional[str]:
    """웹 서버가 넘긴 방문자 주소(X-Real-IP) → 한도를 세는 이름. server/app/visitor.ts 의 visitorKey 와 같은 규칙이다.

    IPv6 는 앞 64비트(한 집에 주는 묶음)까지만 본다. 안쪽 주소·없음·주소가 아닌 글은 None — 방문자를 가를 수 없다는 뜻이고,
    그때는 방문자별 한도를 걸지 않는다(모든 방문자가 한 사람으로 묶여 서로를 막지 않게. 모두의 한도는 그대로다).
    """
    text = (value or "").strip()
    if "%" in text:  # 한 기계 안에서만 뜻이 있는 주소(fe80::1%eth0)
        return None
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return None
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is None:
            if any(address in block for block in _LOCAL_V6):
                return None
            return f"{ipaddress.ip_network(f'{address}/64', strict=False).network_address}/64"
        address = address.ipv4_mapped
    if any(address in block for block in _LOCAL_V4):
        return None
    return str(address)


class _Dropped(Exception):
    """줄에서 기다리던 일을 보낸 사람이 떠나서 버렸다"""


def create_app(engine: Engine, settings: Settings = Settings(), load_in_background: bool = True) -> Starlette:
    state = {"ready": False, "error": ""}
    gate = threading.Lock()  # 그래픽 카드 하나로 한 번에 하나씩
    counter_lock = threading.Lock()
    open_now = {"waiting": 0, "uploads": 0}
    visitors: dict[str, int] = {}

    def load() -> None:
        try:
            engine.load()
            state["ready"] = True
        except Exception as error:  # noqa: BLE001
            log.exception("model failed to load")
            state["error"] = str(error)

    def refuse(error: str, status: int, **more: object) -> JSONResponse:
        return JSONResponse({"error": error, **more}, status_code=status)

    def busy() -> JSONResponse:
        return refuse("busy", 503)

    def too_long() -> JSONResponse:
        return refuse("too_long", 413, maxSeconds=settings.max_seconds)

    def from_another_site(request: Request) -> bool:
        """브라우저가 붙이는 출처를 본다. 브라우저가 아닌 곳(머리글이 없다)은 남의 브라우저를 빌린 것이 아니므로 그대로 둔다."""
        site = request.headers.get("sec-fetch-site")
        if site is not None and site != "same-origin":
            return True
        origin = request.headers.get("origin")
        if origin is None:
            return False
        if settings.site_origin:
            return origin != settings.site_origin
        return urlsplit(origin).netloc.lower() != request.headers.get("host", "").lower() or urlsplit(origin).netloc == ""

    async def read_body(request: Request) -> bytearray | JSONResponse:
        """본문을 조각으로 받으며 센다. 한도를 넘거나 제때 오지 않으면 거기서 그만둔다."""
        body = bytearray()
        try:
            async with asyncio.timeout(settings.body_seconds):
                async for chunk in request.stream():
                    if len(body) + len(chunk) > settings.max_bytes:
                        return too_long()
                    body += chunk
        except TimeoutError:
            return refuse("timeout", 408)
        except ClientDisconnect:
            return refuse("gone", 499)
        return body

    def has_room(visitor: Optional[str]) -> bool:
        """지금 이 방문자의 새 요청을 받을 자리가 있는가: 줄, 받는 중인 요청, 이 방문자의 몫. counter_lock 을 쥐고 부른다."""
        if open_now["waiting"] >= settings.max_waiting or open_now["uploads"] >= settings.upload_slots:
            return False
        return visitor is None or visitors.get(visitor, 0) < settings.per_visitor

    async def health(request: Request) -> JSONResponse:
        # room: 묻는 방문자가 지금 소리를 보내면 받을 자리가 있는가. 편집기는 이것을 먼저 묻고, 자리가 있을 때만 소리를 올린다 —
        # 자리가 없는데 큰 본문(10분에 19MB)을 되풀이해 올리지 않게. 묻는 것만으로는 자리를 잡지 않는다(그 사이 남이 먼저 설 수 있다).
        with counter_lock:
            room = bool(state["ready"]) and has_room(visitor_key(request.headers.get("x-real-ip")))
        return JSONResponse(
            {
                "ready": state["ready"],
                "room": room,
                "engine": "qwen3-asr",
                "model": engine.name,
                "device": engine.device,
                "maxSeconds": settings.max_seconds,
                "error": state["error"] or None,
            },
            status_code=200 if state["ready"] else 503,
        )

    async def transcribe(request: Request) -> JSONResponse:
        if not state["ready"]:
            return refuse("not_ready", 503)
        if from_another_site(request):
            return refuse("cross_site", 403)
        if request.headers.get("content-type", "").split(";")[0].strip().lower() not in WAV_TYPES:
            return refuse("bad_type", 415)
        language = request.query_params.get("lang", "auto")
        if language != "auto" and language not in LANGUAGE_NAMES:
            return refuse("bad_language", 400)
        try:
            length = int(request.headers.get("content-length") or 0)
        except ValueError:
            return refuse("bad_request", 400)
        if length > settings.max_bytes:
            return too_long()

        # 본문을 읽기 전에 자리부터: 줄, 받는 중인 요청, 이 방문자의 몫. 방문자의 자리는 요청이 끝날 때까지 쥔다.
        visitor = visitor_key(request.headers.get("x-real-ip"))
        with counter_lock:
            if not has_room(visitor):
                return busy()
            if visitor is not None:
                visitors[visitor] = visitors.get(visitor, 0) + 1
            open_now["uploads"] += 1
        try:
            try:
                body = await read_body(request)
            finally:
                with counter_lock:
                    open_now["uploads"] -= 1
            if isinstance(body, JSONResponse):
                return body
            try:
                samples = parse_wav(body)
            except AudioError as error:
                return refuse("bad_audio", 400, detail=str(error))
            finally:
                del body
            duration = samples.size / SAMPLE_RATE
            if duration > settings.max_seconds:
                return too_long()
            if is_silent(samples):
                # 말소리가 없으면 모델에 묻지 않고(줄도 서지 않고) 빈 글로 답한다 — 모델은 조용한 소리에도 말을 지어낸다.
                # 이 계산은 10분짜리에 0.2초쯤 걸린다(2026-12-03 실측, 잠깐 쓰는 메모리 16MB). 풀기(parse_wav)처럼 여기서 바로 한다 —
                # 따로 돌리면 그동안 이 소리를 쥔 요청이 「받는 중」에도 「줄」에도 세어지지 않아 메모리 한도가 풀린다.
                return JSONResponse({"language": "" if language == "auto" else language, "text": "", "tokens": [], "duration": round(duration, 3), "engine": "qwen3-asr"})

            # 받는 동안 줄이 찼을 수 있다 — 다시 보고 선다.
            with counter_lock:
                if open_now["waiting"] >= settings.max_waiting:
                    return busy()
                open_now["waiting"] += 1
            left = threading.Event()

            async def watch() -> None:
                # 본문은 다 받았으니 이제 올 소식은 「떠났다」뿐이다. 그 소식을 기다렸다가 적어 둔다(답을 보내면 이 일을 거둔다).
                while True:
                    message = await request.receive()
                    if message["type"] == "http.disconnect":
                        left.set()
                        return
                    await asyncio.sleep(0.25)

            def run() -> dict:
                with gate:
                    if left.is_set():
                        raise _Dropped()
                    result = engine.transcribe(samples, None if language == "auto" else language)
                return {
                    "language": result.language,
                    "text": result.text,
                    "tokens": [asdict(token) for token in result.tokens],
                    "duration": round(duration, 3),
                    "engine": "qwen3-asr",
                }

            watcher = asyncio.create_task(watch())
            try:
                payload = await run_in_threadpool(run)
            except _Dropped:
                return refuse("gone", 499)
            except Exception:  # noqa: BLE001
                log.exception("transcription failed")
                return refuse("failed", 500)
            finally:
                watcher.cancel()
                with counter_lock:
                    open_now["waiting"] -= 1
            return JSONResponse(payload)
        finally:
            if visitor is not None:
                with counter_lock:
                    if visitors[visitor] <= 1:
                        del visitors[visitor]
                    else:
                        visitors[visitor] -= 1

    app = Starlette(
        routes=[
            Route("/api/asr/health", health, methods=["GET"]),
            Route("/api/asr/transcribe", transcribe, methods=["POST"]),
        ]
    )
    if load_in_background:
        threading.Thread(target=load, name="asr-load", daemon=True).start()
    else:
        load()
    return app


def app_from_env(make_engine: Callable[[], Engine] | None = None) -> Starlette:
    import os

    from .engine import QwenEngine

    engine = (make_engine or (lambda: QwenEngine(
        model=os.environ.get("ASR_MODEL", "Qwen/Qwen3-ASR-0.6B"),
        aligner=os.environ.get("ASR_ALIGNER", "Qwen/Qwen3-ForcedAligner-0.6B"),
        device=os.environ.get("ASR_DEVICE", "auto"),
        dtype=os.environ.get("ASR_DTYPE", "auto"),
        aligner_device=os.environ.get("ASR_ALIGNER_DEVICE", "same"),
        aligner_dtype=os.environ.get("ASR_ALIGNER_DTYPE", "auto"),
        model_revision=os.environ.get("ASR_MODEL_REVISION"),
        aligner_revision=os.environ.get("ASR_ALIGNER_REVISION"),
    )))()
    settings = Settings(
        max_seconds=float(os.environ.get("ASR_MAX_SECONDS", "600")),
        max_waiting=int(os.environ.get("ASR_MAX_WAITING", "4")),
        per_visitor=int(os.environ.get("ASR_PER_VISITOR", "2")),
        max_uploads=int(os.environ.get("ASR_MAX_UPLOADS", "0")),
        body_seconds=float(os.environ.get("ASR_BODY_SECONDS", "600")),
        site_origin=os.environ.get("SITE_ORIGIN", "").strip().rstrip("/"),
    )
    return create_app(engine, settings)
