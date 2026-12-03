"""WAV 읽기: 편집기가 보낸 소리를 덧복사 없이 읽고, 이상한 파일은 오류가 아니라 「읽을 수 없음」으로 답한다."""

import struct

import numpy as np
import pytest

from reelmotion_asr import audio
from reelmotion_asr.audio import AudioError, frame_energy, is_silent, parse_wav, sound_frames, speech_frames

from .sounds import clicks, hiss, join, noise, silence, talk
from .test_app import FakeEngine, client, send, wav_bytes


def riff(*chunks: tuple[bytes, bytes], declared: int | None = None) -> bytes:
    body = b"WAVE" + b"".join(name + struct.pack("<I", len(data)) + data + (b"\0" if len(data) % 2 else b"") for name, data in chunks)
    return b"RIFF" + struct.pack("<I", len(body) if declared is None else declared) + body


def fmt(channels: int = 1, rate: int = 16000, bits: int = 16, tag: int = 1) -> bytes:
    return struct.pack("<HHIIHH", tag, channels, rate, rate * channels * bits // 8, channels * bits // 8, bits)


PCM = np.array([0, 16384, -16384, 32767, -32768, 1], dtype="<i2")


def test_reads_plain_pcm():
    samples = parse_wav(riff((b"fmt ", fmt()), (b"data", PCM.tobytes())))
    assert samples.dtype == np.float32
    np.testing.assert_allclose(samples, PCM.astype(np.float32) / 32768.0)


def test_accepts_bytearray_and_memoryview_without_changing_them():
    raw = bytearray(riff((b"fmt ", fmt()), (b"data", PCM.tobytes())))
    before = bytes(raw)
    assert parse_wav(raw).size == 6
    assert parse_wav(memoryview(raw)).size == 6
    assert bytes(raw) == before


def test_skips_other_chunks_before_the_audio():
    data = riff((b"LIST", b"INFOodd"), (b"fmt ", fmt()), (b"fact", b"\0\0\0\0"), (b"data", PCM.tobytes()), (b"LIST", b"after"))
    assert parse_wav(data).size == 6


def test_stereo_is_averaged():
    stereo = np.array([1000, 3000, -2000, -4000], dtype="<i2")
    samples = parse_wav(riff((b"fmt ", fmt(channels=2)), (b"data", stereo.tobytes())))
    np.testing.assert_allclose(samples, np.array([2000, -3000], dtype=np.float32) / 32768.0)


def test_extensible_format_with_pcm_inside_is_read():
    extensible = fmt(tag=0xFFFE) + struct.pack("<HHIH", 22, 16, 4, 1) + b"\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71"
    assert parse_wav(riff((b"fmt ", extensible), (b"data", PCM.tobytes()))).size == 6


@pytest.mark.parametrize("cut", [1, 2, 3, 5])
def test_a_file_cut_short_gives_the_whole_samples_that_arrived(cut: int):
    whole = riff((b"fmt ", fmt()), (b"data", PCM.tobytes()))
    samples = parse_wav(whole[:-cut])
    assert samples.size == (12 - cut) // 2


def test_a_stream_style_length_is_read_to_the_end():
    # 길이를 모르고 쓰기 시작한 파일은 길이 칸에 0xFFFFFFFF 를 적는다
    data = b"RIFF" + struct.pack("<I", 0xFFFFFFFF) + b"WAVE" + b"fmt " + struct.pack("<I", 16) + fmt() + b"data" + struct.pack("<I", 0xFFFFFFFF) + PCM.tobytes()
    assert parse_wav(data).size == 6


@pytest.mark.parametrize(
    "bad",
    [
        b"",
        b"RIFF",
        b"not audio at all",
        b"RIFF\x04\x00\x00\x00WAVE",
        riff((b"data", PCM.tobytes())),  # 형식 없이 소리부터
        riff((b"fmt ", fmt()[:10]), (b"data", PCM.tobytes())),  # 잘린 형식
        riff((b"fmt ", fmt())),  # 소리 없음
        riff((b"fmt ", fmt()), (b"data", b"")),  # 빈 소리
        riff((b"fmt ", fmt()), (b"data", b"\x01")),  # 한 표본도 안 됨
        riff((b"fmt ", fmt(bits=8)), (b"data", b"\x01\x02")),
        riff((b"fmt ", fmt(bits=24)), (b"data", b"\x01\x02\x03")),
        riff((b"fmt ", fmt(rate=44100)), (b"data", PCM.tobytes())),
        riff((b"fmt ", fmt(channels=0)), (b"data", PCM.tobytes())),
        riff((b"fmt ", fmt(channels=9)), (b"data", PCM.tobytes())),
        riff((b"fmt ", fmt(tag=3)), (b"data", PCM.tobytes())),  # 실수(float) 소리
        riff((b"fmt ", fmt(tag=0x55)), (b"data", PCM.tobytes())),  # MP3 를 담은 WAV
        b"RIFF\xff\xff\xff\xffWAVE" + b"junk" + b"\xff\xff\xff\xff",  # 끝없이 큰 조각
    ],
)
def test_unreadable_files_are_audio_errors(bad: bytes):
    with pytest.raises(AudioError):
        parse_wav(bad)


def test_the_server_answers_400_not_500_for_a_cut_or_broken_file():
    engine = FakeEngine()
    c = client(engine)
    # 한 바이트 잘린 파일: 온 만큼 받아 적는다(전에는 서버 오류 500 이었다)
    assert send(c, wav_bytes(1)[:-1]).status_code == 200
    assert engine.calls[-1][0] == 15999
    # 두 채널인데 반쪽 표본으로 끝난 파일
    assert send(c, wav_bytes(1, channels=2)[:-2]).status_code == 200
    for broken in (b"RIFF", wav_bytes(1)[:30], b"RIFF\x00\x00\x00\x00WAVEfmt \x10\x00\x00\x00"):
        response = send(c, broken)
        assert response.status_code == 400, broken
        assert response.json()["error"] == "bad_audio"


# ── 말소리가 없는 소리는 모델에 묻지 않는다 ──
# 모델은 말이 없는 소리에도 짧은 말을 지어낸다(2026-12-03 실측: 1초 무음 → "Okay.", 고른 잡음 → "The."). 말이 없는 영상에 없는 말이
# 자막으로 올라가면 안 된다. 편집기 시험(src/speech/silence.test.ts)이 같은 소리에 같은 답을 기대한다.


def counts(samples: np.ndarray) -> list[int]:
    """[주변보다 큰 구간 수, 그 가운데 말일 수 있는 덩어리에 든 수]"""
    energy = frame_energy(samples)
    sound = sound_frames(energy)
    return [int(sound.sum()), int(speech_frames(energy, sound).sum())]


def pcm_wav(samples: np.ndarray) -> bytes:
    """편집기가 보내는 것과 같은 16비트 WAV"""
    scaled = np.where(samples < 0, samples * 32768, samples * 32767)
    return riff((b"fmt ", fmt()), (b"data", np.trunc(scaled).astype("<i2").tobytes()))


def test_the_test_sounds_are_the_same_numbers_as_the_editor_tests():
    # src/speech/testSounds.ts 가 만드는 값과 같다(거기서 찍어 온 값)
    assert noise(4, 1).tolist() == [-0.2635444747284055, -0.1307293262798339, 0.004242032300680876, 0.20488326367922127]
    assert noise(3, 7).tolist() == [-0.26121916016563773, 0.41349326469935477, 0.11249166633933783]
    assert float(talk(1, 0.3)[1234]) == -0.13847370445728302
    assert float(talk(1, 0.3, 1, 0.01)[9000]) == -0.15140892565250397
    assert float(hiss(1, 0.3)[77]) == -0.21238484978675842
    assert float(clicks(2, 0.3)[20805]) == 0.29634037613868713
    assert float(clicks(2, 0.3)[20900]) == -0.0017052830662578344


def test_sound_and_speech_frame_counts_match_the_editor():
    # src/speech/silence.test.ts 가 같은 소리에 같은 수를 기대한다
    assert counts(talk(10, 0.3)) == [265, 265]
    assert counts(talk(1, 0.3)) == [24, 24]
    assert counts(talk(0.3, 0.3)) == [9, 9]
    assert counts(talk(10, 0.1, 1, 0.03)) == [256, 256]
    assert counts(talk(10, 0.1, 1, 0.3)) == [235, 235]
    assert counts(talk(10, 0.1, 1, 0.5)) == [170, 137]
    assert counts(join(silence(14), talk(2, 0.05), silence(14))) == [65, 65]
    assert counts(join(talk(20, 0.2), hiss(11.3, 0.05, 3), talk(7.01, 0.004, 5))) == [832, 772]
    assert counts(hiss(5, 0.3)) == [0, 0]
    assert counts(silence(1)) == [0, 0]
    # 큰 구간이 있어도 말일 수 있는 덩어리가 아니다: 딸깍 소리 · 켜졌다 꺼지는 고른 잡음
    assert counts(clicks(30, 0.3)) == [22, 0]
    assert counts(join(hiss(3, 0.05), silence(3))) == [64, 0]
    assert counts(join(silence(3), hiss(3, 0.05))) == [64, 0]
    assert counts(join(hiss(3, 0.005), hiss(3, 0.05, 2))) == [63, 0]
    assert counts(join(hiss(4, 0.005), hiss(0.3, 0.05, 2), hiss(4, 0.005, 3))) == [12, 0]


def test_no_sound_or_too_short_is_silent():
    assert is_silent(np.zeros(0, dtype=np.float32))
    assert is_silent(silence(1))
    assert is_silent(silence(30))
    assert is_silent(talk(0.14, 0.3))  # 0.15초에 못 미치면 낱말 하나도 들어가지 않는다


def test_steady_noise_is_silent_at_any_level():
    assert is_silent(hiss(5, 0.0005))
    assert is_silent(hiss(5, 0.02))
    assert is_silent(hiss(5, 0.3))
    assert is_silent(hiss(600, 0.1))


def test_hum_clicks_and_noise_that_switches_on_or_off_are_not_speech():
    hum = (0.2 * np.sin(2 * np.pi * 60 * np.arange(10 * 16000) / 16000)).astype(np.float32)
    assert is_silent(hum)
    assert is_silent(clicks(30, 0.3))
    assert is_silent(join(hiss(3, 0.05), silence(3)))
    assert is_silent(join(silence(3), hiss(3, 0.05)))
    assert is_silent(join(hiss(3, 0.005), hiss(3, 0.05, 2)))
    assert is_silent(join(hiss(4, 0.005), hiss(0.3, 0.05, 2), hiss(4, 0.005, 3)))


def test_sound_that_rises_and_falls_like_talk_is_kept():
    assert not is_silent(talk(10, 0.3))
    assert not is_silent(talk(0.3, 0.3))
    assert not is_silent(talk(1, 0.3))  # 쉬는 데 없이 이어지는 1초짜리도
    assert not is_silent(parse_wav(wav_bytes(1)))


def test_talk_buried_in_noise_is_kept():
    # 소음이 말만큼 크거나 몇 배 커도 거르지 않는다(모델은 그런 말도 꽤 알아듣는다).
    # 2026-12-03: 문턱이 6dB · 3dB 였을 때는 소음이 말만큼 큰 실제 음성 90개 가운데 7개를, 소음이 1.8배 크면 87개를 말이 없다고 버렸다
    assert not is_silent(talk(10, 0.1, 1, 0.05))
    assert not is_silent(talk(10, 0.1, 1, 0.1))
    assert not is_silent(talk(10, 0.1, 1, 0.3))
    assert not is_silent(talk(10, 0.1, 1, 0.5))


def test_very_quiet_real_speech_is_kept():
    # 2026-12-03: 크기만 보던 때는 아주 작게 녹음된 실제 음성 4개(가장 큰 값이 최대의 0.3~0.5%)를 말이 없다고 걸렀다
    assert not is_silent(talk(10, 0.003))
    assert not is_silent(parse_wav(pcm_wav(talk(10, 0.003))))  # 16비트로 줄여 보낸 뒤에도
    assert is_silent(talk(10, 0.0002))  # 사실상 들리지 않는 크기(최대의 0.02%)는 거른다


def test_a_moment_of_talk_inside_long_silence_or_noise_is_not_missed():
    assert not is_silent(join(silence(14), talk(2, 0.05), silence(14)))
    noisy = hiss(30, 0.002)
    noisy[200000:204000] = talk(0.25, 0.05)
    assert not is_silent(noisy)


def test_long_audio_is_measured_in_blocks_with_the_same_result(monkeypatch):
    samples = join(talk(20, 0.2), hiss(11.3, 0.05, 3), talk(7.01, 0.004, 5))
    whole = frame_energy(samples)
    monkeypatch.setattr(audio, "_BLOCK", 7 * audio._FRAME)
    pieces = frame_energy(samples)
    assert whole.size == samples.size // 400
    assert np.allclose(pieces, whole, rtol=1e-9, atol=1e-15)
    # 한 구간보다 짧은 소리 · 딱 한 구간
    assert frame_energy(np.zeros(399, dtype=np.float32)).size == 0
    assert frame_energy(np.ones(400, dtype=np.float32)).size == 1


def test_the_server_answers_an_empty_transcript_without_asking_the_model():
    engine = FakeEngine()
    response = send(client(engine), pcm_wav(silence(2)), "?lang=ja")
    assert response.status_code == 200
    assert response.json() == {"language": "ja", "text": "", "tokens": [], "duration": 2.0, "engine": "qwen3-asr"}
    # 고른 잡음도 묻지 않는다
    response = send(client(engine), pcm_wav(hiss(3, 0.1)))
    assert response.status_code == 200
    assert response.json()["text"] == "" and response.json()["tokens"] == []
    assert engine.calls == []
    # 말 같은 소리는 묻는다
    assert send(client(engine), pcm_wav(talk(3, 0.1))).status_code == 200
    assert len(engine.calls) == 1
