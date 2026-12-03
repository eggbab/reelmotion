"""내려받는 모델은 시험해 본 판만 받는다(2026-12-03 보안 점검)."""

import re

import pytest

from reelmotion_asr.engine import PINNED_REVISIONS, QwenEngine, resolve_model


def test_the_models_we_ship_are_pinned_to_full_commits():
    for name in ("Qwen/Qwen3-ASR-0.6B", "Qwen/Qwen3-ForcedAligner-0.6B", "Qwen/Qwen3-ASR-1.7B"):
        assert re.fullmatch(r"[0-9a-f]{40}", PINNED_REVISIONS[name]), name


def test_a_known_model_is_fetched_at_its_pinned_commit():
    asked: list[tuple[str, str]] = []

    def download(repo_id: str, revision: str) -> str:
        asked.append((repo_id, revision))
        return f"/models/{repo_id}/{revision}"

    path = resolve_model("Qwen/Qwen3-ASR-0.6B", None, download)
    assert asked == [("Qwen/Qwen3-ASR-0.6B", PINNED_REVISIONS["Qwen/Qwen3-ASR-0.6B"])]
    assert path.endswith(PINNED_REVISIONS["Qwen/Qwen3-ASR-0.6B"])


def test_a_folder_on_disk_is_used_as_it_is(tmp_path):
    def download(repo_id: str, revision: str) -> str:
        raise AssertionError("must not download")

    assert resolve_model(str(tmp_path), None, download) == str(tmp_path)


def test_another_model_needs_an_explicit_commit():
    def download(repo_id: str, revision: str) -> str:
        return f"{repo_id}@{revision}"

    with pytest.raises(RuntimeError, match="ASR_MODEL_REVISION"):
        resolve_model("someone/other-model", None, download)
    commit = "0123456789abcdef0123456789abcdef01234567"
    assert resolve_model("someone/other-model", commit, download) == f"someone/other-model@{commit}"
    # 가지 이름·짧은 번호는 판이 아니다(올린 쪽이 바꿀 수 있다)
    for moving in ("main", "v1.0", commit[:12], commit.upper()):
        with pytest.raises(RuntimeError, match="40"):
            resolve_model("someone/other-model", moving, download)


def test_an_explicit_commit_overrides_the_pinned_one():
    commit = "f" * 40
    assert resolve_model("Qwen/Qwen3-ASR-0.6B", commit, lambda repo_id, revision: revision) == commit


def test_the_engine_keeps_the_model_name_for_the_health_answer():
    engine = QwenEngine(model="Qwen/Qwen3-ASR-0.6B", aligner="Qwen/Qwen3-ForcedAligner-0.6B")
    assert engine.name == "Qwen/Qwen3-ASR-0.6B"
