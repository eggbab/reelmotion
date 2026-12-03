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


# ── 말이 없는 소리 거르기 ──
# 편집기도 같은 계산으로 미리 거른다(src/speech/sound.ts · silence.ts). 숫자와 차례를 함께 고칠 것 — 두 쪽의 시험이 같은 소리에 같은 답을 기대한다.
# 확실할 때만 거른다(문턱 1dB): 말이 있는 소리를 버리면 그 영상의 받아쓰기가 통째로 비고, 말이 없는 소리를 모델에 물으면 한두 낱말이
# 잘못 붙을 뿐이다. 2026-12-03 실측: 모델은 소음이 말보다 2.2배 큰 소리(-7dB)에서도 낱말의 62% 를 맞혔다 — 문턱이 6dB · 3dB 였을 때는
# 소음이 말만큼 큰 음성 90개 가운데 7개를, -5dB 에서는 87개를 버렸다. 지금 문턱은 -11dB 까지 하나도 버리지 않는다.
#: 16kHz 의 25ms
_FRAME = SAMPLE_RATE // 40
#: 낮은 웅웅거림 빼기: 10ms 이동 평균을 뺀다(약 70Hz 아래 — 말소리에는 없는 대역)
_HUM = 160
#: 주변의 바닥을 보는 창: 한쪽 2초
_NEAR = 80
#: 이보다 작은 소리는 없는 것으로 본다(최대의 0.02% — 16비트 녹음의 바닥 잡음 근처)
_FLOOR = 0.0002
#: 주변의 조용한 바닥보다 이만큼(1dB) 넘게 커야 「소리」
_STAND_OUT = 1.12
#: 이보다 짧은 틈(250ms)은 한 덩어리로 본다
_BRIDGE = 10
#: 한 덩어리에 소리 구간이 이만큼(150ms)은 있어야 말일 수 있다
_MIN_SOUND = 6
#: 덩어리 안의 소리 크기가 이만큼(1dB)은 오르내려야 말일 수 있다 — 고른 잡음이 켜지고 꺼지는 것은 말이 아니다
_SPREAD = 1.12
#: 한 번에 다루는 길이(15초). 10분짜리도 잠깐 쓰는 메모리가 20MB 를 넘지 않게
_BLOCK = 600 * _FRAME


class AudioError(ValueError):
    """받은 소리를 읽을 수 없을 때"""


def _pick(ordered: np.ndarray, fraction: float) -> float:
    """차례대로 놓인 값들에서 fraction 번째(0~1) 값 — 편집기와 같은 반올림(파이썬의 round 는 짝수 쪽으로 가므로 쓰지 않는다)"""
    return float(ordered[int(fraction * (ordered.size - 1) + 0.5)])


def frame_energy(samples: np.ndarray) -> np.ndarray:
    """구간(25ms)마다의 소리 크기: 낮은 웅웅거림을 뺀 RMS. 구간을 못 채운 꼬리는 보지 않는다."""
    count = samples.size // _FRAME
    length = count * _FRAME
    energy = np.empty(count, dtype=np.float64)
    half = _HUM // 2
    for start in range(0, length, _BLOCK):
        end = min(start + _BLOCK, length)
        left = max(start - half, 0)
        total = np.concatenate(([0.0], np.cumsum(samples[left : min(end + half, length)], dtype=np.float64)))
        index = np.arange(start, end)
        low = np.maximum(index - half, 0)
        high = np.minimum(index + half, length)
        flat = samples[start:end] - (total[high - left] - total[low - left]) / (high - low)
        frames = flat.reshape(-1, _FRAME)
        energy[start // _FRAME : end // _FRAME] = np.sqrt(np.einsum("ij,ij->i", frames, frames) / _FRAME)
    return energy


def sound_frames(energy: np.ndarray) -> np.ndarray:
    """주변(앞 2초 · 뒤 2초 가운데 더 조용한 쪽)의 바닥보다 뚜렷이 큰 구간"""
    count = energy.size
    if count == 0:
        return np.zeros(0, dtype=bool)
    size = min(_NEAR, count)
    low = np.sort(np.lib.stride_tricks.sliding_window_view(energy, size), axis=1)[:, int(0.2 * (size - 1) + 0.5)]
    index = np.arange(count)
    floor = np.minimum(low[np.clip(index - size + 1, 0, low.size - 1)], low[np.clip(index, 0, low.size - 1)])
    return energy > np.maximum(_FLOOR, _STAND_OUT * floor)


def speech_frames(energy: np.ndarray, sound: np.ndarray) -> np.ndarray:
    """말 같은 덩어리에 든 소리 구간.

    덩어리는 틈 _BRIDGE 까지 이어진 소리 구간들이고(첫 소리 구간부터 마지막 소리 구간까지), 소리 구간이 _MIN_SOUND 넘게 있고
    그 안의 크기가 _SPREAD 넘게 오르내려야 말 같은 덩어리다 — 딸깍 소리 하나, 켜졌다 꺼지는 고른 잡음은 말이 아니다.
    """
    speech = np.zeros(energy.size, dtype=bool)
    index = np.flatnonzero(sound)
    if index.size == 0:
        return speech
    breaks = np.flatnonzero(np.diff(index) - 1 > _BRIDGE)
    starts = np.concatenate(([0], breaks + 1))
    ends = np.concatenate((breaks, [index.size - 1]))
    for first, last in zip(starts, ends):
        if last - first + 1 < _MIN_SOUND:
            continue
        inside = np.sort(energy[index[first] : index[last] + 1])
        if _pick(inside, 0.95) >= _SPREAD * _pick(inside, 0.2):
            speech[index[first : last + 1]] = True
    return speech


def is_silent(samples: np.ndarray) -> bool:
    """말이라고 할 만한 소리가 없는가.

    모델은 말이 없는 소리에도 짧은 말을 지어낸다(2026-12-03 실측: 1초 무음 → "Okay.", 고른 잡음 → 크기와 상관없이 "The.").
    말이 없는 영상에 없는 말이 자막으로 올라가지 않게, 모델에 묻기 전에 걸러 낸다.

    크기가 아니라 들쭉날쭉함으로 본다: 말은 소리 크기가 낱말마다 크게 오르내리고, 무음과 고른 잡음은 내내 고르다.
    크기만 보던 때는 아주 작게 녹음된 진짜 말(가장 큰 25ms 구간이 최대의 0.12%)을 말이 없다고 걸렀다.
    확실할 때만 거른다 — 크기가 조금이라도 오르내리는 소리(음악·박수·거리 소음, 낮은 소리가 센 방 소음·바람 소리)는 말과 가르지 못해
    모델에 묻는다. 그런 소리뿐인 영상에는 없는 낱말이 한둘 붙을 수 있다.
    """
    energy = frame_energy(samples)
    if energy.size < _MIN_SOUND:
        return True
    return not bool(speech_frames(energy, sound_frames(energy)).any())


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
