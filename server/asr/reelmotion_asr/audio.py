"""브라우저가 보낸 WAV(16kHz, 16비트 PCM)를 숫자 배열로 바꾼다. 파일로 쓰지 않고 메모리에서만 다룬다.

받은 본문에서 소리 부분을 덧복사 없이 바로 읽는다(2026-12-03 보안 점검: 전에는 표준 wave 모듈로 한 번 더 복사하고 나눗셈에서 또
한 벌을 만들어, 10분짜리 하나에 본문 19MB 말고도 약 96MB 를 잠깐 썼다 — 지금은 결과 배열 38MB 한 벌뿐이다).
읽을 수 없는 파일은 무엇이든 AudioError 로 답한다(서버 오류 500 이 아니라 400 이 되게).
"""

from __future__ import annotations

import struct

import numpy as np

SAMPLE_RATE = 16000

#: 소리 형식 번호: 1 = PCM(정수), 0xFFFE = 「확장」(진짜 형식은 뒤에 따로 적혀 있다)
_PCM = 1
_EXTENSIBLE = 0xFFFE
_MAX_CHANNELS = 8


class AudioError(ValueError):
    """받은 소리를 읽을 수 없을 때"""


def parse_wav(data: bytes | bytearray | memoryview) -> np.ndarray:
    """16kHz 16비트 PCM WAV → -1~1 사이 float32 한 채널. 여러 채널이면 평균을 낸다.

    길이 칸이 실제보다 크게 적혔거나(길이를 모르고 쓰기 시작한 파일은 0xFFFFFFFF) 끝이 잘린 파일은 온 만큼만 읽는다.
    """
    view = memoryview(data).cast("B")
    total = len(view)
    if total < 12 or bytes(view[0:4]) != b"RIFF" or bytes(view[8:12]) != b"WAVE":
        raise AudioError("not a WAV file")
    channels = 0
    position = 12
    # 조각(이름 4바이트 + 길이 4바이트 + 내용)을 차례로 넘기며 형식(fmt)과 소리(data)를 찾는다. 조각마다 적어도 8바이트씩 나아간다.
    while position + 8 <= total:
        name = bytes(view[position : position + 4])
        size = int.from_bytes(view[position + 4 : position + 8], "little")
        start = position + 8
        if name == b"fmt ":
            if size < 16 or start + 16 > total:
                raise AudioError("not a WAV file: the format part is cut short")
            tag, channels, rate, _, _, bits = struct.unpack_from("<HHIIHH", view, start)
            if tag == _EXTENSIBLE and size >= 26 and start + 26 <= total:
                tag = struct.unpack_from("<H", view, start + 24)[0]
            if tag != _PCM or bits != 16:
                raise AudioError("only 16-bit PCM is accepted")
            if not 1 <= channels <= _MAX_CHANNELS:
                raise AudioError("bad number of channels")
            if rate != SAMPLE_RATE:
                raise AudioError(f"sample rate must be {SAMPLE_RATE}, got {rate}")
        elif name == b"data":
            if channels == 0:
                raise AudioError("not a WAV file: audio comes before its format")
            available = min(size, total - start)
            count = (available // (2 * channels)) * channels  # 온전한 표본만(모든 채널이 다 있는 것)
            if count == 0:
                raise AudioError("empty audio")
            # 본문을 그대로 들여다본 뒤(복사 없음) float32 로 한 번만 옮기고, 그 자리에서 크기를 맞춘다.
            samples = np.frombuffer(view, dtype="<i2", count=count, offset=start).astype(np.float32)
            samples *= 1.0 / 32768.0
            if channels > 1:
                samples = samples.reshape(-1, channels).mean(axis=1, dtype=np.float32)
            return samples
        position = start + size + (size & 1)  # 조각은 짝수 바이트로 맞춰져 있다
    raise AudioError("not a WAV file: no audio in it")
