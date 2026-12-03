"""시험에서 쓰는 소리. 편집기 시험(src/speech/testSounds.ts)과 숫자 하나까지 같은 소리를 만든다 —
두 쪽의 「말이 없는 소리 거르기」가 같은 소리에 같은 답을 내는지 보려고. 한쪽을 고치면 다른 쪽도 고칠 것."""

from __future__ import annotations

import numpy as np

RATE = 16000


def _length(seconds: float) -> int:
    return int(seconds * RATE + 0.5)


def noise(length: int, seed: int = 1) -> np.ndarray:
    """정해진 차례로 나오는 잡음(-0.5 ~ 0.5). 씨앗이 같으면 늘 같다(32비트 선형 합동: state = state * 1664525 + 1013904223)."""
    if length == 0:
        return np.zeros(0)
    with np.errstate(over="ignore"):
        powers = np.cumprod(np.full(length, 1664525, dtype=np.uint32), dtype=np.uint32)  # a^1 … a^n
        series = np.cumsum(np.concatenate(([1], powers[:-1])).astype(np.uint32), dtype=np.uint32)  # 1 + a + … + a^(n-1)
        state = powers * np.uint32(seed) + np.uint32(1013904223) * series
    return state.astype(np.float64) / 4294967296 - 0.5


def hiss(seconds: float, level: float, seed: int = 1) -> np.ndarray:
    """내내 고른 잡음(바람 소리·기계 소리처럼). level 은 가장 큰 값"""
    return (noise(_length(seconds), seed) * 2 * level).astype(np.float32)


def talk(seconds: float, level: float, seed: int = 1, floor: float = 0.0) -> np.ndarray:
    """말처럼 오르내리는 소리: 0.25초짜리 마디가 1.6초 이어지고 0.4초 쉰다. floor 는 쉬는 동안에도 깔리는 고른 잡음"""
    length = _length(seconds)
    index = np.arange(length)
    p = (index % 4000) / 4000
    speaking = np.where(index % 32000 < 25600, 4 * p * (1 - p), 0.0)
    return (noise(length, seed) * 2 * (level * speaking + floor)).astype(np.float32)


def clicks(seconds: float, level: float, seed: int = 1) -> np.ndarray:
    """고른 잡음 위에 2.7초마다 딸깍 소리(5ms)"""
    length = _length(seconds)
    index = np.arange(length)
    first, every = _length(1.3), _length(2.7)
    click = np.where((index >= first) & ((index - first) % every < 80), level, 0.0)
    return (noise(length, seed) * 2 * (level * 0.02) + click).astype(np.float32)


def join(*parts: np.ndarray) -> np.ndarray:
    return np.concatenate(parts).astype(np.float32)


def silence(seconds: float) -> np.ndarray:
    return np.zeros(_length(seconds), dtype=np.float32)
