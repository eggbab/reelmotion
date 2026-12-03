"""WAV 읽기: 편집기가 보낸 소리를 덧복사 없이 읽고, 이상한 파일은 오류가 아니라 「읽을 수 없음」으로 답한다."""

import struct

import numpy as np
import pytest

from reelmotion_asr.audio import AudioError, parse_wav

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
